// «Ввести ключ»: a key file with its password, or the 12 words. The window shows whose key it is and how many records
// at once; «Подключить» is the yes. Nothing is written before it; the only separate question is «Это вы?» about the
// records of another key (spec 2026-12-24-amemo-person-keys-design, «Окно «Ввести ключ»»). At the first launch it also
// takes the link of another computer (EnterLink).
import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { ApiError } from "../../../api/errors";
import { remoteApi } from "../../../api/queries/team";
import { SelectionPill } from "../../../ui/amorph/SelectionPill";
import {
  type Identity,
  isStale,
  type KeyFound,
  type KeyOpener,
  keyError,
  MIN_PASSWORD,
  shownId,
  withWindow,
} from "./api";
import { useLink } from "./EnterLink";
import { KeyDialog } from "./KeyDialog";

type File = { text: string; id: string };
type Join = NonNullable<KeyFound["join"]>[number];
/** what «Подключить» of a crystal of the file gave: connected, the server waits for the administrator (restored),
 * no connection, access closed, the clock of this computer is wrong, or the file must be opened again (its ten minutes
 * ran out) */
type Outcome = "done" | "admin" | "no_link" | "closed" | "clock" | "again";

export function outcomeOf(e: unknown): Outcome {
  if (!(e instanceof ApiError)) return "no_link";
  if (e.code === "restored") return "admin";
  if (e.code === "address_unknown") return "again";
  if (e.code === "proof_invalid" && e.extra.reason === "clock") return "clock";
  if (e.code === "unreachable" || e.code === "bad_answer" || e.status >= 500) return "no_link";
  return "closed";
}

