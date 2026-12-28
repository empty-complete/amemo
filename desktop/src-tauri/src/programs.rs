//! Программы этого компьютера, которые подключает мастер: какие из них стоят и в каких amemo уже есть.
//!
//! Комплекта с Python на этом шаге ещё нет, поэтому правила повторены здесь: «стоит» — `_found` в
//! amemo/agents/connections.py, файлы настроек — amemo/agents/platforms.py (`layout`, `desktop_target`) и vscode.py.
//! Файлы только читаются. Подключает `amemo setup --agents`: он проходит и программы, где amemo уже есть. Запись
//! прежней установки он обновит, а рядом с описанием человека и с годным плагином ничего не напишет — поэтому
//! «подключено» здесь и там судят одинаково (`plugins_by_files` в connections.py, `prefer_plugin` в install.py).

use crate::{orca, paths};
use serde::Serialize;
use serde_json::Value;
use std::{
    env, fs,
    io::Read,
    path::{Path, PathBuf},
};

/// Программы `amemo setup --agents` в порядке страницы «Приложения» (список сверяет tests/test_local_setup.py).
pub const PROGRAMS: &[&str] =
    &["claude-code", "claude-desktop", "codex", "cursor", "vscode", "opencode", "gemini", "kimi"];
/// Orca IDE подключается своим шагом мастера (orca.rs), `amemo setup` о ней не знает.
const ORCA: &str = "orca";
/// Приложение Claude из Microsoft Store: семейство пакета (`MSIX_FAMILY` в platforms.py).
const CLAUDE_PACKAGE: &str = "Claude_pzs8sxrjxfjjc";
const CLAUDE_CONFIG: &str = "claude_desktop_config.json";
const PLUGIN_JSON_LIMIT: usize = 4_194_304;
/// Плагин с обвязкой старее этой (или совсем без её версии) — не подключение: `MIN_PLUGIN_API` в cowork.py (сверяет
/// tests/test_local_setup.py).
const MIN_PLUGIN_API: u32 = 2;

#[derive(Serialize)]
pub struct Program {
    id: &'static str,
    /// amemo в её настройках уже есть
    connected: bool,
}

/// Где искать: папка пользователя, переменные окружения, программы из PATH.
struct Machine<'a> {
    home: PathBuf,
    var: &'a dyn Fn(&str) -> Option<PathBuf>,
    on_path: &'a dyn Fn(&str) -> bool,
}

