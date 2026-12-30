// Small marks of team crystals: the state of the exchange as one icon with its sentence in the tooltip, and the state
// of a record (not sent, waits for the server, not accepted, divergence, not on the server) as an icon and a word.
// A refusal is told in our words by the code of the server; its own text stands behind «Подробнее».
import { Focusable } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { TAIL } from "../../api/issues";
import type { SyncRecord } from "../../api/queries/team";
import { Tip } from "../../ui/IconButton";
import { Sign } from "../../ui/InfoTip";
import { Icon, type IconName } from "../../ui/icons";
import { type LinkState, LOOK } from "./state";
import { readable, stateText } from "./words";
import "./record-i18n/load";
import "./team.css";

/** The state of the exchange: one focusable icon; its sentence is the accessible name and the tooltip. */
export function StateIcon({ state }: { state: LinkState }) {
  const { t } = useTranslation();
  const [icon, tone] = LOOK[state];
  const text = stateText(t, state);
  return (
    <Tip text={text} placement="top">
      <Focusable>
        <span
          role="img"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable only to open the tooltip from the keyboard
          tabIndex={0}
          aria-label={text}
          className="teamstate"
          data-tone={tone}
          data-state={state}
        >
          <Icon name={icon} className={state === "exchanging" ? "teamdlg__spin" : undefined} />
        </span>
      </Focusable>
    </Tip>
  );
}

const RECORD: Record<SyncRecord["state"], [IconName | "fault", "wait" | "bad"]> = {
  unsent: ["upload", "wait"],
  sent: ["clock", "wait"],
  rejected: ["fault", "bad"],
  diverged: ["merge", "bad"],
  lost: ["warn", "bad"],
  file_left: ["file", "wait"],
};

type T = (k: string, o?: Record<string, unknown>) => string;

/** What is wrong by the code of the server: the exchange has codes of its own, the others are those of the check. */
const codeWords = (t: T, code: string) =>
  t(`team.refused.${code}`, { defaultValue: "" }) || t(`issue.code.${code}`, { defaultValue: "" });

/** Why the server refused a record. words — our sentences for the codes we know; raw — what it wrote itself, where we
 * have no words for its code or its text names the very field or file. */
export function refusal(t: T, rec: SyncRecord): { words: string; raw: string } {
  const words = new Set<string>();
  const raw = new Set<string>();
  let schema = "";
  for (const { code, message } of rec.issues ?? [{ code: "", message: rec.reason ?? "" }]) {
    // the rule of a form is a sentence of its author, in the language of the reader
    const rule = ["template", "ucum"].includes(code) && !!message && readable(message);
    const own = rule ? message : code && codeWords(t, code);
    if (own) {
      const sentence = /[.!?]$/.test(own) ? own : `${own}.`;
      if (code === "schema") schema = sentence;
      else words.add(sentence);
    }
    if (message && !rule && (!own || TAIL.has(code))) raw.add(message);
  }
  return { words: [...words].join(" ") || schema, raw: [...raw].join("\n") };
}

/** The tooltip sentence of a record state. */
export function recordTip(t: T, rec: SyncRecord): string {
  if (rec.state === "rejected") return refusal(t, rec).words || t("team.record.rejected_plain");
  if (rec.state === "lost") return t("team.record.server_missing");
  if (rec.state === "file_left") return t("team.record.file_left_tip", { files: rec.reason ?? "" });
  return t(`team.record.${rec.state}_tip`);
}

/** The mark beside the sentence of the record's state. */
export function RecordMark({ rec }: { rec: SyncRecord }) {
  const { t } = useTranslation();
  const [icon, tone] = RECORD[rec.state];
  const word = t(`team.record.${rec.state}`);
  const tip = recordTip(t, rec);
  return (
    <Tip text={tip} placement="top">
      <Focusable>
        <span
          role="img"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable only to open the tooltip from the keyboard
          tabIndex={0}
          aria-label={`${word}. ${tip}`}
          className="recmark"
          data-tone={tone}
          data-state={rec.state}
        >
          {icon === "fault" ? <Sign /> : <Icon name={icon} size={14} />}
        </span>
      </Focusable>
    </Tip>
  );
}
