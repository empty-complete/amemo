// «Команда» of a team crystal (spec 2026-12-13-amemo-team-crystal-service-design, «Интерфейс»): members with role and
// date, role change and removal; invitations — made with a role and a lifetime, the link shown once; devices of each
// member with last use and revoke; a device invitation for oneself; the access log, newest first. The same section
// works on the team server itself and through the member's own amemo (TeamPlace). What a role may see follows the
// server's role table: a member who is not an administrator sees themselves, the people they invited and their own
// devices.
import { Button, Dropdown, Label } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { data, api as http } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { TeamInvitationMade, TeamMember, TeamRole, TeamToken } from "../../api/queries/team";
import { aboutApi } from "../../api/queries/team";
import { type TeamApi, type TeamPlace, teamApi } from "../../api/queries/teamSection";
import { Cure } from "../../ui/Cure";
import { dayText, formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { RegionState } from "../../ui/RegionState";
import { RelativeTime } from "../../ui/RelativeTime";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { MakeOwner, signOwner, unsignedLine } from "../crystals/about/Handover";
import { PassFace } from "../people/lazy";
import { Fault, Group, Item, None, PageRow, Row, Switch } from "../settings/Row";
import { enqueue, failed, undo, usePending } from "../write/submitQueue";
import { TeamAsks } from "./Asks";
import { Confirm } from "./Confirm";
import {
  CloseEarlier,
  CopyOf,
  deviceName,
  InvitedBy,
  inUse,
  limitError,
  RemoveMember,
  RevokeDevice,
  rolesUpTo,
  ServerOlder,
  tokenIcon,
  tokenName,
  useTeamSettings,
  WhoInvites,
} from "./Invites";
import { AgentWindow, LinkWindow } from "./Issued";
import { NewIds } from "./NewIds";
import { dayWords, endWords, roleName, teamError } from "./words";
import "./i18n/load";
import "../crystals/about/i18n/load";
import "../settings/i18n/load";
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
  const api = useMemo(() => teamApi(place), [place]);
  const admin = role === "admin";
  // «Токены» и «Кто приглашает»: an older server has no /team/settings — no new buttons, «Сервер старее.»
  const invites = useTeamSettings(place);
  const fresh = !invites.older;
  return (
    <div className="teamsec">
      {admin && invites.held && <CopyOf api={invites.api} place={place} held={invites.held} />}
      {admin && <TeamAsks place={place} />}
      {admin && <NewIds api={api} place={place} />}
      {admin ? (
        <Members api={api} place={place} me={me} invites={invites} />
      ) : (
        <OwnMembers api={api} place={place} me={me} />
      )}
      {admin && fresh && <Outside api={api} place={place} />}
      {(admin || invites.passOn) && <Invitations api={api} place={place} role={role} invites={invites} />}
      <Devices api={api} place={place} me={me} admin={admin} device={device} invites={invites} />
      {admin && <Log api={api} place={place} />}
    </div>
  );
}

/** «Чужие Pass Card», their number and the switch (net-13): cards members bring from other servers. A server without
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
  const label = t("team.section.cards_outside");
  return (
    <div className="teamsec__cards">
      <Group>
        <Row label={label} value={people.data.count.toLocaleString(i18n.language)}>
          <Switch
            label={label}
            checked={people.data.brought}
            disabled={set.isPending}
            onChange={(on) => set.mutate(on)}
          />
        </Row>
      </Group>
    </div>
  );
}

/** The members a person without the rights of an administrator sees: themselves and those they invited (the server
 * names no others). The role is a word, there is nothing to change. */
