// «Ввести ключ»: a key file with its password, or the 12 words. The window shows whose key it is and how many records
// at once; «Подключить» is the yes. Nothing is written before it; the only separate question is «Это вы?» about the
// records of another key (spec 2026-12-24-amemo-person-keys-design, «Окно «Ввести ключ»»).
import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { ApiError } from "../../../api/errors";
import {
  type Identity,
  type KeyFound,
  type KeyOpener,
  keyError,
  keyWindow,
  MIN_PASSWORD,
  shownId,
} from "./api";
import { KeyDialog } from "./KeyDialog";

type File = { text: string; id: string };

export function EnterKey({
  personal,
  hasKey,
  onClose,
  onDone,
}: {
  /** personal records here: a server page cannot know this number */
  personal: number;
  /** a key of this person is here: «Без пароля» can put the id of a file into «Раньше» */
  hasKey: boolean;
  onClose: () => void;
  onDone: (next: Identity, line: string) => void;
}) {
  const { t } = useTranslation();
  const [win, setWin] = useState<string | null>(null);
  const [mode, setMode] = useState<"file" | "words">("file");
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [words, setWords] = useState("");
  const [own, setOwn] = useState("");
  const [found, setFound] = useState<KeyFound | null>(null);
  const [failure, setFailure] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // the same opener is not checked twice (Enter, then leaving the field): a wrong password counts once
  const asked = useRef("");
  useEffect(() => {
    keyWindow("enter").then(setWin, (e) => setFailure(keyError(e, t)));
    return () => clearTimeout(timer.current);
  }, [t]);
  const opener = (): KeyOpener | null =>
    mode === "words"
      ? words.trim()
        ? { words }
        : null
      : file && password
        ? { file: file.text, password }
        : null;
  const ask = async (extra: { yes?: boolean; quiet?: boolean; without?: boolean } = {}) => {
    const what = extra.without && file ? { file: file.text } : opener();
    if (!win || !what) return;
    const key = JSON.stringify(what);
    if (!extra.yes && !extra.without && key === asked.current) return;
    if (!extra.yes && !extra.without && !extra.quiet) asked.current = key;
    setBusy(true);
    if (!extra.quiet) setFailure("");
    try {
      const ownOpener = found?.own?.needed && own ? { password: own } : undefined;
      const result = data(
        await api.POST("/identity/enter", {
          body: { window: win, opener: what, ...(ownOpener ? { own: ownOpener } : {}), ...extra },
        }),
      );
      setWrong(false);
      if (result.done && result.identity) {
        onDone(
          result.identity,
          result.before ? t("identity.result_before", { id: result.before.slice(0, 4) }) : "",
        );
        return;
      }
      setFound(result);
    } catch (e) {
      // a check while the person still types shows no refusal
      if (extra.quiet) return;
      setWrong(e instanceof ApiError && e.code === "wrong_password" && mode === "file");
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const later = (value: string) => {
    clearTimeout(timer.current);
    if ([...value].length >= MIN_PASSWORD) timer.current = setTimeout(() => void ask({ quiet: true }), 1000);
  };
  const pick = async (chosen: globalThis.File | undefined) => {
    setFound(null);
    setFailure("");
    if (!chosen) return;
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
  const line = found ? foundLine(found, t) : "";
  return (
    <KeyDialog
      title={t("identity.enter_key")}
      busy={busy}
      onClose={onClose}
      actions={
        found?.case === "is_you" ? (
          <>
            <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
              {t("identity.no")}
            </Button>
            <Button size="sm" isPending={busy} onPress={() => void ask({ yes: true })}>
              {t("identity.yes")}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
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
              isDisabled={!found || (!!found.own?.needed && !own)}
              onPress={() => void ask({ yes: true })}
            >
              {t("identity.connect")}
            </Button>
          </>
        )
      }
    >
      <p className="muted">{t("identity.only_own", { count: personal })}</p>
      <div className="keydlg__tabs">
        <Button
          size="sm"
          variant={mode === "file" ? "primary" : "ghost"}
          onPress={() => {
            setMode("file");
            setFound(null);
            picker.current?.click();
          }}
        >
          {t("identity.file")}
        </Button>
        <Button
          size="sm"
          variant={mode === "words" ? "primary" : "ghost"}
          onPress={() => {
            setMode("words");
            setFound(null);
            setFailure("");
          }}
        >
          {t("identity.words")}
        </Button>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label={t("identity.key_file")}
          onChange={(e) => void pick(e.target.files?.[0])}
        />
      </div>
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
              onPaste={() => setTimeout(() => void ask(), 0)}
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
      {found?.case === "connect" && (found.crystals ?? []).length > 0 && (
        <ul className="muted">
          {(found.crystals ?? []).map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )}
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

function foundLine(found: KeyFound, t: (key: string, o?: Record<string, unknown>) => string): string {
  const id = found.shown;
  const name = found.name ?? "";
  if (found.case === "is_you") return t("identity.is_you", { name, count: found.count ?? 0 });
  if (found.case === "yours") return t("identity.yours", { id });
  if (found.case === "before") return t("identity.result_before", { id: id.slice(0, 4) });
  return found.count
    ? t("identity.found", { id, name, count: found.count })
    : t("identity.found", { id, name });
}
