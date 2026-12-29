/** Мост мастера к приложению для Windows (desktop/, Tauri): что мастер спрашивает у машины и что просит сделать.
 *
 * В приложении это команды Rust (`invoke`, desktop/src-tauri); в браузере, в тестах и в
 * снимках — заглушка `mock.ts`. Мастер знает только этот интерфейс. */

export type Lang = "ru" | "en";

/** Приложения этого компьютера в порядке страницы «Приложения» (amemo/agents/families.py) и Orca IDE.
 * Имена, которые зависят от языка, мастер берёт из agents.name, остальные — отсюда. */
export const PROGRAMS = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude",
  codex: "Codex",
  cursor: "Cursor",
  vscode: "VS Code",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
  kimi: "Kimi Code",
  orca: "Orca IDE",
} as const;
export type AgentId = keyof typeof PROGRAMS;

/** Программа, которая стоит на этом компьютере; connected — amemo в ней уже есть. */
export interface FoundProgram {
  id: AgentId;
  connected: boolean;
}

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
  /** программы, найденные на машине; остальных мастер не показывает */
  agents: FoundProgram[];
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
  /** папка данных amemo, которая уже стоит здесь, когда эта — другая: второй установки у человека нет */
  installed: string | null;
}

/** Копия, с которой начнётся кристалл: последняя целая в выбранной папке. */
export interface FoundBackup {
  /** когда она сделана, ISO */
  at: string;
  /** сколько места займёт восстановленное, байт */
  size: number;
}

/** Почему копию не берут: none — в папке нет бэкапа, several — в ней папки нескольких компьютеров, check — копия
 * не целая, newer — её сделала более новая amemo, away — папки нет, full_here — нет места, taken — в папке
 * данных уже есть кристалл: записи, папки или Pass Card. Те же слова — в desktop/src-tauri/src/backup.rs и
 * amemo/cli/first_restore.py. */
export const REFUSALS = ["none", "several", "check", "newer", "away", "full_here", "taken"] as const;
export type Refusal = (typeof REFUSALS)[number];

export interface Choices {
  lang: Lang;
  dataDir: string;
  docsDir: string | null;
  /** папка бэкапа, с последней копии которой начинается кристалл; null — новый кристалл */
  restore: string | null;
  agents: AgentId[];
}

/** Шаги экрана установки, по порядку. restore — только когда выбран бэкап. Шага ocr здесь нет: распознавание
 * сканов включают в настройках. */
export const STAGES = ["download", "database", "restore", "store", "search", "agents"] as const;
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
  /** agents, done: программы, которые не подключились; установка из-за них не останавливается */
  left?: AgentId[];
}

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
  autostart: boolean;
}

export interface Bridge {
  /** в приложении — свой заголовок окна; в браузере — нет */
  readonly inApp: boolean;
  defaults(): Promise<Defaults>;
  checkFolder(path: string): Promise<FolderCheck>;
  /** есть ли в папке бэкап; отказ промиса — слово из REFUSALS. Папка только читается */
  checkBackup(path: string): Promise<FoundBackup>;
  /** системный выбор папки; null — человек передумал */
  pickFolder(initial: string | null): Promise<string | null>;
  /** установка по выбору; onProgress — каждое изменение шага; ошибка шага — отказ промиса (копию не взяли — слово
   * из REFUSALS, ничего не изменилось) */
  install(choices: Choices, onProgress: (p: Progress) => void): Promise<void>;
  installOrca(approval: string | null): Promise<OrcaInstall>;
  /** автозапуск и переход в окно amemo */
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
 * setup_check_backup (backup.rs), setup_pick_folder, setup_install (события setup://progress), setup_orca,
 * setup_finish, app_start, app_resume, app_status, app_update, drafts_list, drafts_save. */
function tauriBridge(t: TauriGlobal): Bridge {
  const win = t.window.getCurrentWindow();
  return {
    inApp: true,
    defaults: () => t.core.invoke<Defaults>("setup_defaults"),
    checkFolder: (path) => t.core.invoke<FolderCheck>("setup_check_folder", { path }),
    checkBackup: (path) => t.core.invoke<FoundBackup>("setup_check_backup", { path }),
    pickFolder: (initial) => t.core.invoke<string | null>("setup_pick_folder", { initial }),
    async install(choices, onProgress) {
      const stop = await t.event.listen<Progress>("setup://progress", (e) => onProgress(e.payload));
      try {
        await t.core.invoke("setup_install", { choices });
      } finally {
        stop();
      }
    },
    installOrca: (approval) => t.core.invoke<OrcaInstall>("setup_orca", { approval }),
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