impl Machine<'_> {
    /// Папка, которую называет переменная name, иначе usual от папки пользователя.
    fn folder(&self, name: &str, usual: &str) -> PathBuf {
        (self.var)(name).unwrap_or_else(|| self.home.join(usual))
    }

    fn roaming(&self) -> PathBuf {
        self.folder("APPDATA", "AppData/Roaming")
    }

    fn claude_package(&self) -> PathBuf {
        self.folder("LOCALAPPDATA", "AppData/Local").join("Packages").join(CLAUDE_PACKAGE)
    }

    fn claude_data(&self) -> PathBuf {
        let data = self.folder("LOCALAPPDATA", "AppData/Local").join("Claude-Data");
        data.join(CLAUDE_PACKAGE.to_ascii_lowercase())
    }

    /// `desktop_files` и `desktop_target` в platforms.py: после переезда прежние настройки уже не действуют.
    fn claude_config(&self) -> PathBuf {
        let current = self.claude_data().join(CLAUDE_CONFIG);
        let copy = self.claude_package().join("LocalCache/Roaming/Claude");
        let plain = self.roaming().join("Claude");
        let left = |dir: &Path| entries(dir).iter().any(|entry| {
            entry.file_name().unwrap_or_default().to_string_lossy().starts_with(".user-data-left.")
                && entry.is_file()
        });
        if current.is_file() || left(&copy) || left(&plain) {
            current
        } else if copy.join(CLAUDE_CONFIG).is_file() {
            copy.join(CLAUDE_CONFIG)
        } else {
            plain.join(CLAUDE_CONFIG)
        }
    }

    fn installed(&self, id: &str) -> bool {
        let known = |command: &str, folder: &str| (self.on_path)(command) || self.home.join(folder).is_dir();
        match id {
            "claude-code" => known("claude", ".claude") || self.rpm_plugin(),
            "claude-desktop" => self.roaming().join("Claude").is_dir() || self.claude_package().is_dir()
                || self.claude_data().is_dir(),
            "codex" => known("codex", ".codex"),
            "cursor" => known("cursor", ".cursor"),
            "vscode" => (self.on_path)("code") || self.roaming().join("Code").is_dir(),
            "opencode" => known("opencode", ".config/opencode"),
            "gemini" => known("gemini", ".gemini"),
            "kimi" => self.folder("KIMI_CODE_HOME", ".kimi-code").is_dir(),
            _ => false,
        }
    }

    fn connected(&self, id: &str) -> bool {
        match id {
            "claude-code" => {
                let own = (self.var)("CLAUDE_CONFIG_DIR");
                let servers = own.clone().unwrap_or_else(|| self.home.clone()).join(".claude.json");
                let settings = json(&own.unwrap_or_else(|| self.home.join(".claude")).join("settings.json"));
                let switched = |plugin: &str| settings.as_ref()?.get("enabledPlugins")?.get(plugin)?.as_bool();
                has(&servers, "/mcpServers/amemo")
                    || switched("amemo@amemo") == Some(true)
                    || self.account_plugin(!(self.on_path)("claude"), switched("amemo@synced") != Some(false))
            }
            "claude-desktop" => {
                has(&self.claude_config(), "/mcpServers/amemo") || self.account_plugin(true, true)
            }
            "codex" => codex_has(&self.folder("CODEX_HOME", ".codex").join("config.toml")),
            "cursor" => has(&self.home.join(".cursor/mcp.json"), "/mcpServers/amemo"),
            "vscode" => {
                let user = self.roaming().join("Code/User");
                let mut profiles = entries(&user.join("profiles"));
                profiles.push(user);
                profiles.iter().any(|profile| has(&profile.join("mcp.json"), "/servers/amemo"))
            }
            "opencode" => {
                let config = (self.var)("OPENCODE_CONFIG_DIR")
                    .unwrap_or_else(|| self.folder("XDG_CONFIG_HOME", ".config").join("opencode"));
                has(&config.join("opencode.json"), "/mcp/servers/amemo")
            }
            "gemini" => has(&self.home.join(".gemini/settings.json"), "/mcpServers/amemo"),
            "kimi" => has(&self.folder("KIMI_CODE_HOME", ".kimi-code").join("mcp.json"), "/mcpServers/amemo"),
            _ => false,
        }
    }

    /// `account_plugins` в connections.py: rpm работает только в приложении, synced — и у команды claude.
    fn account_plugin(&self, app: bool, synced: bool) -> bool {
        if app && self.rpm_plugin() {
            return true;
        }
        let accounts = self.home.join(".claude/plugins/synced");
        synced && entries(&accounts).iter().flat_map(|account| entries(account)).any(|plugin| {
            let name = plugin.file_name().unwrap_or_default().to_string_lossy();
            (name == "amemo" || name.starts_with("amemo~")) && plugin_api(&plugin) >= Some(MIN_PLUGIN_API)
        })
    }

    /// `_rpm_plugins` в connections.py. Учитываем только последний список, даже если в нём нет amemo.
    fn rpm_plugin(&self) -> bool {
        let latest = entries(&self.claude_data().join("rpm")).iter().flat_map(|account| entries(account))
            .filter_map(|folder| {
                let manifest = plugin_json(&folder.join("manifest.json"))?;
                let updated = manifest.get("lastUpdated")?.as_u64()?;
                Some(((updated, folder), manifest))
            })
            .max_by(|a, b| a.0.cmp(&b.0));
        let Some(((_, folder), manifest)) = latest else { return false };
        let Some(plugins) = manifest.get("plugins").and_then(Value::as_array) else { return false };
        plugins.iter().any(|entry| {
            let Some(id) = entry.get("id").and_then(Value::as_str) else { return false };
            entry.get("name").and_then(Value::as_str) == Some("amemo") && rpm_id(id)
                && plugin_api(&folder.join(id)) >= Some(MIN_PLUGIN_API)
        })
    }

    fn programs(&self) -> Vec<Program> {
        let here = PROGRAMS.iter().copied().filter(|id| self.installed(id));
        here.map(|id| Program { id, connected: self.connected(id) }).collect()
    }
}

