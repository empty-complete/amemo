import { i18n } from "../app/i18n";
import { type LangLike, pickText } from "../ui/lang";
import { rejectedText } from "./issues";
import type { components } from "./schema";

type Problem = components["schemas"]["Problem"];
export type CheckIssue = components["schemas"]["CheckIssue"];

/** Заголовок ошибки на языке интерфейса (словарь error.*): по code ответа problem+json — точнее, чем по статусу
 * (503 бывает и «нет службы», и «не уложилась»). Без перевода — статус или свои слова страницы. */
export function problemTitle(
  code: string | undefined,
  status: number,
  fallback?: string,
  named?: { crystal: string; kind: string },
): string {
  const byCode = code ? i18n.t(`error.code.${code}`, { ...named, defaultValue: "" }) : "";
  const byStatus = i18n.t(`error.status.${status}`, { defaultValue: "" });
  return byCode || byStatus || fallback || i18n.t("error.unknown");
}

/** What the words of a refusal may name: the crystal, and the kind as the screen calls it (without a name, its code).
 * Nothing else of an answer gets into a text. */
function namedIn(extra: Record<string, unknown>): { crystal: string; kind: string } {
  const word = (value: unknown) => (typeof value === "string" ? value : "");
  // vocabularies hold the names in small letters
  const label = pickText(extra.kind_label as LangLike | null | undefined, i18n.language);
  return {
    crystal: word(extra.crystal),
    kind: label.charAt(0).toLocaleUpperCase(i18n.language) + label.slice(1) || word(extra.kind),
  };
}

/** Почему нельзя человеку: reason отказа forbidden → код, чьи слова это говорят. */
const FORBIDDEN: Record<string, string> = { role: "role_forbidden", access: "access_revoked" };

/** Код, по которому отказ берёт слова: forbidden и review_forbidden — это несколько разных причин. Сервер прежней
 * версии reason не присылает: своё amemo помечает его отказ (server), и там причина — роль. */
function wordsCode(code: string | undefined, extra: Record<string, unknown>): string | undefined {
  if (code === "forbidden") {
    const reason = extra.reason ?? (typeof extra.server === "string" ? "role" : "");
    return FORBIDDEN[String(reason)] ?? code;
  }
  // a signature with a wrong time: the clock is to be set right, an update of amemo would not help
  if (code === "proof_invalid" && extra.reason === "clock") return "clock";
  // in a crystal of one's own nobody else adds the kind
  if (code === "kind_missing" && extra.own === true) return "kind_missing_own";
  return code === "review_forbidden" && extra.review === "claimed" ? "review_claimed" : code;
}

/** Ошибка службы в формате problem+json (RFC 9457), разобранная для экрана. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public title: string,
    public detail?: string,
    public code?: string,
    public issues: CheckIssue[] = [],
    /** расширения problem+json по code (у agent_*: client_output, exit_code, note) */
    public extra: Record<string, unknown> = {},
  ) {
    super(detail ?? title);
    this.name = "ApiError";
  }
}

export async function problemFromResponse(res: Response): Promise<ApiError> {
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("json")) {
    try {
      const p = (await res.json()) as Partial<Problem>;
      const {
        type: _t,
        title: _ti,
        status: _s,
        detail: _d,
        code: _c,
        issues: _i,
        warnings: _w,
        ...extra
      } = p as Partial<Problem> & Record<string, unknown>;
      return new ApiError(
        p.status ?? res.status,
        problemTitle(wordsCode(p.code, extra), p.status ?? res.status, undefined, namedIn(extra)),
        p.detail,
        p.code,
        // у check_rejected рядом с ошибками — предупреждения (private_removed и др.): человек видит всё сразу
        [...(p.issues ?? []), ...(p.warnings ?? [])],
        extra,
      );
    } catch {
      // тело не JSON: остаётся ошибка по статусу
    }
  }
  return new ApiError(res.status, problemTitle(undefined, res.status));
}

/** Сеть недоступна вовсе (служба не запущена). */
export function offlineError(cause: unknown): ApiError {
  return new ApiError(0, i18n.t("region.offline"), cause instanceof Error ? cause.message : undefined);
}

/** Подробность остаётся в ApiError. Отказы пишет в журнал сама служба. */
export function problemText(err: ApiError): string {
  const text = plainText(err);
  // a file that moved was looked for, but a limit stopped the search: it may still lie somewhere
  return err.extra.cut === true ? `${text.replace(/\.$/, "")}. ${i18n.t("error.partly")}` : text;
}

