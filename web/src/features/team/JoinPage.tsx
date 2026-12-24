import { Button } from "@heroui/react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";

type Joined = components["schemas"]["TeamJoined"];

/** Код приглашения — во фрагменте адреса (https://<адрес>/join#<код>): на сервер он не уходит. Страница забирает
 * его один раз и сразу убирает из адресной строки и истории. */
export function takeCode(): string {
  if (typeof window === "undefined") return "";
  const raw = window.location.hash.slice(1);
  if (raw) window.history.replaceState(null, "", window.location.pathname + window.location.search);
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim(); // испорченный фрагмент (#%E0) — как есть: сервер ответит «приглашение не подходит»
  }
}

const KEPT = "amemo.join";

/** Код и идентификатор этого входа на время сессии вкладки. Идентификатор делается один раз и уходит с каждой
 * попыткой: если ответ сервера не дошёл, повтор тем же кодом получает новый токен (правило повтора сервера), а не
 * отказ. Перезагрузка страницы, где фрагмента уже нет, берёт код отсюда. */
export function takeJoin(): { code: string; uid: string } {
  const fresh = takeCode();
  let kept: { code?: unknown; uid?: unknown } | null = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "null");
  } catch {
    kept = null;
  }
  const code = fresh || (typeof kept?.code === "string" ? kept.code : "");
  const uid = kept?.code === code && typeof kept?.uid === "string" ? kept.uid : crypto.randomUUID();
  if (code)
    try {
      sessionStorage.setItem(KEPT, JSON.stringify({ code, uid }));
    } catch {
      // хранилище закрыто: повтор после потерянного ответа не сработает, вход — как раньше
    }
  return { code, uid };
}

/** Принять приглашение сервера команды из браузера: имя → POST /api/v1/join → токен этого браузера. Идентификатор
 * человека делает страница (takeJoin); она показывает его для amemo identity adopt. */
export function JoinPage() {
  const { t } = useTranslation();
  const [{ code, uid }] = useState(takeJoin);
  const [name, setName] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState<Joined | null>(null);
  const [copied, setCopied] = useState(false);
  // токен остаётся скрытым (поле пароля), а из поля пароля браузер не копирует — копирование кнопкой
  const copy = async (token: string) => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const refusal = (status: number, body: { code?: string; detail?: string } | null) => {
    if (body?.code === "invitation_invalid") return t("join.invalid");
    if (body?.code === "identity_mismatch") return t("join.not_yours");
    if (status === 429) return t("join.too_many");
    return body?.detail ?? t("join.failed");
  };

  const post = async (path: string, payload: Record<string, unknown>) => {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      // сначала — что это за приглашение: у приглашения устройства (второе устройство, возвращение исключённого)
      // идентификатор — участника, и сделанный здесь не посылается; у обычного он нужен для повтора входа
      const seen = await post("/api/v1/join/preview", { code, uid, device: "browser" });
      if (seen.status !== 200) {
        setError(refusal(seen.status, seen.body));
        return;
      }
      const forMember = seen.body?.device === true;
      const { status, body } = await post("/api/v1/join", {
        code,
        name: name.trim(),
        device: "browser",
        ...(forMember ? {} : { uid }),
      });
      if (status === 201) {
        auth.set((body as Joined).token, remember);
        try {
          sessionStorage.removeItem(KEPT); // код потрачен
        } catch {
          // хранилище закрыто: нечего убирать
        }
        setJoined(body as Joined);
      } else setError(refusal(status, body));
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
          <p className="muted">{t("join.role", { role: t(`join.roles.${joined.member.role}`) })}</p>
          <label className="fl">
            <span>{t("join.uid")}</span>
            <input className="fld" readOnly value={joined.member.uid} />
          </label>
          <p className="muted">{t("join.adopt", { uid: joined.member.uid })}</p>
          <label className="fl">
            <span>{t("join.token")}</span>
            <input className="fld" readOnly type="password" value={joined.token} />
          </label>
          <Button type="button" className="pillbtn" onPress={() => void copy(joined.token)}>
            {copied ? t("join.copied") : t("join.copy")}
          </Button>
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
            <Check checked={remember} onChange={setRemember}>
              {t("signin.remember")}
            </Check>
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
