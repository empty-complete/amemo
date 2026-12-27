//! Новый комплект после обновления приложения (спецификация приложения для Windows, п. 6 и 11). Приложение версии N+1
//! запускается с комплектом N (`runtime\current`): прежде чем поднять фон, оно переводит amemo на свой комплект.
//!
//! 1. backup — `amemo backup create` прежним комплектом (база запущена на время дампа);
//! 2. download — комплект этой версии из релиза (продолжение с места, SHA-256), распаковка в `runtime\<версия>`;
//! 3. migrate — снимок кластера (`<данные>\pg` → `pg.before-update`, база остановлена) и amemo.toml, затем `amemo
//!    setup` новым комплектом: программы PostgreSQL из него, миграции; `runtime\current` — новая версия.
//!
//! Дальше фон поднимается как обычно. Служба ответила — `commit`: снимки и прежний комплект удаляются. Ошибка:
//! - на шаге 1 или 2 кластер ещё не тронут — `postpone`: работает прежний комплект, а переход пробуется снова при
//!   следующем запуске приложения (`State::skipped_retry`);
//! - на шаге 3 или при запуске службы — `rollback`: кластер и amemo.toml из снимков, `runtime\current` — прежний, и
//!   эта версия комплекта сама больше не пробуется (`State::skipped_runtime`), пока не выйдет следующая.
//!
//! Причина в обоих случаях — в `State::skipped_reason`: её показывает служба в настройках, и там же версию можно
//! попробовать снова (метки снимает служба, amemo/updates.py). Логический дамп из шага 1 остаётся в папке бэкапов при
//! любом исходе.

use crate::{download, paths, paths::Paths, setup};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Начатый переход на новый комплект: чем закончить или как откатить.
pub struct Pending {
    pub version: String,
    old: PathBuf,
    cluster: PathBuf,
    snapshot: PathBuf,
    config: PathBuf,
    config_copy: PathBuf,
}