/** Старые службы присылали в missing имя пакета, версию и пояснение в скобках. Берём только имя. */
function missingPacks(extra: Record<string, unknown>): string[] {
  const names = extra.pack_names;
  const list = Array.isArray(names) ? names : extra.missing;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    if (typeof item !== "string") return [];
    const name = Array.isArray(names) ? item : item.split(" ")[0];
    return name && /^[a-zA-Z0-9][\w.-]*$/.test(name) ? [name] : [];
  });
}

/** И в отказе, и в состоянии обновления причина одна. */
export function backupText(issue: unknown): string {
  switch (issue) {
    case "no_space":
    case "no_rights":
    case "no_folder":
    case "pg_dump":
    case "no_database":
      return i18n.t(`error.help.${issue}`);
    default:
      return i18n.t("error.code.backup_required");
  }
}

function guidance({ code, extra }: ApiError): string | undefined {
  if (code === "backup_required") return backupText(extra.backup_issue);
  if (code === "update_unsupported") {
    const method = extra.update_method;
    if (method === "docker" || method === "source" || method === "team") {
      return i18n.t(`error.help.${method}`);
    }
  }
  if (code === "bundle_pack_missing") {
    const packs = missingPacks(extra);
    const key = packs.includes("mine") ? "error.help.export_packs" : "error.help.packs";
    if (packs.length) return i18n.t(key, { names: packs.join(", ") });
  }
  if (code === "env_override" && Array.isArray(extra.variables)) {
    const names = extra.variables.filter((v) => typeof v === "string" && /^AMEMO_[A-Z_]+$/.test(v));
    if (names.length) return i18n.t("error.help.variable", { names: names.join(", ") });
  }
  if (code === "settings" && typeof extra.settings_file === "string") {
    const file = extra.settings_file.split(/[\\/]/).at(-1);
    const line = extra.settings_line;
    if (file && !/[\r\n]/.test(file)) {
      if (typeof line === "number" && Number.isSafeInteger(line) && line > 0)
        return i18n.t("error.help.line", { file, line });
      return i18n.t("error.help.file", { file });
    }
  }
  const language = extra.ocr_language;
  if (code === "download_failed" && typeof language === "string" && /^[a-z_]{3,}$/.test(language)) {
    return i18n.t("error.help.language", { language });
  }
}

function plainText(err: ApiError): string {
  // a refused note names the rules it breaks (problem extension rules), in the language of the screen
  const rules = Array.isArray(err.extra.rules)
    ? err.extra.rules
        .map((r) => i18n.t(`dialogue.note_rule.${String(r)}`, { defaultValue: "" }))
        .filter(Boolean)
    : [];
  if (rules.length) return `${err.title.replace(/[.!?]$/, "")}: ${rules.join("; ")}.`;
  // no answer at all: the detail is the browser's own («Failed to fetch»), it tells the person nothing
  if (err.status === 0) return err.title;
  // отказ проверки называет замечание: слова «Отклонено проверкой.» без него ничего не говорят
  if (err.code === "check_rejected" && err.issues.length) return rejectedText(err.issues);
  return guidance(err) ?? err.title;
}

/** При чтении страницы без своего объяснения достаточно назвать действие и дать повторить. */
export function readError(err: unknown, fallback = i18n.t("region.read")): string {
  if (err instanceof LocalError) return err.message;
  if (err instanceof ApiError && err.code && i18n.exists(`error.code.${err.code}`)) return problemText(err);
  return fallback;
}

const NO_RIGHT = ["forbidden", "person_required", "local_only", "role_forbidden", "off_in_team"];
/** What helps after a refusal with these words: a new load of the page, nothing (a missing right), or one more
 * try. */
export function cure(text: string): "reload" | "none" | "retry" {
  const says = (code: string) => text === i18n.t(`error.code.${code}`);
  if (says("session_old")) return "reload";
  return NO_RIGHT.some(says) ? "none" : "retry";
}

/** Текст ошибки для человека: что случилось; для обрыва связи — подсказка, что делать. */
/** A mistake found on the page itself (a wrong line, a wrong command): its text is shown as it is, not as «no
 *  connection». */
export class LocalError extends Error {}

export function errorText(err: unknown, offline: string): string {
  if (err instanceof ApiError) return err.status === 0 ? offline : problemText(err);
  if (err instanceof LocalError) return err.message;
  return offline;
}
