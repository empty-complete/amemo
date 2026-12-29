import { Button, buttonVariants } from "@heroui/react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { Field, type Wrong } from "../../ui/Field";
import { More } from "../../ui/More";
import { useCopy } from "../../ui/useCopy";
import { LinkRefused, type LinkTrouble, LinkWait, OWN_SERVICE } from "./LinkCard";
import "./link-card.css";

type Joined = components["schemas"]["TeamJoined"];
type Seen = components["schemas"]["TeamInvitationPreview"];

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

/** «Войти здесь» отвечает ещё тремя словами: приглашение для человека и имя, которое не подходит. */
type Refusal = Exclude<LinkTrouble, "no_code"> | "not_yours" | "bad_name" | "hidden";
const NAME: readonly Refusal[] = ["bad_name", "hidden"];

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
 * своя служба этого компьютера, «Войти здесь» — вход этого браузера. Отказ — LinkRefused. */
export function JoinPage() {
  const { t } = useTranslation();
  const [code] = useState(takeJoin);
  const [device] = useState(browserDevice);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [failure, setFailure] = useState<Refusal | null>(null);
  const [wrong, setWrong] = useState<Wrong | null>(null);
  const [here, setHere] = useState(false);
  const [name, setName] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [joined, setJoined] = useState<Joined | null>(null);
  const { copy, message } = useCopy(t("signin.copy_failed"));
  // этот браузер уже вошёл: сначала «Открыть», новый токен заменит прежний только после «Войти заново»
  const [again, setAgain] = useState(() => !auth.token());
  const link = `${typeof window === "undefined" ? "" : window.location.origin}/join#${code}`;

  const look = useCallback(() => {
    setFailure(null);
    post("/api/v1/join/preview", { code, device })
      .then(({ status, body, wait }) => {
        if (status === 200) setSeen(body as Seen);
        else setFailure(refused(status, body, wait));
      })
      .catch(() => setFailure("failed"));
  }, [code, device]);
  useEffect(() => {
    if (code) look();
  }, [code, look]);

  const forMember = seen?.device === true;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!here || (!forMember && !name.trim()) || busy) return;
    setBusy(true);
    setFailure(null);
    setWrong(null);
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
        if (!forMember && NAME.includes(why)) setWrong({ text: t(`join.${why}`) });
        else setFailure(why);
        if (why === "not_yours") setHere(false); // путь, который работает: «Открыть в amemo»
      }
    } catch {
      setFailure("failed");
    } finally {
      setBusy(false);
    }
  };

  if (!code) return <LinkRefused why="no_code" retry={look} />;
  if (joined)
    return (
      <main className="signin">
        <div className="signin__box">
          <h1 className="title">{t("join.done", { crystal: joined.crystal.name ?? "" })}</h1>
          <div className="signin__foot">
            <a className="pillbtn" href="/ui/">
              {t("join.open")}
            </a>
          </div>
        </div>
      </main>
    );
  if (failure && (!seen || failure === "invalid"))
    return (
      <LinkRefused
        why={failure === "not_yours" || failure === "bad_name" || failure === "hidden" ? "invalid" : failure}
        retry={look}
      />
    );
  if (!seen) return <LinkWait />;
  const appOnly = failure === "not_yours";

  return (
    <main className="signin">
      <form className="signin__box" onSubmit={submit}>
        <div className="signin__head">
          <h1 className="title">{t("join.crystal", { crystal: seen.crystal.name ?? "" })}</h1>
          {again && !here && (
            <More
              deeds={[
                { id: "copy", label: t("join.copy_link"), run: () => void copy(link, t("signin.copied")) },
              ]}
            />
          )}
        </div>
        <p className="muted">{t(`join.roles.${seen.role}`)}</p>
        {forMember && seen.member?.name && (
          <p className="muted">
            {t("settings.namePlaceholder")} · <bdi>{seen.member.name}</bdi>
          </p>
        )}
        {!again && <p className="muted">{t("join.signed_in")}</p>}
        {again && here && (
          <>
            {!forMember && (
              <Field label={t("join.name")} wrong={wrong}>
                {(field) => (
                  <input
                    {...field}
                    className="fld"
                    autoComplete="name"
                    maxLength={200}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setWrong(null);
                    }}
                  />
                )}
              </Field>
            )}
            <Check className="chk" checked={remember} onChange={setRemember}>
              {t("signin.remember")}
            </Check>
          </>
        )}
        {failure && (
          <p className="fielderr" role="alert">
            {t(`join.${failure}`)}
          </p>
        )}
        <div className="signin__foot" data-choice={(again && !here) || undefined}>
          {!again ? (
            <>
              <Button type="button" size="sm" variant="outline" onPress={() => setAgain(true)}>
                {t("join.again")}
              </Button>
              <a className="pillbtn" href="/ui/">
                {t("join.open")}
              </a>
            </>
          ) : here ? (
            <Button type="submit" size="sm" isDisabled={(!forMember && !name.trim()) || busy}>
              {t("join.enter")}
            </Button>
          ) : (
            <>
              {message && <span role="status">{message}</span>}
              <a
                className={buttonVariants({ size: "sm", variant: appOnly ? "primary" : "outline" })}
                href={`${OWN_SERVICE}/ui/#open=${encodeURIComponent(link)}`}
                target="_blank"
                rel="noreferrer"
              >
                {t("join.open_app")}
              </a>
              {!appOnly && (
                <Button type="button" size="sm" onPress={() => setHere(true)}>
                  {t("join.here")}
                </Button>
              )}
            </>
          )}
        </div>
      </form>
    </main>
  );
}
