//! Пути Windows для программ PostgreSQL и место на диске.
//!
//! Программы PostgreSQL в Windows открывают файлы ANSI-функциями: символ вне кодовой страницы ANSI системы (кириллица
//! в английской Windows) становится «?», и initdb не находит даже себя. amemo передаёт такие пути короткими именами
//! 8.3 (`amemo/localpg.py`, `native`) — мастер заранее проверяет, что для выбранной папки это получится, и иначе
//! предлагает запасную (спецификация, п. 4 и «Риски»).

use std::path::{Path, PathBuf};

#[cfg(windows)]
mod sys {
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt, path::Path, ptr};
    use windows_sys::Win32::{
        Globalization::{WideCharToMultiByte, CP_ACP, WC_NO_BEST_FIT_CHARS},
        Storage::FileSystem::{GetDiskFreeSpaceExW, GetShortPathNameW},
    };

    /// Строка для функций Windows; длинный путь — в расширенной форме (`super::extended`), без предела MAX_PATH.
    fn wide(text: &OsStr) -> Vec<u16> {
        let units: Vec<u16> = text.encode_wide().collect();
        let units = match String::from_utf16(&units) {
            Ok(text) if units.len() >= 248 => super::extended(&text).encode_utf16().collect(),
            _ => units,
        };
        units.into_iter().chain(std::iter::once(0)).collect()
    }

    /// Как `text.encode("mbcs", "strict")` в Python: без «лучшего похожего» символа и без символа по умолчанию.
    pub fn ansi(text: &str) -> bool {
        let units: Vec<u16> = text.encode_utf16().collect();
        if units.is_empty() {
            return true;
        }
        let mut used = 0;
        let size = unsafe {
            WideCharToMultiByte(
                CP_ACP,
                WC_NO_BEST_FIT_CHARS,
                units.as_ptr(),
                units.len() as i32,
                ptr::null_mut(),
                0,
                ptr::null(),
                &mut used,
            )
        };
        size > 0 && used == 0
    }

    pub fn short(path: &Path) -> Option<String> {
        let long = wide(path.as_os_str());
        let size = unsafe { GetShortPathNameW(long.as_ptr(), ptr::null_mut(), 0) };
        if size == 0 {
            return None;
        }
        let mut buffer = vec![0u16; size as usize];
        let got = unsafe { GetShortPathNameW(long.as_ptr(), buffer.as_mut_ptr(), size) };
        (got > 0 && got < size).then(|| String::from_utf16_lossy(&buffer[..got as usize]))
    }

    pub fn free_space(path: &Path) -> Option<u64> {
        let dir = wide(path.as_os_str());
        let mut free = 0u64;
        let ok = unsafe { GetDiskFreeSpaceExW(dir.as_ptr(), &mut free, ptr::null_mut(), ptr::null_mut()) };
        (ok != 0).then_some(free)
    }
}

#[cfg(not(windows))]
mod sys {
    //! Приложение собирается только для Windows; заглушки — чтобы код проверялся и на других системах.
    use std::path::Path;

    pub fn ansi(text: &str) -> bool {
        text.is_ascii()
    }

    pub fn short(path: &Path) -> Option<String> {
        Some(path.to_string_lossy().into_owned())
    }

    pub fn free_space(_path: &Path) -> Option<u64> {
        None
    }
}

/// Расширенная форма абсолютного пути Windows (`\\?\C:\…`, сетевой — `\\?\UNC\…`): функции Windows принимают её
/// длиннее 260 знаков. Rust std сам так делает для своих файловых функций; эта — для прямых вызовов (`sys`).
pub fn extended(path: &str) -> String {
    let path = path.replace('/', "\\");
    if path.starts_with(r"\\?\") || path.starts_with(r"\\.\") {
        path
    } else if let Some(share) = path.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{share}")
    } else if path.as_bytes().get(1) == Some(&b':') {
        format!(r"\\?\{path}")
    } else {
        path
    }
}

