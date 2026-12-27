// Settings section «Кристаллы» (Figma N-01…N-07): the crystals with their record counts, the main one marked; create
// and rename right in the row (Enter or the check saves, Esc or the cross cancels), merge with a confirmation.
// The main crystal can be renamed and cannot be merged away. A taken name is said under the row being edited.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { crystalApi, refreshCrystals } from "../../api/queries/crystals";
import { Unfold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { type Crystal, sortCrystals } from "../crystals/choice";
import { migrationView, useMigrationOpen } from "../crystals/migrationView";
import { AgentsButton } from "../rights/AgentsButton";
import { useSetsRights } from "../rights/rights";
import { ConnectDialog, MyAsks } from "../team/lazy";
import { RemoteRow } from "../team/RemoteRow";
import { UnfinishedRow } from "../team/Unfinished";
import { KindsButton } from "../team-work/KindsButton";
import { MergeDialog } from "./MergeDialog";
import { ProjectsBlock } from "./ProjectsBlock";
import { ONTOLOGY_LIBRARY, useSettingsWindow } from "./store";
import "../crystals/crystals.css";

const MigrationFlow = lazy(() =>
  import("../crystals/MigrationFlow").then((m) => ({ default: m.MigrationFlow })),
);
const OntologyWizard = lazy(() =>
  import("../crystals/OntologyWizard").then((m) => ({ default: m.OntologyWizard })),
);

const MAX_NAME = 80;
type Edit = { id: string; name: string };
const NEW = "new";

export function CrystalsSection() {
  const migrating = useMigrationOpen();
  if (migrating)
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <MigrationFlow onExit={() => migrationView.set(false)} />
      </Suspense>
    );
  return <CrystalList />;
}

