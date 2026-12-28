// «Команда» of a team crystal (spec 2026-12-13-amemo-team-crystal-service-design, «Интерфейс»): members with role and
// date, role change and removal; invitations — made with a role and a lifetime, the link shown once; devices of each
// member with last use and revoke; a device invitation for oneself; the access log, newest first. The same section
// works on the team server itself and through the member's own amemo (TeamPlace). What a role may see follows the
// server's role table: a member who is not an administrator sees only their own devices.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { data, api as http } from "../../api/client";
import { errorText } from "../../api/errors";
import type { TeamInvitationMade, TeamMember, TeamRole, TeamToken } from "../../api/queries/team";
import { aboutApi } from "../../api/queries/team";
import type { TeamInvitesApi } from "../../api/queries/teamInvites";
import { type TeamApi, type TeamPlace, teamApi } from "../../api/queries/teamSection";
import { dayText, formatDate } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { RelativeTime } from "../../ui/RelativeTime";
import { Select } from "../../ui/Select";
import { useCopy } from "../../ui/useCopy";
import { Window, WindowFoot } from "../../ui/Window";
import { MakeOwner, signOwner, unsignedLine } from "../crystals/about/Handover";
import { PassFace } from "../people/lazy";
import { usePeopleOn } from "../people/store";
import { Fault, Group, Item, None, Row, Switch } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { TeamAsks } from "./Asks";
import { Confirm } from "./Confirm";
import {
  AiToken,
  CopyOf,
  DeviceFor,
  deviceName,
  InvitedBy,
  inUse,
  limitError,
  MyInvited,
  RemoveMember,
  RevokeDevice,
  rolesUpTo,
  ServerOlder,
  tokenIcon,
  useTeamSettings,
  WhoInvites,
} from "./Invites";
import { NewIds } from "./NewIds";
import { roleName, teamError } from "./words";
import "./i18n/load";
import "../crystals/about/i18n/load";
import "./team-dialogs.css";

const ROLES: TeamRole[] = ["reader", "member", "admin"];
const DAYS = [1, 7, 30];

const key = (place: TeamPlace, what: string) => [
  "team",
  place.kind === "server" ? "server" : place.crystal,
  what,
];

export function TeamSection({
  place,
  teamRole: role,
  me,
  device,
}: {
  place: TeamPlace;
  /** The role of this person in the crystal. */
  teamRole: TeamRole | null;
  /** The uid of this person on the server. */
  me: string | null;
  /** The token id of this device, when known: revoking it stops this device's exchange. */
  device?: string | null;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const api = useMemo(() => teamApi(place), [place]);
  const admin = role === "admin";
  // «Токены» и «Кто приглашает»: an older server has no /team/settings — no new buttons, «Сервер старее.»
  const invites = useTeamSettings(place);
  const fresh = !invites.older;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["team"] });
  return (
    <div className="teamsec">
      {admin && invites.held && <CopyOf api={invites.api} place={place} held={invites.held} />}
      {admin && <TeamAsks place={place} />}
      {admin ? (
        <Members api={api} place={place} me={me} device={device} invites={invites} />
      ) : (
        <>
          {invites.passOn ? (
            <Invited api={api} place={place} me={me} />
          ) : (
            <p className="teamsec__note">{t("team.section.members_admin_only")}</p>
          )}
          <OwnDevices api={api} place={place} me={me} device={device} invites={invites} />
        </>
      )}
      {admin && <NewIds api={api} place={place} />}
      {admin && fresh && <Outside api={api} place={place} />}
      {(admin || invites.passOn) && <Invitations api={api} place={place} role={role} />}
      {admin && invites.known && <WhoInvites api={invites.api} place={place} passOn={invites.passOn} />}
      {fresh ? <AiToken api={invites.api} onMade={refresh} /> : <ServerOlder />}
      {admin && <Log api={api} place={place} />}
    </div>
  );
}

/** «Чужие Pass Card: N» with its switch (net-13): cards members bring from other servers. A server without
 * cards answers with an error — then there is no row. */
