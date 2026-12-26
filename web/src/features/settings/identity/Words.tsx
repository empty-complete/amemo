// «12 слов»: the password of the saved key, then the words with numbers and the id, then three of them written back.
// The window changes nothing, before «Готово» or after: the key stays locked, the file stays good.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { ApiError } from "../../../api/errors";
import { keyError, withWindow } from "./api";
import { KeyDialog } from "./KeyDialog";

type Shown = { id: string; shown: string; words: string[]; check: number[] };

export function Words({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [win, setWin] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState<Shown | null>(null);
  const [step, setStep] = useState<"password" | "words" | "check">("password");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (!password) return;
    setBusy(true);
    setFailure("");
    try {
      // the value is taken at the press; the check of three words uses the same one
      let used = "";
      const result = await withWindow("words", async (value) => {
        used = value;
        return data(await api.POST("/identity/words", { body: { window: value, opener: { password } } }));
      });
      setWin(used);
      setShown(result);
      setPassword("");
      setStep("words");
    } catch (e) {
      setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const check = async () => {
    if (!win || !shown) return;
    setBusy(true);
    setFailure("");
    try {
      const result = data(await api.POST("/identity/words/check", { body: { window: win, words: answers } }));
      if (result.ok) onClose();
      else setFailure(t("identity.word_wrong", { n: result.n }));
    } catch (e) {
      if (e instanceof ApiError && e.code === "window") {
        // the ten minutes ran out while the words were written down: the three words died with the value; the
        // password step again, without a line
        setShown(null);
        setAnswers({});
        setStep("password");
      } else setFailure(keyError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const [a, b, c] = shown?.check ?? [];
  return (
    <KeyDialog
      title={t("identity.words")}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
            {t("identity.cancel")}
          </Button>
          {step === "password" && (
            <Button size="sm" isPending={busy} isDisabled={!password} onPress={() => void open()}>
              {t("identity.next")}
            </Button>
          )}
          {step === "words" && (
            <Button size="sm" onPress={() => setStep("check")}>
              {t("identity.next")}
            </Button>
          )}
          {step === "check" && (
            <Button size="sm" isPending={busy} onPress={() => void check()}>
              {t("identity.done")}
            </Button>
          )}
        </>
      }
    >
      {step === "password" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void open();
          }}
        >
          <label>
            {t("identity.password")}
            <input
              className="fld"
              type="password"
              autoComplete="current-password"
              // biome-ignore lint/a11y/noAutofocus: the window opens on the person's press; the password comes first
              autoFocus
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setFailure("");
              }}
            />
          </label>
        </form>
      )}
      {step === "words" && shown && (
        <>
          <p className="keydlg__id">Id: {shown.shown}</p>
          <ol className="keydlg__words">
            {shown.words.map((word, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a word may repeat; its number is what it is
              <li key={i}>
                <span>{i + 1}</span>
                {word}
              </li>
            ))}
          </ol>
          <p>{t("identity.words_write")}</p>
        </>
      )}
      {step === "check" && shown && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
        >
          <p>{t("identity.words_check", { a, b, c })}</p>
          {shown.check.map((n, i) => (
            <label key={n}>
              {t("identity.word_n", { n })}
              <input
                className="fld"
                autoComplete="off"
                spellCheck={false}
                // biome-ignore lint/a11y/noAutofocus: the first of the three fields after «Дальше»
                autoFocus={i === 0}
                value={answers[String(n)] ?? ""}
                onChange={(e) => {
                  setAnswers({ ...answers, [String(n)]: e.target.value });
                  setFailure("");
                }}
              />
            </label>
          ))}
          <button type="submit" hidden />
        </form>
      )}
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
    </KeyDialog>
  );
}
