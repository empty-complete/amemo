//! Quick-capture drafts on the device while the service is stopped (plan 2026-12-04-amemo-offline-capture): the
//! start screen (`web/src/setup/Start.tsx`) writes and reads them through `drafts_list` and `drafts_save`, and the
//! service delivers them to the base at its next start (`amemo/drafts.py`, the same files and format):
//!
//! `<AMEMO_STATE>/drafts/<id>.json` = `{"v": 1, "id": "<32 hex>", "text": "<verbatim>", "slot": "ru"|"en",
//! "about": null|"<ref>", "updated": "<ISO-8601 UTC>"[, "typing": true][, "crystal", "also", "links"]}`
//!
//! - The text is kept as typed. `slot` is the language of the captured text.
//! - `save` writes a temporary file, `sync_all`, renames it over the draft and (outside Windows) syncs the folder:
//!   the start screen says "Saved on device" only after it returns.
//! - A draft with a `<private>` tag may stay here; the service does not deliver it (held).
//! - `typing`: the person is still typing, the service keeps the file and does not deliver it. "Save on device" is a
//!   decision and writes the draft without the mark.
//! - `crystal`, `also`, `links` come from the editor of the app: the crystal it chose and the records the thought
//!   names. Saving here keeps the crystal, and the records while the text is the same.
//! - Only std and serde_json: the module builds and is tested without the Tauri toolchain.

use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub const VERSION: u32 = 1;
const MAX_TEXT: usize = 1_000_000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Draft {
    pub v: u32,
    pub id: String,
    pub text: String,
    pub slot: String,
    pub about: Option<String>,
    /// the vault (base_id) the draft belongs to; None — written before any binding, never delivered automatically
    #[serde(default)]
    pub vault: Option<String>,
    pub updated: Option<String>,
    /// Some(true) — still being typed, never delivered by itself; files of 0.1.0a19 have no such field
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typing: Option<bool>,
    /// the crystal chosen in the app: the service writes the note there
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crystal: Option<String>,
    /// the records a thought saved in the app names: what else it is about, and its [[links]]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub also: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<Vec<String>>,
    /// held/ only: why delivery kept it ({"reason": "conflict" | "rejected" | …})
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<serde_json::Value>,
}

/// A listed draft for the start screen: the original stays local here, private ones included.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Entry {
    #[serde(flatten)]
    pub draft: Draft,
    /// `<id>.json`, `claims/…` or `held/…`
    pub file: String,
    /// pending, typing, private, unbound, other_vault, delivering, or the held reason
    pub state: String,
}

/// What the start screen sends: the ID is made by the page on the first keystroke and never changes.
#[derive(Clone, Debug, Deserialize)]
pub struct DraftIn {
    pub id: String,
    pub text: String,
    pub slot: String,
    #[serde(default)]
    pub about: Option<String>,
    #[serde(default)]
    pub typing: Option<bool>,
}

/// The service's state folder as `amemo/settings.py` resolves it: AMEMO_STATE (trimmed; blank is unset), else
/// `state` from amemo.toml (relative to the config file's folder), else ~/.local/state/amemo; a leading `~` is the
/// home folder. Pure, so it is tested without the Tauri toolchain.
pub fn resolve_state(env: Option<&str>, config: Option<&str>, config_dir: Option<&Path>, home: &Path) -> PathBuf {
    let expand = |value: &str| -> PathBuf {
        if value == "~" {
            home.to_path_buf()
        } else if let Some(rest) = value.strip_prefix("~/").or_else(|| value.strip_prefix("~\\")) {
            home.join(rest)
        } else {
            PathBuf::from(value)
        }
    };
    if let Some(value) = env.map(str::trim).filter(|v| !v.is_empty()) {
        return expand(value);
    }
    if let Some(value) = config.map(str::trim).filter(|v| !v.is_empty()) {
        let path = expand(value);
        return match config_dir {
            Some(dir) if !path.is_absolute() => dir.join(path),
            _ => path,
        };
    }
    home.join(".local").join("state").join("amemo")
}

