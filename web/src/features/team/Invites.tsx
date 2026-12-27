// «Токены» и «Кто приглашает» in «Команда» (spec 2026-12-24-amemo-crystal-access-design, «Команда», «Токены»,
// «Кто приглашает»): the token for an agent, «Приглашают: администраторы / все», the people a member invited, removal with
// those who joined within 7 days and a device invitation that closes the earlier computers. An older server has no
// /team/settings: instead of the new buttons the section says «Сервер старее.» once.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import type { TeamInvitationMade, TeamMember, TeamRole, TeamToken } from "../../api/queries/team";
import {
  serverOlder,
  type TeamAgentToken,
  type TeamInvitesApi,
  teamInvitesApi,
} from "../../api/queries/teamInvites";
import type { TeamPlace } from "../../api/queries/teamSection";
import { Check } from "../../ui/Check";
import { formatDate } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { PillMenu } from "../../ui/PillMenu";
import { Select } from "../../ui/Select";
import { useCopy } from "../../ui/useCopy";
import { Confirm } from "./Confirm";
import { CHAIN_NAMES, chainOf } from "./chain";
import { roleName, teamError } from "./words";

/** The clients a token for an agent is named after: «Агент · Claude» in the list. Product names, not words. */
const CLIENTS = ["Claude", "Codex", "OpenCode", "Antigravity"];

const settingsKey = (place: TeamPlace) => [
  "team",
  place.kind === "server" ? "server" : place.crystal,
  "settings",
];

/** «Приглашают» of the server and whether it is older (no /team/settings). */
export function useTeamSettings(place: TeamPlace) {
  const api = useMemo(() => teamInvitesApi(place), [place]);
  const q = useQuery({ queryKey: settingsKey(place), queryFn: api.settings, retry: false });
  return {
    api,
    passOn: q.data?.pass_on ?? false,
    /** The server was restored from a copy and holds the login by key until «Впустить» (net-10). */
    held: q.data?.held ?? null,
    older: q.isError && serverOlder(q.error),
    known: q.isSuccess,
    /** /team/settings failed for another reason than an older server: shown with «Повторить» where it matters. */
    failed: q.isError && !serverOlder(q.error) ? q.error : null,
    retry: () => q.refetch(),
  };
}

/** A limit in the words of the action («Удалите лишнее приглашение.», «Отзовите лишний токен.»); otherwise "". */
export function limitError(e: unknown, t: (k: string) => string, word: string): string {
  return e instanceof ApiError && e.code === "too_many" ? t(word) : "";
}

/** «Сервер старее.»: the new buttons are not there. */
export function ServerOlder() {
  const { t } = useTranslation();
  return <p className="teamsec__note">{t("team.error.server_old")}</p>;
}

