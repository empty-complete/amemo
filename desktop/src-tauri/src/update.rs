//! Обновления приложения (спецификация приложения для Windows, п. 3 и 11): updater Tauri читает манифест
//! `latest.json` (стабильный канал) или `latest-pre.json` (предварительный — у предварительной версии приложения) при
//! запуске и раз в 6 часов. Нашёл новую версию — ставит её сразу: установщик NSIS в режиме passive (маленькое окно
//! с ходом), приложение перед этим останавливает службу и базу, а установщик запускает новую версию с теми же
//! аргументами (`--background` остаётся фоном). Новая версия при запуске переходит на свой комплект (upgrade.rs).
//!
//! - Пока мастер не пройден, обновление проверяется до мастера (`before_wizard`): окно появляется сразу и, пока идёт
//!   проверка, говорит «Проверяем обновление…» (`progress`, команда `app_update`); нашлась новая версия — «Обновляем
//!   amemo…» с ходом загрузки, затем ставится она, и мастер показывает уже новая. Старый установщик не поставит
//!   старую версию. На проверку — не больше `FIRST_CHECK`: без сети она падает сразу, на медленной сети не ждёт;
//!   загрузка сдаётся, если `STALL` не пришло ни байта, — во всех этих случаях открывается мастер, а обновление
//!   подождёт следующей проверки. Установка, начатая в мастере, обновление не прерывает: флаг `installing`
//!   проверяется и перед загрузкой, и перед самой установкой; конец мастера его снимает (`setup::wizard_done`).
//! - Выключатель — пункт значка «Обновлять автоматически» (`State::no_auto_update`).
//! - Манифесты лежат в постоянном релизе `updates` (их обновляет workflow релиза): `releases/latest/download/…` не
//!   видит предварительные релизы. `AMEMO_UPDATE_URL` — другой адрес манифеста (проверки CI).