function Outside({ api, place }: { api: TeamApi; place: TeamPlace }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const people = useQuery({ queryKey: key(place, "people"), queryFn: api.people, retry: false });
  const set = useMutation({
    mutationFn: api.setPeople,
    onSuccess: (got) => qc.setQueryData(key(place, "people"), got),
  });
  if (!people.data) return null;
  return (
    <div className="teamsec__part">
      <div className="teamrow">
        <span className="teamrow__main" aria-hidden="true">
          {t("team.section.cards_outside", { n: people.data.count.toLocaleString(i18n.language) })}
        </span>
        <Switch
          label={t("team.section.cards_outside", { n: people.data.count.toLocaleString(i18n.language) })}
          checked={people.data.brought}
          disabled={set.isPending}
          onChange={(on) => set.mutate(on)}
        />
      </div>
    </div>
  );
}

/** «Мои приглашённые» of a member who is not an administrator, at «Приглашают: все». */
function Invited({ api, place, me }: { api: TeamApi; place: TeamPlace; me: string | null }) {
  const members = useQuery({ queryKey: key(place, "members"), queryFn: api.members });
  if (members.isPending) return <RegionState state="loading" />;
  if (members.isError) return <Failure error={members.error} retry={() => members.refetch()} />;
  return <MyInvited members={members.data.members} me={me} />;
}

