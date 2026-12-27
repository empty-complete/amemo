//! The helper of the look into WebView2 (web/tools/webview-probe.mjs, job `probe` of .github/workflows/desktop.yml):
//! a second transparent window and global shortcuts, on request of that script. It exists only in a build with the
//! cargo feature `probe`, which no shipped build has, and stays silent without AMEMO_PROBE_PORT.
//!
//! One line in, one line of JSON back, over 127.0.0.1: `{"ok": …}` or `{"error": "…"}`.
//! - `make` — the window, hidden: `{"hwnd"}`; `make twin` — the same one again, but with the keys of the browser on;
//! - `show`, `hide` — the keyboard goes to it and back to the window that had it (SetForegroundWindow); `show twin`;
//! - `region L T R B` — only this rectangle stays of the window (physical pixels), `region` alone — all of it again;
//! - `through on|off` — set_ignore_cursor_events;
//! - `keys ctrl+shift+w …` — register each on its own; `opens on|off` — a press also shows the window;
//! - `pressed` — the presses since the last question; `drop` — give all keys back.

use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    ptr,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
        mpsc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcut, ShortcutState};
use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Gdi::{CreateRectRgn, SetWindowRgn},
    UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow},
};

const LABEL: &str = "probe";
/// differs from the first one in browser_accelerator_keys alone, so a difference in the answers is of that setting
const TWIN: &str = "probe-twin";

/// the window that had the keyboard before ours
static FORMER: AtomicUsize = AtomicUsize::new(0);
static OPENS: AtomicBool = AtomicBool::new(false);
static PRESSED: Mutex<Vec<Value>> = Mutex::new(Vec::new());

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Milliseconds since 1970, the clock the script compares with (webview-hands.cs reads the same one).
fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

fn window(app: &AppHandle, label: &str) -> Result<WebviewWindow, String> {
    app.get_webview_window(label).ok_or_else(|| "there is no second window".into())
}

fn hwnd(window: &WebviewWindow) -> Result<HWND, String> {
    window.hwnd().map(|h| h.0).map_err(text)
}

/// As the design has it (a20 «quick»): no frame, no shadow, over everything, no keys of the browser.
fn make(app: &AppHandle, label: &str) -> Result<Value, String> {
    // windows of one profile must have the same browser arguments; main.rs put them into the config
    let args = app.config().app.windows.first().and_then(|w| w.additional_browser_args.clone());
    let blank: tauri::Url = "about:blank".parse().map_err(text)?;
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(blank))
        .title("amemo probe")
        .inner_size(480.0, 360.0)
        .position(200.0, 200.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .no_redirection_bitmap(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        .browser_accelerator_keys(label == TWIN);
    if let Some(args) = &args {
        builder = builder.additional_browser_args(args);
    }
    let window = builder.build().map_err(text)?;
    Ok(json!({ "hwnd": hwnd(&window)? as usize }))
}

fn show(app: &AppHandle, label: &str) -> Result<Value, String> {
    let window = window(app, label)?;
    let front = unsafe { GetForegroundWindow() };
    if front != hwnd(&window)? {
        FORMER.store(front as usize, SeqCst);
    }
    let at = now();
    window.show().map_err(text)?;
    window.set_focus().map_err(text)?;
    Ok(json!({ "at": at, "former": front as usize }))
}

fn hide(app: &AppHandle) -> Result<Value, String> {
    window(app, LABEL)?.hide().map_err(text)?;
    // whom Windows itself put in front, before we ask for the former window
    let left = unsafe { GetForegroundWindow() } as usize;
    let former = FORMER.swap(0, SeqCst) as HWND;
    let returned = !former.is_null() && unsafe { SetForegroundWindow(former) } != 0;
    Ok(json!({ "left": left, "former": former as usize, "returned": returned }))
}

fn region(app: &AppHandle, sides: &[i32]) -> Result<Value, String> {
    let shape = match sides {
        [left, top, right, bottom] => unsafe { CreateRectRgn(*left, *top, *right, *bottom) },
        _ => ptr::null_mut(),
    };
    // Windows owns the shape from here on
    if unsafe { SetWindowRgn(hwnd(&window(app, LABEL)?)?, shape, 1) } == 0 {
        return Err("SetWindowRgn refused".into());
    }
    Ok(json!(true))
}

fn through(app: &AppHandle, on: bool) -> Result<Value, String> {
    window(app, LABEL)?.set_ignore_cursor_events(on).map_err(text)?;
    Ok(json!(true))
}

fn register(app: &AppHandle, keys: &str) -> Result<(), String> {
    let name = keys.to_owned();
    let shortcuts = app.try_state::<GlobalShortcut<Wry>>().ok_or("the plugin of shortcuts did not start")?;
    shortcuts
        .on_shortcut(keys, move |app, _, event| {
            if !matches!(event.state(), ShortcutState::Pressed) {
                return;
            }
            let front = unsafe { GetForegroundWindow() } as usize;
            if let Ok(mut pressed) = PRESSED.lock() {
                pressed.push(json!({ "keys": name, "at": now(), "front": front }));
            }
            if OPENS.load(SeqCst) {
                let _ = show(app, LABEL);
            }
        })
        .map_err(text)
}

fn unregister(app: &AppHandle) -> Result<Value, String> {
    let shortcuts = app.try_state::<GlobalShortcut<Wry>>().ok_or("the plugin of shortcuts did not start")?;
    shortcuts.unregister_all().map_err(text)?;
    OPENS.store(false, SeqCst);
    Ok(json!(true))
}

/// On the main thread, where the handler of a shortcut runs; the answer comes back here.
fn on_main(
    app: &AppHandle,
    work: impl FnOnce(&AppHandle) -> Result<Value, String> + Send + 'static,
) -> Result<Value, String> {
    let (done, answer) = mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = done.send(work(&handle));
    })
    .map_err(text)?;
    answer.recv_timeout(Duration::from_secs(10)).map_err(text)?
}

