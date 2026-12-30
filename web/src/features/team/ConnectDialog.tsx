// «Подключить кристалл»: one field takes an invitation link (or a bare server address, then «Код» appears); a pasted
// link is checked at once. What it leads to takes the place of the field: the crystal, what this person may do there,
// its server, the line of this person there, and the field «Имя». A crystal that looks made anew first asks whether it
// is the one kept here. Then the first exchange with its progress, and «Открыть кристалл». A refusal that only another
// link helps brings the field back. The code lives only in this dialog's state: it is never
// put in the address, in storage or in a log. A link from another page (#open=) goes nowhere before «Продолжить».
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { aboutApi, type RemotePreview, refreshTeam, remoteApi } from "../../api/queries/team";
import type { components } from "../../api/schema";
import { Field } from "../../ui/Field";
import { InfoTip } from "../../ui/InfoTip";
import { Icon, type IconName } from "../../ui/icons";
import { Guard, useLoss } from "../connections/Guard";
import { rememberCrystal } from "../crystals/choice";
import { useProfileName } from "../settings/profile";
import { Row, Switch } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { AskForm } from "./Asks";
import { afterPair, readPair } from "./pairLink";
import { LOOK, linkState } from "./state";
import { accessKey } from "./words";
import "../settings/i18n/load";
import "./i18n/load";
import "../crystals/about/i18n/load";
import "../crystals/about/about.css";
import "./team-dialogs.css";
import { Window, WindowFoot } from "../../ui/Window";
import { type CardChoice, ConnectCard, useShowAfterConnect } from "../people/ConnectCard";

