import { Button } from "@heroui/react";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { Icon } from "../../ui/icons";

type Joined = components["schemas"]["TeamJoined"];
type Seen = components["schemas"]["TeamInvitationPreview"];

/** Своя служба amemo на этом компьютере: «Открыть в amemo» ведёт туда с ссылкой во фрагменте (#open=). */
export const OWN_SERVICE = "http://127.0.0.1:8767";

/** Код приглашения — во фрагменте адреса (https://<адрес>/join#<код>): на сервер он не уходит. Страница забирает
 * его один раз и сразу убирает из адресной строки и истории. */
export function takeCode(): string {
  if (typeof window === "undefined") return "";
  const raw = window.location.hash.slice(1);
  if (raw) window.history.replaceState(null, "", window.location.pathname + window.location.search);
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim(); // испорченный фрагмент (#%E0) — как есть: сервер ответит «ссылка не действует»
  }
}

const KEPT = "amemo.join";
const DEVICE = "amemo.join.device";

/** Код этого входа на время сессии вкладки: перезагрузка страницы, где фрагмента уже нет, берёт его отсюда. uid
 * страница не делает: его выдаёт сервер, а повтор после потерянного ответа он узнаёт по коду и устройству. */
export function takeJoin(): string {
  const fresh = takeCode();
  let kept = "";
  try {
    kept = sessionStorage.getItem(KEPT) ?? "";
  } catch {
    kept = "";
  }
  const code = fresh || kept;
  if (code)
    try {
      sessionStorage.setItem(KEPT, code);
    } catch {
      // хранилище закрыто: после перезагрузки ссылку откроют ещё раз
    }
  return code;
}

/** Название этого браузера для сервера: «Браузер · » и шесть случайных знаков, одни и те же в этом браузере — по
 * ним сервер узнаёт повтор входа, если ответ не дошёл («Доступ», «Повтор входа»). */
