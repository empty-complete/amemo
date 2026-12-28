/// Команды приложения — только по разрешениям: мастеру и экрану запуска (capabilities/main.json, свои страницы
/// приложения) — да, странице службы на 127.0.0.1 (capabilities/service.json) — нет, кроме open_document,
/// key_door, show_document, open_link, pick_folder, pick_documents, update_now и quit_app (они сами проверяют, что их
/// зовёт страница службы в главном окне, и все, кроме quit_app, ждут от неё слово: main.rs, from_page).
const COMMANDS: &[&str] = &[
    "setup_defaults",
    "setup_check_folder",
    "setup_check_backup",
    "setup_pick_folder",
    "setup_install",
    "setup_finish",
    "setup_orca",
    "app_start",
    "app_resume",
    "app_status",
    "app_update",
    "drafts_list",
    "drafts_save",
    "open_document",
    "key_door",
    "show_document",
    "open_link",
    "pick_folder",
    "pick_documents",
    "update_now",
    "quit_app",
];

fn main() {
    // версия amemo (PEP 440) для имён файлов релиза — paths::amemo_version
    println!("cargo:rerun-if-env-changed=AMEMO_VERSION");
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri-build");
}
