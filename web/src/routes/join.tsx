import { Button } from "@heroui/react";
import { createFileRoute } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../api/auth";
import type { components } from "../api/schema";

type Joined = components["schemas"]["TeamJoined"];

export const Route = createFileRoute("/join")({ component: Join });

/** Код приглашения — во фрагменте адреса (https://<адрес>/join#<код>): на сервер он не уходит. Страница забирает
 * его один раз и сразу убирает из адресной строки и истории. */
function takeCode(): string {
  if (typeof window === "undefined") return "";
  const code = decodeURIComponent(window.location.hash.slice(1)).trim();
  if (code) window.history.replaceState(null, "", window.location.pathname);
  return code;
}

/** Принять приглашение сервера команды из браузера: имя → POST /api/v1/join → токен этого браузера. Идентификатор
 * человека выдаёт сервер; страница показывает его для amemo identity adopt. */
function Join() {
  const { t } = useTranslation();
  const [code] = useState(takeCode);
  const [name, setName] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState<Joined | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/join", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ code, name: name.trim(), device: "browser" }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 201) {
        auth.set((body as Joined).token, remember);
        setJoined(body as Joined);
      } else if (body?.code === "invitation_invalid") setError(t("join.invalid"));
      else if (res.status === 429) setError(t("join.too_many"));
      else setError(body?.detail ?? t("join.failed"));
    } catch {
      setError(t("join.failed"));
    } finally {
      setBusy(false);
    }
  };

  if (joined)
    return (
      <main className="signin">
        <div className="signin__box">
          <h1 className="title">{t("join.done", { crystal: joined.crystal.name ?? "" })}</h1>
          <p className="muted">{t("join.role", { role: joined.member.role })}</p>
          <label className="fl">
            <span>{t("join.uid")}</span>
            <input className="fld" readOnly value={joined.member.uid} />
          </label>
          <p className="muted">{t("join.adopt", { uid: joined.member.uid })}</p>
          <label className="fl">
            <span>{t("join.token")}</span>
            <input className="fld" readOnly type="password" value={joined.token} />
          </label>
          <p className="muted">{t("join.token_once")}</p>
          <a className="pillbtn" href="/ui/">
            {t("join.open")}
          </a>
        </div>
      </main>
    );

  return (
    <main className="signin">
      <form className="signin__box" onSubmit={submit}>
        <h1 className="title">{t("join.title")}</h1>
        {code ? (
          <>
            <p className="muted">{t("join.why")}</p>
            {error && (
              <p className="fielderr" role="alert">
                {error}
              </p>
            )}
            <label className="fl">
              <span>{t("join.name")}</span>
              <input
                className="fld"
                autoComplete="name"
                maxLength={200}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="chk">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              {t("signin.remember")}
            </label>
            <Button type="submit" className="pillbtn" isDisabled={!name.trim() || busy}>
              {t("join.enter")}
            </Button>
          </>
        ) : (
          <p className="fielderr" role="alert">
            {t("join.no_code")}
          </p>
        )}
      </form>
    </main>
  );
}