fn suffixed(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn backup_path(stdout: &[u8]) -> Result<String, String> {
    let reply: serde_json::Value = serde_json::from_slice(stdout)
        .map_err(|e| format!("amemo backup create: invalid JSON: {e}"))?;
    ["manifest", "path"]
        .iter()
        .filter_map(|field| reply.get(*field)?.as_str())
        .find(|path| !path.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "amemo backup create: expected a nonempty manifest or path string".into())
}

/// Нужен ли переход: текущий комплект не этой версии и эту версию ещё не откатывали. Отложенный переход (`postpone`)
/// пробуется снова только при первом подъёме фона (`first`): иначе каждый перезапуск упавшей службы начинался бы с
/// нового бэкапа.
pub fn needed(paths: &Paths, version: &str, first: bool) -> Option<PathBuf> {
    let old = paths.current()?;
    let name = old.file_name()?.to_string_lossy().into_owned();
    let state = paths.state();
    let skipped = state.skipped_runtime.as_deref() == Some(version) && !(state.skipped_retry && first);
    (name != version && !skipped).then_some(old)
}

/// Шаги 1–3. `step` — для экрана запуска: backup, download, migrate. Ошибка уже записана в state.json с причиной.
pub fn prepare(paths: &Paths, version: &str, old: PathBuf, step: &dyn Fn(&str)) -> Result<Pending, String> {
    let (pending, data) = made_ready(paths, version, old, step).inspect_err(|e| postpone(paths, version, e))?;

    step("migrate");
    let migrated = (|| {
        let _ = fs::remove_dir_all(&pending.snapshot);
        copy_dir(&pending.cluster, &pending.snapshot)
            .map_err(|e| format!("снимок {}: {e}", pending.snapshot.display()))?;
        fs::write(pending.snapshot.join(SNAPSHOT_DONE), b"")
            .map_err(|e| format!("снимок {}: {e}", pending.snapshot.display()))?;
        fs::copy(&pending.config, &pending.config_copy)
            .map_err(|e| format!("{}: {e}", pending.config_copy.display()))?;
        let runtime = paths.runtime(version);
        let pg_bin = paths::pg_bin(&runtime).to_string_lossy().into_owned();
        let data = data.to_string_lossy().into_owned();
        setup::amemo_stdout(
            &runtime, &["setup", "--pg-bin", &pg_bin, "--data", &data, "--no-auto-update", "--json"], 3,
        )?;
        paths.set_current(version).map_err(|e| format!("runtime\\current: {e}"))
    })();
    if let Err(e) = migrated {
        pending.rollback(paths, &e);
        return Err(e);
    }
    Ok(pending)
}

/// Шаги 1 и 2: бэкап и комплект новой версии; кластер и настройки не меняются. Вместе с переходом — папка данных.
fn made_ready(paths: &Paths, version: &str, old: PathBuf, step: &dyn Fn(&str)) -> Result<(Pending, PathBuf), String> {
    let cluster = PathBuf::from(paths::config_value("pg_data").ok_or("в amemo.toml нет pg_data")?);
    let data = cluster.parent().ok_or("pg_data без родительской папки")?.to_path_buf();
    let config = paths::config_file();
    let pending = Pending {
        version: version.to_string(),
        snapshot: suffixed(&cluster, ".before-update"),
        config_copy: suffixed(&config, ".before-update"),
        old,
        cluster,
        config,
    };
    crate::log!("переход на комплект {version} с {}", pending.old.display());

    step("backup");
    setup::amemo_stdout(&pending.old, &["pg", "start", "--json"], 3)?;
    let backup = setup::amemo_stdout(&pending.old, &["backup", "create", "--json"], 3)
        .and_then(|stdout| backup_path(&stdout));
    let _ = setup::amemo_stdout(&pending.old, &["pg", "stop", "--json"], 3);
    let path = backup?;
    crate::log!("бэкап перед обновлением: {path}");

    step("download");
    let runtime = paths.runtime(version);
    if !paths::complete(&runtime) {
        let base = setup::release_base(version);
        let downloads = paths.downloads();
        tauri::async_runtime::block_on(async {
            let client = download::client(version)?;
            let item = download::describe(&client, &base, &format!("amemo-runtime-{version}-windows-x64.zip")).await?;
            let archive = download::fetch(&client, &item, &downloads, &mut |_| {}).await?;
            download::unzip(&archive, &runtime)
        })?;
        let _ = fs::remove_dir_all(paths.downloads());
    }
    Ok((pending, data))
}

/// Переход не дошёл до миграций: причина — в state.json, следующая попытка — при следующем запуске приложения.
fn postpone(paths: &Paths, version: &str, why: &str) {
    skip(paths, version, why, true);
}

/// Записать, что комплект `version` не встал и почему; `retry` — попробовать снова при следующем запуске приложения.
fn skip(paths: &Paths, version: &str, why: &str, retry: bool) {
    let mut state = paths.state();
    state.skipped_runtime = Some(version.to_string());
    state.skipped_reason = Some(reason(why));
    state.skipped_retry = retry;
    if let Err(e) = paths.save_state(&state) {
        crate::log!("state.json: {e}");
    }
}

/// Метка снимка, скопированного целиком: только такой снимок заменяет кластер при откате.
const SNAPSHOT_DONE: &str = ".amemo-snapshot-complete";

impl Pending {
    /// Служба новой версии ответила: снимки и прежний комплект больше не нужны.
    pub fn commit(self, paths: &Paths) {
        let _ = fs::remove_dir_all(&self.snapshot);
        let _ = fs::remove_file(&self.config_copy);
        let mut state = paths.state();
        state.runtime = Some(self.version.clone());
        state.skipped_runtime = None;
        state.skipped_reason = None;
        state.skipped_retry = false;
        if let Err(e) = paths.save_state(&state) {
            crate::log!("state.json: {e}");
        }
        cleanup(paths);
        crate::log!("комплект {}: готово", self.version);
    }

    /// Вернуть кластер, настройки и прежний комплект; эту версию самим больше не пробовать.
    pub fn rollback(&self, paths: &Paths, why: &str) {
        crate::log!("комплект {}: откат — {why}", self.version);
        let new = paths.runtime(&self.version);
        if paths::complete(&new) {
            let _ = setup::amemo_stdout(&new, &["pg", "stop", "--json"], 3);
        }
        if self.snapshot.join(SNAPSHOT_DONE).is_file() {
            let _ = fs::remove_dir_all(&self.cluster);
            match fs::rename(&self.snapshot, &self.cluster) {
                Ok(()) => {
                    let _ = fs::remove_file(self.cluster.join(SNAPSHOT_DONE));
                }
                Err(e) => crate::log!("откат кластера {}: {e}", self.cluster.display()),
            }
        } else {
            let _ = fs::remove_dir_all(&self.snapshot); // недокопированный снимок; кластер setup не трогал
        }
        if self.config_copy.is_file() {
            if let Err(e) = fs::rename(&self.config_copy, &self.config) {
                crate::log!("откат {}: {e}", self.config.display());
            }
        }
        if let Some(name) = self.old.file_name() {
            if let Err(e) = paths.set_current(&name.to_string_lossy()) {
                crate::log!("runtime\\current: {e}");
            }
        }
        skip(paths, &self.version, why, false);
    }
}

/// Причина для state.json: не длиннее REASON_KEPT знаков (хвост — в нём обычно сама ошибка).
const REASON_KEPT: usize = 1500;

fn reason(why: &str) -> String {
    let why = why.trim();
    let count = why.chars().count();
    if count <= REASON_KEPT {
        return why.to_string();
    }
    let tail: String = why.chars().skip(count - REASON_KEPT).collect();
    format!("…{tail}")
}

/// Прежние комплекты: всё в `runtime\`, кроме текущего. Файлы, которые ещё держит процесс (сервер MCP агента,
/// запущенный до обновления), не удаляются — попытка повторяется при следующем запуске.
pub fn cleanup(paths: &Paths) {
    let Some(current) = paths.current() else { return };
    let Ok(entries) = fs::read_dir(paths.runtimes()) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() && path != current {
            match fs::remove_dir_all(&path) {
                Ok(()) => crate::log!("удалён прежний комплект {}", path.display()),
                Err(e) => crate::log!("прежний комплект {} пока занят: {e}", path.display()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{backup_path, needed, postpone, prepare, reason, suffixed, Pending, REASON_KEPT};
    use crate::paths::{Paths, State};
    use std::fs;

    const OLD: &str = "0.1.0a19";
    const NEW: &str = "0.1.0a20";

    /// Папка приложения с прежним комплектом: те файлы, по которым `paths::complete` узнаёт его целым.
    fn app(name: &str) -> Paths {
        let root = std::env::temp_dir().join(format!("amemo-upgrade-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = Paths { root };
        for file in [vec!["runtime.json"], vec!["python", "python.exe"], vec!["pgsql", "bin", "pg_ctl.exe"]] {
            let file = file.iter().fold(paths.runtime(OLD), |path, part| path.join(part));
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, b"").unwrap();
        }
        paths.set_current(OLD).unwrap();
        paths
    }

    fn pending(paths: &Paths) -> Pending {
        let (cluster, config) = (paths.root.join("pg"), paths.root.join("amemo.toml"));
        Pending {
            version: NEW.to_string(),
            old: paths.runtime(OLD),
            snapshot: suffixed(&cluster, ".before-update"),
            config_copy: suffixed(&config, ".before-update"),
            cluster,
            config,
        }
    }

    /// Метки state.json: версия, причина, пробовать ли снова.
    fn marks(paths: &Paths) -> (Option<String>, Option<String>, bool) {
        let state = paths.state();
        (state.skipped_runtime, state.skipped_reason, state.skipped_retry)
    }

    #[test]
    fn a_step_before_the_migrations_leaves_its_reason_and_is_tried_at_the_next_start() {
        let paths = app("postponed");
        paths.save_state(&State { setup_done: true, ..State::default() }).unwrap();
        // нет amemo.toml или программы прежнего комплекта: база не запустилась, до миграций не дошло
        let Err(why) = prepare(&paths, NEW, paths.root.join("absent"), &|_| {}) else { panic!("переход прошёл") };
        assert_eq!(marks(&paths), (Some(NEW.to_string()), Some(why.trim().to_string()), true));
        assert!(paths.state().setup_done);
        // следующий запуск приложения — снова; перезапуск упавшей службы — нет
        assert_eq!(needed(&paths, NEW, true), Some(paths.runtime(OLD)));
        assert_eq!(needed(&paths, NEW, false), None);
        // выйдет следующая версия — отложенная ей не мешает
        assert_eq!(needed(&paths, "0.1.0a21", false), Some(paths.runtime(OLD)));
        let _ = fs::remove_dir_all(&paths.root);
    }

    #[test]
    fn a_rolled_back_version_is_not_tried_again_and_a_done_one_clears_the_marks() {
        let paths = app("rolled-back");
        postpone(&paths, NEW, "нет места на диске");
        pending(&paths).rollback(&paths, "pack core 2.0.0: already loaded");
        assert_eq!(marks(&paths), (Some(NEW.to_string()), Some("pack core 2.0.0: already loaded".to_string()), false));
        assert_eq!(needed(&paths, NEW, true), None);
        pending(&paths).commit(&paths);
        assert_eq!(marks(&paths), (None, None, false));
        assert_eq!(paths.state().runtime.as_deref(), Some(NEW));
        let _ = fs::remove_dir_all(&paths.root);
    }

    #[test]
    fn a_state_file_of_an_older_app_is_read() {
        let paths = app("older-state");
        fs::write(paths.root.join("state.json"), r#"{"setup_done": true, "skipped_runtime": "0.1.0a20"}"#).unwrap();
        assert!(paths.state().setup_done);
        assert_eq!(marks(&paths), (Some(NEW.to_string()), None, false));
        assert_eq!(needed(&paths, NEW, true), None);
        let _ = fs::remove_dir_all(&paths.root);
    }

    #[test]
    fn rollback_reason_keeps_the_tail() {
        assert_eq!(reason("  pack core 2.0.0: already loaded \n"), "pack core 2.0.0: already loaded");
        let long = format!("{}конец", "ш".repeat(2 * REASON_KEPT));
        let kept = reason(&long);
        assert!(kept.starts_with('…') && kept.ends_with("конец"));
        assert_eq!(kept.chars().count(), REASON_KEPT + 1);
    }

    #[test]
    fn backup_requires_a_current_or_legacy_location() {
        assert_eq!(backup_path(br#"{"dump":"a.dump","manifest":"a.json"}"#).as_deref(), Ok("a.json"));
        assert_eq!(backup_path(br#"{"path":"old.json"}"#).as_deref(), Ok("old.json"));
        for reply in ["", "broken", "null", "[]", r#"{"dump":"a.dump"}"#, r#"{"manifest":" "}"#, r#"{"path":1}"#] {
            assert!(backup_path(reply.as_bytes()).is_err(), "{reply:?}");
        }
    }
}
