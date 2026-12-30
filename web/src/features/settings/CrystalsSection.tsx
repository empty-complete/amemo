// The list, its two destinations and the pages behind each crystal.
import { Button, Dropdown, Label } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { crystalApi, refreshCrystals } from "../../api/queries/crystals";
import { refreshTeam, remoteApi } from "../../api/queries/team";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { Guard, useLoss } from "../connections/Guard";
import { type Crystal, rememberTarget, sortCrystals, useTarget } from "../crystals/choice";
import { migrationView, useMigrationOpen } from "../crystals/migrationView";
import { useSetsRights } from "../rights/rights";
import { ConnectDialog, LeaveDialog, MyAsks, TeamSection } from "../team/lazy";
import { RemoteRow, SignIn } from "../team/RemoteRow";
import { linkState, STOPPED, writeGate } from "../team/state";
import { UnfinishedRow } from "../team/Unfinished";
import { accessKey, loginHint } from "../team/words";
import { AgentRow, canBind, FolderRow, KindsRow, RecordsRow } from "./CrystalRows";
import { MergeDialog } from "./MergeDialog";
import { PageHead } from "./PageHead";
import { ProjectsBlock } from "./ProjectsBlock";
import { crystalOf, crystalPage, type PageProps } from "./places";
import { GrayRows, Group, Item, None, PageRow, Row } from "./Row";
import { ONTOLOGY_LIBRARY, useSettingsWindow } from "./store";
import "../crystals/crystals.css";
import "../team/i18n/load";
import "./i18n/load";

const MigrationFlow = lazy(() =>
  import("../crystals/MigrationFlow").then((m) => ({ default: m.MigrationFlow })),
);
const OntologyWizard = lazy(() =>
  import("../crystals/OntologyWizard").then((m) => ({ default: m.OntologyWizard })),
);
const KindFile = lazy(() => import("../crystals/KindFile"));
const Agents = lazy(() => import("../rights/CrystalAgents").then((m) => ({ default: m.CrystalAgents })));
const Copy = lazy(() => import("../bundles/ExportPage").then((m) => ({ default: m.CrystalExport })));

export function CrystalsSection(props: PageProps) {
  const migrating = useMigrationOpen();
  return (
    <>
      <Suspense fallback={<GrayRows />}>
        <Crystals {...props} />
      </Suspense>
      <Suspense fallback={null}>
        <Leaving>{migrating && <MigrationFlow onExit={() => migrationView.set(false)} />}</Leaving>
      </Suspense>
    </>
  );
}

type CrystalDialog =
  | "new"
  | "connect"
  | "merge"
  | "rename"
  | { action: "disable" | "disconnect"; crystal: Crystal };

