//! «Восстановить из бэкапа» в мастере: есть ли в выбранной папке копия автобэкапа, с которой можно начать
//! (setup_check_backup). Python на компьютере ещё нет, поэтому правило `backup.auto` (amemo/backup.py) повторено
//! здесь: последняя копия, у которой на месте дамп и все файлы списка. Байты сверит сам `amemo setup --restore`.
//! Папка только читается.
//!
//! Отказ — слово мастера (REFUSALS в web/src/setup/bridge.ts, `Refused` в amemo/cli/first_restore.py): away — папки
//! нет, none — бэкапа в ней нет, several — в ней папки нескольких компьютеров, check — ни одной целой копии.

use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Debug, PartialEq, Serialize)]
pub struct Found {
    /// когда сделана копия (created_at её списка)
    pub at: String,
    /// сколько места займёт восстановленное, байт: файлы и база — она в несколько раз больше своего сжатого дампа
    pub size: u64,
}

#[tauri::command]
pub async fn setup_check_backup(path: String) -> Result<Found, String> {
    tauri::async_runtime::spawn_blocking(move || look(Path::new(&path)))
        .await
        .map_err(|e| format!("setup_check_backup: {e}"))?
        .map_err(str::to_owned)
}

fn look(source: &Path) -> Result<Found, &'static str> {
    let entries = fs::read_dir(source).map_err(|_| "away")?;
    if source.join("manifest.json").exists() {
        return Err("none"); // снимок `amemo backup snapshot`: его берёт `amemo backup restore`
    }
    let mut lists = lists_in(source);
    if lists.is_empty() {
        let mut own: Vec<_> = entries
            .flatten()
            .filter(|entry| is_own(&entry.file_name().to_string_lossy()))
            .map(|entry| lists_in(&entry.path()))
            .filter(|lists| !lists.is_empty())
            .collect();
        if own.len() > 1 {
            return Err("several");
        }
        lists = own.pop().ok_or("none")?;
    }
    lists.iter().find_map(|(_, list, data)| whole(list, data)).ok_or("check")
}

/// Папка одного компьютера: `amemo-<имя>-<8 hex>` (places.in_backup).
fn is_own(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let Some((host, id)) = name.strip_prefix("amemo-").and_then(|rest| rest.rsplit_once('-')) else {
        return false;
    };
    (1..=24).contains(&host.len())
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && id.len() == 8
        && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `2026-12-26T18-40-00Z.json` — список копии; прочее в папке не трогаем.
fn is_list(name: &str) -> bool {
    let form = b"0000-00-00T00-00-00Z.json";
    name.len() == form.len()
        && name.bytes().zip(form).all(|(b, &f)| if f == b'0' { b.is_ascii_digit() } else { b == f })
}

/// Списки копий в папке, последний — первым.
fn lists_in(folder: &Path) -> Vec<(i64, PathBuf, Value)> {
    let mut lists: Vec<_> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| is_list(&entry.file_name().to_string_lossy()))
        .map(|entry| entry.path())
        .filter(|path| !path.is_symlink())
        .filter_map(|path| {
            let data: Value = serde_json::from_slice(&fs::read(&path).ok()?).ok()?;
            let n = data["n"].as_i64()?;
            (data["kind"] == "amemo.auto").then_some((n, path, data))
        })
        .collect();
    lists.sort_by(|a, b| b.0.cmp(&a.0));
    lists
}

/// Дамп и все файлы списка на месте, размеры сходятся.
fn whole(list: &Path, data: &Value) -> Option<Found> {
    let there = |path: &Path, size: u64| fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() == size);
    let dump = data["size"].as_u64()?;
    if !there(&list.with_extension("dump"), dump) {
        return None;
    }
    let files = list.parent()?.join("files");
    let mut size = dump.saturating_mul(4);
    for item in data["objects"]["files"].as_array()?.iter().chain(data["held"].as_array()?) {
        let (sha, bytes) = (item["sha256"].as_str()?, item["size"].as_u64()?);
        let known = sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit());
        if !known || !there(&files.join(&sha[..2]).join(sha), bytes) {
            return None;
        }
        size = size.saturating_add(bytes);
    }
    Some(Found { at: data["created_at"].as_str()?.to_owned(), size })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    fn folder(name: &str) -> PathBuf {
        let root = env::temp_dir().join(format!("amemo-look-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    /// Копия с дампом в 3 байта, одним файлом хранилища (5) и одним удержанным (7).
    fn copy(own: &Path, name: &str, n: i64) {
        let item = |digit: &str, bytes: usize| {
            let sha = digit.repeat(64);
            let file = own.join("files").join(&sha[..2]).join(&sha);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, vec![1u8; bytes]).unwrap();
            serde_json::json!({ "sha256": sha, "size": bytes })
        };
        let data = serde_json::json!({
            "kind": "amemo.auto", "n": n, "size": 3, "created_at": format!("copy {n}"),
            "objects": { "files": [item("a", 5)] }, "held": [item("b", 7)],
        });
        fs::write(own.join(format!("{name}.dump")), b"PGD").unwrap();
        fs::write(own.join(format!("{name}.json")), data.to_string()).unwrap();
    }

    #[test]
    fn the_newest_whole_copy_is_found() {
        let root = folder("newest");
        let own = root.join("amemo-DESKTOP-1a2b3c4d");
        copy(&own, "2026-12-25T18-40-00Z", 1);
        copy(&own, "2026-12-26T18-40-00Z", 2);
        let found = |n: i64| -> Result<Found, &'static str> {
            Ok(Found { at: format!("copy {n}"), size: 4 * 3 + 5 + 7 })
        };
        assert_eq!(look(&root), found(2));
        assert_eq!(look(&own), found(2)); // и сама папка компьютера
        fs::write(own.join("2026-12-26T18-40-00Z.dump"), b"PG").unwrap(); // запись дампа оборвалась
        assert_eq!(look(&root), found(1));
        fs::remove_dir_all(own.join("files").join("bb")).unwrap();
        assert_eq!(look(&root), Err("check"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_folder_without_one_backup_is_refused_by_its_word() {
        let root = folder("none");
        assert_eq!(look(&root.join("gone")), Err("away"));
        assert_eq!(look(&root), Err("none"));
        for name in ["amemo-DESKTOP-1a2b3c4d", "amemo-LAPTOP-1a2b3c4e"] {
            copy(&root.join(name), "2026-12-26T18-40-00Z", 1);
        }
        assert_eq!(look(&root), Err("several"));
        fs::write(root.join("manifest.json"), b"{}").unwrap();
        assert_eq!(look(&root), Err("none"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn only_its_own_names_are_read() {
        assert!(is_own("amemo-DESKTOP-A1-1a2b3c4d") && is_own("Amemo-x-00000000"));
        for name in ["amemo-1a2b3c4d", "amemo--1a2b3c4d", "amemo-x-1a2b3c4", "amemo-имя-1a2b3c4d"] {
            assert!(!is_own(name), "{name}");
        }
        assert!(is_list("2026-12-26T18-40-00Z.json"));
        for name in ["2026-12-26T18-40-00Z.dump", "2026-12-26T18-40-00Z (1).json", "autobackup.json"] {
            assert!(!is_list(name), "{name}");
        }
    }
}