pub fn folder(state: &Path) -> PathBuf {
    state.join("drafts")
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn check(d: &DraftIn) -> Result<(), String> {
    if !valid_id(&d.id) {
        return Err("draft id: 32 lowercase hexadecimal characters are required".into());
    }
    if d.text.trim().is_empty() || d.text.chars().count() > MAX_TEXT {
        return Err(format!("draft text: a non-empty text of at most {MAX_TEXT} characters is required"));
    }
    if d.slot != "ru" && d.slot != "en" {
        return Err("draft slot: ru or en is required".into());
    }
    if matches!(&d.about, Some(a) if a.is_empty() || a.len() > 200) {
        return Err("draft about: a record reference or null is required".into());
    }
    Ok(())
}

/// The vault the service last opened with this state folder (`drafts/vault.json`, written by the service).
pub fn binding(state: &Path) -> Option<String> {
    let raw = fs::read(folder(state).join("vault.json")).ok()?;
    let value: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    value.get("base_id")?.as_str().filter(|s| !s.is_empty()).map(str::to_string)
}

fn read(path: &Path) -> Option<Draft> {
    let draft: Draft = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let input = DraftIn {
        id: draft.id.clone(),
        text: draft.text.clone(),
        slot: draft.slot.clone(),
        about: draft.about.clone(),
        typing: None,
    };
    let named = path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(draft.id.as_str()));
    (draft.v == VERSION && named && check(&input).is_ok()).then_some(draft)
}

/// Write the draft durably and return what was stored. A new draft belongs to the bound vault; an edited one keeps
/// its own vault and the crystal chosen in the app, so editing here never moves a thought to another place.
pub fn save(state: &Path, input: &DraftIn) -> Result<Draft, String> {
    check(input)?;
    let current = folder(state).join(format!("{}.json", input.id));
    let edited = current.exists();
    let before = if edited { read(&current) } else { None };
    let vault = if edited { before.as_ref().and_then(|d| d.vault.clone()) } else { binding(state) };
    let crystal = before.as_ref().and_then(|d| d.crystal.clone());
    let same = before.filter(|d| d.text == input.text);
    let draft = Draft {
        v: VERSION,
        id: input.id.clone(),
        text: input.text.clone(),
        slot: input.slot.clone(),
        about: input.about.clone(),
        vault,
        updated: Some(now_iso()),
        typing: input.typing.filter(|typing| *typing),
        crystal,
        also: same.as_ref().and_then(|d| d.also.clone()),
        links: same.and_then(|d| d.links),
        held: None,
    };
    let dir = folder(state);
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = dir.join(format!("{}.json", draft.id));
    // own temporary file per writer: two saves of one draft never share it
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    let unique = format!("{}-{:?}-{nonce}", std::process::id(), std::thread::current().id());
    let unique: String = unique.chars().filter(char::is_ascii_alphanumeric).collect();
    let tmp = dir.join(format!("{}.json.{unique}.tmp", draft.id));
    let body = serde_json::to_vec(&draft).map_err(|e| e.to_string())?;
    let written = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(&body)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &path)?;
        sync_dir(&dir)
    })();
    written.map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("{}: {e}", path.display())
    })?;
    Ok(draft)
}

#[cfg(not(windows))]
fn sync_dir(dir: &Path) -> std::io::Result<()> {
    File::open(dir)?.sync_all()
}

#[cfg(windows)]
fn sync_dir(_dir: &Path) -> std::io::Result<()> {
    Ok(()) // NTFS journals the rename; Windows has no folder handle to flush with std
}

/// A private span by the service's rule (`amemo/private.py`): `<private>` … `</private>`, case-insensitive, spaces
/// inside the tag; an unmatched closing tag alone is text. Only for the status label: the service decides delivery.
pub fn is_private(text: &str) -> bool {
    let lower: Vec<char> = text.chars().flat_map(char::to_lowercase).collect();
    let mut i = 0;
    let skip = |i: &mut usize| {
        while *i < lower.len() && lower[*i].is_whitespace() {
            *i += 1;
        }
    };
    while i < lower.len() {
        if lower[i] == '<' {
            let mut j = i + 1;
            skip(&mut j);
            let closing = j < lower.len() && lower[j] == '/';
            if !closing {
                let word: String = lower.iter().skip(j).take(7).collect();
                let mut k = j + 7;
                if word == "private" {
                    skip(&mut k);
                    if k < lower.len() && lower[k] == '>' {
                        return true;
                    }
                }
            }
        }
        i += 1;
    }
    false
}

fn status(draft: &Draft, bound: Option<&str>) -> &'static str {
    if is_private(&draft.text) {
        "private"
    } else if draft.vault.is_none() {
        "unbound"
    } else if bound.is_some_and(|b| draft.vault.as_deref() != Some(b)) {
        "other_vault"
    } else if draft.typing == Some(true) {
        "typing"
    } else {
        "pending"
    }
}