// a link anywhere in the text (a whole message from a messenger); without a scheme it is https, as base_url takes it
const LINK = /(https?:\/\/)?([^/\s#?]+)\/join\/?#(\S*)/i;
// a link to a crystal (net-8): host/about#code; its page is shown, the code of an invitation is not asked
const ABOUT = /(https?:\/\/)?([^/\s#?]+)\/about\/?#([A-Za-z0-9_-]+)/i;
const ADDRESS = /^\s*(https?:\/\/)?([^/\s#?]+)\/?\s*$/i;
// a bare host: a name with a dot, localhost or an address with a port
const HOST = /^(\[[0-9a-f:.]+\]|localhost|[^\s:]+\.[^\s:]+)(:\d+)?$/i;
const TYPED_PAUSE = 600;

/** An invitation link host/join#code in the text → the address and the code; anything else — null. */
export function splitLink(text: string): { url: string; code: string } | null {
  const m = text.match(LINK);
  return m?.[2] && m[3] && HOST.test(m[2])
    ? { url: `${(m[1] ?? "https://").toLowerCase()}${m[2]}`, code: m[3] }
    : null;
}

/** A link to a crystal host/about#code in the text → the whole link (https:// when it has no scheme); else null. */
export function splitAbout(text: string): string | null {
  const m = text.match(ABOUT);
  return m?.[2] && m[3] && HOST.test(m[2])
    ? `${(m[1] ?? "https://").toLowerCase()}${m[2]}/about#${m[3]}`
    : null;
}

/** A bare server address (with or without https://) → its base; anything else — "". */
export function bareAddress(text: string): string {
  const m = text.match(ADDRESS);
  return m?.[2] && HOST.test(m[2]) ? `${(m[1] ?? "https://").toLowerCase()}${m[2]}` : "";
}

/** What the field says: a link, a bare address, a link without its code, or nothing understood. */
function readField(text: string): "link" | "address" | "incomplete" | "unknown" | "empty" {
  if (!text.trim()) return "empty";
  if (splitLink(text) || splitAbout(text) || readPair(text)) return "link";
  if (bareAddress(text)) return "address";
  return LINK.test(text) ? "incomplete" : "unknown";
}

const plainHttp = (url: string) =>
  !url.toLowerCase().startsWith("https://") && !/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/i.test(url);

/** A refusal after which the same check may work later: no connection, a proxy before a stopped service. */
const RETRY = (code?: string) => code === "unreachable" || /^http_5\d\d$/.test(code ?? "");
/** A refusal that only another link helps: its field comes back. */
const OTHER_LINK = ["invitation_invalid", "connect_failed", "identity_remote"];
/** A refusal of the name: it stands under «Имя». */
const NAME = ["no_name", "bad_request", "too_long", "hidden_character"];
/** What a text that leads nowhere lacks. */
const LACKS = {
  address: "no_code",
  incomplete: "invitation_invalid",
  unknown: "not_https",
} as const;
/** The crystals of a second computer, a row for each: what is wrong with it and its sign. */
const PAIR: Record<string, [string | null, IconName]> = {
  connected: [null, LOOK.in_sync[0]],
  unreachable: ["team.pair.no_link", LOOK.offline[0]],
  waits: ["team.pair.waits", LOOK.waiting[0]],
  other_id: ["team.pair.other_id", LOOK.other_server[0]],
};
const CLOSED: [string, IconName] = ["team.pair.closed", LOOK.revoked[0]];

/** A question takes the cursor from the field that went: no answer to it is chosen beforehand. */
const focus = (el: HTMLElement | null) => el?.focus();

/** The host of a link or an address, for «Сервер: …»; null when it is not one. */
function hostOf(text: string): string | null {
  try {
    return new URL(text.trim()).host || null;
  } catch {
    return null;
  }
}

/** The refusal in the words of this dialog («Доступ», «Окно»); a case it does not name — the service's own text. */
export function connectError(e: unknown, t: (k: string, o?: Record<string, unknown>) => string): string {
  if (!(e instanceof ApiError) || !e.code) return errorText(e, t("region.offline"));
  if (e.code === "identity_taken")
    return t(
      e.extra.reason === "member"
        ? "team.error.identity_taken_member"
        : e.extra.asked === true
          ? "team.error.identity_taken_asked"
          : "team.error.identity_taken",
    );
  if (e.code === "too_many_requests" || e.code === "too_many")
    return t(Number(e.extra.retry_after ?? 0) > 3600 ? "team.error.tomorrow" : "team.error.too_many");
  if (e.code === "bad_address" || e.code === "not_https") return t("team.error.not_https");
  if (RETRY(e.code)) return t("team.error.unreachable");
  if (e.code === "hidden_character") return t("team.error.hidden_character");
  // the server answers bad_request to a name it does not take, this computer too_long to a long one
  if (e.code === "bad_request" || e.code === "too_long") return t("team.error.bad_name");
  // the window's own short word; the team section keeps the longer team.error.crystal_taken
  if (e.code === "crystal_taken") return t("team.error.crystal_not_its_own");
  const known = [
    "invitation_invalid",
    "identity_mismatch",
    "unreachable",
    "bad_answer",
    "server_old",
    "update_required",
    "crystal_exists",
    "already_connected",
    "connect_unfinished",
    "connect_failed",
    "identity_remote",
  ];
  if (known.includes(e.code)) return t(`team.error.${e.code}`);
  return errorText(e, t("region.offline"));
}

type Step =
  | { kind: "ask" }
  | { kind: "seen"; seen: RemotePreview }
  /** fresh: no copy was here before, so the records counted here are the ones received; total: all that the server
   * named, unknown for an older one */
  | { kind: "done"; id: string; name: string; fresh: boolean; total: number | undefined };

export function ConnectDialog({
  onClose,
  offered,
  moved = false,
  refused = false,
  login,
  brief = false,
}: {
  onClose: (status?: string) => void;
  /** a link that another page put into #open=: shown as «Сервер: …» until «Продолжить» */
  offered?: string;
  /** «Перейти» (net-17): the same crystal at the address of the owner's checked statement */
  moved?: boolean;
  /** «Подключить» by the key was refused: a new link is the next step, and the window says so */
  refused?: boolean;
  login?: { id: string; name: string };
  /** the crystal is kept in brief here: the local copy is off */
  brief?: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ids = useId();
  const profile = useProfileName();
  // «Перейти» (net-17): the new address stands in the field; the invitation code is the person's
  const initial = moved && offered ? offered : "";
  const [text, setText] = useState(initial);
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [waiting, setWaiting] = useState(moved ? null : (offered ?? null));
  const [name, setName] = useState<string | null>(null);
  const [rebuilt, setRebuilt] = useState<boolean | null>(null);
  // the copy that the service asks about only now: the link was read before it was here
  const [late, setLate] = useState<string | null>(null);
  // «Хранить целиком»: null until the person presses it
  const [chosen, setKeep] = useState<"full" | "brief" | null>(null);
  const [step, setStep] = useState<Step>({ kind: "ask" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ text: string; code?: string; info?: boolean } | null>(null);
  const [unfinished, setUnfinished] = useState<string | null>(null);
  // the page behind a pasted link to a crystal (net-8); net-14 puts «Попросить доступ» under it
  const [page, setPage] = useState<components["schemas"]["AboutPublic"] | null>(null);
  // the rows of «Подключить» by the link of a second computer (net-10)
  const [paired, setPaired] = useState<Awaited<ReturnType<typeof remoteApi.pair>> | null>(null);
  // «Показать Pass Card» is off; the card goes only after connecting and only with it on
  const [card, setCard] = useState<CardChoice>({ on: false, about: "" });
  const [hidden, setHidden] = useState(false); // it was on, and the card did not go
  const showAfter = useShowAfterConnect();
  // the number of the text in the field: an answer for an older text (a slow server, a link replaced) is dropped
  const turn = useRef(0);
  const typed = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (typed.current) clearTimeout(typed.current);
    },
    [],
  );
  // the first exchange: the crystal's record count grows while the service receives records
  const list = useQuery({ ...q.crystals(), refetchInterval: step.kind === "done" ? 1500 : false });
  const made = step.kind === "done" ? list.data?.crystals.find((c) => c.id === step.id) : undefined;
  const arrived = made?.atoms ?? 0;
  const exchange = made?.remote ? linkState(made.remote) : "exchanging";
  const reading = step.kind === "done" && exchange === "exchanging";
  const seen = step.kind === "seen" ? step.seen : null;
  // «Это кристалл «…», созданный заново?» is a step of its own: before the answer nothing else is asked
  const twin = seen && !seen.connected ? (late ?? seen.rebuilt?.name ?? null) : null;
  const question = twin !== null && rebuilt === null;
  const joining = seen && !seen.connected && !question ? seen : null;
  const pairing = readPair(text);
  const { again, stuck, otherId } = afterPair(paired?.crystals);
  const bare = splitLink(text) || splitAbout(text) || pairing ? "" : bareAddress(text);
  // a copy whose connection was revoked or detached is not «here»: its person may ask again
  const held = page ? list.data?.crystals.find((c) => c.id === page.crystal.id) : undefined;
  const here = held?.remote?.state === "revoked" || held?.remote?.state === "detached" ? undefined : held;
  // «Вы там: Анна» — the name on the server stands in the field; otherwise the name of the Profile
  const shownName = name ?? (seen?.member?.name || profile.saved || "");
  // a crystal kept in brief here stays so with a new link too («Подключить снова»)
  const kept = seen ? list.data?.crystals.find((c) => c.id === seen.crystal.id)?.remote : undefined;
  const inBrief = brief || (!!kept && !kept.sync && kept.state !== "detached");
  const keep = chosen ?? (inBrief ? "brief" : "full");
  const everywhere = !!joining && !!shownName.trim() && shownName.trim() !== profile.saved;
  // the field of the link goes away once the link is recognised, and is back where only another link helps
  const asking = stuck || otherId || !(seen || page || pairing);
  // a second computer that this link did not let in: what is wrong stands under the link, before any press
  const lost =
    otherId || stuck
      ? { text: t(otherId ? "team.error.identity_remote" : "team.pair.new_link"), quiet: true }
      : null;
  // where the refusal stands: under the field that mends it, else where the fields of the step end
  let under: "link" | "code" | "name" | null = null;
  if (failure && !failure.info && waiting === null) {
    const refusal = failure.code ?? "";
    if (seen) under = NAME.includes(refusal) ? "name" : null;
    else if (asking) under = bare && ["no_code", "invitation_invalid"].includes(refusal) ? "code" : "link";
  }

  // what is typed goes with the window, unless it has done its work already
  const typedIn = (!!text && text !== initial) || !!code || name !== null || !!card.about;
  const over = paired || unfinished || sent || seen?.connected || here;
  const guard = useLoss(typedIn && !over, () => onClose());
  // the form that asks for access has both buttons of the window
  const asks = !!page && !here && !sent && !guard.asking && !!page.features?.includes("ask");

  const fail = (e: unknown) =>
    setFailure({
      text: connectError(e, t),
      code: e instanceof ApiError ? e.code : undefined,
      info:
        e instanceof ApiError &&
        e.code === "identity_taken" &&
        e.extra.reason !== "member" &&
        e.extra.asked !== true,
    });

  const later = () => {
    if (typed.current) clearTimeout(typed.current);
    typed.current = null;
    turn.current += 1;
  };
  const check = async (url: string, invitation: string) => {
    if (!url || !invitation) return;
    later();
    const mine = turn.current;
    if (plainHttp(url)) return setFailure({ text: t("team.error.not_https"), code: "not_https" });
    setBusy(true);
    setFailure(null);
    try {
      const got = await remoteApi.preview(url, invitation, moved);
      if (mine !== turn.current) return;
      if (login && got.crystal.id !== login.id && got.rebuilt?.crystal !== login.id)
        return setFailure({ text: t("team.wrong_crystal") });
      setRebuilt(null);
      setLate(null);
      setName(null);
      setStep({ kind: "seen", seen: got });
    } catch (e) {
      if (mine === turn.current) fail(e);
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  /** The page behind a link to a crystal, read through the own service (remote.outside()); 404 is «Ссылка закрыта». */
  const lookAbout = async (link: string) => {
    later();
    const mine = turn.current;
    if (plainHttp(link)) return setFailure({ text: t("team.error.not_https"), code: "not_https" });
    setBusy(true);
    setFailure(null);
    try {
      const got = await aboutApi.look(link);
      if (mine === turn.current) setPage(got);
    } catch (e) {
      if (mine !== turn.current) return;
      if (e instanceof ApiError && e.status === 404) setFailure({ text: t("about.link_closed") });
      else fail(e);
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  /** «Подключить» by the link of a second computer: every crystal of it, a row for each. */
  const pair = async (link: string) => {
    setBusy(true);
    setFailure(null);
    try {
      const done = await remoteApi.pair(link);
      setPaired(done);
      refreshTeam(qc);
      // the link gives this computer the name and the id of the first one
      void qc.invalidateQueries({ queryKey: ["identity"] });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  /** Text that leads nowhere gets its line on paste or on the press of the button. */
  const explain = (value: string) => {
    const kind = readField(value);
    if (kind === "link" || kind === "empty") return;
    setFailure({ text: t(`team.error.${LACKS[kind]}`), code: LACKS[kind] });
  };
  /** A pasted link is checked at once, a typed one after a pause; a bare address waits for «Код». */
  const take = (value: string, pasted: boolean) => {
    later();
    guard.back();
    setText(value);
    setFailure(null);
    setBusy(false);
    setPage(null);
    setSent(false);
    setPaired(null);
    if (step.kind === "seen") setStep({ kind: "ask" });
    const link = splitLink(value);
    const about = link ? null : splitAbout(value);
    if (about) {
      if (pasted) void lookAbout(about);
      else typed.current = setTimeout(() => void lookAbout(about), TYPED_PAUSE);
    } else if (link) {
      setCode(link.code);
      if (pasted) void check(link.url, link.code);
      else typed.current = setTimeout(() => void check(link.url, link.code), TYPED_PAUSE);
    } else if (pasted && !bareAddress(value)) explain(value);
  };
  const takeCode = (value: string, pasted: boolean) => {
    later();
    guard.back();
    setFailure(null);
    setBusy(false);
    if (step.kind === "seen") setStep({ kind: "ask" });
    const typedCode = value.trim();
    setCode(typedCode);
    if (!bare || !typedCode) return;
    if (pasted) void check(bare, typedCode);
    else typed.current = setTimeout(() => void check(bare, typedCode), TYPED_PAUSE);
  };
  const target = () => splitLink(text) ?? { url: bare, code: code.trim() };

  /** Connected: the window says so and counts the records that come. */
  const settle = (id: string, crystal: string) => {
    const fresh = !list.data?.crystals.some((c) => c.id === id);
    setStep({ kind: "done", id, name: crystal, fresh, total: seen?.record_count });
    refreshTeam(qc);
    void showAfter(card, id).catch(() => setHidden(true));
  };
  const connect = async () => {
    if (!shownName.trim()) return setFailure({ text: t("team.error.no_name"), code: "no_name" });
    const { url, code: invitation } = target();
    setBusy(true);
    setFailure(null);
    try {
      const done = await remoteApi.connect(url, invitation, {
        rebuilt: twin === null ? null : rebuilt,
        name: shownName.trim() || null,
        everywhere,
        member: seen?.member?.uid ?? null,
        keep,
        moved,
      });
      setCode("");
      setText("");
      settle(done.crystal.id, done.crystal.name);
    } catch (e) {
      const refusal = e instanceof ApiError ? (e.code ?? "") : "";
      if (refusal === "rebuilt_question" && e instanceof ApiError) {
        setRebuilt(null);
        return setLate(String(e.extra.name ?? seen?.label ?? ""));
      }
      if (refusal === "connect_unfinished") setUnfinished(seen?.name ?? null);
      // The existing copy has to stay on while joining (far-5).
      if (refusal === "copy_here") setKeep("full");
      if (OTHER_LINK.includes(refusal)) setStep({ kind: "ask" });
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const finish = async () => {
    if (!unfinished) return;
    setBusy(true);
    setFailure(null);
    try {
      const done = await remoteApi.finish(unfinished);
      setUnfinished(null);
      settle(done.crystal.id, done.crystal.name);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const several = paired && paired.crystals.length > 0 ? paired.crystals : null;
  const title =
    step.kind === "done" && !reading
      ? t("team.connected", { name: step.name })
      : several?.every((c) => c.state === "connected")
        ? t("team.pair.all")
        : login
          ? t("team.login_title", { name: login.name })
          : t("team.connect_title");
  const close = () => {
    if (busy) return;
    if (step.kind === "done") return onClose(t("team.connected", { name: step.name }));
    guard.close();
  };
  /** The crystal becomes the chosen one, and its records stand on the page under the closed windows. */
  const open = (id: string) => {
    rememberCrystal(id);
    settingsWindow.close();
    onClose();
    void navigate({ to: "/records", search: { crystal: id } as never });
  };
  const submit = () => {
    if (busy || question) return;
    guard.back();
    const { url, code: invitation } = target();
    const about = splitAbout(text);
    if (pairing) void pair(pairing.link);
    else if (seen) void connect();
    else if (about) void lookAbout(about);
    else if (url && invitation) void check(url, invitation);
    else explain(text);
  };

  // «Подключить» only over what is known already: a link that is still read goes on
  const submitLabel = !(seen || pairing) ? "team.go_on" : login ? "storage.login" : "team.connect_do";
  const line = !seen
    ? null
    : seen.connected
      ? t("team.already")
      : seen.member?.name
        ? t("team.you_there", { name: seen.member.name })
        : seen.you
          ? t("team.you_author", { count: seen.you.author })
          : seen.detached
            ? t("team.detached")
            : null;
  // the refusal of the step, in the same look as under a field
  const refusal = failure && !under && (
    <p className="fielderr" role="alert">
      {failure.text}
      {failure.info && <InfoTip>{t("team.error.taken_info")}</InfoTip>}
    </p>
  );

  return (
    <Window title={title} busy={busy} onOpenChange={(o) => !o && close()}>
      {step.kind === "done" ? (
        <>
          {/* in brief nothing is received: there is nothing to say under the title */}
          {exchange !== "off" && (
            <p className="teamdlg__progress" role="status">
              <Icon name={LOOK[exchange][0]} className={reading ? "teamdlg__spin" : undefined} />
              <span>
                {step.fresh && reading
                  ? step.total
                    ? t("team.received_of", { done: Math.min(arrived, step.total), total: step.total })
                    : t("team.receiving", { count: arrived })
                  : step.fresh && exchange === "in_sync"
                    ? t("team.received", { count: arrived })
                    : t(`team.state.${exchange}`)}
              </span>
            </p>
          )}
          {hidden && (
            <p className="fielderr" role="alert">
              {t("people.card.not_sent")}
            </p>
          )}
          <WindowFoot>
            {!reading && (
              <Button size="sm" onPress={() => open(step.id)}>
                {t("team.open_crystal")}
              </Button>
            )}
          </WindowFoot>
        </>
      ) : waiting !== null ? (
        <>
          <p>{t("team.from_browser", { host: hostOf(waiting) ?? "?" })}</p>
          {refusal}
          <WindowFoot>
            <Button size="sm" variant="ghost" onPress={close}>
              {t("team.cancel")}
            </Button>
            <Button
              size="sm"
              autoFocus
              onPress={() => {
                // a link from another page: only an explicit https:// — the http exception and a host without a
                // scheme are for an address typed here
                const https = /^\s*https:\/\//i.test(waiting);
                // the server asked is the one named in this window, never another address inside the text
                const named = (url: string) => hostOf(url) === hostOf(waiting);
                const found = https ? splitLink(waiting) : null;
                const link = found && named(found.url) ? found : null;
                // a link to a crystal: its page opens here
                const about = https && !found ? splitAbout(waiting) : null;
                if (about && named(about)) {
                  setWaiting(null);
                  setText(about);
                  void lookAbout(about);
                  return;
                }
                if (!link) return setFailure({ text: t("team.error.not_https") });
                setWaiting(null);
                setText(waiting);
                setCode(link.code);
                void check(link.url, link.code);
              }}
            >
              {t("team.go_on")}
            </Button>
          </WindowFoot>
        </>
      ) : (
        <form
          className="teamdlg__form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {asking && (
            <Field label={t("team.link")} wrong={under === "link" ? failure : lost}>
              {(input) => (
                <input
                  {...input}
                  className="fld"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  value={text}
                  onPaste={(e) => {
                    e.preventDefault();
                    take(e.clipboardData.getData("text"), true);
                  }}
                  onChange={(e) => take(e.target.value, false)}
                />
              )}
            </Field>
          )}
          {asking && bare && (
            <Field label={t("team.code")} wrong={under === "code" ? failure : null}>
              {(input) => (
                <input
                  {...input}
                  className="fld"
                  autoComplete="off"
                  spellCheck={false}
                  value={code}
                  onPaste={(e) => {
                    e.preventDefault();
                    takeCode(e.clipboardData.getData("text"), true);
                  }}
                  onChange={(e) => takeCode(e.target.value, false)}
                />
              )}
            </Field>
          )}
          {asking && (moved || refused) && (bare || !text.trim()) && !code.trim() && (
            <p className="teamdlg__note">{t("team.ask_invite")}</p>
          )}
          {pairing && !paired && (
            <div className="teamdlg__found">
              <strong>{t("team.pair.found", { name: pairing.name, count: pairing.crystals })}</strong>
            </div>
          )}
          {paired && (
            <ul className="teamdlg__lines" aria-label={t("team.connect_title")}>
              {paired.crystals.map((c) => {
                const crystal = c.name ?? c.crystal.slice(0, 8);
                const [words, sign] = PAIR[c.state] ?? CLOSED;
                return (
                  <li key={c.crystal}>
                    <Icon name={sign} />
                    <span>{words ? t(words, { crystal }) : crystal}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {page && (
            <section className="teamdlg__page" aria-label={t("about.title")}>
              <div className="teamdlg__found">
                <strong>{page.crystal.name}</strong>
                <span>{t("about.records", { count: page.records })}</span>
              </div>
              {page.about && <p className="about__text">{page.about}</p>}
              {page.topics.length > 0 && (
                <ul className="about__topics">
                  {page.topics.map((topic) => (
                    <li key={topic}>
                      <span>{topic}</span>
                    </li>
                  ))}
                </ul>
              )}
              {!here && (
                <AskForm
                  link={page.link ?? splitAbout(text) ?? ""}
                  features={page.features}
                  onSent={() => setSent(true)}
                  onCancel={asks ? close : undefined}
                />
              )}
            </section>
          )}
          {seen && (
            <div className="teamdlg__found">
              <strong>{seen.crystal.name ?? seen.label}</strong>
              {!question && seen.role && (
                <span>
                  {t(accessKey(seen.role))}
                  {seen.record_count != null && <> · {t("crystals.atoms", { count: seen.record_count })}</>}
                </span>
              )}
              <span>{hostOf(seen.url)}</span>
              {!question && line && <span>{line}</span>}
            </div>
          )}
          {question && (
            <p ref={focus} className="teamdlg__question" tabIndex={-1}>
              {t("team.rebuilt_question", { name: twin })}
            </p>
          )}
          {joining && (
            <Field label={t("team.name")} wrong={under === "name" ? failure : null}>
              {(input) => (
                <input
                  {...input}
                  className="fld"
                  maxLength={200}
                  autoComplete="name"
                  // biome-ignore lint/a11y/noAutofocus: it stands in place of the link just pasted, Enter connects
                  autoFocus
                  value={shownName}
                  aria-describedby={
                    input["aria-describedby"] ?? (everywhere ? `${ids}-everywhere` : undefined)
                  }
                  onChange={(e) => {
                    guard.back();
                    setFailure(null);
                    setName(e.target.value);
                  }}
                />
              )}
            </Field>
          )}
          {refusal}
          {everywhere && (
            <small id={`${ids}-everywhere`} className="teamdlg__note">
              {t("team.everywhere")}
            </small>
          )}
          {joining?.people && <ConnectCard value={card} name={shownName} onChange={setCard} />}
          {joining && (
            <Row label={t("team.local_copy")} info={t("team.copy_info")}>
              <Switch
                label={t("team.local_copy")}
                checked={keep === "full"}
                onChange={(on) => setKeep(on ? "full" : "brief")}
              />
            </Row>
          )}
          <WindowFoot>
            {guard.asking ? (
              <Guard size="sm" text={t("storage.lose_text")} back={guard.back} onClose={() => onClose()} />
            ) : question ? (
              <>
                <Button size="sm" variant="outline" onPress={() => setRebuilt(false)}>
                  {t("team.no")}
                </Button>
                <Button size="sm" variant="outline" onPress={() => setRebuilt(true)}>
                  {t("team.yes")}
                </Button>
              </>
            ) : (
              <>
                {!paired && !asks && (
                  <Button size="sm" variant={sent ? undefined : "ghost"} onPress={close} isDisabled={busy}>
                    {t(sent ? "window.close" : "team.cancel")}
                  </Button>
                )}
                {unfinished ? (
                  <Button size="sm" isPending={busy} onPress={() => void finish()}>
                    {t("team.error.finish")}
                  </Button>
                ) : page ? (
                  here && (
                    <Button size="sm" onPress={() => open(here.id)}>
                      {t("about.open")}
                    </Button>
                  )
                ) : seen?.connected ? (
                  // a button of its own (key), not the one that sent the form: only a new one takes the focus
                  <Button
                    key="open"
                    size="sm"
                    autoFocus
                    onPress={() => seen.crystal.id && open(seen.crystal.id)}
                  >
                    {t("team.open")}
                  </Button>
                ) : paired && !again ? null : (
                  <Button size="sm" type="submit" isPending={busy} isDisabled={asking && !text.trim()}>
                    {t(again || RETRY(failure?.code) ? "team.retry" : submitLabel)}
                  </Button>
                )}
              </>
            )}
          </WindowFoot>
        </form>
      )}
    </Window>
  );
}
