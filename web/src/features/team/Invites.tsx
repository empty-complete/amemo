// «Токены» и «Кто приглашает» in «Команда» (spec 2026-12-24-amemo-crystal-access-design, «Команда», «Токены»,
// «Кто приглашает»): the token for AI, «Приглашают: администраторы / все», the people a member invited, removal with
// those who joined within 7 days and a device invitation that closes the earlier computers. An older server has no
// /team/settings: instead of the new buttons the section says «Сервер старее.» once.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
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
import { PillSelect } from "../../ui/PillSelect";
import { useCopy } from "../../ui/useCopy";
import { Confirm } from "./Confirm";
import { CHAIN_NAMES, chainOf } from "./chain";
import { roleName, teamError } from "./words";

/** The clients a token for AI is named after: «AI · Claude» in the list. Product names, not words. */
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
    older: q.isError && serverOlder(q.error),
    known: q.isSuccess,
  };
}

/** «Сервер старее.»: the new buttons are not there. */
export function ServerOlder() {
  const { t } = useTranslation();
  return <p className="teamsec__note">{t("team.error.server_old")}</p>;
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
      <PillSelect
        label={t("team.section.who_invites")}
        value={passOn ? "everyone" : "admins"}
        onChange={(v) => void change(v)}
      >
        <option value="admins">{t("team.section.admins")}</option>
        <option value="everyone">{t("team.section.everyone")}</option>
      </PillSelect>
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

/** «Токен для AI»: a token of one's agent, shown once with «Скопировать». */
export function AiToken({ api, onMade }: { api: TeamInvitesApi; onMade: () => void }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("record.copy_failed"));
  const [made, setMade] = useState<TeamAgentToken | null>(null);
  const [failure, setFailure] = useState("");
  const make = async (client: string) => {
    setFailure("");
    try {
      setMade(await api.agentToken(client));
      onMade();
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    }
  };
  return (
    <div className="teamsec__add">
      {made ? (
        <div className="teammade" role="status">
          <span className="teammade__label">{made.device}</span>
          <span className="teammade__row">
            <code className="teammade__value">{made.token}</code>
            <IconButton
              icon="copy"
              label={t("team.section.copy")}
              onPress={() => void copy(made.token, t("team.section.copied"))}
            />
          </span>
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
        >
          <Icon name="plus" />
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

/** «Исключить Бориса?» with the box «Вошли за 7 дней: 12», on by default; no such people — no box. */
export function RemoveMember({
  api,
  member,
  members,
  chained,
  onClose,
  onDone,
}: {
  api: TeamInvitesApi;
  member: TeamMember;
  members: TeamMember[];
  /** The server knows chain=1 (it is newer). */
  chained: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const chain = chained ? chainOf(members, member.uid) : [];
  const [withChain, setWithChain] = useState(true);
  const name = member.name ?? member.agent;
  const names = chain.slice(0, CHAIN_NAMES).map((m) => m.name ?? m.agent);
  const more = chain.length - names.length;
  return (
    <Confirm
      title={t("team.section.remove_title", { name })}
      text={t("team.section.remove_text", { name })}
      action={t("team.section.remove")}
      onClose={onClose}
      run={async () => {
        await api.removeWithChain(member.uid, chain.length > 0 && withChain);
        onDone();
      }}
    >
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
  closing,
  onChange,
}: {
  tokens: TeamToken[];
  closing: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const { t } = useTranslation();
  if (tokens.length === 0) return null;
  const names = tokens
    .filter((tk) => closing.has(tk.id))
    .map((tk) => tk.device)
    .join(", ");
  return (
    <fieldset className="teamsec__close" aria-label={t("team.section.close_earlier", { names })}>
      <legend className="teamsec__sub">{t("team.section.close_earlier", { names })}</legend>
      {tokens.map((tk) => (
        <Check
          key={tk.id}
          checked={closing.has(tk.id)}
          onChange={(on) => {
            const next = new Set(closing);
            if (on) next.add(tk.id);
            else next.delete(tk.id);
            onChange(next);
          }}
        >
          {tk.device}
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
  onMade,
  children,
}: {
  api: TeamInvitesApi;
  member: string;
  tokens: TeamToken[];
  onMade: () => void;
  /** Shows the invitation made (the link once). */
  children: (made: TeamInvitationMade) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState<Set<string>>(() => new Set(tokens.map((tk) => tk.id)));
  const [made, setMade] = useState<TeamInvitationMade | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const go = async () => {
    setBusy(true);
    setFailure("");
    try {
      setMade(await api.inviteDevice(member, [...closing]));
      onMade();
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  if (made) return <>{children(made)}</>;
  return (
    <div className="teamsec__add">
      {open ? (
        <>
          <CloseEarlier tokens={tokens} closing={closing} onChange={setClosing} />
          <Button size="sm" variant="ghost" isPending={busy} onPress={() => void go()}>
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
