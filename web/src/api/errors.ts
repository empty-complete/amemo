import { i18n } from "../app/i18n";
import { russian } from "./issues";
import type { components } from "./schema";

type Problem = components["schemas"]["Problem"];
export type CheckIssue = components["schemas"]["CheckIssue"];

/** Заголовок ошибки на языке интерфейса (словарь error.*): по code ответа problem+json — точнее, чем по статусу
 * (503 бывает и «нет службы», и «не уложилась»); кода в словаре нет — по статусу. Ответ вовсе без code — не от
 * службы amemo: его собственный заголовок (fallback) точнее общего по статусу. */
export function problemTitle(code: string | undefined, status: number, fallback?: string): string {
  const byCode = code ? i18n.t(`error.code.${code}`, { defaultValue: "" }) : "";
  const byStatus = i18n.t(`error.status.${status}`, { defaultValue: "" });
  return byCode || (code ? byStatus || fallback : fallback || byStatus) || i18n.t("error.unknown");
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
      // a refusal of a cloud server (extension server): the role there, not «only for a person»
      const role = p.code === "forbidden" && typeof extra.server === "string";
      return new ApiError(
        p.status ?? res.status,
        role ? i18n.t("error.code.role_forbidden") : problemTitle(p.code, p.status ?? res.status, p.title),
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

/** Текст ошибки службы для экрана. Подробности служба пишет по-английски — их читают агенты и журналы, — поэтому
 * в русском интерфейсе впереди идёт заголовок по коду на русском, за ним подробность службы как есть. Подробность
 * уже по-русски (служба прежней версии) или интерфейс английский — она одна. */
export function problemText(err: ApiError): string {
  const text = plainText(err);
  // a file that moved was looked for, but a limit stopped the search: it may still lie somewhere
  return err.extra.cut === true ? `${text.replace(/\.$/, "")}. ${i18n.t("error.partly")}` : text;
}

function plainText(err: ApiError): string {
  // a refused note names the rules it breaks (problem extension rules), in the language of the screen
  const rules = Array.isArray(err.extra.rules)
    ? err.extra.rules
        .map((r) => i18n.t(`dialogue.note_rule.${String(r)}`, { defaultValue: "" }))
        .filter(Boolean)
    : [];
  if (rules.length) return `${err.title.replace(/[.!?]$/, "")}: ${rules.join("; ")}.`;
  // подробность Каталиста — тот же код словами («api account required»): заголовка по коду достаточно, но только
  // когда у кода есть свой текст; иначе заголовок общий по статусу («Уже решено») и без подробности вводит в заблуждение
  // текст кода — целое предложение («…в «Настройки → Каталист».»): он и есть ответ, английская подробность после
  // него («.: the owner turned off…») только мешает — и в английском интерфейсе показывается он, а не подробность
  const words = err.code && err.detail === err.code.replaceAll("_", " ");
  const own = !!err.code && i18n.exists(`error.code.${err.code}`);
  // no answer at all: the detail is the browser's own («Failed to fetch»), it tells the person nothing
  if (!err.detail || err.status === 0 || (own && (words || /[.!?]$/.test(err.title)))) return err.title;
  if (i18n.language !== "ru" || russian(err.detail)) return err.detail;
  return `${err.title}: ${err.detail}`;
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
