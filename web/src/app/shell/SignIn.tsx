import { Button, Dropdown, Label } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { auth, useAuthNeeded } from "../../api/auth";
import { draftFile, editorUnsaved, type LeftDraft, leftDrafts } from "../../features/write/drafts";
import { Check } from "../../ui/Check";
import { Field, type Wrong } from "../../ui/Field";
import { Icon } from "../../ui/icons";
import { useCopy } from "../../ui/useCopy";

/** «Вход»: служба ответила 401 — нужен ключ доступа, его даёт владелец (amemo token create). Поверх интерфейса,
 * пока не войдёте; после входа запросы повторяются. */
export function SignIn() {
  const { t } = useTranslation();
  const needed = useAuthNeeded();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(false);
  // ключ уже ввели, а вход снова нужен — значит, не подошёл (отозван или опечатка)
  const [rejected, setRejected] = useState<Wrong | null>(null);
  // an editor with unsaved text stays usable: the sign-in waits in a corner and takes no focus from it
  const aside = needed && editorUnsaved();
  useEffect(() => {
    if (needed && !aside) input.current?.focus();
  }, [needed, aside]);
  if (!needed) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setRejected({ text: t("signin.rejected") });
    auth.set(value, remember);
    setValue("");
    void qc.invalidateQueries();
  };
  const content = (
    <>
      <form className="signin__box" onSubmit={submit}>
        <h1 id="signin-title" className="title">
          {t("signin.title")}
        </h1>
        {aside && <p className="muted">{t("signin.text_here")}</p>}
        {/* a field told that it is wrong takes the focus: not from the editor */}
        <Field label={t("signin.token")} wrong={aside ? null : rejected}>
          {(field) => (
            <>
              <input
                {...field}
                ref={input}
                className="fld"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  setRejected(null);
                }}
              />
              {!aside && !rejected && <p className="muted">{t("signin.why")}</p>}
              {aside && rejected && (
                <p className="fielderr" role="alert">
                  {rejected.text}
                </p>
              )}
            </>
          )}
        </Field>
        <Check className="chk" checked={remember} onChange={(on) => setRemember(on)}>
          {t("signin.remember")}
        </Check>
        <div className="signin__foot">
          <Button size="sm" type="submit" isDisabled={!value.trim()}>
            {t("signin.enter")}
          </Button>
        </div>
      </form>
      {!aside && <LeftDrafts />}
    </>
  );
  // an editor with unsaved text: a plain region in the corner; otherwise the sign-in covers the app
  return aside ? (
    <section className="signin signin--aside" aria-labelledby="signin-title">
      {content}
    </section>
  ) : (
    <div className="signin" role="dialog" aria-modal="true" aria-labelledby="signin-title">
      {content}
    </div>
  );
}

/** A file in the downloads, made in the browser: the draft needs no service. */
function download(name: string, text: string) {
  const href = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = href;
  a.download = draftFile(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** Drafts still in this browser (unsaved text): copied without signing in, a file of one is under ⋯. Nothing is
 * removed. */
function LeftDrafts() {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("signin.copy_failed"));
  const [list] = useState<LeftDraft[]>(leftDrafts);
  if (!list.length) return null;
  return (
    <section className="signin__box signin__drafts" aria-labelledby="signin-drafts">
      <h2 id="signin-drafts" className="title">
        {t("signin.drafts")}
      </h2>
      <ul>
        {list.map((d) => {
          const name = d.name || t("signin.untitled");
          return (
            <li key={d.key}>
              <span className="signin__name">{name}</span>
              <Button size="sm" variant="secondary" onPress={() => void copy(d.text, t("signin.copied"))}>
                {t("signin.copy")}
              </Button>
              <Dropdown>
                <Button isIconOnly size="sm" variant="ghost" aria-label={t("record.more")}>
                  <Icon name="more" />
                </Button>
                <Dropdown.Popover>
                  <Dropdown.Menu onAction={() => download(d.name, d.text)}>
                    <Dropdown.Item id="download" textValue={t("signin.download")}>
                      <Label>{t("signin.download")}</Label>
                    </Dropdown.Item>
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>
            </li>
          );
        })}
      </ul>
      <span role="status" className="muted">
        {message}
      </span>
    </section>
  );
}
