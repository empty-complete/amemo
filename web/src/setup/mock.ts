import {
  type AgentId,
  type Bridge,
  type Choices,
  type DeviceDraft,
  type DeviceEntry,
  type FoundProgram,
  PAUSED,
  type Progress,
  type Refusal,
  STAGES,
  type Stage,
} from "./bridge";

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** Заглушка моста для браузера, тестов и снимков. Параметры адреса:
 * - `lang=ru|en` — ранее выбранный язык;
 * - `step=data|docs|agents|install|orca|done` — начать с шага (снимки);
 * - `freeze=<шаг установки>` — установка останавливается на этом шаге (снимок экрана установки);
 * - `fail=<шаг установки>` — шаг завершается ошибкой;
 * - `nonansi=1` — папка данных не открывается программами PostgreSQL (кириллица в английской Windows);
 * - `low=1` — места на томе меньше, чем нужно;
 * - `backup=<отказ>` — копию не берут: сразу (none, several, check, away) или уже при установке (newer,
 *   full_here, taken — это видит только сам amemo); без параметра она есть в любой папке;
 * - `orca=1` — стоит и Orca IDE; `none=1` — ни одной программы нет;
 * - `left=1` — Cursor не подключается (установка при этом кончается как обычно);
 * - `start=1` — мастер уже пройден: экран запуска; `start=paused` — фон на паузе; `start=updating` — переход на
 *   комплект новой версии (шаг migrate, снимок — с `freeze=start`); `fail=start` — запуск
 *   завершается ошибкой (один раз), `freeze=start` — запуск не заканчивается (снимок);
 * - `fast=1` — без пауз (тесты). */
export function mockBridge(params: URLSearchParams): Bridge {
  const fast = params.get("fast") === "1";
  const wait = (ms: number) => new Promise((r) => setTimeout(r, fast ? 0 : ms));
  const freeze = params.get("freeze") as Stage | "start" | null;
  const fail = params.get("fail") as Stage | "start" | null;
  let paused = params.get("start") === "paused";
  let startFailed = false;
  let picked = 0;
  let failed = false; // ошибка — один раз: «Повторить» проходит
  const deviceDrafts = new Map<string, DeviceDraft>();
  const found: FoundProgram[] = [
    { id: "claude-code", connected: true },
    { id: "claude-desktop", connected: false },
    { id: "codex", connected: false },
    { id: "cursor", connected: false },
  ];
  const refusing: AgentId[] = ["cursor"];
  const refusal = params.get("backup") as Refusal | null;
  const late = refusal && ["newer", "full_here", "taken"].includes(refusal) ? refusal : null;
  if (params.get("orca") === "1") found.push({ id: "orca", connected: false });
  return {
    inApp: false,
    async defaults() {
      return {
        lang: params.get("lang") === "ru" ? "ru" : "en",
        dataDir:
          params.get("nonansi") === "1" ? "C:\\Users\\Анна\\amemo-data" : "C:\\Users\\anna\\amemo-data",
        docsDir: "C:\\Users\\anna\\Documents",
        agents: params.get("none") === "1" ? [] : found,
        version: "0.1.0a2",
        mode: params.get("start") ? "start" : "setup",
      };
    },
    async checkFolder(path) {
      const ansiSafe = !(params.get("nonansi") === "1" && /[^\x20-\x7e]/.test(path));
      return {
        free: params.get("low") === "1" ? 0.6 * GB : 212 * GB,
        need: 1.4 * GB,
        ansiSafe,
        notEmpty: false,
        fallback: ansiSafe ? null : "C:\\amemo-data",
        installed: null,
      };
    },
    async checkBackup() {
      await wait(400);
      if (refusal && !late) throw refusal;
      return { at: `${new Date().getFullYear()}-12-26T21:40:00`, size: 0.3 * GB };
    },
    async pickFolder() {
      picked += 1;
      return `D:\\amemo-${picked}`;
    },
    async install(choices: Choices, onProgress: (p: Progress) => void) {
      for (const stage of STAGES) {
        if (stage === "restore" && !choices.restore) continue;
        if (stage === "agents" && !choices.agents.length) {
          onProgress({ stage, state: "skipped" });
          continue;
        }
        if (stage === "download") {
          const total = 420 * MB;
          for (let received = 0; received < total; received += 60 * MB) {
            onProgress({ stage, state: "running", received, total, rate: 18 * MB });
            if (freeze === stage && received >= 180 * MB) return new Promise(() => {});
            await wait(250);
          }
        } else {
          onProgress({ stage, state: "running" });
          if (freeze === stage) return new Promise(() => {});
          await wait(700);
        }
        if (fail === stage && !failed) {
          failed = true;
          const message =
            "pg_ctl start: код 1; журнал — C:\\Users\\anna\\amemo-data\\pg\\log\\postgresql.log";
          onProgress({ stage, state: "failed", message });
          throw new Error(message);
        }
        if (stage === "restore" && late) {
          onProgress({ stage, state: "failed", message: late });
          throw late;
        }
        const refused = stage === "agents" && params.get("left") === "1";
        onProgress({ stage, state: "done", ...(refused ? { left: refusing } : {}) });
      }
    },
    async installOrca(approval) {
      await wait(250);
      if (approval === "ap1-mock") return { status: "installed" };
      return {
        status: "approval",
        fingerprint: "ap1-mock",
        access: "Runs a local Node.js worker with your user account’s access.",
      };
    },
    async finish() {
      await wait(300);
    },
    // ?update=checking или ?update=updating — окно до мастера стоит на этом шаге (снимки); иначе обновления нет
    async update() {
      const phase = params.get("update");
      if (phase === "checking") return { phase, done: 0, total: null };
      if (phase === "updating") return { phase, done: 4_200_000, total: 10_835_326 };
      return null;
    },
    async status() {
      const updating = params.get("start") === "updating";
      return {
        state: updating ? "updating" : "starting",
        step: updating ? "migrate" : null,
        version: "0.1.0a2",
      };
    },
    async start(resume) {
      if (paused && !resume) throw PAUSED;
      paused = false;
      if (freeze === "start") return new Promise(() => {});
      await wait(600);
      if (fail === "start" && (!startFailed || !resume)) {
        startFailed = true;
        throw "PostgreSQL amemo не запустился: pg_ctl: could not start server\nЖурнал — C:\\Users\\anna\\amemo-data\\pg\\log";
      }
    },
    drafts: {
      async list(): Promise<DeviceEntry[]> {
        return [...deviceDrafts.values()]
          .sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? ""))
          .map((d) => ({ ...d, file: `${d.id}.json`, state: "pending" }));
      },
      async save(draft) {
        await wait(50);
        const saved: DeviceDraft = { v: 1, ...draft, updated: new Date().toISOString() };
        deviceDrafts.set(draft.id, saved);
        return saved;
      },
    },
    window: { minimize() {}, toggleMaximize() {}, close() {} },
  };
}