function CrystalList() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery(q.crystals());
  const session = useQuery(q.session());
  // only a person creates, renames and merges crystals (a model gets 403); on a team server — what the role table
  // gives this member (Session.off), and nothing of a member's own amemo (connecting other crystals)
  const off = new Set(session.data?.off ?? []);
  const person = !!session.data?.agent.startsWith("person:") && session.data?.can_write !== false;
  const editable = person && !off.has("crystals_edit");
  const setsRights = useSetsRights();
  // «Добавить в кристалл» on the page of own kinds opens the wizard of the main crystal on «Мои виды»
  const asked = useSettingsWindow() === ONTOLOGY_LIBRARY;
  const [ontologyId, setOntologyId] = useState<string | null>(null);
  const [library, setLibrary] = useState(asked);
  const main = list.data?.crystals.find((c) => c.main)?.id ?? null;
  useEffect(() => {
    if (library && main && editable) setOntologyId(main);
  }, [library, main, editable]);
  const [connecting, setConnecting] = useState(false);
  const crystals = sortCrystals(list.data?.crystals ?? [], i18n.language);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [merging, setMerging] = useState<Crystal | null>(null);
  const [status, setStatus] = useState("");
  const buttons = useRef(new Map<string, HTMLButtonElement | null>());
  const create = useRef<HTMLButtonElement>(null);

  const name = edit?.name.trim() ?? "";
  const taken =
    edit && name
      ? crystals.find((c) => c.id !== edit.id && c.name.toLocaleLowerCase() === name.toLocaleLowerCase())
      : undefined;
  const error = taken ? t("crystals.taken", { name: taken.name }) : failure;
  const canSave = !!edit && !!name && name.length <= MAX_NAME && !taken && !busy;

  const close = (id: string | null) => {
    setEdit(null);
    setFailure("");
    requestAnimationFrame(() => (id && id !== NEW ? buttons.current.get(id) : create.current)?.focus());
  };
  const save = async () => {
    if (!edit || !canSave) return;
    const current = crystals.find((c) => c.id === edit.id);
    if (current && current.name === name) return close(edit.id);
    setBusy(true);
    try {
      const made = edit.id === NEW ? await crystalApi.create(name) : await crystalApi.rename(edit.id, name);
      refreshCrystals(qc);
      setStatus("");
      close(edit.id === NEW ? made.id : edit.id);
    } catch (e) {
      setFailure(
        e instanceof ApiError && e.code === "crystal_exists"
          ? t("crystals.taken", { name })
          : errorText(e, t("region.offline")),
      );
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      // the settings window stays open: Esc cancels the edit only
      e.preventDefault();
      e.stopPropagation();
      close(edit?.id ?? null);
    }
  };

  const editRow = (id: string) => (
    <li key={id} className="cryrow__item">
      <div className="cryrow cryrow--edit">
        <Icon name="crystal" />
        <input
          className="cryrow__field"
          aria-label={t(id === NEW ? "crystals.new_name" : "crystals.rename_name")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "crystal-name-error" : undefined}
          maxLength={MAX_NAME}
          // biome-ignore lint/a11y/noAutofocus: the field opens on the person's own click on «Создать» or the pencil
          autoFocus
          value={edit?.name ?? ""}
          onChange={(e) => {
            setFailure("");
            setEdit((x) => (x ? { ...x, name: e.target.value } : x));
          }}
          onKeyDown={onKey}
        />
        <IconButton
          icon="check"
          tipOnFocus
          label={t("crystals.save")}
          isDisabled={!canSave}
          onPress={() => void save()}
        />
        <IconButton icon="cross" tipOnFocus label={t("crystals.cancel")} onPress={() => close(id)} />
      </div>
      {error && (
        <p id="crystal-name-error" ref={bringIntoView} className="cryrow__error" role="alert">
          {error}
        </p>
      )}
    </li>
  );

  if (list.isPending) return <RegionState state="loading" />;
  if (list.isError)
    return (
      <RegionState
        state="error"
        message={errorText(list.error, t("region.offline"))}
        retry={() => list.refetch()}
      />
    );
  const creating = edit?.id === NEW;
  return (
    <div className="crystals-set">
      <ul className="crylist" aria-label={t("crystals.list")}>
        {crystals.map((c) =>
          edit?.id === c.id ? (
            editRow(c.id)
          ) : c.remote ? (
            <RemoteRow
              key={c.id}
              crystal={c}
              crystals={crystals}
              person={person}
              onStatus={setStatus}
              // the same inline field as a local row: the name is this app's, the server keeps its own
              onRename={
                editable
                  ? (el) => {
                      buttons.current.set(c.id, el);
                      setFailure("");
                      setEdit({ id: c.id, name: c.name });
                    }
                  : undefined
              }
            />
          ) : (
            <li key={c.id} className="cryrow__item">
              <div className="cryrow">
                <span className="cryrow__main">
                  <Icon name="crystal" />
                  <span className="cryrow__name" title={c.name}>
                    {c.name}
                  </span>
                  {/* a badge goes when the crystal's own name already says it («Основной», «От агентов») */}
                  {c.main && t("crystals.main_badge").toLocaleLowerCase() !== c.name.toLocaleLowerCase() && (
                    <span className="cryrow__badge">{t("crystals.main_badge")}</span>
                  )}
                  {c.purpose &&
                    t(`crystals.purpose_${c.purpose}`).toLocaleLowerCase() !== c.name.toLocaleLowerCase() && (
                      <span className="cryrow__badge">{t(`crystals.purpose_${c.purpose}`)}</span>
                    )}
                </span>
                <span className="cryrow__acts">
                  <span className="cryrow__count">{t("crystals.atoms", { count: c.atoms })}</span>
                  <KindsButton crystal={c} person={editable} />
                  {setsRights && person && <AgentsButton of={c} />}
                  {editable && (
                    <>
                      <IconButton
                        icon="stack"
                        label={t("ontology.add")}
                        aria-expanded={ontologyId === c.id}
                        onPress={() => setOntologyId(ontologyId === c.id ? null : c.id)}
                      />
                      <IconButton
                        icon="pencil"
                        label={t("crystals.rename")}
                        ref={(el) => {
                          buttons.current.set(c.id, el);
                        }}
                        isDisabled={busy}
                        onPress={() => {
                          setFailure("");
                          setEdit({ id: c.id, name: c.name });
                        }}
                      />
                      <IconButton
                        icon="merge"
                        label={
                          c.main
                            ? t("crystals.merge_main")
                            : c.purpose
                              ? t("crystals.merge_purpose")
                              : t("crystals.merge")
                        }
                        isDisabled={c.main || !!c.purpose || busy}
                        onPress={() => setMerging(c)}
                      />
                    </>
                  )}
                </span>
              </div>
              {/* the block unrolls when its part is loaded */}
              <Suspense fallback={null}>
                <Unfold open={ontologyId === c.id}>
                  <OntologyWizard
                    id={c.id}
                    start={library && c.main ? "library" : undefined}
                    close={() => {
                      setLibrary(false);
                      setOntologyId(null);
                    }}
                  />
                </Unfold>
              </Suspense>
            </li>
          ),
        )}
        {(list.data?.unfinished ?? []).map((u) => (
          <UnfinishedRow key={u.name} item={u} person={person} />
        ))}
        {creating && editRow(NEW)}
      </ul>
      {status && (
        <p className="crystals-set__status" role="status">
          <Icon name="check" />
          {status}
        </p>
      )}
      {person && !creating && (editable || !off.has("remotes")) && (
        <div className="crystals-set__actions">
          {editable && (
            <Button
              ref={create}
              size="sm"
              variant="ghost"
              onPress={() => {
                setStatus("");
                setFailure("");
                setEdit({ id: NEW, name: "" });
              }}
            >
              <Icon name="plus" />
              {t("crystals.create")}
            </Button>
          )}
          {!off.has("remotes") && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                setStatus("");
                setConnecting(true);
              }}
            >
              <Icon name="team" />
              {t("team.connect")}
            </Button>
          )}
          {!off.has("migrations") && editable && (
            <Button size="sm" variant="ghost" onPress={() => migrationView.set(true)}>
              <Icon name="moveTo" />
              {t("migrate.entry")}
            </Button>
          )}
        </div>
      )}
      <Suspense fallback={null}>
        {connecting && (
          <ConnectDialog
            onClose={(text) => {
              setConnecting(false);
              if (text) setStatus(text);
            }}
          />
        )}
      </Suspense>
      {person && !off.has("remotes") && (
        <Suspense fallback={null}>
          <MyAsks />
        </Suspense>
      )}
      {person && <ProjectsBlock />}
      {merging && (
        <MergeDialog
          from={merging}
          crystals={crystals}
          onClose={() => {
            const id = merging.id;
            setMerging(null);
            requestAnimationFrame(() => buttons.current.get(id)?.focus());
          }}
          onMerged={(text) => {
            setMerging(null);
            setStatus(text);
            requestAnimationFrame(() => create.current?.focus());
          }}
        />
      )}
    </div>
  );
}

/** On a phone the reason under the name field lies below the window's edge: bring it into view. */
const bringIntoView = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });
