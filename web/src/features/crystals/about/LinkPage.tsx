// The page a stranger opens by the link of an administrator (net-8): https://<address>/about#<code> → /ui/about. No
// sign-in: the code from the fragment goes to POST /about/look, the answer is the name, «О чём», the topics and the
// number of records, or «Ссылка закрыта» (a wrong, a closed and no code look the same). «Открыть в amemo» stands on
// top, as on the page of an invitation: the own amemo opens «Подключить кристалл» with this link. «Попросить здесь»
// (net-14; spec «Доступ», «Человек в браузере»): the page makes the code itself and keeps it in localStorage, only its
// hash goes to this server; the same link in the same browser shows the answer and «Войти».
import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../../api/schema";
import { OWN_SERVICE, takeCode } from "../../team/JoinPage";
import "../../team/i18n/load";
import "./i18n/load";
import "./about.css";

type Public = components["schemas"]["AboutPublic"];

export function AboutLinkPage() {
  const { t } = useTranslation();
  const [code] = useState(takeCode);
  const [page, setPage] = useState<Public | null>(null);
  const [failure, setFailure] = useState<"closed" | "no_link" | null>(code ? null : "closed");

  useEffect(() => {
    if (!code) return;
    let live = true;
    fetch("/api/v1/about/look", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "omit",
      body: JSON.stringify({ link: code }),
    })
      .then(async (res) => {
        if (!live) return;
        if (res.ok) setPage((await res.json()) as Public);
        else setFailure(res.status === 404 ? "closed" : "no_link");
      })
      .catch(() => live && setFailure("no_link"));
    return () => {
      live = false;
    };
  }, [code]);

  const link = `${window.location.origin}/about#${code}`;
  return (
    <main className="signin">
      <section className="signin__box about" aria-label={t("about.title")} aria-busy={!page && !failure}>
        {failure && (
          <p className="fielderr" role="alert">
            {failure === "closed" ? t("about.link_closed") : t("about.no_link")}
          </p>
        )}
        {!page && !failure && <p className="muted">…</p>}
        {page && (
          <>
            <div className="signin__row">
              <a
                className="pillbtn"
                href={`${OWN_SERVICE}/ui/#open=${encodeURIComponent(link)}`}
                target="_blank"
                rel="noreferrer"
              >
                {t("join.open_app")}
              </a>
            </div>
            <h1 className="title">{page.crystal.name}</h1>
            {page.about && (
              <div>
                <h2>{t("about.what")}</h2>
                <p className="about__text">{page.about}</p>
              </div>
            )}
            {page.topics.length > 0 && (
              <div>
                <h2>{t("about.topics")}</h2>
                <ul className="about__topics">
                  {page.topics.map((topic) => (
                    <li key={topic}>{topic}</li>
                  ))}
                </ul>
              </div>
            )}
            <p>{t("about.records", { count: page.records })}</p>
            {code && (page.features ?? []).includes("ask") && (
              <AskHere link={code} crystal={page.crystal.name} />
            )}
          </>
        )}
      </section>
    </main>
  );
}

const KEPT = "amemo.asks.here";

async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The codes of this browser's requests, by the hash of their link: the link itself is not kept. */
function kept(): Record<string, string> {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEPT) ?? "{}");
    return v && typeof v === "object" ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function keep(key: string, code: string | null) {
  const all = kept();
  if (code) all[key] = code;
  else delete all[key];
  try {
    window.localStorage.setItem(KEPT, JSON.stringify(all));
  } catch {
    // a closed storage: the answer cannot be shown later, the request still goes
  }
}

function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(`/api/v1/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "omit",
    body: JSON.stringify(body),
  });
}

type State = "waiting" | "yes" | "no" | "closed";
const WORDS: Record<State, string> = {
  waiting: "team.ask.waiting",
  yes: "team.ask.accepted",
  no: "team.ask.declined",
  closed: "team.ask.closed",
};

function AskHere({ link, crystal }: { link: string; crystal: string }) {
  const { t } = useTranslation();
  const [key, setKey] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // the code of a request whose answer was lost: the next press sends the same hash (also with a closed storage)
  const unsent = useRef<string | null>(null);

  // a request made in this browser before: one question to this server, what the answer is
  useEffect(() => {
    let live = true;
    void (async () => {
      const k = (await sha256(link)).slice(0, 32);
      if (!live) return;
      setKey(k);
      const mine = kept()[k];
      if (!mine) return;
      setCode(mine);
      try {
        const res = await post("asks/look", { code_hash: `sha256:${await sha256(mine)}` });
        if (!live) return;
        if (res.status === 404) setState("closed");
        else if (res.ok) {
          const got = ((await res.json()) as { state?: string }).state;
          setState(got && got in WORDS ? (got as State) : "waiting");
        } else setState("waiting");
      } catch {
        if (live) setState("waiting");
      }
    })();
    return () => {
      live = false;
    };
  }, [link]);

  if (code && state)
    return (
      <div className="about__ask" role="status">
        <p>{t(WORDS[state], { crystal })}</p>
        {state === "yes" && (
          <a className="pillbtn" href={`/join#${encodeURIComponent(code)}`}>
            {t("join.enter")}
          </a>
        )}
        {(state === "no" || state === "closed") && (
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              keep(key, null);
              setCode(null);
              setState(null);
            }}
          >
            {t("team.ask.drop")}
          </Button>
        )}
      </div>
    );
  if (!open)
    return (
      <Button size="sm" variant="secondary" isDisabled={!key} onPress={() => setOpen(true)}>
        {t("team.ask.here")}
      </Button>
    );
  const send = async () => {
    setBusy(true);
    setFailure("");
    const mine = kept()[key] ?? unsent.current ?? newCode();
    unsent.current = mine;
    keep(key, mine); // before the request leaves: a lost answer is asked again by the same hash
    try {
      const res = await post("asks", {
        link,
        code_hash: `sha256:${await sha256(mine)}`,
        name: name.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      if (!res.ok) {
        keep(key, null);
        unsent.current = null;
        const problem = (await res.json().catch(() => ({}))) as { code?: string };
        setFailure(
          problem.code === "asks_off"
            ? t("team.ask.off")
            : problem.code === "too_many"
              ? t("join.tomorrow")
              : res.status === 404
                ? t("about.link_closed")
                : t("about.no_link"),
        );
        return;
      }
      unsent.current = null;
      setCode(mine);
      setState("waiting");
    } catch {
      // no answer: the request may not have reached the server. The form keeps the text; the code stays for the next
      // press, which sends the same hash (the server changes nothing when it holds it already)
      setFailure(t("about.no_link"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="about__ask"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label>
        {t("team.ask.name")}
        <input className="fld" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        {t("team.ask.note")}
        <input className="fld" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
      <Button size="sm" type="submit" isPending={busy} isDisabled={!name.trim()}>
        {t("team.ask.do")}
      </Button>
    </form>
  );
}
