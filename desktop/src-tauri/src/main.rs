//! amemo для Windows (спецификация docs/superpowers/specs/2026-11-10-amemo-desktop-installer-design.md): одно
//! приложение — мастер первого запуска, окно amemo без системной рамки, значок в области уведомлений и фон (база и
//! служба для агентов).
//!
//! - Первый запуск — мастер (`web/src/setup`, команды — `setup.rs`). Дальше — экран запуска той же страницы, пока
//!   поднимаются PostgreSQL и служба (`service.rs`), затем окно переходит на веб-интерфейс службы.
//! - Закрытие окна его прячет, а не завершает приложение: базой и службой пользуются агенты и без окна. Значок:
//!   «Открыть amemo», «Пауза» (остановить службу и базу) / «Продолжить», «Выход». Пока мастер не пройден, закрытие
//!   окна завершает приложение.
//! - Второй запуск (значок на рабочем столе, меню «Пуск») не создаёт второй процесс, а выводит окно вперёд.
//! - `--background` — запуск без окна (автозапуск при входе в Windows, его включает мастер).
//! - `--quit` — остановить работающее приложение (службу и базу) и дождаться этого; так его останавливает удаление.
//! - `--setup-unattended CHOICES.json` — установка без окна, по выбору мастера в файле (проверки CI); ход — строки
//!   JSON в stdout, код выхода 0 — готово.
//! - Размер и положение окна запоминаются; видимость — нет: окно показывает приложение.
//! - Claude Code выбран в мастере — amemo в нём стоит одним способом: плагином, если он там есть, иначе прямой
//!   установкой (`watch_claude`).
//! - Обновления (update.rs): при первом запуске — до мастера, дальше при запуске и раз в 6 часов; новая версия
//!   ставится сама и переходит на свой комплект с бэкапом и откатом (upgrade.rs). Выключатель — пункт значка
//!   «Обновлять автоматически».

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
mod download;
mod drafts;
mod log;
mod orca;
mod paths;
#[cfg(all(windows, feature = "probe"))]
mod probe;
mod programs;
mod service;
mod setup;
mod update;
mod upgrade;
mod winpath;

use paths::Paths;
use service::{Service, Status};
use std::sync::{atomic::AtomicBool, Arc, Mutex};
use tauri::{
    menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder, MenuItem, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, WindowEvent, Wry,
};
use tauri_plugin_window_state::StateFlags;

const MAIN: &str = "main";
const BACKGROUND: &str = "--background";
const QUIT: &str = "--quit";
const UNATTENDED: &str = "--setup-unattended";

pub struct App {
    pub paths: Paths,
    pub service: Arc<Service>,
    pause: Mutex<Option<MenuItem<Wry>>>,
    auto_update: Mutex<Option<CheckMenuItem<Wry>>>,
    /// идёт установка мастером: обновление приложения её не прерывает (update.rs)
    pub installing: AtomicBool,
}

