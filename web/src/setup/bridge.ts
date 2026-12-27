/** Мост мастера к приложению для Windows (desktop/, Tauri): что мастер спрашивает у машины и что просит сделать.
 *
 * В приложении это команды Rust (`invoke`, desktop/src-tauri); в браузере, в тестах и в
 * снимках — заглушка `mock.ts`. Мастер знает только этот интерфейс. */

export type Lang = "ru" | "en";

/** Языки распознавания сканов, которые предлагает мастер (коды tesseract). Документы — только на русском и
 * английском (решение 11.11.2026): другие языки не предлагаются и не скачиваются. */
export const OCR_LANGS = ["rus", "eng"] as const;
export type OcrLang = (typeof OCR_LANGS)[number];

export type AgentId = "claude" | "codex" | "opencode" | "orca";

export type OrcaInstall =
  | { status: "installed" }
  | { status: "approval"; fingerprint: string; access: string };

/** отказ start(), когда фон на паузе */
export const PAUSED = "paused";

export interface Defaults {
  lang: Lang;
  /** %USERPROFILE%\amemo-data */
  dataDir: string;
  /** папка, которую стоит предложить для документов (Документы пользователя), или null */
  docsDir: string | null;
  /** найденные на машине агенты */
  agents: Record<AgentId, boolean>;
  /** версия устанавливаемого amemo */
  version: string;
  /** "setup" — мастер; "start" — мастер уже пройден: экран запуска, пока поднимаются база и служба */
  mode: "setup" | "start";
}

export interface FolderCheck {
  /** свободно на томе, байт */
  free: number;
  /** сколько нужно amemo: комплект, модель и место под базу, байт */
  need: number;
  /** путь открывается программами PostgreSQL (кодовая страница ANSI или короткие имена 8.3) */
  ansiSafe: boolean;
  /** папка уже есть и в ней что-то лежит (не прежняя установка amemo) */
  notEmpty: boolean;
  /** запасной путь для PostgreSQL, когда ansiSafe = false */
  fallback: string | null;
}

export interface Choices {
  lang: Lang;
  dataDir: string;
  docsDir: string | null;
  ocr: OcrLang[];
  agents: AgentId[];
}

/** Шаги экрана установки, по порядку. */
export const STAGES = ["download", "database", "store", "search", "ocr", "agents"] as const;
export type Stage = (typeof STAGES)[number];

export type StageState = "waiting" | "running" | "done" | "skipped" | "failed";

export interface Progress {
  stage: Stage;
  state: StageState;
  /** загрузка: получено и всего байт, скорость байт/с */
  received?: number;
  total?: number;
  rate?: number;
  /** ошибка шага словами (failed) */
  message?: string;
}

/** Плагин amemo для приложения Claude: zip, который человек загружает сам (Customize → Plugins → Add → Upload
 * plugin), и загружен ли он уже — его видно в Claude Code как amemo@synced. */
export type PluginInfo = { path: string } & ({ synced: boolean } | { error: string });

/** Фон для экрана запуска: updating — переход на комплект новой версии после обновления приложения. */
export interface AppStatus {
  state: "stopped" | "starting" | "updating" | "ready" | "failed" | "paused";
  /** шаг обновления: backup, download, migrate */
  step: string | null;
  version: string;
}

/** A quick-capture draft on the device (desktop/src-tauri/src/drafts.rs, amemo/drafts.py): written while the
 * service is stopped and delivered to the base by the service at its next start. */
export interface DeviceDraft {
  v: 1;
  id: string;
  text: string;
  slot: Lang;
  about: string | null;
  /** the vault the draft belongs to; null — written before any binding (never delivered automatically) */
  vault?: string | null;
  updated: string | null;
  /** still being typed in the app: it stays a draft; the button of the start screen saves without it */
  typing?: boolean;
}

/** pending, typing, private, unbound, other_vault, delivering, or why delivery held it (conflict, rejected, changed) */
export type DraftState = string;

/** A listed draft: `file` is its place (`<id>.json`, `claims/…`, `held/…`). */
export type DeviceEntry = DeviceDraft & { file: string; state: DraftState };

export type DraftInput = Pick<DeviceDraft, "id" | "text" | "slot" | "about">;

/** обновление до мастера (первый запуск): phase checking — проверка, updating — загрузка done из total байт */
export interface UpdateProgress {
  phase: "checking" | "updating";
  done: number;
  total: number | null;
}

