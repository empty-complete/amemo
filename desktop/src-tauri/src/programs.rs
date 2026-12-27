//! Программы этого компьютера, которые подключает мастер: какие из них стоят и в каких amemo уже есть.
//!
//! Комплекта с Python на этом шаге ещё нет, поэтому правила повторены здесь: «стоит» — `_found` в
//! amemo/agents/connections.py, файлы настроек — amemo/agents/platforms.py (`layout`, `desktop_configs`) и vscode.py.
//! Файлы только читаются. Подключает `amemo setup --agents`: он проходит и программы, где amemo уже есть. Запись
//! прежней установки он обновит, а рядом с описанием человека и с годным плагином ничего не напишет — поэтому
//! «подключено» здесь и там судят одинаково (`plugins_by_files` в connections.py, `prefer_plugin` в install.py).

use crate::{orca, paths};
use serde::Serialize;
use serde_json::Value;
use std::{
    env, fs,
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

    fn installed(&self, id: &str) -> bool {
        let known = |command: &str, folder: &str| (self.on_path)(command) || self.home.join(folder).is_dir();
        match id {
            "claude-code" => known("claude", ".claude"),
            "claude-desktop" => self.roaming().join("Claude").is_dir() || self.claude_package().is_dir(),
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
                    || (switched("amemo@synced") != Some(false) && self.account_plugin())
            }
            "claude-desktop" => {
                // приложение из пакета читает свою копию, как только она есть
                let copy = self.claude_package().join("LocalCache/Roaming/Claude").join(CLAUDE_CONFIG);
                let config = if copy.is_file() { copy } else { self.roaming().join("Claude").join(CLAUDE_CONFIG) };
                has(&config, "/mcpServers/amemo") || self.account_plugin()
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

    /// Годный плагин amemo из аккаунта Claude на этом компьютере (`account_plugins` в connections.py): его загружали в
    /// 0.1.0a19 и раньше, и с ним amemo есть и в приложении Claude, и в Claude Code. Плагин до тонкого ведёт к команде
    /// того компьютера, где его собрали: он не в счёт.
    fn account_plugin(&self) -> bool {
        entries(&self.home.join(".claude/plugins/synced")).iter().flat_map(|account| entries(account)).any(|plugin| {
            let name = plugin.file_name().unwrap_or_default().to_string_lossy();
            (name == "amemo" || name.starts_with("amemo~")) && plugin_api(&plugin) >= Some(MIN_PLUGIN_API)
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

/// Версия обвязки плагина amemo в папке plugin (`_plugin_info` в connections.py); None — это не плагин amemo или
/// версии в нём нет.
fn plugin_api(plugin: &Path) -> Option<u32> {
    if json(&plugin.join(".claude-plugin/plugin.json"))?.get("name")?.as_str() != Some("amemo") {
        return None;
    }
    let servers = json(&plugin.join(".mcp.json"))?;
    servers.pointer("/mcpServers/amemo/headers/X-Amemo-Plugin")?.as_str()?.trim().parse().ok()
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
    fn the_old_claude_choice_is_claude_code() {
        let chosen = |agents: &[&str]| for_setup(&agents.iter().map(|a| a.to_string()).collect::<Vec<_>>());
        assert_eq!(chosen(&["claude", "orca"]), ["claude-code"]);
        assert_eq!(chosen(&["gemini", "claude-desktop"]), ["claude-desktop", "gemini"]);
        assert_eq!(chosen(&[]), Vec::<&str>::new());
    }
}
