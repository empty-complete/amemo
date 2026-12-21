// «Переезд из другого приложения» in the settings section «Кристаллы» (Figma M-01…M-07): the app (Obsidian, Notion,
// Evernote) and its source (a folder on the machine of the local service, or uploaded files), a preview of what is taken and what cannot be carried, the name of the new crystal,
// the run in the background with «Остановить», the result and the notes that were not accepted. A stopped or broken
// run continues by starting it again into the same crystal. Numbers are the service's.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { refreshCrystals } from "../../api/queries/crystals";
import {
  MIGRATION_KINDS,
  type Migration,
  type MigrationKind,
  type MigrationPreview,
  type MigrationSource,
  migrationApi,
  migrationQuery,
} from "../../api/queries/migrations";
import { formatSize } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { canPickFolder, pickFolder } from "../../ui/pickFolder";
import { RegionState } from "../../ui/RegionState";
import { useCopy } from "../../ui/useCopy";
import { settingsWindow } from "../settings/store";
import { type Crystal, rememberCrystal, sortCrystals, useCrystal } from "./choice";
import "./migration.css";
import "./i18n/load";
import { readRun, type SavedRun, writeRun } from "./savedRun";

/** What was chosen: the app, the source as the service takes it and how to show it (kind is absent in a run saved
 * before Notion and Evernote — it was Obsidian). */
type Picked = { kind?: MigrationKind; source: MigrationSource; label: string; zip: boolean };
type Step =
  | { kind: "source"; app?: MigrationKind }
  | { kind: "busy"; picked?: Picked }
  | { kind: "preview"; picked: Picked; preview: MigrationPreview }
  | { kind: "run"; picked: Picked; id: string; rejected?: boolean }
  | { kind: "error"; picked?: Picked; message: string; retry: () => void };

/** The run on this device, so the section finds it again after the window was closed. */
export const savedRun = () => readRun<Picked>();
const saveRun = (run: SavedRun<Picked> | null) => writeRun(run);

const UNSUPPORTED = [
  "dataview",
  "templater",
  "canvas",
  "base",
  "block_ref",
  "settings",
  "database",
  "embed",
  "encrypted",
  "reminder",
  "missing_media",
];
/** App names are names, not words: the same in every language. */
export const APP: Record<MigrationKind, string> = {
  obsidian: "Obsidian",
  notion: "Notion",
  evernote: "Evernote",
};
/** What the file picker takes for each app: Evernote takes several .enex at once. */
const ACCEPT: Record<MigrationKind, string> = {
  obsidian: ".zip,application/zip",
  notion: ".zip,application/zip",
  evernote: ".enex,.zip,application/zip",
};
const kindOf = (picked?: Picked): MigrationKind => picked?.kind ?? "obsidian";