export interface Finish {
  desktopShortcut: boolean;
  autostart: boolean;
}

export interface Bridge {
  /** в приложении — свой заголовок окна; в браузере — нет */
  readonly inApp: boolean;
  defaults(): Promise<Defaults>;
  checkFolder(path: string): Promise<FolderCheck>;
  /** системный выбор папки; null — человек передумал */
  pickFolder(initial: string | null): Promise<string | null>;
  /** установка по выбору; onProgress — каждое изменение шага; ошибка шага — отказ промиса */
  install(choices: Choices, onProgress: (p: Progress) => void): Promise<void>;
  /** шаг «плагин»: где zip и загружен ли плагин (приложение заодно снимает прямую установку в Claude Code) */
  plugin(): Promise<PluginInfo>;
  installOrca(approval: string | null): Promise<OrcaInstall>;
  /** открыть приложение Claude */
  openClaude(): Promise<void>;
  /** показать файл в Проводнике */
  showFile(path: string): Promise<void>;
  /** ярлык, автозапуск и переход в окно amemo */
  finish(options: Finish): Promise<void>;
  /** экран запуска: дождаться базы и службы — окно само перейдёт в amemo. resume — снять паузу. Отказ — текст
   * ошибки или PAUSED (фон на паузе из значка в области уведомлений) */
  start(resume: boolean): Promise<void>;
  /** состояние фона (экран запуска опрашивает его, пока ждёт start) */
  status(): Promise<AppStatus>;
  /** обновление до мастера; null — его нет, пора мастер */
  update(): Promise<UpdateProgress | null>;
  /** start screen while the service is stopped: drafts on the device; save resolves after the durable write */
  drafts: { list(): Promise<DeviceEntry[]>; save(draft: DraftInput): Promise<DeviceDraft> };
  window: { minimize(): void; toggleMaximize(): void; close(): void };
}

interface TauriGlobal {
  core: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(name: string, cb: (e: { payload: T }) => void): Promise<() => void> };
  window: { getCurrentWindow(): { minimize(): void; toggleMaximize(): void; close(): void } };
}

function tauri(): TauriGlobal | undefined {
  return (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;
}

/** Команды приложения (desktop/src-tauri/src/setup.rs и main.rs): setup_defaults, setup_check_folder,
 * setup_pick_folder, setup_install (события setup://progress), setup_plugin, setup_open_claude, setup_show_file,
 * setup_finish, app_start, app_resume, app_status, app_update, drafts_list, drafts_save. */
function tauriBridge(t: TauriGlobal): Bridge {
  const win = t.window.getCurrentWindow();
  return {
    inApp: true,
    defaults: () => t.core.invoke<Defaults>("setup_defaults"),
    checkFolder: (path) => t.core.invoke<FolderCheck>("setup_check_folder", { path }),
    pickFolder: (initial) => t.core.invoke<string | null>("setup_pick_folder", { initial }),
    async install(choices, onProgress) {
      const stop = await t.event.listen<Progress>("setup://progress", (e) => onProgress(e.payload));
      try {
        await t.core.invoke("setup_install", { choices });
      } finally {
        stop();
      }
    },
    plugin: () => t.core.invoke<PluginInfo>("setup_plugin"),
    installOrca: (approval) => t.core.invoke<OrcaInstall>("setup_orca", { approval }),
    openClaude: () => t.core.invoke("setup_open_claude"),
    showFile: (path) => t.core.invoke("setup_show_file", { path }),
    finish: (options) => t.core.invoke("setup_finish", { options }),
    start: (resume) => t.core.invoke(resume ? "app_resume" : "app_start"),
    status: () => t.core.invoke<AppStatus>("app_status"),
    update: () => t.core.invoke<UpdateProgress | null>("app_update"),
    drafts: {
      list: () => t.core.invoke<DeviceEntry[]>("drafts_list"),
      save: (draft) => t.core.invoke<DeviceDraft>("drafts_save", { draft }),
    },
    window: {
      minimize: () => win.minimize(),
      toggleMaximize: () => win.toggleMaximize(),
      close: () => win.close(),
    },
  };
}

export async function bridge(): Promise<Bridge> {
  const t = tauri();
  if (t) return tauriBridge(t);
  const { mockBridge } = await import("./mock");
  return mockBridge(new URLSearchParams(window.location.search));
}