fn configured(app: &AppHandle) -> bool {
    let state = app.state::<App>();
    state.paths.state().setup_done && state.paths.current().is_some()
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn navigate(app: &AppHandle, url: &str) -> Result<(), String> {
    let window = app.get_webview_window(MAIN).ok_or("нет окна amemo")?;
    let url: tauri::Url = url.parse().map_err(|e| format!("{url}: {e}"))?;
    window.navigate(url).map_err(|e| e.to_string())
}

/// Своя страница приложения — экран запуска (тот же setup.html: мастер пройден — он показывает запуск).
fn start_page(app: &AppHandle) {
    let page = if cfg!(windows) { "http://tauri.localhost/setup.html" } else { "tauri://localhost/setup.html" };
    if let Err(e) = navigate(app, page) {
        log!("экран запуска: {e}");
    }
}

/// Дождаться фона и перейти в окно amemo; на паузе без resume — отказ "paused" (экран запуска предлагает
/// «Продолжить»).
pub async fn open_service(app: &AppHandle, resume: bool) -> Result<(), String> {
    let service = app.state::<App>().service.clone();
    match service.status() {
        Status::Paused if !resume => return Err("paused".into()),
        // The failure handler navigates to the bundled page. Keep its draft editor mounted until Retry.
        Status::Failed(message) if !resume => return Err(message),
        Status::Ready | Status::Starting | Status::Updating(_) => {}
        _ => service.start(),
    }
    let mut changes = service.subscribe();
    let status = changes
        .wait_for(|s| matches!(s, Status::Ready | Status::Failed(_) | Status::Paused))
        .await
        .map_err(|e| e.to_string())?
        .clone();
    match status {
        Status::Ready => navigate(app, &Service::url()),
        Status::Failed(message) => Err(message),
        _ => Err("paused".into()),
    }
}

#[tauri::command]
async fn app_start(app: AppHandle) -> Result<(), String> {
    open_service(&app, false).await
}

#[tauri::command]
async fn app_resume(app: AppHandle) -> Result<(), String> {
    open_service(&app, true).await
}

/// The service's state folder (AMEMO_STATE, else `state` in amemo.toml, else ~/.local/state/amemo — as
/// `amemo/settings.py`): its `drafts` folder is shared with the service, which delivers the drafts at its start.
fn state_dir() -> std::path::PathBuf {
    let env = std::env::var("AMEMO_STATE").ok();
    let config = paths::config_value("state");
    let config_file = paths::config_file();
    drafts::resolve_state(env.as_deref(), config.as_deref(), config_file.parent(), &paths::home())
}

/// The page of the local service in the main window: the only remote page some app commands answer.
fn service_page(window: &tauri::WebviewWindow) -> bool {
    window.url().is_ok_and(|origin| {
        window.label() == MAIN && origin.scheme() == "http" && origin.host_str() == Some("127.0.0.1")
            && origin.port_or_known_default() == Some(Service::port()) && origin.path().starts_with("/ui/")
    })
}

/// The word of the page's commands: the service writes it here (amemo/keyfile.py, desktop_word) and only its own page
/// can ask for it (GET /api/v1/desktop/word).
pub fn word_file() -> std::path::PathBuf {
    state_dir().join("keys").join("desktop-word")
}

/// No file — a service from before the word (a kit that was rolled back), or a running one with another state folder:
/// its page has none that fits, so none is wanted. The app takes the file away before it turns to a service
/// (service.rs, child_args).
fn word_fits(file: &std::path::Path, word: Option<&str>) -> bool {
    match std::fs::read_to_string(file) {
        Ok(kept) => kept.trim().len() == 43 && word == Some(kept.trim()),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

/// Who may call the commands of the service page. WebView2 puts the bridge into every frame, and a command sees the
/// address of the window, not of the frame, so the address alone does not tell the page from a page with scripts in
/// one of its frames: the word does. Refused as `word`, the page asks for it and calls again (web/src/api/word.ts).
fn from_page(window: &tauri::WebviewWindow, word: Option<String>) -> Result<(), String> {
    if !service_page(window) {
        return Err("unavailable".into());
    }
    if word_fits(&word_file(), word.as_deref()) { Ok(()) } else { Err("word".into()) }
}

/// The door of the keys folder (N5B-ACC-1, net-6): the personal service wants it on every address that touches the
/// private key, so a cookie of a shared computer alone opens none. Only the main window on the personal service's
/// own page gets it; the file belongs to this system user (0600).
#[tauri::command]
fn key_door(window: tauri::WebviewWindow, word: Option<String>) -> Result<String, String> {
    from_page(&window, word)?;
    let value = std::fs::read_to_string(state_dir().join("keys").join("door")).map_err(|_| "unavailable")?;
    let value = value.trim();
    if value.len() != 43 || !value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err("unavailable".into());
    }
    Ok(value.to_string())
}

/// Redeem a short-lived personal-service ticket. The webview never supplies a filesystem path.
#[tauri::command]
fn open_document(
    window: tauri::WebviewWindow,
    word: Option<String>,
    ticket: String,
    extension: String,
) -> Result<(), String> {
    from_page(&window, word)?;
    let bytes = ticket.as_bytes();
    if bytes.len() != 36 || bytes[14] != b'7' || !bytes.iter().enumerate().all(|(i, b)| {
        if matches!(i, 8 | 13 | 18 | 23) { *b == b'-' } else { b.is_ascii_hexdigit() }
    }) || !matches!(extension.as_str(), ".pdf" | ".txt" | ".md" | ".png" | ".jpeg" | ".jpg") {
        return Err("invalid ticket".into());
    }
    let root = state_dir().join("document-open").canonicalize().map_err(|_| "ticket unavailable")?;
    let ready = root.join(format!("{ticket}{extension}.ready"));
    let meta = ready.symlink_metadata().map_err(|_| "ticket unavailable")?;
    if !meta.is_file() || meta.modified().ok().and_then(|at| at.elapsed().ok()).map_or(true, |age| age.as_secs() > 60) {
        return Err("ticket expired".into());
    }
    let copy = root.join(format!("{ticket}{extension}"));
    std::fs::rename(ready, &copy).map_err(|_| "ticket already used")?;
    #[cfg(windows)]
    {
        // ShellExecute receives a document path, with no command string or parameters.
        use std::{os::windows::ffi::OsStrExt, ptr};
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let file: Vec<u16> = copy.as_os_str().encode_wide().chain(Some(0)).collect();
        let open: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        let result = unsafe { ShellExecuteW(ptr::null_mut(), open.as_ptr(), file.as_ptr(), ptr::null(), ptr::null(), 1) };
        if result as isize <= 32 { return Err("viewer unavailable".into()); }
        Ok(())
    }
    #[cfg(not(windows))]
    Err("viewer unavailable".into())
}

/// An external web page the service UI links to (a cloud crystal's server): only http or https with a host and no
/// user info, so nothing but a browser page can be opened.
fn web_link(url: &str) -> Option<tauri::Url> {
    let parsed = tauri::Url::parse(url).ok()?;
    let ok = matches!(parsed.scheme(), "http" | "https")
        && parsed.host_str().is_some_and(|h| !h.is_empty())
        && parsed.username().is_empty()
        && parsed.password().is_none();
    ok.then_some(parsed)
}

/// Open an external web page in the person's browser: links with target=_blank do not leave the app's webview.
#[tauri::command]
fn open_link(window: tauri::WebviewWindow, word: Option<String>, url: String) -> Result<(), String> {
    from_page(&window, word)?;
    browse(&web_link(&url).ok_or("not a web page")?)
}

/// A checked http(s) page in the person's default browser.
fn browse(link: &tauri::Url) -> Result<(), String> {
    #[cfg(windows)]
    {
        // ShellExecute receives a checked http(s) URL, with no command string or parameters.
        use std::ptr;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        let target: Vec<u16> = link.as_str().encode_utf16().chain(Some(0)).collect();
        let open: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        let result = unsafe { ShellExecuteW(ptr::null_mut(), open.as_ptr(), target.as_ptr(), ptr::null(), ptr::null(), 1) };
        if result as isize <= 32 { return Err("browser unavailable".into()); }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = link;
        Err("browser unavailable".into())
    }
}

/// Every new window the page asks for (a link with target=_blank, window.open): a web page goes to the person's
/// browser, anything else is refused. The app never opens a second webview.
fn new_window(url: tauri::Url) -> tauri::webview::NewWindowResponse<tauri::Wry> {
    match web_link(url.as_str()) {
        Some(link) => {
            log!("ссылка в браузер: {}", link.host_str().unwrap_or(""));
            if let Err(e) = browse(&link) {
                log!("браузер не открылся: {e}");
            }
        }
        None => log!("новое окно отклонено: {}", url.scheme()),
    }
    tauri::webview::NewWindowResponse::Deny
}

/// The service page's settings (the folder of a migration, a project to bind): the native folder dialog. The page
/// gets only the path the person chose, None when they cancelled; nothing is read or written here.
#[tauri::command]
async fn pick_folder(
    window: tauri::WebviewWindow,
    word: Option<String>,
    initial: Option<String>,
) -> Result<Option<String>, String> {
    from_page(&window, word)?;
    let app = window.app_handle().clone();
    Ok(setup::pick_folder_over(app, Some(window), initial).await)
}

/// A fresh UUIDv7 in its text form (the service's tickets are UUIDv7): 48 bits of milliseconds, then random bits from
/// the standard library's per-process random hasher keys; no crate for one id.
fn ticket_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis()) as u64;
    let mut random = [0u64; 2];
    for (i, slot) in random.iter_mut().enumerate() {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(ms ^ i as u64);
        h.write_u128(std::time::Instant::now().elapsed().as_nanos());
        *slot = h.finish();
    }
    let a = (random[0] >> 52) & 0x0fff;
    let b = (random[1] & 0x3fff_ffff_ffff_ffff) | 0x8000_0000_0000_0000;
    format!("{:08x}-{:04x}-7{:03x}-{:04x}-{:012x}", ms >> 16, ms & 0xffff, a, b >> 48, b & 0xffff_ffff_ffff)
}