function OwnMembers({ api, place, me }: { api: TeamApi; place: TeamPlace; me: string | null }) {
  const { t, i18n } = useTranslation();
  const members = useQuery({ queryKey: key(place, "members"), queryFn: api.members });
  if (members.isPending) return <RegionState state="loading" />;
  if (members.isError) return <Failure error={members.error} retry={() => members.refetch()} />;
  const list = members.data.members;
  const day = (at: string) => dayWords(at, i18n.language);
  return (
    <section className="teamsec__part" aria-label={t("team.section.members")}>
      <Group title={place.kind === "server" ? t("team.section.members") : undefined} short>
        <MovingRows className="setlist teamsec__members" order={shortOrder(list, (m) => m.uid)}>
          {list.map((m) => (
            <Item
              key={m.uid}
              mark={<PassFace id={m.id} />}
              name={m.name ?? m.agent}
              note={m.uid === me && ` · ${t("team.section.you")}`}
              info={m.uid === me ? t("team.section.members_admin_only") : undefined}
              state={
                <>
                  {t("team.section.joined", { date: day(m.joined_at) })}
                  {m.removed_at && <> · {t("team.section.removed", { date: day(m.removed_at) })}</>}
                  <InvitedBy member={m} />
                </>
              }
              action={!m.removed_at && <span>{roleName(t, m.role)}</span>}
            />
          ))}
        </MovingRows>
      </Group>
    </section>
  );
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

function Actions({
  label,
  items,
}: {
  label: string;
  items: { name: string; run: () => void; disabled?: boolean }[];
}) {
  return (
    <Dropdown>
      <Button isIconOnly size="sm" variant="ghost" aria-label={label}>
        <Icon name="more" />
      </Button>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu onAction={(key) => items.find((item) => item.name === key)?.run()}>
          {items.map(({ name, disabled }) => (
            <Dropdown.Item key={name} id={name} textValue={name} isDisabled={disabled}>
              <Label>{name}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

function Members({
  api,
  place,
  me,
  invites,
}: {
  api: TeamApi;
  place: TeamPlace;
  me: string | null;
  invites: ReturnType<typeof useTeamSettings>;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const members = useQuery({ queryKey: key(place, "members"), queryFn: api.members });
  const tokens = useQuery({ queryKey: key(place, "tokens-all"), queryFn: () => api.tokens(true) });
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<TeamMember | null>(null);
  const [step, setStep] = useState<{ uid: string; role: TeamRole } | null>(null);
  const [changed, setChanged] = useState<{ member: TeamMember; now: TeamRole } | null>(null);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const [failure, setFailure] = useState("");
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
      if (to || (me && me === owner.uid)) setNaming({ member: m, to: to ?? "", fresh: !known?.to });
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
      <Group title={place.kind === "server" ? t("team.section.members") : undefined} short>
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
        <MovingRows
          className="setlist teamsec__members"
          order={query ? null : shortOrder(filtered, (m) => m.uid)}
        >
          {filtered.map((m) => {
            const last = m.role === "admin" && admins === 1;
            const actions = [];
            if (owner.known && m.role === "admin" && owner.uid !== m.uid)
              actions.push({
                name: t("about.make_owner"),
                run: () => void makeOwner(m),
                disabled: asking || owner.set.isPending,
              });
            if (m.uid !== me && !invites.older)
              actions.push({ name: t("team.section.add_device"), run: () => setAdding(m) });
            if (!last) actions.push({ name: t("team.section.remove"), run: () => setRemoving(m) });
            return (
              <Item
                key={m.uid}
                mark={<PassFace id={m.id} />}
                name={m.name ?? m.agent}
                note={m.uid === me && ` · ${t("team.section.you")}`}
                info={last ? t("team.section.another") : undefined}
                state={
                  <>
                    {owner.uid === m.uid && <>{t("about.owner_label")} · </>}
                    {t("team.section.joined", { date: dayWords(m.joined_at, i18n.language) })}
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
                  actions.length > 0 && (
                    <Actions
                      label={t("team.section.member_menu", { name: m.name ?? m.agent })}
                      items={actions}
                    />
                  )
                }
              />
            );
          })}
        </MovingRows>
        {failure && <Fault role="alert">{failure}</Fault>}
      </Group>
      <Removed api={api} gone={members.data.members.filter((m) => m.removed_at)} onMade={refresh} />
      <Leaving>
        {adding ? (
          <DeviceFor
            api={invites.api}
            member={adding}
            tokens={byPerson.get(adding.uid) ?? []}
            listed={tokens}
            onMade={refresh}
            onClose={() => setAdding(null)}
          />
        ) : step ? (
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
        ) : naming && !naming.to ? (
          <Confirm
            title={t("about.owner_question", { name: naming.member.name ?? naming.member.agent })}
            text={t("about.owner_loss")}
            action={t("about.appoint")}
            onClose={() => setNaming(null)}
            run={() => change(naming.member)}
          />
        ) : naming ? (
          <MakeOwner
            name={naming.member.name ?? naming.member.agent}
            to={naming.to}
            fresh={naming.fresh}
            onClose={() => setNaming(null)}
            run={(sign, password) => change(naming.member, sign ? { to: naming.to, password } : undefined)}
          />
        ) : removing ? (
          <RemoveMember
            api={invites.api}
            member={removing}
            members={members.data.members}
            invites={invites}
            refresh={() => members.refetch()}
            onClose={() => setRemoving(null)}
            onDone={refresh}
          />
        ) : null}
      </Leaving>
    </section>
  );
}

/** Readmission and adding one's own device both give a one-day invitation. */
function DeviceLink({
  api,
  member,
  readmit,
  onMade,
}: {
  api: TeamApi;
  member: string;
  readmit?: boolean;
  onMade: () => void;
}) {
  const { t } = useTranslation();
  const title = t(readmit ? "team.section.readmit" : "team.section.add_device");
  const add = useMutation({
    gcTime: 0,
    mutationFn: () => api.invite({ member, hours: 24 }),
    onSuccess: onMade,
  });
  return (
    <>
      <Button size="sm" variant="outline" isPending={add.isPending} onPress={() => add.mutate()}>
        {readmit ? title : t("team.section.add")}
      </Button>
      {add.isError && (
        <Fault role="alert">
          {limitError(add.error, t, "team.section.invite_too_many") ||
            teamError(add.error, t) ||
            errorText(add.error, t("region.offline"))}
        </Fault>
      )}
      <Leaving>
        {add.data && (
          <LinkWindow
            title={title}
            made={add.data}
            note={t(readmit ? "team.section.readmit_note" : "team.section.add_device_note")}
            onClose={add.reset}
          />
        )}
      </Leaving>
    </>
  );
}

function Removed({ api, gone, onMade }: { api: TeamApi; gone: TeamMember[]; onMade: () => void }) {
  const { t, i18n } = useTranslation();
  if (gone.length === 0) return null;
  return (
    <Group title={t("team.section.removed_members")} short>
      <MovingRows className="setlist" order={shortOrder(gone, (m) => m.uid)}>
        {gone.map((m) => (
          <Item
            key={m.uid}
            mark={<PassFace id={m.id} />}
            name={m.name ?? m.agent}
            state={t("team.section.removed", { date: dayWords(m.removed_at ?? "", i18n.language) })}
            action={<DeviceLink api={api} member={m.uid} readmit onMade={onMade} />}
          />
        ))}
      </MovingRows>
    </Group>
  );
}

/** Wait for the list before closing previous devices, including ones from a late answer. */
function DeviceFor({
  api,
  member,
  tokens,
  listed,
  onMade,
  onClose,
}: {
  api: ReturnType<typeof useTeamSettings>["api"];
  member: TeamMember;
  tokens: TeamToken[];
  listed: { isSuccess: boolean; error: unknown; refetch: () => unknown };
  onMade: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [off, setOff] = useState<Set<string>>(() => new Set());
  const title = t("team.section.add_device");
  const add = useMutation({
    gcTime: 0,
    mutationFn: () =>
      api.inviteDevice(
        member.uid,
        tokens.filter((tk) => !off.has(tk.id)).map((tk) => tk.id),
      ),
    onSuccess: onMade,
  });
  if (add.data)
    return (
      <LinkWindow title={title} made={add.data} note={t("team.section.add_device_note")} onClose={onClose} />
    );
  const error = listed.error || add.error;
  const why = error
    ? limitError(error, t, "team.section.invite_too_many") ||
      teamError(error, t) ||
      errorText(error, t("region.offline"))
    : "";
  return (
    <Window title={title} busy={add.isPending} onOpenChange={(open) => !open && onClose()}>
      <Group>
        <Row label={t("team.section.who")} value={member.name ?? member.agent} />
        <CloseEarlier tokens={tokens} off={off} onChange={setOff} />
        {why && (
          <Fault role="alert">
            {why} {listed.error != null && <Cure text={why} retry={() => void listed.refetch()} />}
          </Fault>
        )}
      </Group>
      <WindowFoot>
        <Button size="sm" variant="ghost" isDisabled={add.isPending} onPress={onClose}>
          {t("team.cancel")}
        </Button>
        <Button
          size="sm"
          isPending={add.isPending}
          isDisabled={!listed.isSuccess}
          onPress={() => add.mutate()}
        >
          {title}
        </Button>
      </WindowFoot>
    </Window>
  );
}

/** Devices and agent keys stay separate on screen. Revoking a device still offers its whole chain. */
function Devices({
  api,
  place,
  me,
  device,
  admin,
  invites,
}: {
  api: TeamApi;
  place: TeamPlace;
  me: string | null;
  device?: string | null;
  admin: boolean;
  invites: ReturnType<typeof useTeamSettings>;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [revoking, setRevoking] = useState<TeamToken | null>(null);
  const [all, showAll] = useState(false);
  const [creating, create] = useState<{ address: string; crystal?: string } | null>(null);
  const members = useQuery({ queryKey: key(place, "members"), queryFn: api.members, enabled: admin });
  const crystals = useQuery(q.crystals());
  const list = crystals.data?.crystals;
  const server = place.kind === "server";
  const crystal = server ? list?.find((c) => c.main) : list?.find((c) => c.id === place.crystal);
  const url = server ? window.location.origin : crystal?.remote?.url;
  const tokens = useQuery({
    queryKey: key(place, admin ? "tokens-all" : "tokens"),
    queryFn: () => api.tokens(admin),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["team"] });
  const current = inUse(tokens.data?.tokens, device);
  const live = (tokens.data?.tokens ?? []).filter((tk) => !tk.revoked_at);
  const agents = live.filter((tk) => tk.agent);
  const devices = live.filter((tk) => !tk.agent);
  const names = new Map((members.data?.members ?? []).map((m) => [m.uid, m.name ?? m.agent]));
  const title = t(admin ? "team.section.devices" : "team.section.my_devices");
  const rows = (items: TeamToken[]) => (
    <MovingRows className="setlist" order={shortOrder(items, (tk) => tk.id)}>
      {items.map((tk) => {
        const name = tokenName(tk);
        const owner = admin && (names.get(tk.person) ?? tk.person.slice(0, 8));
        const whose = [owner, tk.agent && crystal?.name].filter(Boolean).join(" · ");
        // «вы здесь» already says when
        const here = tk.id === current;
        const seen = tk.last_used_at ? <RelativeTime at={tk.last_used_at} /> : t("team.section.never_used");
        return (
          <Item
            key={tk.id}
            mark={<Icon name={tokenIcon(tk)} data-icon={tokenIcon(tk)} />}
            name={name}
            note={here && ` · ${t("team.section.here")}`}
            state={
              here ? (
                whose
              ) : (
                <>
                  {whose && <>{whose} · </>}
                  {seen}
                </>
              )
            }
            action={
              <Button
                size="sm"
                variant="outline"
                aria-label={`${t("team.section.revoke")}: ${name}`}
                onPress={() => setRevoking(tk)}
              >
                {t("team.section.revoke")}
              </Button>
            }
          />
        );
      })}
    </MovingRows>
  );
  return (
    <>
      <section className="teamsec__part" aria-label={title}>
        <Group title={title} action={me && <DeviceLink api={api} member={me} onMade={refresh} />} short>
          {tokens.isPending ? (
            <RegionState state="loading" />
          ) : tokens.isError ? (
            <Failure error={tokens.error} retry={() => tokens.refetch()} />
          ) : devices.length ? (
            rows(devices.slice(0, 5))
          ) : (
            <None>{t("team.section.devices_empty")}</None>
          )}
          {devices.length > 5 && (
            <PageRow
              label={t("team.section.all_devices")}
              value={devices.length}
              onOpen={() => showAll(true)}
            />
          )}
        </Group>
      </section>
      <Leaving>
        {all && (
          <Window title={t("team.section.all_devices")} onOpenChange={showAll}>
            <Group>{rows(devices)}</Group>
          </Window>
        )}
      </Leaving>
      {invites.older ? (
        <ServerOlder />
      ) : (
        <Group
          title={t("team.section.agents")}
          action={
            <Button
              size="sm"
              variant="outline"
              isDisabled={!url}
              onPress={() => {
                if (!url) return;
                const address = `${url.replace(/\/$/, "")}/mcp`;
                create({ address, crystal: server ? crystal?.name : undefined });
              }}
            >
              {t("team.section.create")}
            </Button>
          }
          short
        >
          {tokens.isSuccess && (agents.length ? rows(agents) : <None>{t("team.section.agents_empty")}</None>)}
        </Group>
      )}
      <Leaving>
        {creating ? (
          <AgentWindow api={invites.api} {...creating} onMade={refresh} onClose={() => create(null)} />
        ) : revoking ? (
          <RevokeDevice
            api={api}
            invites={invites}
            token={revoking}
            tokens={live.filter((tk) => tk.person === revoking.person)}
            current={current}
            title={t("team.section.revoke_title", { device: deviceName(revoking, t) })}
            text={t(revoking.agent ? "team.section.revoke_agent" : "team.section.revoke_text")}
            extra={revoking.id === current ? t("team.section.revoke_this") : undefined}
            onClose={() => setRevoking(null)}
            onDone={refresh}
          />
        ) : null}
      </Leaving>
    </>
  );
}

/** The shared queue owns Undo, including after Settings closes. The modal needs its own reachable button. */
function useCancellation(api: TeamApi) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [sending, setSending] = useState(new Set<string>());
  const pending = usePending().filter((p) => p.kind === "cancel-invitation");
  const waiting = (id: string) => pending.find((p) => p.key === id);
  const cancel = (id: string) => {
    if (waiting(id) || sending.has(id)) return;
    const words = t("team.section.cancelled");
    enqueue({
      key: id,
      kind: "cancel-invitation",
      label: words,
      what: words,
      toast: words,
      button: t("team.section.restore"),
      about: [],
      body: { proposals: [], links: [] },
      run: async (keepalive) => {
        setSending((old) => new Set(old).add(id));
        try {
          await api.cancel(id, keepalive);
        } finally {
          void qc.invalidateQueries({ queryKey: ["team"] }).finally(() => {
            setSending((old) => {
              const next = new Set(old);
              next.delete(id);
              return next;
            });
          });
        }
      },
      onIssues: (_, message, error) => failed(teamError(error, t) || message),
    });
  };
  const restore = (id: string) => {
    const item = waiting(id);
    if (item) undo(item.id);
  };
  return { waiting, sending, cancel, restore };
}

function Invitations({
  api,
  place,
  role: mine,
  invites,
}: {
  api: TeamApi;
  place: TeamPlace;
  role: TeamRole | null;
  invites: ReturnType<typeof useTeamSettings>;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: key(place, "invitations"), queryFn: api.invitations });
  // a member who is not an administrator gives a role not above their own (at «Приглашают: все»)
  const roles = rolesUpTo(mine);
  const [role, setRole] = useState<TeamRole>(roles.includes("member") ? "member" : "reader");
  // A device invitation gives the name where the list of members is available, otherwise a short id.
  const members = useQuery({ queryKey: key(place, "members"), queryFn: api.members, retry: false });
  const names = new Map((members.data?.members ?? []).map((m) => [m.uid, m.name ?? m.agent]));
  const [days, setDays] = useState("7");
  // Only an administrator can invite a known author.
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
  const { waiting, sending, cancel, restore } = useCancellation(api);
  const close = () => {
    setOpen(false);
    setMade(null);
    setFailure("");
  };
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
        short
      >
        <Leaving>
          {made ? (
            <LinkWindow title={t("team.section.invite")} made={made} onClose={close} />
          ) : open ? (
            <Window title={t("team.section.invite")} busy={busy} onOpenChange={(show) => !show && close()}>
              <Group>
                <Row label={t("team.section.invite_role")}>
                  <Select
                    line
                    label={t("team.section.invite_role")}
                    value={role}
                    disabled={busy}
                    onChange={(v) => setRole(v as TeamRole)}
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {t(`team.section.invite_${r}`)}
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
                    line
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
              {failure && <Fault role="alert">{failure}</Fault>}
              <WindowFoot>
                <Button size="sm" variant="ghost" onPress={close} isDisabled={busy}>
                  {t("team.cancel")}
                </Button>
                <Button size="sm" isPending={busy} onPress={() => void invite()}>
                  {t("team.section.create_link")}
                </Button>
              </WindowFoot>
            </Window>
          ) : null}
        </Leaving>
        {list.isPending ? (
          <RegionState state="loading" />
        ) : list.isError ? (
          <Failure error={list.error} retry={() => list.refetch()} />
        ) : unused.length === 0 ? (
          <div className="setblock">
            <None>{t("team.section.none_unused")}</None>
          </div>
        ) : (
          <MovingRows className="setlist" order={shortOrder(unused, (i) => i.id)}>
            {unused.map((i) =>
              waiting(i.id) || sending.has(i.id) ? (
                <Item
                  key={i.id}
                  name={<span role="status">{t("team.section.cancelled")}</span>}
                  action={
                    <Button
                      size="sm"
                      variant="ghost"
                      isPending={sending.has(i.id)}
                      onPress={() => restore(i.id)}
                    >
                      {t("team.section.restore")}
                    </Button>
                  }
                />
              ) : (
                <Item
                  key={i.id}
                  name={
                    i.member
                      ? t("team.section.for_device", { name: names.get(i.member) ?? i.member.slice(0, 8) })
                      : roleName(t, i.role)
                  }
                  state={t("team.section.until", { date: endWords(i.expires_at, i18n.language) })}
                  menu={
                    <Actions
                      label={t("team.section.invite_menu")}
                      items={[{ name: t("team.section.cancel_invite"), run: () => cancel(i.id) }]}
                    />
                  }
                />
              ),
            )}
          </MovingRows>
        )}
        {mine === "admin" && invites.known && (
          <WhoInvites api={invites.api} place={place} passOn={invites.passOn} />
        )}
      </Group>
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
  const who = (uid: string) => names.get(uid) ?? uid.slice(0, 8);
  const entries = log.data?.entries ?? [];
  const days = new Map<string, typeof entries>();
  for (const entry of entries) {
    const day = formatDate(entry.at, i18n.language);
    const group = days.get(day);
    if (group) group.push(entry);
    else days.set(day, [entry]);
  }
  const action = (entry: (typeof entries)[number]) => {
    const words = logWhat(entry, t);
    return entry.person ? words : words.charAt(0).toLocaleUpperCase(i18n.language) + words.slice(1);
  };
  const rows = (items: typeof entries) => (
    <ul className="setlist">
      {items.map((e) => (
        <Item
          key={e.id}
          name={
            <>
              {e.person && <>{who(e.person)}: </>}
              {action(e)}
              {e.actor && e.actor !== e.person && <> · {who(e.actor)}</>}
            </>
          }
          info={e.address}
          state={<time dateTime={e.at}>{formatDate(e.at, i18n.language, true)}</time>}
        />
      ))}
    </ul>
  );
  return (
    <section className="teamsec__part" aria-label={t("team.section.log")}>
      <Group title={t("team.section.log")} dense>
        {log.isPending ? (
          <RegionState state="loading" />
        ) : log.isError ? (
          <Failure error={log.error} retry={() => log.refetch()} />
        ) : entries.length ? (
          rows(entries.slice(0, 5))
        ) : (
          <None>{t("team.section.log_empty")}</None>
        )}
        {entries.length > 5 && <PageRow label={t("team.section.all_log")} onOpen={() => setOpen(true)} />}
      </Group>
      <Leaving>
        {open && (
          <Window title={t("team.section.all_log")} onOpenChange={setOpen}>
            {Array.from(days, ([day, items]) => (
              <Group key={day} title={day} dense>
                {rows(items)}
              </Group>
            ))}
          </Window>
        )}
      </Leaving>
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
