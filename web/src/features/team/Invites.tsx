// «Токены» и «Кто приглашает» in «Команда» (spec 2026-12-24-amemo-crystal-access-design, «Команда», «Токены»,
// «Кто приглашает»): the token for an agent, «Приглашают: администраторы / все», the people a member invited, removal with
// those who joined within 7 days and a device invitation that closes the earlier computers. An older server has no
// /team/settings: instead of the new buttons the section says «Сервер старее.» once.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import type { TeamMember, TeamRole, TeamToken } from "../../api/queries/team";
import { serverOlder, type TeamInvitesApi, teamInvitesApi } from "../../api/queries/teamInvites";
import type { TeamPlace } from "../../api/queries/teamSection";
import { Check } from "../../ui/Check";
import { Cure } from "../../ui/Cure";
import { formatDate } from "../../ui/format";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { PassFace } from "../people/lazy";
import { Fault, Group, Item, Row, Switch } from "../settings/Row";
import { Confirm } from "./Confirm";
import { CHAIN_NAMES, chainOf } from "./chain";
import { roleName, teamError } from "./words";
import "./i18n/load";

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
    <Group>
      <Row
        label={t("team.section.copy_of", { date: when ? formatDate(when, i18n.language) : "" })}
        fault={failure}
      >
        <Button size="sm" isPending={busy} onPress={() => void admit()}>
          {t("team.section.let_in")}
        </Button>
      </Row>
    </Group>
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
  const [busy, setBusy] = useState(false);
  const label = t("team.section.who_invites");
  const change = async (on: boolean) => {
    setFailure("");
    setBusy(true);
    try {
      await api.setPassOn(on);
      await qc.invalidateQueries({ queryKey: settingsKey(place) });
      await qc.invalidateQueries({ queryKey: ["team"] });
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row label={label} info={t("team.section.invite_tip")} fault={failure}>
      <Switch label={label} checked={passOn} disabled={busy} onChange={(on) => void change(on)} />
    </Row>
  );
}

/** The roles a person may give with an invitation: not above their own. */
export function rolesUpTo(role: TeamRole | null): TeamRole[] {
  const all: TeamRole[] = ["reader", "member", "admin"];
  return role ? all.slice(0, all.indexOf(role) + 1) : [];
}

/** «Мои приглашённые»: a member who is not an administrator sees the people they invited (GET /team/members). */
export function MyInvited({ members, me }: { members: TeamMember[]; me: string | null }) {
  const { t, i18n } = useTranslation();
  const mine = members.filter((m) => m.uid !== me && m.invited_by === me);
  if (mine.length === 0) return null;
  return (
    <section className="teamsec__part" aria-label={t("team.section.my_invited")}>
      <Group title={t("team.section.my_invited")}>
        <MovingRows className="setlist" order={shortOrder(mine, (m) => m.uid)}>
          {mine.map((m) => (
            <Item
              key={m.uid}
              mark={<PassFace id={m.id} />}
              name={m.name ?? m.agent}
              state={
                <>
                  {roleName(t, m.role)} ·{" "}
                  {t("team.section.joined", { date: formatDate(m.joined_at, i18n.language) })}
                  {m.removed_at && (
                    <> · {t("team.section.removed", { date: formatDate(m.removed_at, i18n.language) })}</>
                  )}
                </>
              }
            />
          ))}
        </MovingRows>
      </Group>
    </section>
  );
}

/** «приглашение: Борис» after a member's date. */
export function InvitedBy({ member }: { member: TeamMember }) {
  const { t } = useTranslation();
  if (!member.invited_by_name) return null;
  return <> · {t("team.section.invited_by", { name: member.invited_by_name })}</>;
}

/** «Исключить Бориса?» with the box «… за 7 дней: 12», on by default, and their names; no such people — no box. */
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
  const unheard = invites.failed
    ? teamError(invites.failed, t) || errorText(invites.failed, t("region.offline"))
    : "";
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
      {fresh && unheard && (
        <Fault role="alert">
          {unheard} <Cure text={unheard} retry={() => void invites.retry()} />
        </Fault>
      )}
      {chain.length > 0 && (
        <div className="teamdlg__lines">
          <Check checked={withChain} onChange={setWithChain}>
            {t("team.section.chain", { count: chain.length })}
          </Check>
          <p className="teamdlg__note">
            {names.join(", ")}
            {more > 0 && <> {t("team.section.more", { count: more })}</>}
          </p>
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
export function tokenName(tk: TeamToken) {
  return tk.agent ? tk.device.replace(/^(AI|Agent) · /, "") : tk.device;
}

export const deviceName = (tk: TeamToken, t: TFunction) =>
  tk.agent ? t("team.section.agent_device", { client: tokenName(tk) }) : tk.device;

/** The token in use in a list: the one the server marks current, else this computer's own; undefined — the page
 *  cannot tell (a server before the mark). */
export function inUse(list: TeamToken[] | undefined, device?: string | null): string | null | undefined {
  const marked = list?.find((tk) => tk.current)?.id;
  if (marked) return marked;
  if (device) return device;
  return list?.some((tk) => tk.current !== undefined) ? null : undefined;
}