use crate::{log, App};
use std::{
    future::Future,
    sync::{atomic::Ordering, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const MANIFESTS: &str = "https://github.com/empty-complete/amemo/releases/download/updates";
const EVERY: Duration = Duration::from_secs(6 * 3600);
/// Сколько мастер ждёт ответа о новой версии (загрузка найденной версии в этот предел не входит).
const FIRST_CHECK: Duration = Duration::from_secs(3);
/// Загрузка найденной версии сдаётся, если столько не пришло ни байта; столько же ждём и ответа о новой версии
/// после мастера.
const STALL: Duration = Duration::from_secs(20);

/// Что окно показывает до мастера: `phase` — "checking" или "updating"; `done` и `total` — байты загрузки.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Progress {
    pub phase: &'static str,
    pub done: u64,
    pub total: Option<u64>,
}

static FIRST_RUN: Mutex<Option<Progress>> = Mutex::new(None);

/// Ход обновления до мастера; None — его нет (мастер).
pub fn progress() -> Option<Progress> {
    FIRST_RUN.lock().map(|p| p.clone()).unwrap_or(None)
}

/// «Проверяем обновление…» — до того как окно покажется, чтобы оно не успело открыть мастер.
pub fn checking() {
    report(Some(Progress { phase: "checking", done: 0, total: None }));
}

fn report(progress: Option<Progress>) {
    if let Ok(mut current) = FIRST_RUN.lock() {
        *current = progress;
    }
}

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

/// Поставить найденную версию (приложение завершится — установщик запустит новую). `first_run` — ход загрузки
/// виден в окне до мастера.
async fn install(app: &AppHandle, update: Update, first_run: bool) -> Result<Option<String>, String> {
    install_as(app, update, first_run, false).await
}

/// Версия найдена, но мастер ещё ставит amemo. Нажавшему «Обновить» — отказ: ответ с версией значит «ставится».
fn held(found: String, pressed: bool) -> Result<Option<String>, String> {
    if pressed {
        Err(format!("обновление до {found}: идёт установка мастером"))
    } else {
        Ok(Some(found))
    }
}

/// `pressed` — человек нажал «Обновить» в настройках: выключатель автообновления не мешает.
async fn install_as(app: &AppHandle, update: Update, first_run: bool, pressed: bool) -> Result<Option<String>, String> {
    let found = update.version.clone();
    let installing = || app.state::<App>().installing.load(Ordering::SeqCst);
    if !pressed && app.state::<App>().paths.state().no_auto_update {
        log!("доступна версия {found}; обновления выключены");
        return Ok(Some(found));
    }
    if installing() {
        log!("доступна версия {found}; идёт установка мастером — обновление при следующей проверке");
        return held(found, pressed);
    }
    log!("обновление до {found}: загрузка");
    let updating = |done: u64, total: Option<u64>| {
        if first_run {
            report(Some(Progress { phase: "updating", done, total }));
        }
    };
    updating(0, None);
    let heard = Mutex::new(Instant::now());
    let mut done = 0u64;
    let download = update.download(
        |chunk, total| {
            if let Ok(mut at) = heard.lock() {
                *at = Instant::now();
            }
            done += chunk as u64;
            updating(done, total);
        },
        || log!("обновление загружено"),
    );
    let bytes = unless_stalled(STALL, &heard, async { download.await.map_err(|e| e.to_string()) })
        .await
        .map_err(|e| format!("обновление до {found}: {e}"))?;
    if installing() {
        log!("версия {found} загружена, но мастер уже ставит amemo — обновление при следующей проверке");
        return held(found, pressed);
    }
    log!("обновление до {found}: установка");
    update.install(bytes).map_err(|e| format!("обновление до {found}: {e}"))?;
    Ok(Some(found)) // в Windows сюда не доходит: приложение завершается перед установкой
}

/// `work`, пока `heard` (время последнего байта) не старше `stall`; дольше тишина — отказ, и `work` бросается.
pub async fn unless_stalled<T, F>(stall: Duration, heard: &Mutex<Instant>, work: F) -> Result<T, String>
where
    F: Future<Output = Result<T, String>>,
{
    let mut work = std::pin::pin!(work);
    loop {
        let quiet = heard.lock().map(|at| at.elapsed()).unwrap_or(stall);
        if quiet >= stall {
            return Err(format!("нет данных {} с", stall.as_secs()));
        }
        if let Ok(result) = tokio::time::timeout(stall - quiet, &mut work).await {
            return result;
        }
    }
}

/// Проверить и, если есть новая версия, поставить её.
pub async fn check(app: &AppHandle) -> Result<Option<String>, String> {
    match within(STALL, find(app)).await? {
        Some(update) => install(app, update, false).await,
        None => Ok(None),
    }
}

/// «Обновить» в настройках (команда `update_now`): проверить сейчас и поставить найденную версию, даже если
/// автообновление выключено в меню значка. Новой нет — None; приложение перед установкой завершается.
pub async fn check_now(app: &AppHandle) -> Result<Option<String>, String> {
    match within(STALL, find(app)).await? {
        Some(update) => {
            log!("обновление по нажатию в настройках");
            install_as(app, update, false, true).await
        }
        None => Ok(None),
    }
}

/// Ответ о новой версии не дольше `limit`: сеть молчит — отказ, а не вечное ожидание (у updater предела нет).
async fn within<T, F>(limit: Duration, found: F) -> Result<Option<T>, String>
where
    F: Future<Output = Result<Option<T>, String>>,
{
    match tokio::time::timeout(limit, found).await {
        Ok(answer) => answer,
        Err(_) => Err(format!("нет ответа за {} с", limit.as_secs())),
    }
}

/// То же до мастера; ошибка и долгий ответ — «новой нет»: мастер не ждёт сети.
pub async fn answer_within<T, F>(limit: Duration, found: F) -> Option<T>
where
    F: Future<Output = Result<Option<T>, String>>,
{
    match within(limit, found).await {
        Ok(update) => update,
        Err(e) => {
            log!("проверка обновлений до мастера не удалась: {e}");
            None
        }
    }
}

/// Первый запуск, до мастера (окно уже показано и спрашивает `progress`): нашлась новая версия — поставить её
/// (приложение завершится, мастер покажет новая версия); нет ответа, ошибка, загрузка замолчала или сбой установки —
/// вернуться, и окно откроет мастер.
pub async fn before_wizard(app: &AppHandle) {
    checking();
    if let Some(update) = answer_within(FIRST_CHECK, find(app)).await {
        if let Err(e) = install(app, update, true).await {
            log!("{e}");
        }
    }
    report(None);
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
            // нажатие «Обновить» и проверка раз в 6 часов тоже не ждут вечно и говорят почему
            assert!(within::<&str, _>(limit, std::future::pending()).await.is_err());
            assert!(start.elapsed() < limit * 5, "{:?}", start.elapsed());
        });
    }

    #[test]
    fn a_pressed_update_is_refused_while_the_wizard_installs() {
        assert_eq!(held("0.2.0".into(), false), Ok(Some("0.2.0".into())));
        assert!(held("0.2.0".into(), true).is_err());
    }

    #[test]
    fn a_download_gives_up_only_when_no_data_comes() {
        tauri::async_runtime::block_on(async {
            let stall = Duration::from_millis(200);
            // данные идут чаще предела — загрузка доходит до конца, хотя идёт дольше него
            let heard = Mutex::new(Instant::now());
            let feeding = async {
                for _ in 0..6 {
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    *heard.lock().unwrap() = Instant::now();
                }
                Ok(42)
            };
            assert_eq!(unless_stalled(stall, &heard, feeding).await, Ok(42));
            // соединение открыто, данных нет — отказ через предел, мастер открывается
            let heard = Mutex::new(Instant::now());
            let start = Instant::now();
            let silent = unless_stalled::<u8, _>(stall, &heard, std::future::pending()).await;
            assert!(silent.is_err());
            assert!(start.elapsed() >= stall && start.elapsed() < stall * 5, "{:?}", start.elapsed());
        });
    }

    #[test]
    fn the_window_says_what_happens_before_the_wizard() {
        checking();
        assert_eq!(progress().map(|p| p.phase), Some("checking"));
        report(None);
        assert_eq!(progress(), None);
    }
}