function Crystals({ page, go, become }: PageProps) {
  const { t, i18n } = useTranslation();
  const list = useQuery(q.crystals());
  const session = useQuery(q.session()).data;
  const off = new Set(session?.off);
  const person = !!session?.agent.startsWith("person:") && session.can_write !== false;
  const editable = person && !off.has("crystals_edit");
  const setsRights = useSetsRights() && person;
  const canJoin = person && !off.has("remotes");
  const canMove = editable && !off.has("migrations");
  const [dialog, show] = useState<CrystalDialog | null>(null);
  const [status, say] = useState("");
  const [library, setLibrary] = useState(useSettingsWindow() === ONTOLOGY_LIBRARY);
  const { crystal: target } = useTarget();
  const rows = useRef<HTMLUListElement>(null);
  const returning = useRef<string | null>(null);
  // Disconnecting takes the opener away. Its crystal in the list takes the focus instead.
  useEffect(() => {
    if (page || !returning.current) return;
    rows.current?.querySelector<HTMLElement>(`[data-to="storage/${returning.current}"]`)?.focus();
    returning.current = null;
  }, [page]);

  if (list.isPending) return <GrayRows count={4} />;
  const failure = list.isError && (
    <RegionState
      state="error"
      message={errorText(list.error, t("region.offline"))}
      retry={() => list.refetch()}
    />
  );
  if (!list.data) return failure;

  const crystals = sortCrystals(list.data.crystals, i18n.language);
  const own = crystals.filter((c) => !c.remote);
  const cloud = crystals.filter((c) => c.remote);
  const main = own.find((c) => c.main);
  const current = crystals.find((c) => c.id === crystalOf(page));
  const remote = current?.remote;
  const sub = page?.split("/")[1];
  const close = () => show(null);
  const done = (message: string) => {
    close();
    say(message);
    become("");
  };
  if (library && main && editable)
    return <OntologyWizard id={main.id} start="library" close={() => setLibrary(false)} />;
  if (page && !current) return <None>{t("storage.gone")}</None>;
  if (current && sub) {
    if (sub === "members" && remote && remote.state !== "detached")
      return (
        <TeamSection
          place={{ kind: "remote", crystal: current.id }}
          teamRole={remote.role}
          me={remote.member ?? null}
          device={remote.device ?? null}
        />
      );
    if (sub === "agents" && setsRights) return <Agents crystal={current.id} />;
    if (sub === "folders" && person && !session?.role)
      return <ProjectsBlock of={current.id} readOnly={!canBind(current)} />;
    if (sub === "scheme" && editable && !remote) return <KindFile id={current.id} />;
    return <None>{t("storage.gone")}</None>;
  }
  const action = (id: string, label: string) => (
    <Dropdown.Item id={id} textValue={label}>
      <Label>{label}</Label>
    </Dropdown.Item>
  );
  const pending = cloud.filter(
    (c) => c.remote?.unsent && c.remote.sync && !STOPPED.includes(linkState(c.remote)),
  );
  return (
    <>
      {failure}
      {!current ? (
        <>
          <PageHead lead={t("storage.lead")}>
            {(editable || canJoin) && (
              <Dropdown>
                <Button size="sm" variant="outline">
                  {t("storage.add")} <Icon name="down" />
                </Button>
                <Dropdown.Popover placement="bottom end">
                  <Dropdown.Menu
                    onAction={(key) => {
                      say("");
                      if (key === "new") show("new");
                      if (key === "connect") show("connect");
                      if (key === "move") migrationView.set(true);
                    }}
                  >
                    {editable && action("new", t("storage.new"))}
                    {canJoin && action("connect", t("storage.connect"))}
                    {canMove && action("move", t("migrate.entry"))}
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>
            )}
          </PageHead>
          <Group title={t("storage.unfinished")}>
            {!!list.data.unfinished?.length && (
              <ul className="setlist">
                {list.data.unfinished.map((u) => (
                  <UnfinishedRow key={u.name} item={u} person={person} />
                ))}
              </ul>
            )}
            {canJoin && pending.length > 0 && (
              <ul className="setlist">
                {pending.map((c) => (
                  <WaitingToSend key={c.id} crystal={c} say={say} />
                ))}
              </ul>
            )}
            {canJoin && (
              <Suspense fallback={null}>
                <MyAsks />
              </Suspense>
            )}
            {person && !session?.role && <ProjectsBlock />}
          </Group>
          <Group>
            <ul ref={rows} className="setlist" aria-label={t("crystals.list")}>
              {[...own, ...cloud].map((c) => {
                const r = c.remote;
                const state = r && linkState(r);
                const expired = state === "revoked";
                const count = t("crystals.atoms", { count: c.atoms });
                const access = r?.role && t(accessKey(r.role));
                return (
                  <Item
                    key={c.id}
                    mark={<Icon name={r ? "cloud" : "crystal"} />}
                    name={c.name}
                    state={
                      state === "detached"
                        ? t("team.not_connected")
                        : state === "exchanging"
                          ? t("team.state.exchanging")
                          : access
                            ? [access, r?.sync || c.atoms ? count : ""].filter(Boolean).join(" · ")
                            : c.atoms
                              ? count
                              : t("storage.empty")
                    }
                    why={expired && loginHint(t, r?.key)}
                    fault={expired ? t("storage.expired") : state === "offline" && t("storage.offline")}
                    action={
                      canJoin && (expired || state === "detached") ? (
                        <SignIn crystal={c} say={say} />
                      ) : canJoin && state === "offline" ? (
                        <WaitingToSend crystal={c} say={say} retry />
                      ) : null
                    }
                    to={`storage/${crystalPage(c.id)}`}
                    onOpen={() => go(crystalPage(c.id))}
                  />
                );
              })}
            </ul>
            {canMove && crystals.length === 1 && !main?.atoms && (
              <Row label="Obsidian, Notion, Evernote" long>
                <Button size="sm" variant="outline" onPress={() => migrationView.set(true)}>
                  {t("migrate.entry")}
                </Button>
              </Row>
            )}
          </Group>
          {person && crystals.length > 1 && (
            <Group>
              <Row label={t("storage.new_records")}>
                <Select label={t("storage.new_records")} value={target?.id ?? ""} onChange={rememberTarget}>
                  {[own, cloud].map((group, i) => {
                    const label = t(i ? "storage.cloud" : "storage.own");
                    return group.length ? (
                      <optgroup key={label} label={label}>
                        {group.map((c) => (
                          <option
                            key={c.id}
                            value={c.id}
                            disabled={c.purpose === "catalyst" || !!writeGate(c.remote).create}
                          >
                            {c.remote?.role === "reader" ? `${c.name} · ${t("storage.reader")}` : c.name}
                          </option>
                        ))}
                      </optgroup>
                    ) : null;
                  })}
                </Select>
              </Row>
              {setsRights && session?.local && own.length > 1 && <AgentTarget own={own} />}
            </Group>
          )}
        </>
      ) : remote ? (
        <RemoteRow
          crystal={current}
          person={person}
          goPage={go}
          onStatus={say}
          onRename={editable ? () => show("rename") : undefined}
          onLeave={(action) => show({ action, crystal: current })}
        />
      ) : (
        <>
          {target?.id === current.id && <PageHead lead={t("storage.here")} />}
          <Group>
            {editable && <Name crystals={crystals} current={current} />}
            <RecordsRow crystal={current} />
            <KindsRow crystal={current} editable={editable} />
            {person && !session?.role && current.purpose !== "catalyst" && (
              <FolderRow crystal={current} go={go} />
            )}
            {setsRights && <AgentRow crystal={current} go={go} />}
          </Group>
          <Group title={t("storage.rare")}>
            {editable && (
              <Suspense fallback={null}>
                <Copy crystal={current} />
              </Suspense>
            )}
            {editable && (
              <PageRow
                label={t("storage.scheme")}
                to={`storage/${page}/scheme`}
                onOpen={() => go(`${page}/scheme`)}
              />
            )}
            {editable && !current.main && !current.purpose && (
              <Row label={t("storage.merge")}>
                <Button size="sm" variant="outline" onPress={() => show("merge")}>
                  {t("storage.choose")}
                </Button>
              </Row>
            )}
          </Group>
        </>
      )}
      {status && <None>{status}</None>}
      <Leaving>
        {dialog && typeof dialog === "object" ? (
          <Suspense fallback={null}>
            <LeaveDialog
              crystal={crystals.find((c) => c.id === dialog.crystal.id) ?? dialog.crystal}
              crystals={crystals}
              action={dialog.action}
              onClose={close}
              onDone={(message) => {
                if (dialog.action === "disable") {
                  close();
                  say(message);
                  return;
                }
                const { id, name } = dialog.crystal;
                returning.current = crystalPage(id);
                if (target?.id !== id || !main) return done(message);
                rememberTarget(main.id);
                done(t("storage.switched", { name, main: main.name }));
              }}
            />
          </Suspense>
        ) : dialog === "merge" && current && !remote ? (
          <MergeDialog from={current} crystals={crystals} onClose={close} onMerged={done} />
        ) : dialog === "new" || dialog === "rename" ? (
          <Name crystals={crystals} current={current} close={close} />
        ) : dialog === "connect" ? (
          <Suspense fallback={null}>
            <ConnectDialog
              onClose={(message) => {
                close();
                if (message) say(message);
              }}
            />
          </Suspense>
        ) : null}
      </Leaving>
    </>
  );
}