export function EnterKey({
  link = false,
  personal,
  hasKey,
  unsaved = false,
  onClose,
  onDone,
}: {
  /** the first launch: nothing is connected yet, so the link of another computer is the first way */
  link?: boolean;
  /** personal records here: a server page cannot know this number */
  personal: number;
  /** a key of this person is here: «Без пароля» can put the id of a file into «Раньше» */
  hasKey: boolean;
  unsaved?: boolean;
  onClose: () => void;
  /** null — the Profile was out of date (a key made or changed elsewhere): read it again */
  onDone: (next: Identity | null, line: string) => void;
}) {
  const { t } = useTranslation();
  // the one-time value: taken at the first press or check, kept for the next ones, renewed when it ran out
  const win = useRef<string | null>(null);
  const [mode, setMode] = useState<"link" | "file" | "words">(link ? "link" : "file");
  const joining = useLink();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [words, setWords] = useState("");
  const [own, setOwn] = useState("");
  const [found, setFound] = useState<KeyFound | null>(null);
  const [failure, setFailure] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  // after the key was written: the crystals of the file, a row each with «Подключить» (net-10)
  const [joined, setJoined] = useState<{ rows: Join[]; identity: Identity; line: string } | null>(null);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome | "busy">>({});
  const picker = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // the same opener is not checked twice (Enter, then leaving the field): a wrong password counts once
  const asked = useRef("");
  // one quiet check at a time; the text in the field now, for a timer armed again after it
  const quiet = useRef(false);
  const typed = useRef("");
  // which file the window holds: an answer about the file before is not shown for this one
  const which = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  /** what to check: the text that is in the field now (`text`), not the one of the render that armed a timer */
  const opener = (text?: string): KeyOpener | null => {
    if (mode === "link") return null;
    if (mode === "words") return words.trim() ? { words } : null;
    const value = text ?? password;
    return file && value ? { file: file.text, password: value } : null;
  };
  const later = (value: string) => {
    typed.current = value;
    clearTimeout(timer.current);
    if ([...value].length >= MIN_PASSWORD)
      timer.current = setTimeout(() => void ask({ quiet: true }, typed.current), 1000);
  };
  const ask = async (extra: { yes?: boolean; quiet?: boolean; without?: boolean } = {}, text?: string) => {
    const what = extra.without && file ? { file: file.text } : opener(text);
    if (!what) return;
    const key = JSON.stringify(what);
    if (!extra.yes && !extra.without && key === asked.current) return;
    if (extra.quiet && quiet.current) {
      later(typed.current); // a check is running: try again a second after it
      return;
    }
    const of = which.current;
    if (!extra.yes && !extra.without && !extra.quiet) asked.current = key;
    if (extra.quiet) quiet.current = true;
    setBusy(true);
    if (!extra.quiet) setFailure("");
    try {
      const ownOpener = found?.own?.needed && own ? { password: own } : undefined;
      const result = await withWindow(
        "enter",
        async (value) =>
          data(
            await api.POST("/identity/enter", {
              body: { window: value, opener: what, ...(ownOpener ? { own: ownOpener } : {}), ...extra },
            }),
          ),
        win,
      );
      if (extra.yes) win.current = null; // a write spends the value
      if (of !== which.current && !result.done) return;
      setWrong(false);
      if (result.done && result.identity) {
        const doneLine = result.before ? t("identity.result_before", { id: result.before.slice(0, 4) }) : "";
        const rows = result.join ?? [];
        if (rows.some((r) => !r.connected)) setJoined({ rows, identity: result.identity, line: doneLine });
        else onDone(result.identity, doneLine);
        return;
      }
      setFound(result);
    } catch (e) {
      if (of !== which.current) return;
      // a check while the person still types shows no refusal; refused because another one ran — once more
      if (extra.quiet) {
        if (e instanceof ApiError && e.code === "busy") later(typed.current);
        return;
      }
      if (isStale(e)) {
        onDone(null, "");
        return;
      }
      setWrong(e instanceof ApiError && e.code === "wrong_password" && mode === "file");
      setFailure(keyError(e, t));
    } finally {
      if (extra.quiet) quiet.current = false;
      setBusy(false);
    }
  };
  const pick = async (chosen: globalThis.File | undefined) => {
    if (!chosen) return;
    // another file starts anew: its password, the check that waits and «Без пароля» were of the one before
    which.current++;
    clearTimeout(timer.current);
    typed.current = "";
    asked.current = "";
    setPassword("");
    setWrong(false);
    setFound(null);
    setFailure("");
    const text = chosen.size <= 64 * 1024 ? await chosen.text() : "";
    let id = "";
    try {
      id = JSON.parse(text).id;
    } catch {
      /* not JSON: refused below */
    }
    if (!shownId(id)) {
      setFile(null);
      setFailure(t("identity.not_file"));
      return;
    }
    setFile({ text, id });
  };
  /** «Подключить» of one crystal of the file: the login by key at the address the file named */
  const join = async (row: Join) => {
    setOutcomes((o) => ({ ...o, [row.id]: "busy" }));
    let outcome: Outcome = "done";
    try {
      await remoteApi.keyAt(row.url, row.id);
    } catch (e) {
      outcome = outcomeOf(e);
    }
    setOutcomes((o) => ({ ...o, [row.id]: outcome }));
  };
  if (joined) {
    const finish = () => onDone(joined.identity, joined.line);
    return (
      <KeyDialog
        title={t("identity.enter_key")}
        busy={false}
        onClose={finish}
        actions={
          <Button size="sm" onPress={finish}>
            {t("identity.done")}
          </Button>
        }
      >
        <ul className="keydlg__join">
          {joined.rows.map((row) => {
            const got = row.connected ? "done" : outcomes[row.id];
            const crystal = row.name || row.url;
            // no connection or a wrong clock: the same press tries once more
            const press = got === undefined || ["busy", "no_link", "clock"].includes(got);
            return (
              <li key={row.id}>
                <span role="status">
                  {got && got !== "busy" ? t(`identity.join_${got}`, { crystal }) : crystal}
                </span>
                {press && (
                  <Button size="sm" variant="ghost" isPending={got === "busy"} onPress={() => void join(row)}>
                    {t("identity.connect")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </KeyDialog>
    );
  }
  const line = found ? foundLine(found, t) : "";
  const losing = unsaved && !!found && found.case !== "before";
  // the link was taken: what it brought is read even when the window is closed by «Отмена» or a press outside
  const close = () => {
    clearTimeout(timer.current);
    if (joining.taken) onDone(null, "");
    else onClose();
  };
  const tabs = link ? (["link", "file", "words"] as const) : (["file", "words"] as const);
  return (
    <KeyDialog
      title={t(link ? "identity.enter_have" : "identity.enter_key")}
      busy={busy || joining.busy}
      guard={password || own || words ? t("identity.lose_text") : undefined}
      onClose={close}
      actions={(cancel) =>
        mode === "link" ? (
          joining.actions(cancel)
        ) : found?.case === "is_you" ? (
          <>
            <Button size="sm" variant="ghost" onPress={cancel} isDisabled={busy}>
              {t("identity.no")}
            </Button>
            <Button
              size="sm"
              variant={losing ? "danger" : "primary"}
              isPending={busy}
              onPress={() => void ask({ yes: true })}
            >
              {t("identity.yes")}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" onPress={cancel} isDisabled={busy}>
              {t("identity.cancel")}
            </Button>
            {wrong && hasKey && (
              <Button
                size="sm"
                variant="ghost"
                isDisabled={busy}
                onPress={() => void ask({ without: true, yes: true })}
              >
                {t("identity.without")}
              </Button>
            )}
            <Button
              size="sm"
              isPending={busy}
              variant={losing ? "danger" : "primary"}
              isDisabled={!found || (!!found.own?.needed && !own)}
              onPress={() => void ask({ yes: true })}
            >
              {t("identity.connect")}
            </Button>
          </>
        )
      }
    >
      {!link && <p className="muted">{t("identity.only_own", { count: personal })}</p>}
      <div className="keydlg__tabs">
        <SelectionPill className="chosen-mark" selected={mode} among={tabs.join(" ")} />
        {tabs.map((tab) => (
          <Button
            key={tab}
            data-pill-key={tab}
            size="sm"
            variant={mode === tab ? "primary" : "ghost"}
            aria-pressed={mode === tab}
            isDisabled={joining.busy}
            onPress={() => {
              if (tab === mode) return;
              setMode(tab);
              setFound(null);
              setFailure("");
            }}
          >
            {t(`identity.${tab}`)}
          </Button>
        ))}
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label={t("identity.key_file")}
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            e.target.value = ""; // the same file chosen again is a choice too
          }}
        />
      </div>
      {mode === "link" && joining.body}
      {/* the tab only switches the mode: the picker opens from its own button */}
      {mode === "file" && (
        <Button size="sm" variant="outline" className="keydlg__pick" onPress={() => picker.current?.click()}>
          {t("identity.choose_file")}
        </Button>
      )}
      {mode === "file" && file && (
        <>
          <p className="keydlg__id">{shownId(file.id)}</p>
          <label>
            {t("identity.password")}
            <input
              className="fld"
              type="password"
              autoComplete="current-password"
              // biome-ignore lint/a11y/noAutofocus: the password comes right after the file is chosen
              autoFocus
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setFound(null);
                setFailure("");
                later(e.target.value);
              }}
              onPaste={(e) => {
                const field = e.currentTarget; // after the paste the field holds the new text: check that
                setTimeout(() => void ask({}, field.value), 0);
              }}
              onBlur={() => void ask()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void ask();
                }
              }}
            />
          </label>
        </>
      )}
      {mode === "words" && (
        <label>
          {t("identity.words")}
          <textarea
            className="fld"
            rows={3}
            spellCheck={false}
            autoComplete="off"
            // biome-ignore lint/a11y/noAutofocus: the field opens on the person's press
            autoFocus
            value={words}
            onChange={(e) => {
              setWords(e.target.value);
              setFound(null);
              setFailure("");
            }}
            onBlur={() => void ask()}
          />
        </label>
      )}
      {line && <p role="status">{line}</p>}
      {losing && <p>{t("identity.unsaved")}</p>}
      {found?.own?.needed && (
        <label>
          {t("identity.password_of", { id: (found.own.shown ?? "").slice(0, 4) })}
          <input
            className="fld"
            type="password"
            autoComplete="current-password"
            value={own}
            onChange={(e) => setOwn(e.target.value)}
          />
        </label>
      )}
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
    </KeyDialog>
  );
}

/** «Id K7QF-… · Анна · 412 записей»; a part that is not known (no name, no records) is left out, not shown empty.
 * The crystals of a key file get their rows with «Подключить» after the key is written. */
function foundLine(found: KeyFound, t: (key: string, o?: Record<string, unknown>) => string): string {
  const id = found.shown;
  const name = found.name ?? "";
  if (found.case === "is_you") return t("identity.is_you", { name, count: found.count ?? 0 });
  if (found.case === "yours") return t("identity.yours", { id });
  if (found.case === "before") return t("identity.result_before", { id: id.slice(0, 4) });
  return [t("identity.found", { id }), name, found.count ? t("identity.records", { count: found.count }) : ""]
    .filter(Boolean)
    .join(" · ");
}