export function browserDevice(): string {
  const fresh = `Браузер · ${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
  try {
    const kept = localStorage.getItem(DEVICE);
    if (kept && /^Браузер · [a-z0-9]{6}$/.test(kept)) return kept;
    localStorage.setItem(DEVICE, fresh);
  } catch {
    // хранилище закрыто: повтор после потерянного ответа не узнается, вход — как обычно
  }
  return fresh;
}

type Refusal = "invalid" | "too_many" | "tomorrow" | "failed" | "not_yours" | "bad_name" | "hidden";

/** Отказ сервера словами страницы: неверный, истёкший и использованный код неотличимы. Приглашение для человека
 * (identity_mismatch) берут в своём amemo; имя, которое сервер не принял (400), — слово об имени; «Нет связи» —
 * только сеть и 5xx. */
function refused(status: number, body: { code?: string } | null, wait: string | null): Refusal {
  if (body?.code === "identity_mismatch") return "not_yours";
  if (body?.code === "invitation_invalid" || status === 403) return "invalid";
  if (status === 429) return Number(wait ?? 0) > 3600 ? "tomorrow" : "too_many";
  if (body?.code === "hidden_character") return "hidden";
  if (status === 400) return "bad_name";
  return "failed";
}

async function post(path: string, payload: Record<string, unknown>) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload),
  });
  return {
    status: res.status,
    body: await res.json().catch(() => ({})),
    wait: res.headers.get("Retry-After"),
  };
}

/** Страница сервера за ссылкой приглашения: что даёт ссылка (предпросмотр, код не тратится), «Открыть в amemo» —
 * своя служба этого компьютера, «Войти здесь» — вход этого браузера. */
export function JoinPage() {
  const { t } = useTranslation();
  const [code] = useState(takeJoin);
  const [device] = useState(browserDevice);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [failure, setFailure] = useState<Refusal | null>(null);
  const [here, setHere] = useState(false);
  const [name, setName] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState<Joined | null>(null);
  const [copied, setCopied] = useState(false);
  // этот браузер уже вошёл: сначала «Открыть», новый токен заменит прежний только после «Войти заново»
  const [again, setAgain] = useState(() => !auth.token());
  const link = `${typeof window === "undefined" ? "" : window.location.origin}/join#${code}`;

  useEffect(() => {
    if (!code) return;
    let live = true;
    post("/api/v1/join/preview", { code, device })
      .then(({ status, body, wait }) => {
        if (!live) return;
        if (status === 200) setSeen(body as Seen);
        else setFailure(refused(status, body, wait));
      })
      .catch(() => live && setFailure("failed"));
    return () => {
      live = false;
    };
  }, [code, device]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const forMember = seen?.device === true;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if ((!forMember && !name.trim()) || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      // повтор после потерянного ответа — то же нажатие: тот же код и устройство, сервер даст новый токен
      const { status, body, wait } = await post("/api/v1/join", {
        code,
        device,
        ...(forMember ? {} : { name: name.trim() }),
      });
      if (status === 201) {
        auth.set((body as Joined).token, remember);
        try {
          sessionStorage.removeItem(KEPT); // код потрачен
        } catch {
          // хранилище закрыто: нечего убирать
        }
        setJoined(body as Joined);
      } else {
        const why = refused(status, body, wait);
        setFailure(why);
        if (why === "not_yours") setHere(false); // путь, который работает: «Открыть в amemo»
      }
    } catch {
      setFailure("failed");
    } finally {
      setBusy(false);
    }
  };

  if (joined)
    return (
      <main className="signin">
        <div className="signin__box">
          <h1 className="title">{t("join.done", { crystal: joined.crystal.name ?? "" })}</h1>
          <a className="pillbtn" href="/ui/">
            {t("join.open")}
          </a>
        </div>
      </main>
    );

  const error = failure && (
    <p className="fielderr" role="alert">
      {t(`join.${failure}`)}
    </p>
  );
  return (
    <main className="signin">
      <form className="signin__box" onSubmit={submit} aria-busy={!!code && !seen && !failure}>
        {!code ? (
          <p className="fielderr" role="alert">
            {t("join.no_code")}
          </p>
        ) : !seen ? (
          (error ?? <p className="muted">…</p>)
        ) : (
          <>
            <h1 className="title">{t("join.crystal", { crystal: seen.crystal.name ?? "" })}</h1>
            <p className="muted">{t("join.role", { role: t(`join.roles.${seen.role}`) })}</p>
            {forMember && seen.member?.name && (
              <p className="muted">{t("join.you", { name: seen.member.name })}</p>
            )}
            {!again ? (
              <>
                <p className="muted">{t("join.signed_in")}</p>
                <div className="signin__row">
                  <a className="pillbtn" href="/ui/">
                    {t("join.open")}
                  </a>
                  <Button type="button" variant="ghost" className="pillbtn" onPress={() => setAgain(true)}>
                    {t("join.again")}
                  </Button>
                </div>
              </>
            ) : !here ? (
              <div className="signin__row">
                <a
                  className="pillbtn"
                  href={`${OWN_SERVICE}/ui/#open=${encodeURIComponent(link)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("join.open_app")}
                </a>
                <Button type="button" variant="ghost" className="pillbtn" onPress={() => setHere(true)}>
                  {t("join.here")}
                </Button>
                <Button
                  type="button"
                  isIconOnly
                  variant="ghost"
                  aria-label={t("signin.copy")}
                  onPress={() => void copy()}
                >
                  <Icon name={copied ? "check" : "copy"} />
                </Button>
              </div>
            ) : (
              <>
                {!forMember && (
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
                )}
                <Check className="chk" checked={remember} onChange={setRemember}>
                  {t("signin.remember")}
                </Check>
                <Button type="submit" className="pillbtn" isDisabled={(!forMember && !name.trim()) || busy}>
                  {t("join.enter")}
                </Button>
              </>
            )}
            {error}
          </>
        )}
      </form>
    </main>
  );
}