/** A restored server (net-10): «Копия от …: проверьте участников.» · «Впустить» lets the members in by key again. */
export function CopyOf({
  api,
  place,
  held,
}: {
  api: TeamInvitesApi;
  place: TeamPlace;
  held: { at?: string; copied_at?: string | null };
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const when = held.copied_at ?? held.at;
  const admit = async () => {
    setBusy(true);
    setFailure("");
    try {
      await api.admit();
      void qc.invalidateQueries({ queryKey: settingsKey(place) });
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="teamsec__invite" data-held>
      <p className="teamsec__note">
        {t("team.section.copy_of", { date: when ? formatDate(when, i18n.language) : "" })}
      </p>
      <Button size="sm" variant="primary" isPending={busy} onPress={() => void admit()}>
        {t("team.section.let_in")}
      </Button>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

/** «Приглашают: администраторы / все» — an administrator's setting. */
export function WhoInvites({
  api,
  place,
  passOn,
}: {
  api: TeamInvitesApi;
  place: TeamPlace;
  passOn: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [failure, setFailure] = useState("");
  const change = async (v: string) => {
    setFailure("");
    try {
      await api.setPassOn(v === "everyone");
      void qc.invalidateQueries({ queryKey: settingsKey(place) });
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    }
  };
  return (
    <div className="teamsec__invite">
      <span className="teamsec__note" aria-hidden="true">
        {t("team.section.who_invites")}
      </span>
      <Select
        look="pill"
        label={t("team.section.who_invites")}
        value={passOn ? "everyone" : "admins"}
        onChange={(v) => void change(v)}
      >
        <option value="admins">{t("team.section.admins")}</option>
        <option value="everyone">{t("team.section.everyone")}</option>
      </Select>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

/** The roles a person may give with an invitation: not above their own. */
export function rolesUpTo(role: TeamRole | null): TeamRole[] {
  const all: TeamRole[] = ["reader", "member", "admin"];
  return role ? all.slice(0, all.indexOf(role) + 1) : [];
}

/** «Токен для агента»: a token of one's agent, shown once with «Скопировать». */
export function AiToken({ api, onMade }: { api: TeamInvitesApi; onMade: () => void }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("record.copy_failed"));
  const [made, setMade] = useState<TeamAgentToken | null>(null);
  const [failure, setFailure] = useState("");
  // one choice — one token: a second choice while the first request runs is dropped (a ref, so two quick ones too)
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const make = async (client: string) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailure("");
    try {
      setMade(await api.agentToken(client));
      onMade();
    } catch (e) {
      setFailure(
        limitError(e, t, "team.section.ai_too_many") || teamError(e, t) || errorText(e, t("region.offline")),
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="teamsec__add">
      {made ? (
        <div className="teammade" role="status">
          <span className="teammade__label">{t("team.section.agent_device", { client: made.name })}</span>
          <span className="teammade__row">
            <code className="teammade__value">{made.token}</code>
            <IconButton
              icon="copy"
              label={t("team.section.copy")}
              onPress={() => void copy(made.token, t("team.section.copied"))}
            />
          </span>
          <span className="muted">{t("team.section.token_once")}</span>
          <span className="sr-only" aria-live="polite">
            {message}
          </span>
        </div>
      ) : (
        <PillMenu
          label={t("team.section.ai_token")}
          items={CLIENTS.map((c) => ({ id: c, name: c }))}
          selectedKey=""
          onSelect={(c) => void make(c)}
          buttonClassName={busy ? "is-pending" : undefined}
        >
          <Icon name={busy ? "refresh" : "plus"} />
          <span>{t("team.section.ai_token")}</span>
        </PillMenu>
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

/** «Мои приглашённые»: a member who is not an administrator sees the people they invited (GET /team/members). */
export function MyInvited({ members, me }: { members: TeamMember[]; me: string | null }) {
  const { t, i18n } = useTranslation();
  const mine = members.filter((m) => m.uid !== me && m.invited_by === me);
  if (mine.length === 0) return null;
  return (
    <section className="teamsec__part" aria-label={t("team.section.my_invited")}>
      <h4 className="teamsec__head">{t("team.section.my_invited")}</h4>
      <ul className="teamsec__list">
        {mine.map((m) => (
          <li key={m.uid} className="teamrow">
            <span className="teamrow__main">
              <span className="teamrow__who">
                <Icon name="user" />
                <span className="teamrow__name">{m.name ?? m.agent}</span>
              </span>
              <span className="teamrow__meta">
                {roleName(t, m.role)} ·{" "}
                {t("team.section.joined", { date: formatDate(m.joined_at, i18n.language) })}
                {m.removed_at && (
                  <> · {t("team.section.removed", { date: formatDate(m.removed_at, i18n.language) })}</>
                )}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** «приглашение: Борис» after a member's date. */
export function InvitedBy({ member }: { member: TeamMember }) {
  const { t } = useTranslation();
  if (!member.invited_by_name) return null;
  return <> · {t("team.section.invited_by", { name: member.invited_by_name })}</>;
}

/** «Исключить Бориса?» with the box «… за 7 дней: 12», on by default; no such people — no box. */
export function RemoveMember({
  api,
  member,
  members,
  invites,
  refresh,
  onClose,
  onDone,
}: {
  api: TeamInvitesApi;
  member: TeamMember;
  members: TeamMember[];
  /** «Приглашают» of the server: chain=1 only where it is known (newer). */
  invites: ReturnType<typeof useTeamSettings>;
  /** Fetch the members again: the number in the box is the number the server removes. */
  refresh: () => Promise<unknown>;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [fresh, setFresh] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the dialog opens
  useEffect(() => {
    let live = true;
    void Promise.all([refresh(), invites.failed ? invites.retry() : null]).finally(
      () => live && setFresh(true),
    );
    return () => {
      live = false;
    };
  }, []);
  const chain = invites.known ? chainOf(members, member.uid) : [];
  const [withChain, setWithChain] = useState(true);
  const name = member.name ?? member.agent;
  const names = chain.slice(0, CHAIN_NAMES).map((m) => m.name ?? m.agent);
  const more = chain.length - names.length;
  return (
    <Confirm
      title={t("team.section.remove_title", { name })}
      text={t("team.section.remove_text", { name })}
      action={t("team.section.remove")}
      ready={fresh && !invites.failed}
      onClose={onClose}
      run={async () => {
        await api.removeWithChain(member.uid, chain.length > 0 && withChain);
        onDone();
      }}
    >
      {fresh && invites.failed && (
        <p className="crymerge__error" role="alert">
          {teamError(invites.failed, t) || errorText(invites.failed, t("region.offline"))}{" "}
          <Button size="sm" variant="ghost" onPress={() => void invites.retry()}>
            {t("team.retry")}
          </Button>
        </p>
      )}
      {chain.length > 0 && (
        <div className="teamdlg__row">
          <Check checked={withChain} onChange={setWithChain}>
            {t("team.section.chain", { count: chain.length })}
          </Check>
          <InfoTip label={t("team.section.chain", { count: chain.length })}>
            {names.join(", ")}
            {more > 0 && <> {t("team.section.more", { count: more })}</>}
          </InfoTip>
        </div>
      )}
    </Confirm>
  );
}

/** «Закрыть прежние: Ноутбук, Телефон» — an administrator's device invitation for another member closes the earlier
 *  computers at once; all boxes are on. */
export function CloseEarlier({
  tokens,
  off,
  onChange,
}: {
  tokens: TeamToken[];
  /** The computers whose box was taken off: every other one, a late or a new one too, is closed. */
  off: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const { t } = useTranslation();
  if (tokens.length === 0) return null;
  const names = tokens
    .filter((tk) => !off.has(tk.id))
    .map((tk) => deviceName(tk, t))
    .join(", ");
  return (
    <fieldset className="teamsec__close" aria-label={t("team.section.close_earlier", { names })}>
      <legend className="teamsec__sub">{t("team.section.close_earlier", { names })}</legend>
      {tokens.map((tk) => (
        <Check
          key={tk.id}
          checked={!off.has(tk.id)}
          onChange={(on) => {
            const next = new Set(off);
            if (on) next.delete(tk.id);
            else next.add(tk.id);
            onChange(next);
          }}
        >
          {deviceName(tk, t)}
        </Check>
      ))}
    </fieldset>
  );
}

/** An administrator's «add a device» for another member, with «Закрыть прежние». */
export function DeviceFor({
  api,
  member,
  tokens,
  listed,
  onMade,
  children,
}: {
  api: TeamInvitesApi;
  member: string;
  tokens: TeamToken[];
  /** The query of the token list: the link waits for it, so no lost computer stays open by a late answer. */
  listed: { isSuccess: boolean; error: unknown; refetch: () => unknown };
  onMade: () => void;
  /** Shows the invitation made (the link once). */
  children: (made: TeamInvitationMade) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [off, setOff] = useState<Set<string>>(() => new Set());
  const closing = tokens.filter((tk) => !off.has(tk.id)).map((tk) => tk.id);
  const [made, setMade] = useState<TeamInvitationMade | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const go = async () => {
    setBusy(true);
    setFailure("");
    try {
      setMade(await api.inviteDevice(member, closing));
      onMade();
    } catch (e) {
      setFailure(
        limitError(e, t, "team.section.invite_too_many") ||
          teamError(e, t) ||
          errorText(e, t("region.offline")),
      );
    } finally {
      setBusy(false);
    }
  };
  if (made) return <>{children(made)}</>;
  return (
    <div className="teamsec__add">
      {open ? (
        <>
          <CloseEarlier tokens={tokens} off={off} onChange={setOff} />
          {listed.error ? (
            <p className="crymerge__error" role="alert">
              {teamError(listed.error, t) || errorText(listed.error, t("region.offline"))}{" "}
              <Button size="sm" variant="ghost" onPress={() => void listed.refetch()}>
                {t("team.retry")}
              </Button>
            </p>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            isPending={busy || (!listed.isSuccess && !listed.error)}
            isDisabled={!listed.isSuccess}
            onPress={() => void go()}
          >
            <Icon name="plus" />
            {t("team.section.add_device")}
          </Button>
        </>
      ) : (
        <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
          <Icon name="plus" />
          {t("team.section.add_device")}
        </Button>
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

/** What came from this computer, by via: its devices and tokens for agents, then theirs — one person's live tokens, never
 *  the computer or browser in use. current undefined — the page cannot tell which one is in use (an older server):
 *  then nothing is offered, since any of them may be it. */
export function issuedFrom(
  tokens: TeamToken[],
  root: string,
  current: string | null | undefined,
): TeamToken[] {
  if (current === undefined) return [];
  const out: TeamToken[] = [];
  const seen = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const tk of tokens)
      if (!seen.has(tk.id) && tk.via && seen.has(tk.via) && !tk.revoked_at) {
        seen.add(tk.id);
        grew = true;
        if (tk.id !== current && !tk.current) out.push(tk);
      }
  }
  return out;
}

/** «Отозвать» one computer: the window names what came from it, all boxes on, and closes them together
 *  (POST /team/tokens/revoke); an older server — the one token, as before. */
export function RevokeDevice({
  api,
  invites,
  token,
  tokens,
  current,
  title,
  text,
  extra,
  onClose,
  onDone,
}: {
  /** The one-token revoke of the section (an older server). */
  api: { revoke: (id: string) => Promise<unknown> };
  invites?: { api: TeamInvitesApi; older: boolean };
  token: TeamToken;
  /** The live tokens of the same person. */
  tokens: TeamToken[];
  /** The token in use: from the list (current) or this computer's own; undefined — not known. */
  current: string | null | undefined;
  title: string;
  text: string;
  extra?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const many = invites && !invites.older ? issuedFrom(tokens, token.id, current) : [];
  const [off, setOff] = useState<Set<string>>(() => new Set());
  return (
    <Confirm
      title={title}
      text={text}
      extra={extra}
      action={t("team.section.revoke")}
      onClose={onClose}
      run={async () => {
        const also = many.filter((tk) => !off.has(tk.id)).map((tk) => tk.id);
        if (invites && also.length > 0) await invites.api.revokeMany([token.id, ...also]);
        else await api.revoke(token.id);
        onDone();
      }}
    >
      {many.length > 0 && (
        <fieldset className="teamsec__close">
          <legend className="teamsec__sub">{t("team.section.together")}</legend>
          {many.map((tk) => (
            <Check
              key={tk.id}
              checked={!off.has(tk.id)}
              onChange={(on) => {
                const next = new Set(off);
                if (on) next.delete(tk.id);
                else next.add(tk.id);
                setOff(next);
              }}
            >
              {deviceName(tk, t)}
            </Check>
          ))}
        </fieldset>
      )}
    </Confirm>
  );
}

/** A token for an agent and a device look different by what the server says (agent), not by the name. */
export const tokenIcon = (tk: TeamToken) => (tk.agent ? "agent" : "device");

/** The name in the list: a token of an agent by its client in the language of the screen (the server writes «Agent ·
 *  Claude», before 0.1.0a20 «AI · Claude»), a computer or a phone as it named itself. */
export const deviceName = (tk: TeamToken, t: TFunction) =>
  tk.agent ? t("team.section.agent_device", { client: tk.device.replace(/^(AI|Agent) · /, "") }) : tk.device;

/** The token in use in a list: the one the server marks current, else this computer's own; undefined — the page
 *  cannot tell (a server before the mark). */
export function inUse(list: TeamToken[] | undefined, device?: string | null): string | null | undefined {
  const marked = list?.find((tk) => tk.current)?.id;
  if (marked) return marked;
  if (device) return device;
  return list?.some((tk) => tk.current !== undefined) ? null : undefined;
}
