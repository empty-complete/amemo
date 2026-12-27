// «Подключить кристалл»: one field takes an invitation link (or a bare server address, then «Код» appears); a pasted
// link is checked at once. Then what the server says — the crystal, the role, the line of this person there — and the
// field «Имя», then the first exchange with its progress. The code lives only in this dialog's state: it is never put
// in the address, in storage or in a log. A link from another page (#open=) goes nowhere before «Продолжить».
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useEffect, useId, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { aboutApi, type RemotePreview, refreshTeam, remoteApi } from "../../api/queries/team";
import type { components } from "../../api/schema";
import { Icon } from "../../ui/icons";
import { rememberCrystal } from "../crystals/choice";
import { useProfileName } from "../settings/profile";
import { settingsWindow } from "../settings/store";
import { AskForm } from "./Asks";
import { roleName } from "./words";
import "./i18n/load";
import "../crystals/about/i18n/load";
import "./team-dialogs.css";
import { Radios } from "../../ui/Radios";
import { type CardChoice, ConnectCard, useShowAfterConnect } from "../people/ConnectCard";
import { CrystalSummary } from "../versions/lazy";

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

/** The link of a second computer amemo-add:<base64url of JSON> (net-10) → its name and crystals; anything else null.
 * It is read here only to show «Анна · кристаллов: 2»: the own service checks it again. */
export function readPair(text: string): { link: string; name: string; crystals: number } | null {
  const m = text.match(/amemo-add:([A-Za-z0-9_-]+)/);
  if (!m?.[1] || m[1].length > 9000) return null;
  try {
    const b = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const doc = JSON.parse(new TextDecoder().decode(bytes)) as {
      v?: unknown;
      name?: unknown;
      crystals?: unknown;
    };
    if (doc.v !== 1 || !Array.isArray(doc.crystals) || doc.crystals.length === 0) return null;
    return {
      link: `amemo-add:${m[1]}`,
      name: typeof doc.name === "string" ? doc.name : "",
      crystals: doc.crystals.length,
    };
  } catch {
    return null;
  }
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
    "rebuilt_question",
    "identity_remote",
  ];
  if (known.includes(e.code)) return t(`team.error.${e.code}`);
  return errorText(e, t("region.offline"));
}

type Step =
  | { kind: "ask" }
  | { kind: "seen"; seen: RemotePreview }
  | { kind: "done"; id: string; name: string };