function Failure({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useTranslation();
  return (
    <RegionState
      state="error"
      message={teamError(error, t) || errorText(error, t("region.offline"))}
      retry={retry}
    />
  );
}

/** The owner of the crystal (net-8, «Назначить владельцем»): read from the crystal page. `known` is false when the
 * server has no page (an older server, or a kept page built from the copy): then there is no button. `sign` — the id
 * of the new owner the change is signed for (a20): only in the own amemo, where the key of the owner is. */
function useOwner(place: TeamPlace) {
  const qc = useQueryClient();
  const page = useQuery({
    queryKey: key(place, "about"),
    queryFn: async () =>
      place.kind === "server"
        ? data(await http.GET("/about"))
        : data(await http.GET("/crystals/{id}/about", { params: { path: { id: place.crystal } } })),
    retry: false,
  });
  const set = useMutation({
    mutationFn: async ({ uid, sign }: { uid: string; sign?: { to: string; password?: string } }) => {
      if (place.kind === "server") return data(await http.PUT("/about/owner", { body: { uid } }));
      return sign
        ? signOwner(place.crystal, uid, sign.to, sign.password)
        : aboutApi.owner(place.crystal, uid);
    },
    onSuccess: (fresh) => {
      qc.setQueryData(key(place, "about"), (old: object | undefined) => ({ ...old, ...fresh }));
      if (place.kind === "remote") void qc.invalidateQueries({ queryKey: ["crystal-about", place.crystal] });
      void qc.invalidateQueries({ queryKey: ["team"] });
    },
  });
  const p = page.data as
    | { hash?: string | null; owner?: { uid?: string; name?: string | null } | null }
    | undefined;
  return {
    known: !!p && (p.hash != null || p.owner != null),
    uid: p?.owner?.uid ?? null,
    set,
  };
}

function Members({
  api,
  place,
  me,
  device,
  invites,
}: {
  api: TeamApi;
  place: TeamPlace;
  me: string | null;
  device?: string | null;
  invites: ReturnType<typeof useTeamSettings>;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const members = useQuery({ queryKey: key(place, "members"), queryFn: api.members });
  const tokens = useQuery({ queryKey: key(place, "tokens-all"), queryFn: () => api.tokens(true) });
  const [query, setQuery] = useState("");
  const [step, setStep] = useState<{ uid: string; role: TeamRole } | null>(null);
  const [changed, setChanged] = useState<{ member: TeamMember; now: TeamRole } | null>(null);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const [failure, setFailure] = useState("");
  // «Люди» (net-4): the link opens the section of the own app; a server page has none
  const peopleOn = usePeopleOn();
  const owner = useOwner(place);
  const [newOwner, setNewOwner] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [naming, setNaming] = useState<{ member: TeamMember; to: string; fresh: boolean } | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["team"] });
  const change = async (m: TeamMember, sign?: { to: string; password?: string }) => {
    const unsigned = (await owner.set.mutateAsync({ uid: m.uid, sign })).handover;
    const done = t("about.new_owner", { name: m.name ?? m.agent, date: dayText(new Date(), i18n.language) });
    setNewOwner(unsigned ? `${done} · ${unsignedLine(unsigned, unsigned.uid === me, t)}` : done);
  };
  const makeOwner = async (m: TeamMember) => {
    setFailure("");
    setAsking(true);
    try {
      const known = place.kind === "server" ? null : await aboutApi.ownerTo(place.crystal, m.uid);
      const to = known?.to ?? known?.new;
      if (to) setNaming({ member: m, to, fresh: !known?.to });
      else await change(m);
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setAsking(false);
    }
  };
  if (members.isPending) return <RegionState state="loading" />;
  if (members.isError) return <Failure error={members.error} retry={() => members.refetch()} />;
  const active = members.data.members.filter((m) => !m.removed_at);
  const admins = active.filter((m) => m.role === "admin").length;
  const byPerson = new Map<string, TeamToken[]>();
  for (const tk of tokens.data?.tokens ?? [])
    if (!tk.revoked_at) byPerson.set(tk.person, [...(byPerson.get(tk.person) ?? []), tk]);

  const filtered = active.filter((m) =>
    (m.name ?? m.agent).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const setRole = async (m: TeamMember, next: TeamRole, undo = false) => {
    if (m.role === next) return;
    if (me === m.uid) {
      setStep({ uid: m.uid, role: next });
      return;
    }
    setFailure("");
    try {
      await api.setRole(m.uid, next);
      setChanged(undo ? null : { member: m, now: next });
      refresh();
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    }
  };

  return (
    <section className="teamsec__part" aria-label={t("team.section.members")}>
      {(active.length > 20 || query) && (
        <input
          className="fld"
          type="search"
          aria-label={t("team.section.find")}
          placeholder={t("team.section.find")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <Group
        title={t("team.section.members")}
        action={
          peopleOn && (
            <IconButton
              icon="team"
              label={t("team.section.people")}
              onPress={() => settingsWindow.open("people")}
            />
          )
        }
      >
        {newOwner && (
          <p className="teamsec__note" role="status">
            {newOwner}
          </p>
        )}
        {changed && active.some((m) => m.uid === changed.member.uid && m.role === changed.now) && (
          <Row label={changed.member.name ?? changed.member.agent} value={roleName(t, changed.now)}>
            <Button
              size="sm"
              variant="ghost"
              onPress={() =>
                void setRole({ ...changed.member, role: changed.now }, changed.member.role, true)
              }
            >
              {t("team.section.undo")}
            </Button>
          </Row>
        )}
        {!filtered.length && <None>{t("settings.none")}</None>}
        <ul className="setlist">
          {filtered.map((m) => {
            const last = m.role === "admin" && admins === 1;
            return (
              <Item
                key={m.uid}
                mark={<PassFace id={m.id} />}
                name={m.name ?? m.agent}
                note={m.uid === me ? t("team.section.you") : undefined}
                info={last ? t("team.section.another") : undefined}
                state={
                  <>
                    {owner.uid === m.uid && <>{t("about.owner", { name: m.name ?? m.agent })} · </>}
                    {t("team.section.joined", { date: formatDate(m.joined_at, i18n.language) })}
                    {m.as_author != null && <> · {t("team.section.as_author", { count: m.as_author })}</>}
                    {m.as_author != null && m.as_author_name && (
                      <>, {t("team.section.before", { name: m.as_author_name })}</>
                    )}
                    <InvitedBy member={m} />
                  </>
                }
                action={
                  <Select
                    label={t("team.section.role_of", { name: m.name ?? m.agent })}
                    value={m.role}
                    onChange={(v) => void setRole(m, v as TeamRole)}
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r} disabled={last && r !== "admin"}>
                        {roleName(t, r)}
                      </option>
                    ))}
                  </Select>
                }
                menu={
                  <IconButton
                    icon="cross"
                    label={last ? t("team.section.last_admin") : t("team.section.remove")}
                    isDisabled={last}
                    onPress={() => setRemoving(m)}
                  />
                }
              >
                {owner.known && m.role === "admin" && owner.uid !== m.uid && (
                  <IconButton
                    icon="shield"
                    label={t("about.make_owner")}
                    isDisabled={asking || owner.set.isPending}
                    onPress={() => void makeOwner(m)}
                  />
                )}
                <Devices
                  api={api}
                  tokens={byPerson.get(m.uid) ?? []}
                  own={m.uid === me}
                  me={me}
                  device={device}
                  current={inUse(tokens.data?.tokens, device)}
                  invites={invites}
                  onChange={refresh}
                />
                {m.uid !== me && !invites.older && (
                  <DeviceFor
                    api={invites.api}
                    member={m.uid}
                    tokens={byPerson.get(m.uid) ?? []}
                    listed={tokens}
                    onMade={refresh}
                  >
                    {(made) => <Made made={made} note={t("team.section.add_device_note")} />}
                  </DeviceFor>
                )}
              </Item>
            );
          })}
        </ul>
        {failure && <Fault role="alert">{failure}</Fault>}
      </Group>
      {step && (
        <Confirm
          title={t("team.section.step_down")}
          text={t("team.section.step_why")}
          action={t("team.section.step_yes")}
          onClose={() => setStep(null)}
          run={async () => {
            await api.setRole(step.uid, step.role);
            refresh();
            await qc.invalidateQueries({ queryKey: ["session"] });
            await qc.invalidateQueries({ queryKey: ["crystals"] });
          }}
        />
      )}
      <Removed api={api} gone={members.data.members.filter((m) => m.removed_at)} onMade={refresh} />
      {naming && (
        <MakeOwner
          name={naming.member.name ?? naming.member.agent}
          to={naming.to}
          fresh={naming.fresh}
          onClose={() => setNaming(null)}
          run={(sign, password) => change(naming.member, sign ? { to: naming.to, password } : undefined)}
        />
      )}
      {removing && (
        <RemoveMember
          api={invites.api}
          member={removing}
          members={members.data.members}
          invites={invites}
          refresh={() => members.refetch()}
          onClose={() => setRemoving(null)}
          onDone={refresh}
        />
      )}
    </section>
  );
}