fn entries(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir).map(|all| all.flatten().map(|entry| entry.path()).collect()).unwrap_or_default()
}

fn json(file: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

/// Есть ли в файле JSON объект по этому пути. Файла нет или он не читается — нет: причину назовёт подключение.
fn has(file: &Path, pointer: &str) -> bool {
    json(file).is_some_and(|v| v.pointer(pointer).is_some_and(Value::is_object))
}

fn rpm_id(id: &str) -> bool {
    let Some(tail) = id.strip_prefix("plugin_") else { return false };
    (8..=64).contains(&tail.len()) && tail.bytes().all(|c| c.is_ascii_alphanumeric())
}

fn plugin_json(path: &Path) -> Option<Value> {
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(PLUGIN_JSON_LIMIT as u64 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > PLUGIN_JSON_LIMIT {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

/// Версия обвязки плагина amemo в папке plugin (`_plugin_info` в connections.py); None — это не плагин amemo или
/// версии в нём нет.
fn plugin_api(plugin: &Path) -> Option<u32> {
    if plugin_json(&plugin.join(".claude-plugin/plugin.json"))?.get("name")?.as_str() != Some("amemo") {
        return None;
    }
    let servers = plugin_json(&plugin.join(".mcp.json"))?;
    let api = servers.pointer("/mcpServers/amemo/headers/X-Amemo-Plugin")?;
    let version = match api {
        Value::String(s) if s.trim().bytes().all(|c| c.is_ascii_digit()) => s.trim().parse().ok()?,
        Value::Number(n) => u32::try_from(n.as_u64()?).ok()?,
        _ => return None,
    };
    (1..1000).contains(&version).then_some(version)
}

/// Есть ли в config.toml Codex таблица сервера amemo (её так пишет amemo). Полный разбор TOML для отметки не нужен.
fn codex_has(file: &Path) -> bool {
    fs::read_to_string(file).is_ok_and(|text| text.lines().any(|line| line.trim() == "[mcp_servers.amemo]"))
}

fn on_path(command: &str) -> bool {
    let Some(path) = env::var_os("PATH") else { return false };
    env::split_paths(&path).any(|dir| ["exe", "cmd"].iter().any(|end| dir.join(format!("{command}.{end}")).is_file()))
}

/// Программы, которые стоят на этом компьютере; Orca IDE — последней.
pub fn here() -> Vec<Program> {
    let var = |name: &str| env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    let mut found = Machine { home: paths::home(), var: &var, on_path: &on_path }.programs();
    if orca::cli().is_some() {
        found.push(Program { id: ORCA, connected: false });
    }
    found
}

/// Программы для `amemo setup --agents` из выбора мастера. «claude» в выборе прежних версий — Claude Code.
pub fn for_setup(agents: &[String]) -> Vec<&'static str> {
    let chosen = |id: &str| agents.iter().any(|a| a == id || (a == "claude" && id == "claude-code"));
    PROGRAMS.iter().copied().filter(|id| chosen(id)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(file: PathBuf, text: &str) {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    /// Что мастер видит в папке пользователя home: (программа, подключена ли).
    fn seen(home: &Path, commands: &[&str]) -> Vec<(&'static str, bool)> {
        let on_path = |command: &str| commands.contains(&command);
        let machine = Machine { home: home.to_path_buf(), var: &|_| None, on_path: &on_path };
        machine.programs().into_iter().map(|p| (p.id, p.connected)).collect()
    }

    #[test]
    fn only_programs_of_this_computer_are_offered_and_connected_ones_are_marked() {
        let home = env::temp_dir().join(format!("amemo-programs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(&home).unwrap();
        assert!(seen(&home, &[]).is_empty());
        assert_eq!(seen(&home, &["claude", "code"]), [("claude-code", false), ("vscode", false)]);

        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::create_dir_all(home.join("AppData/Local/Packages").join(CLAUDE_PACKAGE)).unwrap();
        write(home.join(".codex/config.toml"), "model = \"x\"\n\n[mcp_servers.amemo]\ncommand = \"amemo\"\n");
        write(home.join(".cursor/mcp.json"), r#"{"mcpServers": {"other": {}}}"#);
        write(home.join("AppData/Roaming/Code/User/profiles/a1/mcp.json"), r#"{"servers": {"amemo": {}}}"#);
        write(home.join(".config/opencode/opencode.json"), r#"{"mcp": {"servers": {"amemo": {}}}}"#);
        write(home.join(".gemini/settings.json"), "{ broken");
        let first = [
            ("claude-code", false),
            ("claude-desktop", false),
            ("codex", true),
            ("cursor", false),
            ("vscode", true),
            ("opencode", true),
            ("gemini", false),
        ];
        assert_eq!(seen(&home, &[]), first);

        // плагин 0.1.0a11 в аккаунте ведёт к команде другого компьютера: программы ещё не подключены
        let account = home.join(".claude/plugins/synced/01abc");
        write(account.join("amemo/.claude-plugin/plugin.json"), r#"{"name": "amemo"}"#);
        write(account.join("amemo/.mcp.json"), r#"{"mcpServers": {"amemo": {"command": "D:\\amemo.exe"}}}"#);
        assert_eq!(seen(&home, &[]), first);

        // тонкий плагин: amemo уже и в Claude Code, и в приложении Claude
        let thin = r#"{"mcpServers": {"amemo": {"url": "http://x/mcp", "headers": {"X-Amemo-Plugin": "2"}}}}"#;
        write(account.join("amemo~g2/.claude-plugin/plugin.json"), r#"{"name": "amemo"}"#);
        write(account.join("amemo~g2/.mcp.json"), thin);
        assert_eq!(seen(&home, &[])[..2], [("claude-code", true), ("claude-desktop", true)]);
        // в Claude Code человек его выключил, приложения Claude это не касается
        write(home.join(".claude/settings.json"), r#"{"enabledPlugins": {"amemo@synced": false}}"#);
        assert_eq!(seen(&home, &[])[..2], [("claude-code", false), ("claude-desktop", true)]);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn claude_settings_follow_the_move_to_claude_data() {
        let root = env::temp_dir().join(format!("amemo-claude-config-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let server = r#"{"mcpServers":{"amemo":{}}}"#;
        // Старая копия с amemo, новый файл, метка переезда, результат.
        for (index, (old, new, mark, connected)) in [
            (true, None, false, true),
            (false, Some(server), false, true),
            (true, Some("{}"), true, false),
            (true, Some("{}"), false, false),
            (true, None, true, false),
            (false, None, false, false),
        ].into_iter().enumerate() {
            let home = root.join(index.to_string());
            let data = home.join("AppData/Local/Claude-Data/claude_pzs8sxrjxfjjc");
            let package = home.join("AppData/Local/Packages").join(CLAUDE_PACKAGE);
            let copy = package.join("LocalCache/Roaming/Claude");
            fs::create_dir_all(&data).unwrap();
            if old {
                write(copy.join(CLAUDE_CONFIG), server);
            }
            if mark {
                let suffix = if new.is_some() { "claude_pzs8sxrjxfjjc" } else { "old" };
                write(copy.join(format!(".user-data-left.{suffix}")), "");
            }
            if let Some(text) = new {
                write(data.join(CLAUDE_CONFIG), text);
            }
            assert_eq!(seen(&home, &[]), [("claude-desktop", connected)], "case {index}");
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn only_a_listed_compatible_plugin_connects_the_app_and_its_code_tab() {
        let home = env::temp_dir().join(format!("amemo-claude-rpm-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let rpm = home.join("AppData/Local/Claude-Data/claude_pzs8sxrjxfjjc/rpm");
        let folder = rpm.join("aa001122/01020304");
        let manifest = folder.join("manifest.json");
        let listed = r#"{"lastUpdated":20,"plugins":[{"name":"amemo","id":"plugin_Aa00Bb11"}]}"#;
        let plugin = folder.join("plugin_Aa00Bb11");
        write(plugin.join(".claude-plugin/plugin.json"), r#"{"name":"amemo"}"#);
        write(plugin.join(".mcp.json"), r#"{"mcpServers":{"amemo":{"headers":{"X-Amemo-Plugin":"2"}}}}"#);
        fs::create_dir_all(home.join(".claude/plugins/synced/account")).unwrap();
        let neither = [("claude-code", false), ("claude-desktop", false)];
        assert_eq!(seen(&home, &[]), neither);
        for bad in [r"..\x", "plugin_../x", "plugin_short", "plugin_aabbccdd-", "plugin_00000000\n"] {
            assert!(!rpm_id(bad));
        }
        assert!(!rpm_id(&format!("plugin_{}", "a".repeat(65))));
        for text in [
            "{".to_owned(),
            listed.replace("amemo", "other"),
            listed.replace("plugin_Aa00Bb11", "plugin_../x"),
            format!("{listed}{}", " ".repeat(PLUGIN_JSON_LIMIT)),
        ] {
            write(manifest.clone(), &text);
            assert_eq!(seen(&home, &[]), neither);
        }
        write(manifest, listed);
        let other = rpm.join("bb112233/04030201");
        write(other.join("manifest.json"), r#"{"lastUpdated":10,"plugins":[]}"#);
        let both = [("claude-code", true), ("claude-desktop", true)];
        assert_eq!(seen(&home, &[]), both);
        assert_eq!(seen(&home, &["claude"]), [("claude-code", false), ("claude-desktop", true)]);
        fs::remove_dir_all(home.join(".claude")).unwrap();
        assert_eq!(seen(&home, &[]), both);          // только вкладка Code в приложении
        write(home.join(".claude/settings.json"), r#"{"enabledPlugins":{"amemo@synced":false}}"#);
        assert_eq!(seen(&home, &[]), both);
        // Из прежнего аккаунта осталась годная копия. В новом amemo нет или он устарел.
        write(other.join("manifest.json"), r#"{"lastUpdated":30,"plugins":[]}"#);
        assert_eq!(seen(&home, &[]), neither);
        write(other.join("manifest.json"), &listed.replace("20", "30"));
        let old = other.join("plugin_Aa00Bb11");
        write(old.join(".claude-plugin/plugin.json"), r#"{"name":"amemo"}"#);
        write(old.join(".mcp.json"), r#"{"mcpServers":{"amemo":{"headers":{"X-Amemo-Plugin":"1"}}}}"#);
        assert_eq!(seen(&home, &[]), neither);
        write(other.join("manifest.json"), "{");
        assert_eq!(seen(&home, &[]), both);
        write(plugin.join(".mcp.json"), r#"{"mcpServers":{"amemo":{"headers":{"X-Amemo-Plugin":"1"}}}}"#);
        assert_eq!(seen(&home, &[]), neither);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn the_old_claude_choice_is_claude_code() {
        let chosen = |agents: &[&str]| for_setup(&agents.iter().map(|a| a.to_string()).collect::<Vec<_>>());
        assert_eq!(chosen(&["claude", "orca"]), ["claude-code"]);
        assert_eq!(chosen(&["gemini", "claude-desktop"]), ["claude-desktop", "gemini"]);
        assert_eq!(chosen(&[]), Vec::<&str>::new());
    }
}