/// `\pg\pg_replslot\<имя слота, 63>\state.tmp` и другие пути кластера внутри папки данных — с запасом.
const PG_ROOM: usize = 110;

fn fits_postgres(text: &str) -> bool {
    text.encode_utf16().count() + PG_ROOM < 260
}

/// Ближайшая существующая папка на пути (сам путь, если он есть).
pub fn existing_ancestor(path: &Path) -> Option<PathBuf> {
    path.ancestors().find(|p| p.is_dir()).map(Path::to_path_buf)
}

/// Свободно на томе папки, байт.
pub fn free_space(path: &Path) -> Option<u64> {
    sys::free_space(&existing_ancestor(path)?)
}

/// Откроют ли программы PostgreSQL этот путь: сам он в кодовой странице ANSI или у него есть короткое имя из
/// символов ANSI. Короткое имя есть только у существующей папки, поэтому недостающие папки создаются на время
/// проверки и убираются (только пустые и только созданные здесь).
///
/// Путь ещё и должен оставлять место под пути самого кластера: PostgreSQL работает с обычными путями до 260 знаков
/// (MAX_PATH), а в `<папка>\pg` создаёт пути длиной до `PG_ROOM`. Слишком длинная папка — мастер предлагает запасную.
pub fn postgres_safe(path: &Path) -> bool {
    let text = path.to_string_lossy();
    if sys::ansi(&text) {
        return fits_postgres(&text);
    }
    let missing: Vec<PathBuf> = path.ancestors().take_while(|p| !p.exists()).map(Path::to_path_buf).collect();
    if std::fs::create_dir_all(path).is_err() {
        return false;
    }
    let ok = sys::short(path).is_some_and(|short| sys::ansi(&short) && fits_postgres(&short));
    for dir in &missing {
        let _ = std::fs::remove_dir(dir); // от глубокой к верхней; непустую remove_dir не тронет
    }
    ok
}

/// Путь для Проводника (`explorer /select`): без расширенной формы, которую он не понимает, и короче 260 знаков —
/// длиннее Проводник не откроет и молча покажет свою папку по умолчанию. Длинный путь заменяет его короткое имя 8.3;
/// нет и такого — None.
pub fn explorer_path(path: &Path) -> Option<String> {
    fit_explorer(crate::setup::plain(&path.to_string_lossy()), || sys::short(path))
}

fn fit_explorer(plain: String, short: impl FnOnce() -> Option<String>) -> Option<String> {
    let fits = |text: &str| text.encode_utf16().count() < 260;
    if fits(&plain) {
        return Some(plain);
    }
    short().map(|short| crate::setup::plain(&short)).filter(|short| fits(short))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_paths_get_the_extended_form() {
        assert_eq!(extended(r"C:\data\a"), r"\\?\C:\data\a");
        assert_eq!(extended("C:/data/a"), r"\\?\C:\data\a");
        assert_eq!(extended(r"\\server\share\a"), r"\\?\UNC\server\share\a");
        assert_eq!(extended(r"\\?\C:\data"), r"\\?\C:\data");
        assert_eq!(extended("relative"), "relative");
    }

    #[test]
    fn a_data_folder_too_long_for_postgres_is_refused() {
        assert!(postgres_safe(Path::new(r"C:\amemo-data")));
        let long = format!(r"C:\{}", "a".repeat(150));
        assert!(!postgres_safe(Path::new(&long)));
    }

    #[test]
    fn explorer_gets_a_path_under_max_path_or_none() {
        assert_eq!(fit_explorer(r"C:\docs\a.txt".into(), || None), Some(r"C:\docs\a.txt".into()));
        let long = format!(r"C:\docs\{}.txt", "a".repeat(300));
        let short = || Some(r"\\?\C:\docs\AAAAAA~1.TXT".to_string());
        assert_eq!(fit_explorer(long.clone(), short), Some(r"C:\docs\AAAAAA~1.TXT".into()));
        assert_eq!(fit_explorer(long.clone(), || None), None);
        assert_eq!(fit_explorer(long.clone(), || Some(long.clone())), None);
    }
}