function WaitingToSend({
  crystal,
  say,
  retry,
}: {
  crystal: Crystal;
  say: (message: string) => void;
  retry?: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const send = useMutation({
    mutationFn: () => remoteApi.sync(crystal.id, { action: "now" }),
    onSuccess: () => say(t("team.synced")),
    onSettled: () => refreshTeam(qc),
  });
  if (retry)
    return (
      <Button size="sm" variant="outline" isPending={send.isPending} onPress={() => send.mutate()}>
        {t("storage.again")}
      </Button>
    );
  return (
    <Item
      mark={<Icon name="cloud" />}
      name={crystal.name}
      state={t("team.unsent", { count: crystal.remote?.unsent })}
      fault={send.error && errorText(send.error, t("region.offline"))}
      action={
        <Button
          size="sm"
          variant="outline"
          isPending={send.isPending || !!crystal.remote?.busy}
          onPress={() => send.mutate()}
        >
          {t("storage.send")}
        </Button>
      }
    />
  );
}

function AgentTarget({ own }: { own: Crystal[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const target = own.find((c) => c.purpose === "agent_inbox") ?? own.find((c) => c.main);
  const save = useMutation({
    mutationFn: async (crystal: string) =>
      data(await api.PUT("/catalyst/destinations", { body: { purpose: "agent_inbox", crystal } })),
    onSuccess: () => {
      refreshCrystals(qc);
      void qc.invalidateQueries({ queryKey: ["catalyst-destinations"] });
    },
  });
  if (!target) return null;
  return (
    <Row label={t("storage.agent_records")} fault={save.error && errorText(save.error, t("region.offline"))}>
      <Select
        label={t("storage.agent_records")}
        value={target.id}
        disabled={save.isPending}
        onChange={(id) => save.mutate(id)}
      >
        {own.map((c) => (
          <option key={c.id} value={c.id} disabled={!!c.purpose && c !== target}>
            {c.name}
          </option>
        ))}
      </Select>
    </Row>
  );
}

function Name({ crystals, current, close }: { crystals: Crystal[]; current?: Crystal; close?: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const original = current?.name ?? "";
  const loss = useLoss(draft !== null && draft !== original, () => close?.());
  const name = (draft ?? original).trim();
  const same = name.toLocaleLowerCase();
  const taken = crystals.some((c) => c !== current && c.name.toLocaleLowerCase() === same);
  const save = useMutation({
    mutationFn: () => (current ? crystalApi.rename(current.id, name) : crystalApi.create(name)),
    onSuccess: (saved) => {
      if (current)
        qc.setQueryData(q.crystals().queryKey, (old) => {
          if (!old) return old;
          const crystals = old.crystals.map((c) => (c.id === saved.id ? { ...c, name: saved.name } : c));
          return { ...old, crystals };
        });
      refreshCrystals(qc);
      setDraft(null);
      close?.();
    },
  });
  const problem =
    taken || (save.error instanceof ApiError && save.error.code === "crystal_exists")
      ? t("storage.taken")
      : !name && draft != null
        ? t("storage.no_name")
        : save.error && errorText(save.error, t("region.offline"));
  const valid = !taken && !!name && name !== original && !save.isPending;
  const field = (
    <Row label={t("storage.name")}>
      <input
        className="fld cryrow__field"
        aria-label={t("storage.name")}
        aria-invalid={!!problem}
        aria-describedby={problem ? errorId : undefined}
        maxLength={80}
        disabled={save.isPending}
        value={draft ?? original}
        onChange={(e) => {
          save.reset();
          setDraft(e.target.value);
        }}
        onBlur={() => {
          if (!close && valid) save.mutate();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && valid) save.mutate();
          if (e.key !== "Escape" || close || draft === null) return;
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
          save.reset();
        }}
      />
      {problem && (
        <span id={errorId} className="fielderr" role="alert">
          {problem}
        </span>
      )}
    </Row>
  );
  if (!close) return field;
  const warning = current ? "storage.lose_text" : "storage.discard";
  return (
    <Window
      title={t(current ? "crystals.rename" : "storage.new")}
      busy={save.isPending}
      onOpenChange={(open) => !open && loss.close()}
    >
      <div className="setdraft" inert={loss.asking}>
        {field}
      </div>
      <WindowFoot>
        {loss.asking ? (
          <Guard text={t(warning)} back={loss.back} onClose={close} />
        ) : (
          <>
            <Button size="sm" variant="ghost" onPress={loss.close}>
              {t("crystals.cancel")}
            </Button>
            <Button size="sm" isDisabled={!valid} isPending={save.isPending} onPress={() => save.mutate()}>
              {t(current ? "crystals.save" : "storage.create")}
            </Button>
          </>
        )}
      </WindowFoot>
    </Window>
  );
}