/// Write the chosen paths of «Добавить» under a single-use ticket: `document-add/<ticket>.ready`, JSON
/// `{"kind": …, "paths": […]}`. The service takes it within a minute and deletes it (amemo/service/tickets.py).
fn write_add_ticket(root: &std::path::Path, kind: &str, paths: &[String]) -> Result<String, String> {
    std::fs::create_dir_all(root).map_err(|_| "ticket unavailable")?;
    let ticket = ticket_id();
    let body = serde_json::json!({ "kind": kind, "paths": paths }).to_string();
    let part = root.join(format!("{ticket}.part"));
    std::fs::write(&part, body).map_err(|_| "ticket unavailable")?;
    std::fs::rename(&part, root.join(format!("{ticket}.ready"))).map_err(|_| "ticket unavailable")?;
    Ok(ticket)
}

/// «Добавить», «Папка», «Указать»: the native dialog of files (kind "files"), of one folder ("folder") or of one file
/// ("file"). The page gets only the id of a single-use ticket that holds the chosen paths, None when the person
/// cancelled; it never sees a path.
#[tauri::command]
async fn pick_documents(
    window: tauri::WebviewWindow,
    word: Option<String>,
    kind: String,
) -> Result<Option<String>, String> {
    from_page(&window, word)?;
    if !matches!(kind.as_str(), "files" | "folder" | "file") {
        return Err("unavailable".into());
    }
    let app = window.app_handle().clone();
    let paths = setup::pick_documents_over(app, Some(window), &kind).await;
    if paths.is_empty() {
        return Ok(None);
    }
    write_add_ticket(&state_dir().join("document-add"), &kind, &paths).map(Some)
}