export function MigrationFlow({ onExit }: { onExit: () => void }) {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  const local = !!session.data?.local;
  const [step, setStep] = useState<Step>(() => {
    const run = savedRun();
    return run ? { kind: "run", picked: run.picked, id: run.id } : { kind: "source" };
  });
  const fail = (e: unknown, picked: Picked | undefined, retry: () => void) =>
    setStep({ kind: "error", picked, message: errorText(e, t("region.offline")), retry });

  const inspect = async (picked: Picked) => {
    setStep({ kind: "busy", picked });
    try {
      setStep({
        kind: "preview",
        picked,
        preview: await migrationApi.inspect(kindOf(picked), picked.source),
      });
    } catch (e) {
      fail(e, picked, () => void inspect(picked));
    }
  };
  // one upload per file; several .enex make one Evernote source
  const upload = async (app: MigrationKind, files: File[]) => {
    setStep({ kind: "busy", picked: { kind: app, source: { upload_id: "" }, label: "", zip: true } });
    try {
      const ids: string[] = [];
      for (const file of files) ids.push(await migrationApi.upload(file));
      const source = { upload_id: ids.length === 1 ? (ids[0] as string) : ids };
      await inspect({ kind: app, source, label: files.map((f) => f.name).join(", "), zip: true });
    } catch (e) {
      fail(e, undefined, () => void upload(app, files));
    }
  };
  const start = async (picked: Picked, target: { name: string } | { crystal: string }) => {
    setStep({ kind: "busy", picked });
    try {
      const run = await migrationApi.start(kindOf(picked), picked.source, target);
      saveRun({ id: run.id, picked });
      setStep({ kind: "run", picked, id: run.id });
    } catch (e) {
      // a taken name is said at the name field
      if (e instanceof ApiError && e.code === "crystal_exists" && "name" in target) throw e;
      fail(e, picked, () => void start(picked, target));
    }
  };
  const leave = () => {
    saveRun(null);
    onExit();
  };

  // the status line of the header: the step, or the state of the run
  const runId = step.kind === "run" ? step.id : "";
  const run = useQuery({ ...migrationQuery(runId), enabled: !!runId });
  const rejected = run.data?.report?.rejected.length ?? 0;
  const status =
    step.kind === "source"
      ? t("migrate.step_source")
      : step.kind === "preview"
        ? t("migrate.step_preview")
        : step.kind !== "run" || !run.data
          ? ""
          : run.data.state === "running"
            ? t("migrate.step_run")
            : run.data.state === "done"
              ? step.rejected && rejected
                ? t("migrate.rejected", { count: rejected })
                : t("migrate.state_done")
              : t(run.data.state === "failed" ? "migrate.state_failed" : "migrate.state_stopped");
  const app: MigrationKind | undefined =
    step.kind === "source" ? undefined : "picked" in step && step.picked ? kindOf(step.picked) : undefined;
  let body: ReactNode;
  if (step.kind === "source")
    body = (
      <SourceStep
        local={local}
        app={step.app ?? "obsidian"}
        onApp={(next) => setStep({ kind: "source", app: next })}
        onFolder={inspect}
        onFiles={upload}
      />
    );
  else if (step.kind === "busy") body = <RegionState state="loading" />;
  else if (step.kind === "error")
    body = (
      <div className="migr__empty" role="alert">
        <Icon name="warn" />
        <strong>{t("migrate.failed")}</strong>
        <p>{step.message}</p>
        <div className="migr__actions">
          <Button size="sm" variant="secondary" onPress={step.retry}>
            {t("region.retry")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setStep({ kind: "source", app })}>
            {t("migrate.change")}
          </Button>
        </div>
      </div>
    );
  else if (step.kind === "preview")
    body = (
      <PreviewStep
        picked={step.picked}
        preview={step.preview}
        local={local}
        onChange={() => setStep({ kind: "source", app: kindOf(step.picked) })}
        onFiles={(files) => upload(kindOf(step.picked), files)}
        onStart={(target) => start(step.picked, target)}
      />
    );
  else
    body = (
      <RunStep
        id={step.id}
        app={kindOf(step.picked)}
        rejected={!!step.rejected}
        onRejected={(on) => setStep({ ...step, rejected: on })}
        onAgain={(crystal) => void start(step.picked, { crystal })}
        onLeave={leave}
      />
    );
  return (
    <section className="migr" aria-labelledby="migr-title">
      <div className="migr__head">
        <IconButton
          icon="chev"
          label={t("migrate.back")}
          className="migr__back"
          onPress={step.kind === "run" && step.rejected ? () => setStep({ ...step, rejected: false }) : leave}
        />
        <h3 id="migr-title">{app ? t("migrate.title_from", { app: APP[app] }) : t("migrate.title")}</h3>
        {status && <span className="migr__status">{status}</span>}
      </div>
      {body}
    </section>
  );
}