export function ConnectDialog({
  onClose,
  offered,
  moved = false,
  refused = false,
  brief = false,
}: {
  onClose: (status?: string) => void;
  /** a link that another page put into #open=: shown as «Сервер: …» until «Продолжить» */
  offered?: string;
  /** «Перейти» (net-17): the same crystal at the address of the owner's checked statement */
  moved?: boolean;
  /** «Подключить» by the key was refused: a new link is the next step, and the window says so */
  refused?: boolean;
  /** the crystal is kept in brief here: «Хранить» stands on the same choice */
  brief?: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const profile = useProfileName();
  // «Перейти» (net-17): the new address stands in the field; the invitation code is the person's
  const [text, setText] = useState(moved && offered ? offered : "");
  const [code, setCode] = useState("");
  const [waiting, setWaiting] = useState(moved ? null : (offered ?? null));
  const [name, setName] = useState<string | null>(null);
  const [rebuilt, setRebuilt] = useState<boolean | null>(null);
  // «Хранить»: null until the person presses one of the two
  const [chosen, setKeep] = useState<"full" | "brief" | null>(null);
  const [step, setStep] = useState<Step>({ kind: "ask" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ text: string; code?: string; info?: boolean } | null>(null);
  const [unfinished, setUnfinished] = useState<string | null>(null);
  // the page behind a pasted link to a crystal (net-8); net-14 puts «Попросить» under it
  const [page, setPage] = useState<components["schemas"]["AboutPublic"] | null>(null);
  // the rows of «Подключить» by the link of a second computer (net-10)
  const [paired, setPaired] = useState<Awaited<ReturnType<typeof remoteApi.pair>> | null>(null);
  // «Показать визитку» is off; the card goes only after connecting and only with it on
  const [card, setCard] = useState<CardChoice>({ on: false, about: "" });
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
  const running = step.kind === "done" && (made?.remote?.busy ?? true);
  const seen = step.kind === "seen" ? step.seen : null;
  const pairing = readPair(text);
  // «Повторить» helps a crystal without a connection, and one that waits for the first computer: its word comes
  // through a crystal connected already. Where neither can come, only a new link helps
  const rows = new Set(paired?.crystals.map((c) => c.state));
  const again = rows.has("unreachable") || (rows.has("waits") && rows.has("connected"));
  const stuck = !!paired && !again && !rows.has("connected") && !rows.has("other_id");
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
  const everywhere = !!seen && !seen.connected && !!shownName.trim() && shownName.trim() !== profile.saved;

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
      setRebuilt(null);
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
  /** Text the field does not understand gets its line on paste, on leaving the field or on submit. */
  const explain = (value: string) => {
    const kind = readField(value);
    if (kind === "incomplete")
      setFailure({ text: t("team.error.invitation_invalid"), code: "invitation_invalid" });
    else if (kind === "unknown") setFailure({ text: t("team.error.not_https"), code: "not_https" });
  };
  /** A pasted link is checked at once, a typed one after a pause; a bare address waits for «Код». */
  const take = (value: string, pasted: boolean) => {
    later();
    setText(value);
    setFailure(null);
    setBusy(false);
    setPage(null);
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
    } else if (pasted) explain(value);
  };
  const takeCode = (value: string, pasted: boolean) => {
    later();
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

  const connect = async () => {
    const { url, code: invitation } = target();
    setBusy(true);
    setFailure(null);
    try {
      const done = await remoteApi.connect(url, invitation, {
        rebuilt: seen?.rebuilt ? rebuilt : null,
        name: shownName.trim() || null,
        everywhere,
        member: seen?.member?.uid ?? null,
        keep,
        moved,
      });
      setCode("");
      setText("");
      refreshTeam(qc);
      setStep({ kind: "done", id: done.crystal.id, name: done.crystal.name });
      void showAfter(card, done.crystal.id).catch(() => undefined);
    } catch (e) {
      if (e instanceof ApiError && e.code === "connect_unfinished") setUnfinished(seen?.name ?? null);
      // a copy is here: «целиком» first, «Хранить кратко» after it (far-5)
      if (e instanceof ApiError && e.code === "copy_here") setKeep("full");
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
      refreshTeam(qc);
      setUnfinished(null);
      setStep({ kind: "done", id: done.crystal.id, name: done.crystal.name });
      void showAfter(card, done.crystal.id).catch(() => undefined);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (busy) return;
    onClose(step.kind === "done" ? t("team.received", { count: made?.atoms ?? 0 }) : undefined);
  };
  /** «Уже подключён» · «Открыть»: the connected crystal becomes the chosen one, and Settings close. */
  const open = () => {
    if (seen?.crystal.id) rememberCrystal(seen.crystal.id);
    settingsWindow.close();
    onClose();
  };

  const canConnect =
    !!seen && !seen.connected && !!shownName.trim() && !busy && (!seen.rebuilt || rebuilt !== null);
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

  return (
    <ModalOverlay isOpen onOpenChange={(o) => !o && close()} isDismissable className="modal-overlay">
      <Modal className="modal teamdlg">
        <Dialog className="modal__in">
          <Heading slot="title">{t("team.connect_title")}</Heading>
          {step.kind === "done" ? (
            <>
              <p className="teamdlg__progress" role="status">
                <Icon
                  name={running ? "refresh" : "check"}
                  className={running ? "teamdlg__spin" : undefined}
                />
                <span>{t(running ? "team.receiving" : "team.received", { count: made?.atoms ?? 0 })}</span>
              </p>
              {/* after the first exchange: what this crystal holds of my records; nothing was replaced */}
              {!running && (
                <Suspense fallback={null}>
                  <CrystalSummary
                    crystal={{ id: step.id, name: step.name }}
                    place="connect"
                    onLeave={() => {
                      settingsWindow.close();
                      onClose();
                    }}
                  />
                </Suspense>
              )}
              <div className="crymerge__actions">
                <Button size="sm" onPress={close}>
                  {t("team.close")}
                </Button>
              </div>
            </>
          ) : waiting !== null ? (
            <>
              <p className="teamdlg__seen">{t("team.from_browser", { host: hostOf(waiting) ?? "?" })}</p>
              {failure && (
                <p className="crymerge__error" role="alert">
                  {failure.text}
                </p>
              )}
              <div className="crymerge__actions">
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
              </div>
            </>
          ) : (
            <form
              className="teamdlg__form"
              onSubmit={(e) => {
                e.preventDefault();
                const { url, code: invitation } = target();
                const about = splitAbout(text);
                if (pairing) void pair(pairing.link);
                else if (seen) void connect();
                else if (about) void lookAbout(about);
                else if (url && invitation) void check(url, invitation);
                else explain(text);
              }}
            >
              <label className="teamdlg__field">
                <span>{t("team.link")}</span>
                <input
                  className="fld"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                  value={text}
                  onPaste={(e) => {
                    e.preventDefault();
                    take(e.clipboardData.getData("text"), true);
                  }}
                  onChange={(e) => take(e.target.value, false)}
                  onBlur={() => !failure && explain(text)}
                />
              </label>
              {bare && (
                <label className="teamdlg__field">
                  <span>{t("team.code")}</span>
                  <input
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
                </label>
              )}
              {(moved || refused) && (bare || !text.trim()) && !code.trim() && (
                <p className="teamdlg__note">{t("team.ask_invite")}</p>
              )}
              {pairing && !paired && (
                <p className="teamdlg__seen">
                  {t("team.pair.found", { name: pairing.name, count: pairing.crystals })}
                </p>
              )}
              {paired && (
                <ul className="teamdlg__seen" aria-label={t("team.connect_title")}>
                  {paired.crystals.map((c) => (
                    <li key={c.crystal}>
                      {t(
                        c.state === "connected"
                          ? "team.pair.done"
                          : c.state === "unreachable"
                            ? "team.pair.no_link"
                            : c.state === "waits"
                              ? "team.pair.waits"
                              : c.state === "other_id"
                                ? "team.pair.other_id"
                                : "team.pair.closed",
                        { crystal: c.name ?? c.crystal.slice(0, 8) },
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {rows.has("other_id") && <p className="teamdlg__note">{t("team.error.identity_remote")}</p>}
              {stuck && <p className="teamdlg__note">{t("team.pair.new_link")}</p>}
              {page && (
                <section className="teamdlg__seen about" aria-label={t("about.title")}>
                  <h3>{page.crystal.name}</h3>
                  {page.about && <p className="about__text">{page.about}</p>}
                  {page.topics.length > 0 && (
                    <ul className="about__topics">
                      {page.topics.map((topic) => (
                        <li key={topic}>{topic}</li>
                      ))}
                    </ul>
                  )}
                  <p>{t("about.records", { count: page.records })}</p>
                  {!here && <AskForm link={page.link ?? splitAbout(text) ?? ""} features={page.features} />}
                </section>
              )}
              {seen && (
                <dl className="teamdlg__seen">
                  <dd>{t("join.crystal", { crystal: seen.crystal.name ?? "" })}</dd>
                  <dd>{t("join.role", { role: roleName(t, seen.role) })}</dd>
                </dl>
              )}
              {line && <p className="teamdlg__note">{line}</p>}
              {seen?.rebuilt && !seen.connected && (
                <fieldset className="teamdlg__field">
                  <legend id={`${ids}-rebuilt`}>
                    {t("team.rebuilt_question", { name: seen.rebuilt.name })}
                  </legend>
                  <Radios
                    labelledBy={`${ids}-rebuilt`}
                    value={rebuilt === null ? null : rebuilt ? "yes" : "no"}
                    onChange={(v) => setRebuilt(v === "yes")}
                    options={[
                      { value: "yes", label: t("team.yes") },
                      { value: "no", label: t("team.no") },
                    ]}
                  />
                </fieldset>
              )}
              {seen && !seen.connected && (
                <label className="teamdlg__field">
                  <span>{t("team.name")}</span>
                  <input
                    className="fld"
                    maxLength={200}
                    autoComplete="name"
                    value={shownName}
                    aria-describedby={everywhere ? `${ids}-everywhere` : undefined}
                    onChange={(e) => {
                      setFailure(null);
                      setName(e.target.value);
                    }}
                  />
                </label>
              )}
              {everywhere && (
                <small id={`${ids}-everywhere`} className="teamdlg__note">
                  {t("team.everywhere")}
                </small>
              )}
              {seen && !seen.connected && seen.people && <ConnectCard value={card} onChange={setCard} />}
              {seen && !seen.connected && (
                <fieldset className="teamdlg__field">
                  <legend id={`${ids}-keep`}>{t("team.keep")}</legend>
                  <Radios
                    row
                    labelledBy={`${ids}-keep`}
                    value={keep}
                    onChange={setKeep}
                    options={[
                      { value: "full", label: t("team.keep_full") },
                      { value: "brief", label: t("team.keep_brief") },
                    ]}
                  />
                </fieldset>
              )}
              {failure && (
                <p className="crymerge__error" role="alert">
                  {failure.text}
                  {failure.info && (
                    <span className="teamdlg__info" title={t("team.error.taken_info")}>
                      <Icon name="info" size={14} />
                      <span className="sr-only">{t("team.error.taken_info")}</span>
                    </span>
                  )}
                </p>
              )}
              <div className="crymerge__actions">
                {(!paired || again) && (
                  <Button size="sm" variant="ghost" onPress={close} isDisabled={busy}>
                    {t(paired ? "team.close" : "team.cancel")}
                  </Button>
                )}
                {unfinished ? (
                  <Button size="sm" isPending={busy} onPress={() => void finish()}>
                    {t("team.error.finish")}
                  </Button>
                ) : again ? (
                  <Button size="sm" type="submit" isPending={busy}>
                    {t("team.retry")}
                  </Button>
                ) : paired ? (
                  <Button size="sm" onPress={close}>
                    {t("team.close")}
                  </Button>
                ) : pairing ? (
                  <Button size="sm" type="submit" isPending={busy}>
                    {t("team.connect_do")}
                  </Button>
                ) : page ? (
                  here && (
                    <Button
                      size="sm"
                      onPress={() => {
                        rememberCrystal(here.id);
                        settingsWindow.close();
                        onClose();
                      }}
                    >
                      {t("about.open")}
                    </Button>
                  )
                ) : seen?.connected ? (
                  <Button size="sm" onPress={open}>
                    {t("team.open")}
                  </Button>
                ) : RETRY(failure?.code) && (seen || (target().url && target().code)) ? (
                  <Button size="sm" type="submit" isPending={busy}>
                    {t("team.retry")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    type="submit"
                    isPending={busy}
                    isDisabled={seen ? !canConnect : busy || !(target().url && target().code)}
                  >
                    {t("team.connect_do")}
                  </Button>
                )}
              </div>
            </form>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