/// Start screen while the service is stopped: the drafts written on this device, newest first.
#[tauri::command]
fn drafts_list() -> Vec<drafts::Entry> {
    drafts::list(&state_dir())
}

/// Start screen: write a draft durably; "Saved on device" is shown only after this returns.
#[tauri::command]
fn drafts_save(draft: drafts::DraftIn) -> Result<drafts::Draft, String> {
    let saved = drafts::save(&state_dir(), &draft);
    if let Err(e) = &saved {
        log!("draft: {e}");
    }
    saved
}

/// A ticket the service issued: a UUIDv7 in its text form.
fn service_ticket(ticket: &str) -> bool {
    let bytes = ticket.as_bytes();
    bytes.len() == 36
        && bytes[14] == b'7'
        && bytes.iter().enumerate().all(|(i, b)| if matches!(i, 8 | 13 | 18 | 23) { *b == b'-' } else { b.is_ascii_hexdigit() })
}

/// The file behind a «Show in folder» ticket: the service wrote its path to `<ticket>.ready` at most a minute ago; the
/// ticket is spent on first use. The page supplies only the ticket, never a path.
fn reveal_target(root: &std::path::Path, ticket: &str) -> Result<std::path::PathBuf, String> {
    if !service_ticket(ticket) {
        return Err("invalid ticket".into());
    }
    let ready = root.join(format!("{ticket}.ready"));
    let meta = ready.symlink_metadata().map_err(|_| "ticket unavailable")?;
    if !meta.is_file() || meta.modified().ok().and_then(|at| at.elapsed().ok()).map_or(true, |age| age.as_secs() > 60) {
        return Err("ticket expired".into());
    }
    let taken = root.join(format!("{ticket}.taken"));
    std::fs::rename(&ready, &taken).map_err(|_| "ticket already used")?;
    let text = std::fs::read_to_string(&taken).map_err(|_| "ticket unavailable");
    let _ = std::fs::remove_file(&taken);
    let file = std::path::PathBuf::from(text?.trim());
    if !file.is_absolute() {
        return Err("ticket unavailable".into());
    }
    Ok(file)
}