/// Every readable draft (current versions, claims, held), newest first. A damaged or foreign file is skipped,
/// never deleted.
pub fn list(state: &Path) -> Vec<Entry> {
    let bound = binding(state);
    let mut found = Vec::new();
    for sub in ["", "claims", "held"] {
        let dir = if sub.is_empty() { folder(state) } else { folder(state).join(sub) };
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
            if !name.ends_with(".json") || name == "vault.json" {
                continue;
            }
            let Some(draft) = read(&path) else { continue };
            let state = match sub {
                "held" => draft
                    .held
                    .as_ref()
                    .and_then(|h| h.get("reason"))
                    .and_then(|r| r.as_str())
                    .unwrap_or("held")
                    .to_string(),
                "claims" => "delivering".to_string(),
                _ => status(&draft, bound.as_deref()).to_string(),
            };
            let file = if sub.is_empty() { name } else { format!("{sub}/{name}") };
            found.push(Entry { draft, file, state });
        }
    }
    found.sort_by(|a, b| b.draft.updated.cmp(&a.draft.updated).then_with(|| a.file.cmp(&b.file)));
    found
}

fn now_iso() -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let (secs, millis) = (now.as_secs() as i64, now.subsec_millis());
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // civil date from days since 1970-01-01 (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("amemo-drafts-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn input(id: &str, text: &str) -> DraftIn {
        DraftIn { id: id.into(), text: text.into(), slot: "ru".into(), about: None, typing: None }
    }

    #[test]
    fn save_writes_v1_json_without_temp_files() {
        let state = tmp("save");
        let text = "Первая строка\n\n  второй абзац, #тег @кто https://example.org  ";
        let saved = save(&state, &input(&"a".repeat(32), text)).unwrap();
        let path = folder(&state).join(format!("{}.json", "a".repeat(32)));
        let raw: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["v"], 1);
        assert_eq!(raw["text"], text);
        assert_eq!(raw["slot"], "ru");
        assert!(raw["about"].is_null());
        assert_eq!(raw["updated"].as_str(), saved.updated.as_deref());
        let leftovers: Vec<_> = fs::read_dir(folder(&state))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.path().extension().is_some_and(|x| x == "tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn two_drafts_are_listed_newest_first_and_survive_reopen() {
        let state = tmp("list");
        save(&state, &input(&"1".repeat(32), "первая")).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        save(&state, &input(&"2".repeat(32), "вторая")).unwrap();
        fs::write(folder(&state).join("junk.json"), b"{").unwrap();
        let texts: Vec<_> = list(&state).into_iter().map(|e| e.draft.text).collect();
        assert_eq!(texts, ["вторая", "первая"]);
    }

    #[test]
    fn bad_input_is_refused() {
        let state = tmp("bad");
        for id in ["../x", &"A".repeat(32), &"a".repeat(31)] {
            assert!(save(&state, &input(id, "x")).is_err(), "{id}");
        }
        assert!(save(&state, &input(&"b".repeat(32), "   ")).is_err());
        let mut other = input(&"b".repeat(32), "x");
        other.slot = "de".into();
        assert!(save(&state, &other).is_err());
        assert!(list(&state).is_empty());
    }

    #[test]
    fn state_folder_is_resolved_like_amemo_settings() {
        let home = Path::new("/home/ann");
        let config = Some(Path::new("/etc/amemo"));
        // AMEMO_STATE wins, trimmed, with ~ expanded
        assert_eq!(resolve_state(Some("  ~/st  "), Some("x"), config, home), home.join("st"));
        // a blank variable is not set
        assert_eq!(resolve_state(Some("  "), Some("/abs"), config, home), PathBuf::from("/abs"));
        // a relative config value is relative to the config file's folder
        assert_eq!(resolve_state(None, Some("state"), config, home), PathBuf::from("/etc/amemo/state"));
        assert_eq!(resolve_state(None, Some("~"), config, home), home.to_path_buf());
        assert_eq!(resolve_state(None, None, config, home), home.join(".local").join("state").join("amemo"));
    }

    #[test]
    fn concurrent_saves_of_one_draft_never_fail() {
        let state = tmp("race");
        let id = "c".repeat(32);
        let workers: Vec<_> = (0..4)
            .map(|n| {
                let (state, id) = (state.clone(), id.clone());
                std::thread::spawn(move || {
                    for i in 0..20 {
                        save(&state, &input(&id, &format!("версия {n}-{i}"))).unwrap();
                    }
                })
            })
            .collect();
        for w in workers {
            w.join().unwrap();
        }
        assert_eq!(list(&state).len(), 1);
    }

    fn bind(state: &Path, base: &str) {
        fs::create_dir_all(folder(state)).unwrap();
        fs::write(folder(state).join("vault.json"), format!(r#"{{"v": 1, "base_id": "{base}"}}"#)).unwrap();
    }

    #[test]
    fn new_drafts_take_the_binding_and_edits_keep_their_vault() {
        let state = tmp("vault");
        let unbound = save(&state, &input(&"d".repeat(32), "до привязки")).unwrap();
        assert_eq!(unbound.vault, None);
        bind(&state, "base-a");
        let a = save(&state, &input(&"e".repeat(32), "в хранилище A")).unwrap();
        assert_eq!(a.vault.as_deref(), Some("base-a"));
        bind(&state, "base-b");
        let edited = save(&state, &input(&"e".repeat(32), "правка")).unwrap();
        assert_eq!(edited.vault.as_deref(), Some("base-a"));
        let again = save(&state, &input(&"d".repeat(32), "правка без привязки")).unwrap();
        assert_eq!(again.vault, None);
        let states: std::collections::BTreeMap<_, _> =
            list(&state).into_iter().map(|e| (e.draft.id.clone(), e.state.clone())).collect();
        assert_eq!(states[&"d".repeat(32)], "unbound");
        assert_eq!(states[&"e".repeat(32)], "other_vault");
    }

    #[test]
    fn a_text_being_typed_keeps_its_mark_until_it_is_saved() {
        let state = tmp("typing");
        bind(&state, "base-a");
        let id = "a".repeat(32);
        let path = folder(&state).join(format!("{id}.json"));
        let raw = |path: &Path| -> serde_json::Value {
            let bytes = fs::read(path).unwrap();
            serde_json::from_slice(&bytes).unwrap()
        };
        let states = |state: &Path| list(state).into_iter().map(|e| e.state).collect::<Vec<_>>();
        save(&state, &DraftIn { typing: Some(true), ..input(&id, "полмысли") }).unwrap();
        assert_eq!(raw(&path)["typing"], true);
        assert_eq!(states(&state), ["typing"]);
        // the button of the start screen sends no mark, and a file without it is as before
        save(&state, &input(&id, "вся мысль")).unwrap();
        assert!(raw(&path).get("typing").is_none());
        assert_eq!(states(&state), ["pending"]);
        save(&state, &DraftIn { typing: Some(false), ..input(&id, "вся мысль") }).unwrap();
        assert!(raw(&path).get("typing").is_none());
    }

    #[test]
    fn a_thought_of_the_app_keeps_its_crystal_and_the_records_of_the_same_text() {
        let state = tmp("named");
        bind(&state, "base-a");
        let id = "b".repeat(32);
        let body = serde_json::json!({"v": 1, "id": id, "text": "Про [[Мачта]]", "slot": "ru", "about": "atm:1",
            "vault": "base-a", "updated": "2026-12-27T00:00:00.000Z", "crystal": "c-1", "also": ["atm:2"],
            "links": ["atm:3"]});
        fs::write(folder(&state).join(format!("{id}.json")), body.to_string()).unwrap();
        let same = save(&state, &input(&id, "Про [[Мачта]]")).unwrap();
        assert_eq!(same.crystal.as_deref(), Some("c-1"));
        assert_eq!((same.also, same.links), (Some(vec!["atm:2".to_string()]), Some(vec!["atm:3".to_string()])));
        let edited = save(&state, &input(&id, "Про крышу")).unwrap();
        assert_eq!((edited.crystal.as_deref(), edited.also, edited.links), (Some("c-1"), None, None));
    }

    #[test]
    fn private_original_reopens_locally_and_held_and_claims_are_listed() {
        let state = tmp("held");
        bind(&state, "base-a");
        let secret = "до <PRIVATE>тайна</private> после";
        save(&state, &input(&"f".repeat(32), secret)).unwrap();
        for (sub, reason) in [("held", Some("conflict")), ("claims", None)] {
            fs::create_dir_all(folder(&state).join(sub)).unwrap();
            let mut body = serde_json::json!({"v": 1, "id": "9".repeat(32), "text": format!("{sub} текст"),
                "slot": "ru", "about": null, "vault": "base-a", "updated": "2026-12-04T00:00:00.000Z"});
            if let Some(reason) = reason {
                body["held"] = serde_json::json!({"reason": reason});
            }
            fs::write(folder(&state).join(sub).join(format!("{}.0000abcd.json", "9".repeat(32))), body.to_string())
                .unwrap();
        }
        let entries = list(&state);
        let private = entries.iter().find(|e| e.draft.id == "f".repeat(32)).unwrap();
        assert_eq!((private.state.as_str(), private.draft.text.as_str()), ("private", secret));
        let mut rest: Vec<_> = entries.iter().filter(|e| e.draft.id == "9".repeat(32))
            .map(|e| (e.file.clone(), e.state.clone())).collect();
        rest.sort();
        assert_eq!(rest, [
            (format!("claims/{}.0000abcd.json", "9".repeat(32)), "delivering".to_string()),
            (format!("held/{}.0000abcd.json", "9".repeat(32)), "conflict".to_string()),
        ]);
    }

    #[test]
    fn timestamps_are_iso_utc() {
        let t = now_iso();
        assert_eq!(t.len(), 24);
        assert!(t.ends_with('Z') && t.starts_with("20"));
        assert_eq!(&t[10..11], "T");
    }
}