fn run(app: &AppHandle, line: &str) -> Result<Value, String> {
    let mut words = line.split_whitespace();
    let command = words.next().unwrap_or_default();
    let rest: Vec<String> = words.map(str::to_owned).collect();
    let on = rest.first().is_some_and(|word| word == "on");
    let label = if rest.first().is_some_and(|word| word == "twin") { TWIN } else { LABEL };
    match command {
        // from this thread: a WebView2 asked for inside a handler of the main thread waits for itself
        "make" => make(app, label),
        "show" => on_main(app, move |app| show(app, label)),
        "hide" => on_main(app, hide),
        "region" => {
            let sides: Vec<i32> = rest.iter().filter_map(|word| word.parse().ok()).collect();
            on_main(app, move |app| region(app, &sides))
        }
        "through" => on_main(app, move |app| through(app, on)),
        "keys" => Ok(rest.iter().map(|keys| json!({ "keys": keys, "error": register(app, keys).err() })).collect()),
        "opens" => {
            OPENS.store(on, SeqCst);
            Ok(json!(true))
        }
        "pressed" => Ok(Value::Array(PRESSED.lock().map_err(text)?.drain(..).collect())),
        "drop" => unregister(app),
        _ => Err(format!("unknown command {command}")),
    }
}

/// From main.rs, on the main thread: the plugin wants it (its hidden window gets the presses there).
pub fn start(app: &AppHandle) {
    let Some(port) = std::env::var("AMEMO_PROBE_PORT").ok().and_then(|p| p.parse::<u16>().ok()) else { return };
    if let Err(e) = app.plugin(tauri_plugin_global_shortcut::Builder::new().build()) {
        crate::log!("probe: shortcuts: {e}");
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let listener = match TcpListener::bind(("127.0.0.1", port)) {
            Ok(listener) => listener,
            Err(e) => return crate::log!("probe: port {port}: {e}"),
        };
        for stream in listener.incoming().flatten() {
            let Ok(mut out) = stream.try_clone() else { continue };
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                let answer = match run(&app, &line) {
                    Ok(value) => json!({ "ok": value }),
                    Err(e) => json!({ "error": e }),
                };
                if writeln!(out, "{answer}").is_err() {
                    break;
                }
            }
        }
    });
}
