import { i18n } from "../../app/i18n";
import updates from "../../mocks/fixtures/updates.json";
import en from "./i18n/en.json";
import ru from "./i18n/ru.json";
import { readMessage, type UpdateStatus } from "./updates";
import { type Press, versionRow } from "./version";
import "./i18n/load";

const available: UpdateStatus = { ...updates, channel: "pre", install: "pipx", state: "available" };
const idle: UpdateStatus = {
  ...available,
  state: "idle",
  latest: null,
  checked_at: null,
  message: "Updates have not been checked yet.",
};
const ready: UpdateStatus = {
  ...available,
  state: "ready",
  can_restart: true,
  message: "Update 0.1.0a2 installed. The service will restart when idle.",
};
const failed = "Update check failed: GitHub: HTTP 503. Will retry at the next scheduled check.";
const limited = "Update check failed: GitHub: HTTP 429 (rate limit). Will retry at the next scheduled check.";
const options = { app: false, write: true };
const current = "0.1.0a1";
const offer = "Есть 0.1.0a2";
const restarting = "amemo перезапустится";
const refusal = "Внутренняя ошибка службы.";
const refused = (status: UpdateStatus, action: Press["action"]) => ({
  action,
  button: action,
  status,
  state: "error" as const,
  error: refusal,
});

test("only service messages shown in their own words have translations", () => {
  for (const locale of [ru, en]) {
    expect(Object.keys(locale.updates.msg).sort()).toEqual(["check_limited", "installed_restart"]);
  }
  const lines = [
    "Another amemo process is installing the update.",
    ready.message,
    "amemo was updated to 0.1.0a2",
  ];
  for (const line of lines) expect(readMessage(line)).toEqual({ known: [], raw: "" });
  expect(readMessage(idle.message).known).toEqual([]);
  expect(readMessage("No updates available.").known[0]?.key).toBe("none");
  expect(readMessage(failed).known[0]?.key).toBe("check_failed");
});

test.each([
  [idle, current, "check", "check"],
  [{ ...idle, message: "No updates available." }, "0.1.0a1, последняя", "check", "check"],
  [{ ...idle, state: "checking", message: "Checking for releases." }, "Ищем…", "check", "check"],
  [available, offer, "install", "install"],
  [{ ...available, message: `${available.message}\n${failed}` }, offer, "install", "install"],
  [{ ...available, message: `${available.message}\n${limited}` }, offer, "install", "install"],
  [{ ...available, state: "installing", message: "Installing 0.1.0a2." }, "Ставим…", "install", "install"],
  [ready, restarting, "restart", "restart"],
  [{ ...ready, can_restart: false }, restarting, null, null],
  [
    { ...ready, can_restart: false, message: "Update 0.1.0a2 installed. Restart the service." },
    "0.1.0a2 установлена, перезапустите службу",
    null,
    null,
  ],
  [{ ...available, state: "restarting", message: "Restarting into 0.1.0a2." }, restarting, null, null],
  [{ ...available, install: "docker" }, "Обновите образ", null, null],
] as const)("version row for %j", (s, value, button, action) => {
  const view = versionRow(s, i18n.t, options);
  expect(view).toMatchObject({ value, button, action });
  expect(view.fault).toBeUndefined();
  expect(view.why).toBeUndefined();
});

test.each([
  [idle, refused(idle, "check"), current, "Не проверено", "retry", "check"],
  [available, refused(available, "install"), current, "Не обновилось", "retry", "install"],
  [ready, refused(ready, "restart"), restarting, "Не обновилось", "restart", "restart"],
] as const)("the refusal of %j only retries that step", (s, press, value, fault, button, action) => {
  const view = versionRow(s, i18n.t, { ...options, press });
  expect(view).toMatchObject({ value, fault, why: refusal, button, action });
});

test.each([
  [available, refused(idle, "check"), offer, "install"],
  [available, refused(available, "check"), offer, "install"],
  [ready, refused(available, "install"), restarting, "restart"],
  [idle, refused(ready, "restart"), current, "check"],
] as const)("a later status supersedes the earlier refusal, case %#", (s, press, value, action) => {
  const view = versionRow(s, i18n.t, { ...options, press });
  expect(view).toMatchObject({ value, button: action, action });
  expect(view.fault).toBeUndefined();
  expect(view.why).toBeUndefined();
});

test.each([
  "Update to 0.1.0a2 postponed: PyPI amemo 0.1.0a2: HTTP 503",
  "Check of 0.1.0a2 postponed: the service did not become idle within 30 min",
  "Update to 0.1.0a2 was not installed: amemo --check: the check could not run the migrations " +
    "in one transaction: example.sql: ActiveSqlTransaction: cannot run inside a transaction block",
])("an interrupted installation still has an available release (%s)", (message) => {
  expect(versionRow({ ...available, message }, i18n.t, options)).toMatchObject({
    value: current,
    fault: "Не обновилось",
    why: `Файл не скачался до конца.\nПрежняя версия работает.\n${message}`,
    button: "retry",
    action: "install",
  });
});

test("a diagnostic for a different release warns without offering to retry it", () => {
  const message = "Update to 0.1.0a3 postponed: PyPI amemo 0.1.0a3: HTTP 503";
  expect(versionRow({ ...available, message }, i18n.t, options)).toMatchObject({
    value: offer,
    info: message,
    tone: "warning",
    button: "install",
    action: "install",
  });
});

test("an available release names the backup remedy without the service message", () => {
  const message = "Version 0.1.0a2 is available, but a backup is required: path not found";
  const status = { ...available, message, backup_issue: "no_folder" };
  expect(versionRow(status, i18n.t, options).info).toBe("Проверьте путь к папке бэкапов.");
  expect(readMessage(message).raw).toBe("Сначала сделайте бэкап.");
  const two = readMessage(`${message}\nUpdate check failed: GitHub: HTTP 503.`, "no_folder");
  expect(two).toEqual({
    known: [{ key: "check_failed", v: undefined }],
    raw: "Проверьте путь к папке бэкапов.",
  });
});

test("a rollback uses the service retry operation", () => {
  const reason = "missing web interface build.";
  const status: UpdateStatus = {
    ...available,
    state: "failed",
    message: `Update to 0.1.0a2 failed: ${reason}`,
    rolled_back: { version: "0.1.0a2", reason, by: "service" },
  };
  expect(versionRow(status, i18n.t, options)).toMatchObject({
    value: current,
    fault: "Не обновилось",
    why: `0.1.0a2 не встала: ${reason}`,
    button: "retry",
    action: "retry",
  });
});

test("installing again after a restart failure requires an explicit Update", () => {
  const message = "After restart, amemo is running 0.1.0a1. Expected 0.1.0a2.";
  expect(versionRow({ ...available, state: "failed", message }, i18n.t, options)).toMatchObject({
    value: current,
    fault: "Не обновилось",
    why: message,
    button: "install",
    action: "install",
  });
});

test.each([
  [failed, "Нет связи с сайтом,\nгде лежат обновления."],
  [limited, "GitHub просит подождать, проверим позже"],
])("a failed check without an offer checks again (%s)", (message, why) => {
  expect(versionRow({ ...idle, message }, i18n.t, options)).toMatchObject({
    value: current,
    fault: "Не проверено",
    why,
    button: "retry",
    action: "check",
  });
});