/// «Показать в папке»: Explorer with the file the local service resolved for this ticket selected.
#[tauri::command]
fn show_document(window: tauri::WebviewWindow, word: Option<String>, ticket: String) -> Result<(), String> {
    from_page(&window, word)?;
    let root = state_dir().join("document-reveal").canonicalize().map_err(|_| "ticket unavailable")?;
    setup::show_in_folder(&reveal_target(&root, &ticket)?)
}

#[derive(serde::Serialize)]
struct AppStatus {
    state: &'static str,
    /// шаг перехода на новый комплект (updating): backup, download, migrate
    step: Option<String>,
    version: String,
}

/// «Обновить» в настройках страницы службы: проверить и поставить новую версию сейчас (приложение перезапустится
/// новой). Ответ — найденная версия или None, если новой нет.
#[tauri::command]
async fn update_now(window: tauri::WebviewWindow, word: Option<String>) -> Result<Option<String>, String> {
    from_page(&window, word)?;
    let app = window.app_handle().clone();
    update::check_now(&app).await
}

/// «Выйти из amemo» в меню страницы службы — то же, что «Выход» значка. Окно прячется сразу: служба и база
/// останавливаются несколько секунд. Слова команда не ждёт: выйти надо и тогда, когда служба молчит и дать его не
/// может, а рамка без первого замка смогла бы этим только закрыть amemo.
#[tauri::command]
fn quit_app(window: tauri::WebviewWindow) -> Result<(), String> {
    if !service_page(&window) {
        return Err("unavailable".into());
    }
    let _ = window.hide();
    let app = window.app_handle().clone();
    std::thread::spawn(move || quit(&app));
    Ok(())
}

/// Обновление до мастера (первый запуск): окно показывает его, пока ответ не None, и потом мастер.
#[tauri::command]
fn app_update() -> Option<update::Progress> {
    update::progress()
}

/// Состояние фона для экрана запуска: он показывает шаги обновления комплекта.
#[tauri::command]
fn app_status(app: AppHandle) -> AppStatus {
    let state = app.state::<App>();
    let (name, step) = match state.service.status() {
        Status::Stopped => ("stopped", None),
        Status::Starting => ("starting", None),
        Status::Updating(step) => ("updating", Some(step)),
        Status::Ready => ("ready", None),
        Status::Failed(_) => ("failed", None),
        Status::Paused => ("paused", None),
    };
    AppStatus { state: name, step, version: setup::version(&app) }
}

struct Labels {
    open: &'static str,
    pause: &'static str,
    resume: &'static str,
    updates: &'static str,
    quit: &'static str,
}

fn labels() -> Labels {
    if setup::ui_lang() == "en" {
        Labels { open: "Open amemo", pause: "Pause", resume: "Resume", updates: "Update automatically", quit: "Quit" }
    } else {
        Labels {
            open: "Открыть amemo",
            pause: "Пауза",
            resume: "Продолжить",
            updates: "Обновлять автоматически",
            quit: "Выход",
        }
    }
}

/// Пункт «Пауза» / «Продолжить» — по состоянию фона; до конца мастера его нет смысла нажимать.
pub fn tray_refresh(app: &AppHandle) {
    let state = app.state::<App>();
    let Ok(pause) = state.pause.lock() else { return };
    let Some(item) = pause.as_ref() else { return };
    let status = state.service.status();
    let text = labels();
    let _ = item.set_text(if status == Status::Paused { text.resume } else { text.pause });
    let _ = item.set_enabled(configured(app) && !matches!(status, Status::Starting | Status::Updating(_)));
}