/** Removed members: an administrator readmits one with a device invitation (the earlier role, a new token). */
function Removed({ api, gone, onMade }: { api: TeamApi; gone: TeamMember[]; onMade: () => void }) {
  const { t, i18n } = useTranslation();
  const [made, setMade] = useState<{ uid: string; made: TeamInvitationMade } | null>(null);
  const [failure, setFailure] = useState("");
  if (gone.length === 0) return null;
  const readmit = async (m: TeamMember) => {
    setFailure("");
    try {
      setMade({ uid: m.uid, made: await api.invite({ member: m.uid, hours: 24 }) });
      onMade();
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    }
  };
  return (
    <>
      <h4 className="teamsec__head">{t("team.section.removed_members")}</h4>
      <ul className="teamsec__list">
        {gone.map((m) => (
          <li key={m.uid} className="teamsec__item">
            <div className="teamrow">
              <span className="teamrow__main">
                <span className="teamrow__who">
                  <PassFace id={m.id} />
                  <span className="teamrow__name">{m.name ?? m.agent}</span>
                </span>
                <span className="teamrow__meta">
                  {t("team.section.removed", { date: formatDate(m.removed_at ?? "", i18n.language) })}
                </span>
              </span>
              <span className="cryrow__acts">
                <Button size="sm" variant="ghost" onPress={() => void readmit(m)}>
                  {t("team.section.readmit")}
                </Button>
              </span>
            </div>
            {made?.uid === m.uid && <Made made={made.made} note={t("team.section.readmit_note")} />}
          </li>
        ))}
      </ul>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}

/** The devices of one member under their row; under one's own row — «add a device». */
function Devices({
  api,
  tokens,
  own,
  me,
  device,
  current,
  invites,
  onChange,
}: {
  api: TeamApi;
  tokens: TeamToken[];
  own: boolean;
  me: string | null;
  device?: string | null;
  /** The token in use (inUse); undefined — not known. */
  current?: string | null;
  invites?: { api: TeamInvitesApi; older: boolean };
  onChange: () => void;
}) {
  const { t } = useTranslation();
  const [revoking, setRevoking] = useState<TeamToken | null>(null);
  return (
    <>
      {tokens.length > 0 && (
        <ul className="teamsec__devices" aria-label={t("team.section.devices")}>
          {tokens.map((tk) => (
            <li key={tk.id} className="teamrow teamrow--sub">
              <span className="teamrow__main">
                <span className="teamrow__who">
                  <Icon name={tokenIcon(tk)} data-icon={tokenIcon(tk)} />
                  <span className="teamrow__name">{deviceName(tk, t)}</span>
                </span>
                <span className="teamrow__meta">
                  {tk.last_used_at ? (
                    <>
                      {t("team.section.last_used")} <RelativeTime at={tk.last_used_at} />
                    </>
                  ) : (
                    t("team.section.never_used")
                  )}
                </span>
              </span>
              <span className="cryrow__acts">
                <IconButton
                  icon="cross"
                  label={`${t("team.section.revoke")}: ${deviceName(tk, t)}`}
                  onPress={() => setRevoking(tk)}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      {own && me && <AddDevice api={api} me={me} onMade={onChange} />}
      {revoking && (
        <RevokeDevice
          api={api}
          invites={invites}
          token={revoking}
          tokens={tokens}
          current={current}
          title={t("team.section.revoke_title", { device: deviceName(revoking, t) })}
          text={t("team.section.revoke_text")}
          extra={revoking.id === device || revoking.current ? t("team.section.revoke_this") : undefined}
          onClose={() => setRevoking(null)}
          onDone={onChange}
        />
      )}
    </>
  );
}

function OwnDevices({
  api,
  place,
  me,
  device,
  invites,
}: {
  api: TeamApi;
  place: TeamPlace;
  me: string | null;
  device?: string | null;
  invites: { api: TeamInvitesApi; older: boolean };
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: key(place, "tokens"), queryFn: () => api.tokens(false) });
  if (tokens.isPending) return <RegionState state="loading" />;
  if (tokens.isError) return <Failure error={tokens.error} retry={() => tokens.refetch()} />;
  // own amemo (net-6): the computers of the person are one list in Profile; here stay only the sign-ins without a
  // computer key (an older amemo, a browser) and «Добавить устройство» until net-10
  const own = place.kind === "remote";
  return (
    <section className="teamsec__part" aria-label={t("team.section.my_devices")}>
      <h4 className="teamsec__head">
        {t("team.section.my_devices")}
        {own && (
          <IconButton
            icon="external"
            label={t("team.section.computers_there")}
            onPress={() => settingsWindow.open("profile")}
          />
        )}
      </h4>
      <Devices
        api={api}
        tokens={tokens.data.tokens.filter((tk) => !tk.revoked_at && !(own && tk.key))}
        own
        me={me}
        device={device}
        current={inUse(tokens.data.tokens, device)}
        invites={invites}
        onChange={() => void qc.invalidateQueries({ queryKey: ["team"] })}
      />
    </section>
  );
}

/** The link (or the code) of a new invitation, shown once, with a copy button. */
function Made({ made, note }: { made: TeamInvitationMade; note?: string }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("record.copy_failed"));
  const text = made.link ?? made.code;
  return (
    <div className="teammade" role="status">
      <span className="teammade__label">
        {made.link ? t("team.section.made") : t("team.section.made_code")}
      </span>
      <span className="teammade__row">
        <code className="teammade__value">{text}</code>
        <IconButton
          icon="copy"
          label={t("team.section.copy")}
          onPress={() => void copy(text, t("team.section.copied"))}
        />
      </span>
      <p className="crymerge__warn">
        <Icon name="warn" />
        <span>{made.link ? t("team.section.once") : t("team.section.made_code_note")}</span>
      </p>
      {note && <p className="teamdlg__note">{note}</p>}
      <span className="sr-only" aria-live="polite">
        {message}
      </span>
    </div>
  );
}

function AddDevice({ api, me, onMade }: { api: TeamApi; me: string; onMade: () => void }) {
  const { t } = useTranslation();
  const [made, setMade] = useState<TeamInvitationMade | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const add = async () => {
    setBusy(true);
    setFailure("");
    try {
      setMade(await api.invite({ member: me, hours: 24 }));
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
  return (
    <div className="teamsec__add">
      {made ? (
        <Made made={made} note={t("team.section.add_device_note")} />
      ) : (
        <Button size="sm" variant="ghost" isPending={busy} onPress={() => void add()}>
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

function Invitations({ api, place, role: mine }: { api: TeamApi; place: TeamPlace; role: TeamRole | null }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: key(place, "invitations"), queryFn: api.invitations });
  // a member who is not an administrator gives a role not above their own (at «Приглашают: все»)
  const roles = rolesUpTo(mine);
  const [role, setRole] = useState<TeamRole>(roles.includes("member") ? "member" : "reader");
  // a device invitation names the member by name (the list of members, when the role may read it), else a short id
  const members = useQuery({ queryKey: key(place, "members"), queryFn: api.members, retry: false });
  const names = new Map((members.data?.members ?? []).map((m) => [m.uid, m.name ?? m.agent]));
  const [days, setDays] = useState("7");
  // «Кто»: shown only when the server names authors who are not members (GET /team/authors); an administrator's
  const authors = useQuery({
    queryKey: key(place, "authors"),
    queryFn: api.authors,
    enabled: mine === "admin",
  });
  const [who, setWho] = useState("");
  const [made, setMade] = useState<TeamInvitationMade | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [discard, setDiscard] = useState(false);
  const close = () => {
    if (made && !copied && !discard) return setDiscard(true);
    setOpen(false);
    setMade(null);
    setFailure("");
    setDiscard(false);
    setCopied(false);
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFailure("");
      setCopied(true);
    } catch {
      setFailure(t("record.copy_failed"));
    }
  };
  const [cancelling, setCancelling] = useState<string | null>(null);
  const invite = async () => {
    setBusy(true);
    setFailure("");
    try {
      setMade(await api.invite({ role, days: Number(days), ...(who ? { author: who } : {}) }));
      setWho("");
      void qc.invalidateQueries({ queryKey: ["team"] });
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
  const now = Date.now();
  const unused = (list.data?.invitations ?? []).filter((i) => !i.used_at && Date.parse(i.expires_at) > now);
  return (
    <section className="teamsec__part" aria-label={t("team.section.invitations")}>
      <Group
        title={t("team.section.invitations")}
        action={
          <Button size="sm" variant="outline" onPress={() => setOpen(true)}>
            {t("team.section.invite")}
          </Button>
        }
      >
        {open && (
          <Window
            title={t("team.section.invite")}
            busy={busy}
            onOpenChange={(show) => !show && (discard ? setDiscard(false) : close())}
          >
            {discard ? (
              <p>{t(made?.link ? "team.section.lost_link" : "team.section.lost_code")}</p>
            ) : made ? (
              <Group>
                <Row
                  long
                  tone="warning"
                  label={t(made.link ? "team.section.made" : "team.section.made_code")}
                  info={t(made.link ? "team.section.once" : "team.section.made_code_note")}
                  value={<code className="teammade__value">{made.link ?? made.code}</code>}
                >
                  <IconButton
                    icon="copy"
                    label={t("team.section.copy")}
                    onPress={() => void copy(made.link ?? made.code)}
                  />
                </Row>
                {made.role && <Row label={t("team.section.invite_role")} value={roleName(t, made.role)} />}
                <Row
                  label={t("team.section.valid")}
                  value={formatDate(made.expires_at, i18n.language, true)}
                />
                {copied && <span role="status">{t("team.section.copied")}</span>}
              </Group>
            ) : (
              <Group>
                <Row label={t("team.section.invite_role")}>
                  <Select
                    label={t("team.section.invite_role")}
                    value={role}
                    disabled={busy}
                    onChange={(v) => setRole(v as TeamRole)}
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {roleName(t, r)}
                      </option>
                    ))}
                  </Select>
                </Row>
                {mine === "admin" && !!authors.data?.length && (
                  <Row label={t("team.section.who")}>
                    <Select label={t("team.section.who")} value={who} onChange={setWho} disabled={busy}>
                      <option value="">{t("team.section.new_person")}</option>
                      {authors.data.map((a) => (
                        <option key={a.uid} value={a.uid}>
                          {t("team.section.author", { name: a.name ?? a.uid.slice(0, 8), count: a.records })}
                        </option>
                      ))}
                    </Select>
                  </Row>
                )}
                <Row label={t("team.section.invite_days")}>
                  <Select
                    label={t("team.section.invite_days")}
                    value={days}
                    onChange={setDays}
                    disabled={busy}
                  >
                    {DAYS.map((d) => (
                      <option key={d} value={String(d)}>
                        {t("team.section.days", { count: d })}
                      </option>
                    ))}
                  </Select>
                </Row>
              </Group>
            )}
            {failure && <Fault role="alert">{failure}</Fault>}
            <WindowFoot>
              {discard && (
                <Button size="sm" variant="outline" onPress={() => setDiscard(false)}>
                  {t("menu.back")}
                </Button>
              )}
              <Button size="sm" variant="ghost" onPress={close} isDisabled={busy}>
                {t(discard ? "window.close" : made ? "team.section.finish" : "team.cancel")}
              </Button>
              {!made && (
                <Button size="sm" isPending={busy} onPress={() => void invite()}>
                  {t("team.section.create_link")}
                </Button>
              )}
            </WindowFoot>
          </Window>
        )}
        {list.isPending ? (
          <RegionState state="loading" />
        ) : list.isError ? (
          <Failure error={list.error} retry={() => list.refetch()} />
        ) : unused.length === 0 ? (
          <None>{t("team.section.none_unused")}</None>
        ) : (
          <ul className="setlist">
            {unused.map((i) => (
              <Item
                key={i.id}
                name={
                  i.member
                    ? t("team.section.for_device", { name: names.get(i.member) ?? i.member.slice(0, 8) })
                    : roleName(t, i.role)
                }
                state={t("team.section.until", { date: formatDate(i.expires_at, i18n.language, true) })}
                menu={
                  <IconButton
                    icon="cross"
                    label={t("team.section.cancel_invite")}
                    onPress={() => setCancelling(i.id)}
                  />
                }
              />
            ))}
          </ul>
        )}
      </Group>
      {cancelling && (
        <Confirm
          title={t("team.section.cancel_title")}
          text={t("team.section.cancel_text")}
          action={t("team.section.cancel_invite")}
          onClose={() => setCancelling(null)}
          run={async () => {
            await api.cancel(cancelling);
            void qc.invalidateQueries({ queryKey: ["team"] });
          }}
        />
      )}
    </section>
  );
}

/** Five recent events; the rest open on request. */
function Log({ api, place }: { api: TeamApi; place: TeamPlace }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const log = useQuery({ queryKey: key(place, "log"), queryFn: api.log });
  const members = useQuery({ queryKey: key(place, "members"), queryFn: api.members });
  const names = new Map((members.data?.members ?? []).map((m) => [m.uid, m.name ?? m.agent]));
  const who = (uid: string | null): ReactNode => (uid ? (names.get(uid) ?? uid.slice(0, 8)) : null);
  return (
    <section className="teamsec__part" aria-label={t("team.section.log")}>
      <h4 className="teamsec__head">{t("team.section.log")}</h4>
      {log.isPending ? (
        <RegionState state="loading" />
      ) : log.isError ? (
        <Failure error={log.error} retry={() => log.refetch()} />
      ) : log.data.entries.length === 0 ? (
        <p className="teamsec__note">{t("team.section.log_empty")}</p>
      ) : (
        <ol className="teamlog">
          {log.data.entries.slice(0, open ? undefined : 5).map((e) => (
            <li key={e.id} className="teamlog__row">
              <time dateTime={e.at} className="teamlog__at">
                {formatDate(e.at, i18n.language, true)}
              </time>
              <span className="teamlog__what">
                {logWhat(e, t)}
                {e.person && <> · {who(e.person)}</>}
                {e.actor && e.actor !== e.person && <> · {who(e.actor)}</>}
              </span>
              {e.address && <span className="teamlog__addr">{e.address}</span>}
            </li>
          ))}
        </ol>
      )}
      {!open && (log.data?.entries.length ?? 0) > 5 && (
        <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
          {t("team.section.all_log")}
        </Button>
      )}
    </section>
  );
}

/** The words of one log row: a join as the author of imported records (and the name they came with), a member
 *  readmitted, the same code again after a lost answer, otherwise the action. */
function logWhat(e: { action: string; detail?: unknown }, t: TFunction): string {
  const d = (e.detail ?? {}) as {
    as_author_name?: unknown;
    readmitted?: { role?: unknown };
    repeated?: unknown;
  };
  const n = authored(e.detail);
  if (n != null) {
    const before = typeof d.as_author_name === "string" && d.as_author_name ? d.as_author_name : null;
    const text = t("team.section.joined_as_author", { count: n });
    return before ? `${text}, ${t("team.section.before", { name: before })}` : text;
  }
  if (d.readmitted && typeof d.readmitted.role === "string")
    return t("team.section.readmitted", { role: roleName(t, d.readmitted.role) });
  if (d.repeated === true) return t("team.section.repeated");
  return t(`team.section.action.${e.action}`, { defaultValue: e.action });
}

/** Сколько перенесённых записей было у человека, вошедшего под uid автора (detail.as_author строки join). */
function authored(detail: unknown): number | null {
  const n = (detail as { as_author?: unknown } | null)?.as_author;
  return typeof n === "number" ? n : null;
}
