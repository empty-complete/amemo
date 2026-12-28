// «12 слов»: the password of the saved key, then the words with numbers and the id, then three of them written back.
// The window changes nothing, before «Готово» or after: the key stays locked, the file stays good.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { ApiError } from "../../../api/errors";
import { Row } from "../Row";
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
  const ready = shown?.check.every((n) => answers[String(n)]?.trim());
  const check = async () => {
    if (!win || !shown || !ready || busy) return;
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
  return (
    <KeyDialog
      title={t(step === "check" ? "identity.words_check" : "identity.words_title")}
      guard={password || Object.values(answers).some(Boolean) ? t("identity.lose_text") : undefined}
      busy={busy}
      onClose={onClose}
      actions={(cancel) => (
        <>
          <Button size="sm" variant="ghost" onPress={cancel} isDisabled={busy}>
            {t("identity.cancel")}
          </Button>
          {step === "password" && (
            <Button size="sm" isPending={busy} isDisabled={!password} onPress={() => void open()}>
              {t("identity.next")}
            </Button>
          )}
          {step === "words" && (
            <Button size="sm" onPress={() => setStep("check")}>
              {t("identity.written")}
            </Button>
          )}
          {step === "check" && (
            <Button size="sm" isPending={busy} isDisabled={!ready} onPress={() => void check()}>
              {t("identity.check_words")}
            </Button>
          )}
        </>
      )}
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
          <ol className="keydlg__words">
            {shown.words.map((word, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a word may repeat; its number is what it is
              <li key={i}>
                <span>{i + 1}</span>
                {word}
              </li>
            ))}
          </ol>
          <Row label={t("identity.words_number")} info={t("identity.words_write")}>
            <span className="keydlg__id">{shown.shown}</span>
          </Row>
        </>
      )}
      {step === "check" && shown && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
        >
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