function SourceStep({
  local,
  app,
  onApp,
  onFolder,
  onFiles,
}: {
  local: boolean;
  app: MigrationKind;
  onApp: (app: MigrationKind) => void;
  onFolder: (picked: Picked) => void;
  onFiles: (app: MigrationKind, files: File[]) => void;
}) {
  const { t } = useTranslation();
  const [path, setPath] = useState("");
  const file = useRef<HTMLInputElement>(null);
  // the keys of Obsidian are the first ones of the flow; the other apps add their suffix
  const k = (key: string) => (app === "obsidian" ? `migrate.${key}` : `migrate.${key}_${app}`);
  return (
    <div className="migr__body">
      <RadioGroup
        aria-label={t("migrate.app_label")}
        className="migr__apps"
        orientation="horizontal"
        value={app}
        onChange={(v) => onApp(v as MigrationKind)}
      >
        {MIGRATION_KINDS.map((kind) => (
          <Radio key={kind} value={kind} className="migr__app">
            {({ isSelected }) => (
              <>
                <span className="migr__appname">
                  {APP[kind]}
                  {isSelected && <Icon name="check" />}
                </span>
                <span className="migr__muted migr__meta">{t(`migrate.app_hint_${kind}`)}</span>
              </>
            )}
          </Radio>
        ))}
      </RadioGroup>
      <p className="migr__muted">{t(k("intro"))}</p>
      {local && (
        <form
          className="migr__tile"
          onSubmit={(e) => {
            e.preventDefault();
            if (path.trim())
              onFolder({ kind: app, source: { path: path.trim() }, label: path.trim(), zip: false });
          }}
        >
          <Icon name="folder" />
          <span className="migr__tiletext">
            <label htmlFor="migr-path">{t("migrate.folder")}</label>
            <span className="migr__muted migr__meta">{t(k("folder_hint"))}</span>
            <input
              id="migr-path"
              className="fld migr__path"
              placeholder={t(k("folder_placeholder"))}
              value={path}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setPath(e.target.value)}
            />
          </span>
          {canPickFolder() && (
            <IconButton
              icon="folder"
              label={t("migrate.folder_browse")}
              onPress={async () => {
                const chosen = await pickFolder(path).catch(() => null);
                if (!chosen) return;
                setPath(chosen);
                onFolder({ kind: app, source: { path: chosen }, label: chosen, zip: false });
              }}
            />
          )}
          <Button type="submit" size="sm" variant="secondary" isDisabled={!path.trim()}>
            {t("migrate.folder_pick")}
          </Button>
        </form>
      )}
      <div className="migr__tile">
        <Icon name="zip" />
        <span className="migr__tiletext">
          <span>{t(k("zip"))}</span>
          <span className="migr__muted migr__meta">{t(k("zip_hint"))}</span>
        </span>
        <Button size="sm" variant="secondary" onPress={() => file.current?.click()}>
          {t("migrate.zip_pick")}
        </Button>
        <input
          ref={file}
          type="file"
          accept={ACCEPT[app]}
          multiple={app === "evernote"}
          hidden
          aria-label={t(k("zip"))}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length) onFiles(app, files);
          }}
        />
      </div>
      <p className="migr__muted migr__meta">{t(k("skipped"))}</p>
    </div>
  );
}

function SourceLine({ picked, onChange }: { picked: Picked; onChange: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="migr__source">
      <Icon name={picked.zip ? "zip" : "folder"} />
      <code>{picked.label}</code>
      <Button size="sm" variant="ghost" onPress={onChange}>
        {t("migrate.change")}
      </Button>
    </div>
  );
}

function Line({
  name,
  hint,
  value,
  quiet,
}: {
  name: string;
  hint?: string;
  value: ReactNode;
  quiet?: boolean;
}) {
  return (
    <div className="migr__line">
      <span className="migr__k">
        <span>{name}</span>
        {hint && <span className="migr__muted migr__meta">{hint}</span>}
      </span>
      <span className={quiet ? "migr__v migr__muted" : "migr__v"}>{value}</span>
    </div>
  );
}

