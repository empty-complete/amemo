// The page a stranger opens by the link of an administrator (net-8): https://<address>/about#<code> →
// /ui/about. No sign-in: the code from the fragment goes to POST /about/look, the answer is the name, «О чём»,
// the topics and the number of records, or «Ссылка не действует» (a wrong, a closed and no code look the same).
// «Открыть в amemo» opens the local service, as on the page of an invitation: the own amemo opens «Подключить
// кристалл» with this link. «Попросить доступ» (net-14; spec «Доступ», «Человек в браузере»): the page makes the
// code itself and keeps it in localStorage, only its hash goes to this server; the same link in the same browser
// shows the answer and «Войти».
import { Button, buttonVariants } from "@heroui/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../../api/schema";
import { Field } from "../../../ui/Field";
import { takeCode } from "../../team/JoinPage";
import { LinkRefused, type LinkTrouble, LinkWait, OWN_SERVICE } from "../../team/LinkCard";
import "../../team/i18n/load";
import "./i18n/load";
import "./about.css";

type Public = components["schemas"]["AboutPublic"];

export function AboutLinkPage() {
  const { t } = useTranslation();
  const [code] = useState(takeCode);
  const [page, setPage] = useState<Public | null>(null);
  const [failure, setFailure] = useState<LinkTrouble | null>(code ? null : "invalid");

  const look = useCallback(() => {
    setFailure(null);
    fetch("/api/v1/about/look", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "omit",
      body: JSON.stringify({ link: code }),
    })
      .then(async (res) => {
        if (res.ok) setPage((await res.json()) as Public);
        else setFailure(res.status === 404 ? "invalid" : "failed");
      })
      .catch(() => setFailure("failed"));
  }, [code]);
  useEffect(() => {
    if (code) look();
  }, [code, look]);

  if (failure) return <LinkRefused why={failure} retry={look} />;
  if (!page) return <LinkWait />;

  const link = `${window.location.origin}/about#${code}`;
  /** Quiet, with a border, while the request waits or another button is primary. */
  const openApp = (quiet = false) => (
    <a
      className={quiet ? buttonVariants({ size: "sm", variant: "outline" }) : "pillbtn"}
      href={`${OWN_SERVICE}/ui/#open=${encodeURIComponent(link)}`}
      target="_blank"
      rel="noreferrer"
    >
      {t("join.open_app")}
    </a>
  );
  return (
    <main className="signin">
      <section className="signin__box" aria-label={t("about.title")}>
        <h1 className="title">{page.crystal.name}</h1>
        {page.about && <p className="about__text">{page.about}</p>}
        {page.topics.length > 0 && (
          <ul className="about__topics" aria-label={t("about.topics")}>
            {page.topics.map((topic) => (
              <li key={topic}>
                <span>{topic}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="muted">{t("about.records", { count: page.records })}</p>
        {(page.features ?? []).includes("ask") ? (
          <AskHere link={code} openApp={openApp} />
        ) : (
          <div className="signin__foot">{openApp()}</div>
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
  waiting: "team.ask.page.waiting",
  yes: "team.ask.page.accepted",
  no: "team.ask.page.declined",
  closed: "team.ask.page.closed",
};

/** The foot of the box: «Открыть в amemo» and beside it the request, its form or its answer. */
function AskHere({ link, openApp }: { link: string; openApp: (quiet?: boolean) => ReactNode }) {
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
      <>
        <p role="status">{t(WORDS[state])}</p>
        <div className="signin__foot">
          {(state === "no" || state === "closed") && (
            <Button
              size="sm"
              variant="outline"
              onPress={() => {
                keep(key, null);
                setCode(null);
                setState(null);
              }}
            >
              {t("team.ask.drop")}
            </Button>
          )}
          {openApp(state === "waiting" || state === "yes")}
          {state === "yes" && (
            <a className="pillbtn" href={`/join#${encodeURIComponent(code)}`}>
              {t("join.enter")}
            </a>
          )}
        </div>
      </>
    );
  if (!open)
    return (
      <div className="signin__foot" data-choice>
        {openApp(true)}
        <Button size="sm" isDisabled={!key} onPress={() => setOpen(true)}>
          {t("team.ask.here")}
        </Button>
      </div>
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
      className="about__form"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Field label={t("team.ask.name")}>
        {(field) => (
          <input
            {...field}
            className="fld"
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label={t("team.ask.note")}>
        {(field) => (
          <input
            {...field}
            className="fld"
            maxLength={300}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
      <div className="signin__foot">
        {openApp(true)}
        <Button size="sm" type="submit" isPending={busy} isDisabled={!name.trim()}>
          {t("team.ask.do")}
        </Button>
      </div>
    </form>
  );
}
