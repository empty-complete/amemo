//! Обновления приложения (спецификация приложения для Windows, п. 3 и 11): updater Tauri читает манифест
//! `latest.json` (стабильный канал) или `latest-pre.json` (предварительный — у предварительной версии приложения) при
//! запуске и раз в 6 часов. Нашёл новую версию — ставит её сразу: установщик NSIS в режиме passive (маленькое окно
//! с ходом), приложение перед этим останавливает службу и базу, а установщик запускает новую версию с теми же
//! аргументами (`--background` остаётся фоном). Новая версия при запуске переходит на свой комплект (upgrade.rs).
//!
//! - Пока мастер не пройден, обновление проверяется до мастера (`before_wizard`): окно появляется после проверки,
//!   а нашлась новая версия — сначала ставится она, и мастер показывает уже новая. Старый установщик не поставит
//!   старую версию. На проверку — не больше `FIRST_CHECK`: без сети она падает сразу, на медленной сети не ждёт —
//!   в обоих случаях мастер показывается, а обновление подождёт следующей проверки.
//!   Установка, начатая в мастере, обновление не прерывает — оно подождёт следующей проверки.
//! - Выключатель — пункт значка «Обновлять автоматически» (`State::no_auto_update`).
//! - Манифесты лежат в постоянном релизе `updates` (их обновляет workflow релиза): `releases/latest/download/…` не
//!   видит предварительные релизы. `AMEMO_UPDATE_URL` — другой адрес манифеста (проверки CI).

use crate::{log, App};
use std::{future::Future, sync::atomic::Ordering, time::Duration};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const MANIFESTS: &str = "https://github.com/empty-complete/amemo/releases/download/updates";
const EVERY: Duration = Duration::from_secs(6 * 3600);
/// Сколько мастер ждёт ответа о новой версии (загрузка найденной версии в этот предел не входит).
const FIRST_CHECK: Duration = Duration::from_secs(3);

/// Манифест канала этой версии приложения.
pub fn endpoint(app_version: &str) -> String {
    if let Some(url) = std::env::var("AMEMO_UPDATE_URL").ok().filter(|v| !v.is_empty()) {
        return url;
    }
    let file = if app_version.contains('-') { "latest-pre.json" } else { "latest.json" };
    format!("{MANIFESTS}/{file}")
}

/// Есть ли новая версия (только запрос манифеста, без загрузки).
async fn find(app: &AppHandle) -> Result<Option<Update>, String> {
    let version = app.package_info().version.to_string();
    let url: tauri::Url = endpoint(&version).parse().map_err(|e| format!("адрес обновлений: {e}"))?;
    let service = app.state::<App>().service.clone();
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .on_before_exit(move || {
            log!("установка обновления: остановка фона");
            service.stop(false);
        })
        .build()
        .map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

/// Поставить найденную версию (приложение завершится — установщик запустит новую).
async fn install(app: &AppHandle, update: Update) -> Result<Option<String>, String> {
    let found = update.version.clone();
    let state = app.state::<App>();
    if state.paths.state().no_auto_update {
        log!("доступна версия {found}; обновления выключены");
        return Ok(Some(found));
    }
    if state.installing.load(Ordering::SeqCst) {
        log!("доступна версия {found}; идёт установка мастером — обновление при следующей проверке");
        return Ok(Some(found));
    }
    log!("обновление до {found}: загрузка");
    update
        .download_and_install(|_, _| {}, || log!("обновление загружено, установка"))
        .await
        .map_err(|e| format!("обновление до {found}: {e}"))?;
    Ok(Some(found)) // в Windows сюда не доходит: приложение завершается перед установкой
}

/// Проверить и, если есть новая версия, поставить её.
pub async fn check(app: &AppHandle) -> Result<Option<String>, String> {
    match find(app).await? {
        Some(update) => install(app, update).await,
        None => Ok(None),
    }
}

/// Ответ о новой версии не дольше `limit`; ошибка и долгий ответ — «новой нет»: мастер не ждёт сети.
pub async fn answer_within<T, F>(limit: Duration, found: F) -> Option<T>
where
    F: Future<Output = Result<Option<T>, String>>,
{
    match tokio::time::timeout(limit, found).await {
        Ok(Ok(update)) => update,
        Ok(Err(e)) => {
            log!("проверка обновлений до мастера не удалась: {e}");
            None
        }
        Err(_) => {
            log!("проверка обновлений до мастера: нет ответа за {} с", limit.as_secs());
            None
        }
    }
}

/// Первый запуск, до мастера: нашлась новая версия — поставить её (приложение завершится, мастер покажет новая
/// версия); нет ответа, ошибка или сбой установки — вернуться, и вызывающий покажет мастер.
pub async fn before_wizard(app: &AppHandle) {
    if let Some(update) = answer_within(FIRST_CHECK, find(app)).await {
        if let Err(e) = install(app, update).await {
            log!("{e}");
        }
    }
}

/// Проверка при запуске (через 10 с — окно и фон успевают подняться; после проверки до мастера — через 6 часов) и
/// раз в 6 часов.
pub fn schedule(app: AppHandle, checked: bool) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(if checked { EVERY } else { Duration::from_secs(10) }).await;
        loop {
            if let Err(e) = check(&app).await {
                log!("проверка обновлений не удалась: {e}");
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn the_wizard_waits_for_the_update_answer_only_briefly() {
        tauri::async_runtime::block_on(async {
            let limit = Duration::from_millis(200);
            assert_eq!(answer_within(limit, async { Ok(Some("0.2.0")) }).await, Some("0.2.0"));
            assert_eq!(answer_within::<&str, _>(limit, async { Ok(None) }).await, None);
            // нет сети: ошибка сразу — мастер без ожидания
            let start = Instant::now();
            assert_eq!(answer_within::<&str, _>(limit, async { Err("dns error".to_string()) }).await, None);
            assert!(start.elapsed() < limit);
            // сеть молчит: мастер ждёт не дольше предела
            let start = Instant::now();
            assert_eq!(answer_within::<&str, _>(limit, std::future::pending()).await, None);
            assert!(start.elapsed() < limit * 5, "{:?}", start.elapsed());
        });
    }
}