function Warning({ text, example, all }: { text: string; example?: string; all: string[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="migr__warn">
      <Icon name="warn" />
      <div>
        <p>{text}</p>
        {example && !open && <p className="migr__muted migr__meta">{example}</p>}
        {open && (
          <ul className="migr__all">
            {all.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        )}
        {all.length > 1 && (
          <button type="button" className="migr__link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("migrate.show_less") : t("migrate.show_all", { count: all.length })}
          </button>
        )}
      </div>
    </div>
  );
}

function PreviewStep({
  picked,
  preview,
  local,
  onChange,
  onFiles,
  onStart,
}: {
  picked: Picked;
  preview: MigrationPreview;
  local: boolean;
  onChange: () => void;
  onFiles: (files: File[]) => void;
  onStart: (target: { name: string } | { crystal: string }) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { crystals } = useCrystal();
  const [name, setName] = useState(preview.name);
  const [failure, setFailure] = useState("");
  // a migration again into an existing crystal pulls changes: its preview says what is new, changed and gone
  const own = sortCrystals(
    crystals.filter((x) => !x.remote),
    lang,
  );
  const [into, setInto] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const kind = kindOf(picked);
  const app = APP[kind];
  const c = preview.counts;
  const n = (x: number | undefined) => (x ?? 0).toLocaleString(lang);
  if (!c.notes) {
    return (
      <div className="migr__body">
        <SourceLine picked={picked} onChange={onChange} />
        <div className="migr__empty">
          <Icon name="warn" />
          <strong>{t(picked.zip ? "migrate.empty_zip" : "migrate.empty")}</strong>
          <p>
            {kind === "obsidian"
              ? t("migrate.empty_text", { count: c.files ?? 0 })
              : t("migrate.empty_text_export", { count: c.files ?? 0 })}
          </p>
          <div className="migr__actions">
            {local && (
              <Button size="sm" variant="secondary" onPress={onChange}>
                {t("migrate.other_folder")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onPress={() => file.current?.click()}>
              {t(kind === "evernote" ? "migrate.files_upload" : "migrate.zip_upload")}
            </Button>
            <input
              ref={file}
              type="file"
              accept={ACCEPT[kind]}
              multiple={kind === "evernote"}
              hidden
              aria-label={t("migrate.zip_pick")}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length) onFiles(files);
              }}
            />
          </div>
        </div>
      </div>
    );
  }
  const trimmed = name.trim();
  const taken = trimmed
    ? crystals.find((x) => x.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase())
    : undefined;
  const error = taken ? t("crystals.taken", { name: taken.name }) : failure;
  const atoms = c.atoms ?? 0;
  const unsupported = preview.unsupported.filter((u) => u.count > 0);
  const rejected = preview.rejected.map((r) => `${r.path} — ${r.reason}`);
  const dangling = preview.dangling.map((d) => t("migrate.dangling_example", { text: d.text, path: d.path }));
  const filesHint = [
    c.files_size ? formatSize(c.files_size, lang) : "",
    c.unused ? t("migrate.unused", { count: c.unused }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="migr__body">
      <SourceLine picked={picked} onChange={onChange} />
      <h4 className="migr__sub">{t("migrate.taken")}</h4>
      <Line
        name={t("migrate.notes")}
        value={atoms < (c.notes ?? 0) ? t("migrate.of", { done: n(atoms), total: n(c.notes) }) : n(c.notes)}
      />
      <Line name={t("migrate.folders")} value={n(c.folders)} />
      <Line name={t("migrate.tags")} value={n(c.tags)} />
      <Line name={t("migrate.links")} value={n(c.links)} />
      <Line name={t("migrate.files")} hint={filesHint || undefined} value={n(c.files)} />
      {unsupported.length > 0 && (
        <>
          <h4 className="migr__sub">{t("migrate.not_taken")}</h4>
          {unsupported.map((u) => (
            <Line
              key={u.kind}
              name={t(`migrate.kind_${UNSUPPORTED.includes(u.kind) ? u.kind : "other"}`, { kind: u.kind })}
              value={n(u.count)}
            />
          ))}
        </>
      )}
      {(rejected.length > 0 || dangling.length > 0 || preview.warnings.length > 0) && (
        <>
          <h4 className="migr__sub">{t("migrate.attention")}</h4>
          {(c.rejected ?? 0) > 0 && (
            <Warning
              text={t("migrate.rejected_warn", { count: c.rejected, app })}
              example={rejected[0]}
              all={rejected}
            />
          )}
          {(c.dangling ?? 0) > 0 && (
            <Warning
              text={t("migrate.dangling_warn", { count: c.dangling })}
              example={dangling[0]}
              all={dangling}
            />
          )}
          {preview.warnings.map((w) => (
            <Warning key={w} text={w} all={[]} />
          ))}
        </>
      )}
      <RadioGroup
        aria-label={t("migrate.target")}
        className="migr__target"
        orientation="horizontal"
        value={into === null ? "new" : "into"}
        onChange={(v) => {
          setFailure("");
          setInto(v === "into" ? (own.find((x) => !x.main)?.id ?? own[0]?.id ?? null) : null);
        }}
      >
        <Radio value="new" className="migr__choice">
          {t("migrate.target_new")}
        </Radio>
        <Radio value="into" className="migr__choice" isDisabled={!own.length}>
          {t("migrate.target_into")}
        </Radio>
      </RadioGroup>
      {into !== null ? (
        <IntoStep
          picked={picked}
          crystal={into}
          crystals={own}
          onCrystal={setInto}
          onBack={onChange}
          onStart={(crystal) => onStart({ crystal })}
        />
      ) : (
        <>
          <h4 className="migr__sub">
            <label htmlFor="migr-name">{t("migrate.name")}</label>
          </h4>
          <form
            className="migr__name"
            onSubmit={(e) => {
              e.preventDefault();
              if (!trimmed || taken) return;
              onStart({ name: trimmed }).catch((err) =>
                setFailure(
                  err instanceof ApiError && err.code === "crystal_exists"
                    ? t("crystals.taken", { name: trimmed })
                    : errorText(err, t("region.offline")),
                ),
              );
            }}
          >
            <input
              id="migr-name"
              className="fld"
              value={name}
              maxLength={80}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "migr-name-error migr-name-hint" : "migr-name-hint"}
              onChange={(e) => {
                setFailure("");
                setName(e.target.value);
              }}
            />
            <span className="migr__buttons">
              <Button size="sm" variant="ghost" onPress={onChange}>
                {t("migrate.back")}
              </Button>
              <Button type="submit" size="sm" isDisabled={!trimmed || !!taken || !atoms}>
                {t("migrate.start", { count: atoms })}
              </Button>
            </span>
          </form>
          {error && (
            <p id="migr-name-error" ref={bringIntoView} className="cryrow__error" role="alert">
              {error}
              {taken && !taken.remote && (
                <>
                  {" "}
                  <button type="button" className="migr__link" onClick={() => setInto(taken.id)}>
                    {t("migrate.into_taken", { name: taken.name })}
                  </button>
                </>
              )}
            </p>
          )}
          <p id="migr-name-hint" className="migr__muted migr__meta">
            {t("migrate.name_hint")}
          </p>
        </>
      )}
    </div>
  );
}

/** Again into an existing crystal (amemo migrate --into): the service compares the source with what the crystal
 * holds from it — new notes, changed ones, unchanged ones and the records whose note is gone (they stay). */
function IntoStep({
  picked,
  crystal,
  crystals,
  onCrystal,
  onBack,
  onStart,
}: {
  picked: Picked;
  crystal: string;
  crystals: Crystal[];
  onCrystal: (id: string) => void;
  onBack: () => void;
  onStart: (crystal: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number | undefined) => (x ?? 0).toLocaleString(i18n.language);
  const [failure, setFailure] = useState("");
  const against = useQuery({
    queryKey: ["migration-into", kindOf(picked), picked.source, crystal],
    queryFn: () => migrationApi.inspect(kindOf(picked), picked.source, crystal),
    retry: false,
  });
  const into = against.data?.into;
  const work = (into?.new ?? 0) + (into?.changed ?? 0);
  const missing = (into?.missing_list ?? []).map((m) => m.path);
  return (
    <div className="migr__into">
      <label className="migr__sub" htmlFor="migr-into">
        {t("migrate.into_crystal")}
      </label>
      <select
        id="migr-into"
        className="fld"
        value={crystal}
        onChange={(e) => {
          setFailure("");
          onCrystal(e.target.value);
        }}
      >
        {crystals.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      {against.isPending ? (
        <RegionState state="loading" />
      ) : against.isError ? (
        <RegionState
          state="error"
          message={errorText(against.error, t("region.offline"))}
          retry={() => against.refetch()}
        />
      ) : (
        into && (
          <section aria-label={t("migrate.into_title")}>
            <h4 className="migr__sub">{t("migrate.into_title")}</h4>
            <Line name={t("migrate.into_new")} value={n(into.new)} quiet={!into.new} />
            <Line name={t("migrate.into_changed")} value={n(into.changed)} quiet={!into.changed} />
            <Line name={t("migrate.into_same")} value={n(into.same)} quiet />
            <Line
              name={t("migrate.into_missing")}
              hint={into.missing ? t("migrate.into_missing_hint") : undefined}
              value={n(into.missing)}
              quiet={!into.missing}
            />
            {into.missing > 0 && (
              <Warning
                text={t("migrate.into_missing_warn", { count: into.missing })}
                example={missing[0]}
                all={missing}
              />
            )}
          </section>
        )
      )}
      <span className="migr__buttons">
        <Button size="sm" variant="ghost" onPress={onBack}>
          {t("migrate.back")}
        </Button>
        <Button
          size="sm"
          isDisabled={!into || !work}
          onPress={() => onStart(crystal).catch((e) => setFailure(errorText(e, t("region.offline"))))}
        >
          {work ? t("migrate.into_start", { count: work }) : t("migrate.into_nothing")}
        </Button>
      </span>
      {failure && (
        <p className="cryrow__error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

// The name field is the last thing in the preview step: a refusal under it would stay below the fold of the
// settings window, so the error is brought into view when it appears (a stable ref: not on every keystroke).
const bringIntoView = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

function RunStep({
  id,
  app,
  rejected,
  onRejected,
  onAgain,
  onLeave,
}: {
  id: string;
  app: MigrationKind;
  rejected: boolean;
  onRejected: (on: boolean) => void;
  onAgain: (crystal: string) => void;
  onLeave: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const run = useQuery(migrationQuery(id));
  const [stopping, setStopping] = useState(false);
  const copy = useCopy(t("migrate.copy_failed"));
  const state = run.data?.state;
  // the new crystal is chosen in the switcher once its notes are in
  useEffect(() => {
    if (state === "done" || state === "interrupted" || state === "failed") refreshCrystals(qc);
    if (state === "done" && run.data) rememberCrystal(run.data.crystal.id);
  }, [state, run.data, qc]);
  if (run.isPending) return <RegionState state="loading" />;
  if (run.isError)
    return (
      <div className="migr__body">
        <RegionState
          state="error"
          message={errorText(run.error, t("region.offline"))}
          retry={() => run.refetch()}
        />
        <div className="migr__actions">
          <Button size="sm" variant="ghost" onPress={onLeave}>
            {t("migrate.to_crystals")}
          </Button>
        </div>
      </div>
    );
  const m: Migration = run.data;
  const crystal = m.crystal.name;
  const n = (x: number | undefined) => (x ?? 0).toLocaleString(lang);
  if (m.state === "running") {
    const { phase, done, total } = m.progress;
    const order = ["files", "notes", "links"] as const;
    const at = order.indexOf(phase);
    return (
      <div className="migr__body">
        <strong>{t("migrate.running", { crystal })}</strong>
        <div
          className="migr__bar"
          role="progressbar"
          aria-label={t("migrate.running", { crystal })}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
        >
          <span style={{ width: `${total ? Math.min(100, (done / total) * 100) : 0}%` }} />
        </div>
        <p className="migr__muted migr__meta">{t("migrate.of", { done: n(done), total: n(total) })}</p>
        <h4 className="migr__sub">{t("migrate.order")}</h4>
        {order.map((p, i) => (
          <Line
            key={p}
            name={t(`migrate.phase_${p}`)}
            quiet={i !== at}
            value={
              i < at ? t("migrate.phase_done") : i === at ? t("migrate.phase_now") : t("migrate.phase_later")
            }
          />
        ))}
        <p className="migr__muted migr__meta">{t("migrate.background")}</p>
        <div className="migr__actions">
          <Button size="sm" variant="secondary" onPress={() => settingsWindow.close()}>
            {t("migrate.close")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isPending={stopping}
            onPress={async () => {
              setStopping(true);
              try {
                await migrationApi.stop(id);
                await run.refetch();
              } finally {
                setStopping(false);
              }
            }}
          >
            {t("migrate.stop")}
          </Button>
        </div>
      </div>
    );
  }
  if (m.state === "interrupted" || m.state === "failed") {
    const failed = m.state === "failed";
    return (
      <div className="migr__body" role={failed ? "alert" : undefined}>
        <div className="migr__done">
          <Icon name="warn" />
          <strong>{t(failed ? "migrate.failed_in" : "migrate.stopped", { crystal })}</strong>
        </div>
        {failed && m.error && <p className="migr__error">{m.error}</p>}
        <p className="migr__muted migr__meta">{t("migrate.resume_hint", { crystal })}</p>
        <div className="migr__actions">
          <Button size="sm" onPress={() => onAgain(m.crystal.id)}>
            {t(failed ? "region.retry" : "migrate.resume")}
          </Button>
          <Button size="sm" variant="ghost" onPress={onLeave}>
            {t("migrate.to_crystals")}
          </Button>
        </div>
      </div>
    );
  }
  const report = m.report;
  const c = report?.counts ?? {};
  const notAccepted = report?.rejected ?? [];
  if (rejected && notAccepted.length) {
    const list = notAccepted.map((r) => `${r.path} — ${r.reason}`).join("\n");
    return (
      <div className="migr__body">
        <p className="migr__muted">{t("migrate.rejected_intro", { app: APP[app] })}</p>
        <ul className="migr__rejected">
          {notAccepted.map((r) => (
            <li key={r.path}>
              <code>{r.path}</code>
              <span className="migr__muted migr__meta">{r.reason}</span>
            </li>
          ))}
        </ul>
        <div className="migr__actions">
          <Button size="sm" variant="secondary" onPress={() => void copy.copy(list, t("migrate.copied"))}>
            <Icon name="copy" />
            {t("migrate.copy")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => onRejected(false)}>
            {t("migrate.to_result")}
          </Button>
        </div>
        <span role="status" className="migr__muted migr__meta">
          {copy.message}
        </span>
      </div>
    );
  }
  return (
    <div className="migr__body">
      <div className="migr__done">
        <Icon name="check" />
        <strong>
          {t((c.revised ?? 0) + (c.same ?? 0) > 0 ? "migrate.updated" : "migrate.created", { crystal })}
        </strong>
      </div>
      <Line
        name={t("migrate.notes")}
        hint={c.notes ? t("migrate.of_hint", { total: n(c.notes) }) : undefined}
        value={n((c.atoms ?? 0) + (c.revised ?? 0) + (c.same ?? 0))}
      />
      <Line
        name={t("migrate.links_short")}
        hint={c.dangling ? t("migrate.as_text", { count: c.dangling }) : undefined}
        value={n(c.links)}
      />
      <Line name={t("migrate.files")} value={n(c.files)} />
      <Line name={t("migrate.tags")} value={n(c.tags)} />
      {(c.revised ?? 0) + (c.same ?? 0) > 0 && (
        <Line name={t("migrate.into_changed")} value={n(c.revised)} quiet={!c.revised} />
      )}
      {(report?.missing.length ?? 0) > 0 && (
        <Warning
          text={t("migrate.into_missing_warn", { count: report?.missing.length ?? 0 })}
          example={report?.missing[0]?.path}
          all={(report?.missing ?? []).map((m) => m.path)}
        />
      )}
      <div className="migr__actions">
        <Button
          size="sm"
          onPress={() => {
            rememberCrystal(m.crystal.id);
            onLeave();
            settingsWindow.close();
            void navigate({ to: "/records", search: { crystal: m.crystal.id } as never });
          }}
        >
          {t("migrate.open", { crystal })}
        </Button>
        {notAccepted.length > 0 && (
          <Button size="sm" variant="ghost" onPress={() => onRejected(true)}>
            <Icon name="warn" />
            {t("migrate.rejected", { count: notAccepted.length })}
          </Button>
        )}
      </div>
      <p className="migr__muted migr__meta">{t("migrate.chosen_hint", { crystal })}</p>
    </div>
  );
}