fn toggle_pause(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let service = app.state::<App>().service.clone();
        if service.status() == Status::Paused {
            service.start();
        } else {
            service.stop(true);
        }
        start_page(&app);
    });
}

/// «Обновлять автоматически»: флажок пункта уже переключён — сохранить его.
fn toggle_updates(app: &AppHandle) {
    let state = app.state::<App>();
    let checked = state.auto_update.lock().ok().and_then(|i| i.as_ref().and_then(|i| i.is_checked().ok()));
    let mut saved = state.paths.state();
    saved.no_auto_update = !checked.unwrap_or(true);
    log!("обновления {}", if saved.no_auto_update { "выключены" } else { "включены" });
    if let Err(e) = state.paths.save_state(&saved) {
        log!("state.json: {e}");
    }
}

/// Остановить фон и завершиться; ждёт остановки (второй экземпляр с `--quit` ждёт вместе с ним).
fn quit(app: &AppHandle) {
    log!("выход");
    app.state::<App>().service.stop(false);
    app.exit(0);
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let text = labels();
    let open = MenuItemBuilder::with_id("open", text.open).build(app)?;
    let pause = MenuItemBuilder::with_id("pause", text.pause).enabled(false).build(app)?;
    let auto = !app.state::<App>().paths.state().no_auto_update;
    let updates = CheckMenuItemBuilder::with_id("updates", text.updates).checked(auto).build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", text.quit).build(app)?;
    let menu = MenuBuilder::new(app)
        .items(&[&open, &pause])
        .separator()
        .items(&[&updates])
        .separator()
        .items(&[&quit_item])
        .build()?;
    if let Ok(mut slot) = app.state::<App>().pause.lock() {
        *slot = Some(pause);
    }
    if let Ok(mut slot) = app.state::<App>().auto_update.lock() {
        *slot = Some(updates);
    }
    let mut builder = TrayIconBuilder::with_id("amemo")
        .tooltip("amemo")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => open_window(app),
            "pause" => toggle_pause(app),
            "updates" => toggle_updates(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                open_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Открыть окно; фон не готов — сначала экран запуска (он дождётся фона или покажет ошибку и паузу).
fn open_window(app: &AppHandle) {
    if configured(app) && app.state::<App>().service.status() != Status::Ready {
        start_page(app);
    }
    show_main(app);
}

/// Пауза, ошибка и восстановление фона видны в значке; упавший фон уводит окно на экран запуска с ошибкой.
fn follow_status(app: AppHandle) {
    let mut changes = app.state::<App>().service.subscribe();
    tauri::async_runtime::spawn(async move {
        while changes.changed().await.is_ok() {
            let status = changes.borrow_and_update().clone();
            tray_refresh(&app);
            if matches!(status, Status::Failed(_)) {
                start_page(&app);
            }
        }
    });
}

/// Claude Code выбран в мастере — раз в час и при запуске (`amemo install claude-code --unless-synced`): прямая
/// установка снимается, когда плагин доступен и вне приложения Claude, и возвращается, когда его убрали.
/// Отключённый в настройках Claude Code не трогается.
fn watch_claude(app: AppHandle) {
    std::thread::spawn(move || loop {
        let state = app.state::<App>();
        if configured(&app) && state.paths.state().keeps_claude_code() && state.service.status() == Status::Ready {
            if let Err(e) = setup::reconcile_claude(&state.paths) {
                log!("{e}");
            }
            std::thread::sleep(std::time::Duration::from_secs(3600));
        } else {
            std::thread::sleep(std::time::Duration::from_secs(30));
        }
    });
}

fn unattended(paths: &Paths, version: &str, file: Option<&str>) -> i32 {
    let Some(file) = file else {
        log!("{UNATTENDED}: нужен файл с выбором мастера (JSON)");
        return 2;
    };
    let choices: setup::Choices = match std::fs::read_to_string(file).map_err(|e| e.to_string()).and_then(|text| {
        serde_json::from_str(&text).map_err(|e| e.to_string())
    }) {
        Ok(choices) => choices,
        Err(e) => {
            log!("{file}: {e}");
            return 2;
        }
    };
    println!("{}", serde_json::json!({ "check": setup::check_folder(&choices.data_dir) }));
    let emit: setup::Emit = Arc::new(|p| println!("{}", serde_json::to_string(&p).unwrap_or_default()));
    match tauri::async_runtime::block_on(setup::install(paths, version, &choices, &emit)) {
        Ok(()) => {
            let mut state = paths.state();
            state.setup_done = true;
            if let Err(e) = paths.save_state(&state) {
                log!("state.json: {e}");
                return 1;
            }
            println!("{}", serde_json::json!({ "done": true }));
            0
        }
        Err(e) => {
            log!("установка: {e}");
            1
        }
    }
}

fn main() {
    // TLS загрузок и обновлений — rustls с ring (как у tauri-plugin-updater)
    let _ = rustls::crypto::ring::default_provider().install_default();
    let args: Vec<String> = std::env::args().collect();
    let paths = Paths::new();
    log::init(paths.logs().join("app.log"));
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    // Tauri always passes its own WebView2 browser arguments, and those replace
    // WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS. Carry the variable into the window so a debugger or the
    // installed acceptance run can still attach; wry's default switches stay in front.
    #[cfg(windows)]
    if let Some(extra) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok().filter(|v| !v.trim().is_empty()) {
        for window in context.config_mut().app.windows.iter_mut() {
            window.additional_browser_args =
                Some(format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection {extra}"));
        }
    }
    let version = paths::amemo_version(&context.package_info().version.to_string());
    if let Some(i) = args.iter().position(|a| a == UNATTENDED) {
        std::process::exit(unattended(&paths, &version, args.get(i + 1).map(String::as_str)));
    }
    let background = args.iter().any(|a| a == BACKGROUND);
    let quit_only = args.iter().any(|a| a == QUIT);
    let service = Service::new(paths.clone(), version.clone());
    let app = tauri::Builder::default()
        // первым: второй экземпляр завершается до того, как что-то создаст
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|a| a == QUIT) {
                quit(app);
            } else if !argv.iter().any(|a| a == BACKGROUND) {
                open_window(app);
            }
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec![BACKGROUND])))
        .manage(App {
            paths,
            service,
            pause: Mutex::new(None),
            auto_update: Mutex::new(None),
            installing: AtomicBool::new(false),
        })
        .invoke_handler(tauri::generate_handler![
            setup::setup_defaults,
            setup::setup_check_folder,
            backup::setup_check_backup,
            setup::setup_pick_folder,
            setup::setup_install,
            setup::setup_finish,
            orca::setup_orca,
            app_start,
            app_resume,
            app_status,
            app_update,
            drafts_list,
            drafts_save,
            open_document,
            key_door,
            show_document,
            open_link,
            pick_folder,
            pick_documents,
            update_now,
            quit_app,
        ])
        .setup(move |app| {
            if quit_only {
                std::process::exit(0); // другого экземпляра нет — останавливать нечего
            }
            log!("запуск {version}{}", if background { " в фоне" } else { "" });
            // the main window is made here, not from the config alone: its new windows go through new_window
            let config = app.config().app.windows.iter().find(|w| w.label == MAIN).ok_or("нет окна main")?.clone();
            tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
                .on_new_window(|url, _features| new_window(url))
                .build()?;
            let handle = app.handle().clone();
            #[cfg(all(windows, feature = "probe"))]
            probe::start(&handle);
            tray(&handle)?;
            follow_status(handle.clone());
            if configured(&handle) {
                handle.state::<App>().service.start();
            }
            watch_claude(handle.clone());
            if !background && !configured(&handle) {
                // первый запуск: окно сразу — оно говорит, что проверяется и ставится обновление (нашлось — ставится,
                // мастер покажет новая версия), затем открывает мастер
                update::checking();
                show_main(&handle);
                tauri::async_runtime::spawn(async move {
                    update::before_wizard(&handle).await;
                    update::schedule(handle, true);
                });
                return Ok(());
            }
            if !background {
                show_main(&handle);
            }
            update::schedule(handle, false);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // мастер не пройден — закрытие завершает приложение; дальше окно только прячется
                if window.label() == MAIN && configured(window.app_handle()) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(context)
        .expect("amemo: приложение не запустилось");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<App>().service.stop(false);
        }
    });
}

#[cfg(test)]
mod reveal_tests {
    use super::reveal_target;

    #[test]
    fn a_reveal_ticket_names_one_service_file_once() {
        let root = std::env::temp_dir().join(format!("amemo-reveal-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let ticket = "0193b7c2-5e1a-7d40-9f2e-0000000000ff";
        let file = std::env::temp_dir().join("report.pdf");
        std::fs::write(root.join(format!("{ticket}.ready")), file.to_string_lossy().as_bytes()).unwrap();
        assert_eq!(reveal_target(&root, ticket), Ok(file));
        assert_eq!(reveal_target(&root, ticket), Err("ticket unavailable".into()));
        for bad in ["../../etc/passwd", "0193b7c2-5e1a-6d40-9f2e-0000000000ff", ""] {
            assert_eq!(reveal_target(&root, bad), Err("invalid ticket".into()), "{bad}");
        }
        std::fs::write(root.join(format!("{ticket}.ready")), b"relative\\path.pdf").unwrap();
        assert_eq!(reveal_target(&root, ticket), Err("ticket unavailable".into()));
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod tests {
    use super::web_link;

    #[test]
    fn only_a_web_page_is_opened_in_the_browser() {
        assert!(web_link("https://team.example.org/ui/").is_some());
        assert!(web_link("http://127.0.0.1:8767/ui/").is_some());
        // WHATWG URL parsing skips extra slashes after a special scheme: this is the page https://ui/
        assert_eq!(web_link("https:///ui/").map(|u| u.to_string()), Some("https://ui/".to_string()));
        for bad in ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ms-settings:", "https://a:b@team.example.org/",
                    "http://", "not a url"] {
            assert!(web_link(bad).is_none(), "{bad}");
        }
    }
}

#[cfg(test)]
mod word_tests {
    use super::word_fits;

    #[test]
    fn a_command_wants_the_word_the_service_keeps() {
        let file = std::env::temp_dir().join(format!("amemo-word-{}", std::process::id()));
        let word = "w".repeat(43);
        let _ = std::fs::remove_file(&file);
        assert!(word_fits(&file, None)); // a service from before the word
        assert!(word_fits(&file, Some(&word)));
        std::fs::write(&file, format!("{word}\n")).unwrap();
        assert!(word_fits(&file, Some(&word)));
        for wrong in [None, Some(""), Some("w"), Some(&word[1..])] {
            assert!(!word_fits(&file, wrong), "{wrong:?}");
        }
        std::fs::write(&file, "").unwrap();
        assert!(!word_fits(&file, Some("")));
        let _ = std::fs::remove_file(&file);
    }
}

#[cfg(test)]
mod add_ticket_tests {
    use super::{service_ticket, write_add_ticket};

    #[test]
    fn the_add_ticket_holds_the_paths_and_the_page_gets_only_its_id() {
        let root = std::env::temp_dir().join(format!("amemo-add-{}", std::process::id()));
        let paths = vec!["C:\\Docs\\A.pdf".to_string(), "C:\\Docs\\B.pdf".to_string()];
        let ticket = write_add_ticket(&root, "files", &paths).unwrap();
        assert!(service_ticket(&ticket), "{ticket}");
        assert!(!ticket.contains("Docs"));
        let text = std::fs::read_to_string(root.join(format!("{ticket}.ready"))).unwrap();
        let body: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(body["kind"], "files");
        assert_eq!(body["paths"][1], "C:\\Docs\\B.pdf");
        assert!(!root.join(format!("{ticket}.part")).exists());
        assert_ne!(write_add_ticket(&root, "file", &paths[..1]).unwrap(), ticket);
        let _ = std::fs::remove_dir_all(&root);
    }
}
