// «Переезд из другого приложения» in the settings section «Кристаллы» (Figma M-01…M-07): the app (Obsidian, Notion,
// Evernote) and its source (a folder on the machine of the local service, or uploaded files); a preview in one line,
// with what is taken and what cannot be carried under «Подробно», and a foot with the target, its name and the button;
// the run in the background with «Остановить»; the result and the notes that were not brought in. A stopped or broken
// run continues by starting it again into the same crystal. Numbers are the service's.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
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
import { Check } from "../../ui/Check";
import { Cure } from "../../ui/Cure";
import { Field, type Wrong } from "../../ui/Field";
import { Fold, Unfold } from "../../ui/Fold";
import { formatSize } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { useAnew } from "../../ui/motion/useAnew";
import { useFolderPicker } from "../../ui/pickFolder";
import { Radios } from "../../ui/Radios";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { useCopy } from "../../ui/useCopy";
import { PageRow, Row } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { type Crystal, rememberCrystal, sortCrystals, useCrystal } from "./choice";
import "./migration.css";
import "./i18n/load";
import { readRun, type SavedRun, writeRun } from "./savedRun";
import { serviceText } from "./serviceText";

/** What was chosen: the app, the source as the service takes it and how to show it (kind is absent in a run saved
 * before Notion and Evernote — it was Obsidian). */
type Picked = { kind?: MigrationKind; source: MigrationSource; label: string; zip: boolean };
type Step =
  | { kind: "source"; app?: MigrationKind }
  | { kind: "busy"; picked?: Picked }
  // taken: the name the service refused, said again at its field
  | { kind: "preview"; picked: Picked; preview: MigrationPreview; taken?: string }
  | { kind: "run"; picked: Picked; id: string; rejected?: boolean }
  | { kind: "error"; picked?: Picked; message: string; retry: () => void; empty?: boolean };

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
/** «Как?» next to the first line: the export steps of each program live in the guide, not on the screen. */
const IMPORT_HELP = "https://github.com/empty-complete/amemo/blob/main/docs/import";
const importHelp = (lang: string, app: MigrationKind) =>
  `${IMPORT_HELP}${lang.startsWith("ru") ? ".ru" : ""}.md#${app}`;

export function MigrationFlow({
  onExit,
  initial,
}: {
  onExit: () => void;
  initial?: { picked: Picked; preview: MigrationPreview };
}) {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  const local = !!session.data?.local;
  const [step, setStep] = useState<Step>(() => {
    if (initial) return { kind: "preview", ...initial };
    const run = savedRun();
    return run ? { kind: "run", picked: run.picked, id: run.id } : { kind: "source" };
  });
  const fail = (e: unknown, picked: Picked | undefined, retry: () => void) =>
    setStep({
      kind: "error",
      picked,
      message: errorText(e, t("region.offline")),
      retry,
      // a folder without notes gives the same answer again: the way out is another folder
      empty: e instanceof ApiError && e.code === "migration_empty",
    });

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
  const start = async (
    picked: Picked,
    target:
      | { name: string }
      | { crystal: string; overwrite?: boolean; replace_other?: boolean; again_of?: string },
    preview?: MigrationPreview,
  ) => {
    setStep({ kind: "busy", picked });
    try {
      const run = await migrationApi.start(kindOf(picked), picked.source, target);
      saveRun({ id: run.id, picked });
      setStep({ kind: "run", picked, id: run.id });
    } catch (e) {
      if (preview && "name" in target && e instanceof ApiError && e.code === "crystal_exists")
        setStep({ kind: "preview", picked, preview, taken: target.name });
      else fail(e, picked, () => void start(picked, target, preview));
    }
  };
  const leave = () => {
    saveRun(null);
    onExit();
  };

  // the status line of the header: the step, or the state of the run
  const runId = step.kind === "run" ? step.id : "";
  const run = useQuery({ ...migrationQuery(runId), enabled: !!runId });
  const left = leftOut(run.data?.report);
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
              ? step.rejected && left
                ? t("migrate.not_in", { count: left })
                : t("migrate.state_done")
              : t(run.data.state === "failed" ? "migrate.state_failed" : "migrate.state_stopped");
  const app: MigrationKind | undefined =
    step.kind === "source" ? undefined : "picked" in step && step.picked ? kindOf(step.picked) : undefined;
  // the next step, or the run in another state, takes the place of the last one
  const place = useRef<HTMLDivElement>(null);
  useAnew(place, step.kind === "run" ? `${run.data?.state} ${!!step.rejected}` : step.kind);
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
          {step.empty ? (
            <Button size="sm" variant="secondary" onPress={() => setStep({ kind: "source", app })}>
              {t("migrate.other_folder")}
            </Button>
          ) : (
            <>
              <Cure text={step.message} retry={step.retry} variant="secondary" />
              <Button size="sm" variant="ghost" onPress={() => setStep({ kind: "source", app })}>
                {t("migrate.change")}
              </Button>
            </>
          )}
        </div>
      </div>
    );
  else if (step.kind === "preview")
    body = (
      <PreviewStep
        picked={step.picked}
        preview={step.preview}
        taken={step.taken}
        local={local}
        onChange={() => setStep({ kind: "source", app: kindOf(step.picked) })}
        onFiles={(files) => upload(kindOf(step.picked), files)}
        onStart={(target) => void start(step.picked, target, step.preview)}
      />
    );
  else
    body = (
      <RunStep
        id={step.id}
        app={kindOf(step.picked)}
        rejected={!!step.rejected}
        onRejected={(on) => setStep({ ...step, rejected: on })}
        onAgain={(crystal, again) => void start(step.picked, { crystal, again_of: again })}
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
      <div ref={place}>{body}</div>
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
  const { t, i18n } = useTranslation();
  const [path, setPath] = useState("");
  const [wrong, setWrong] = useState<Wrong | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const picker = useFolderPicker();
  // the keys of Obsidian are the first ones of the flow; the other apps add their suffix
  const k = (key: string) => (app === "obsidian" ? `migrate.${key}` : `migrate.${key}_${app}`);
  const take = (folder: string) =>
    onFolder({ kind: app, source: { path: folder }, label: folder, zip: false });
  return (
    <form
      className="migr__body"
      onSubmit={(e) => {
        e.preventDefault();
        if (path.trim()) take(path.trim());
        else setWrong({ text: t("migrate.folder_none") });
      }}
    >
      <Radios
        label={t("migrate.app_label")}
        value={app}
        onChange={onApp}
        options={MIGRATION_KINDS.map((kind) => ({
          value: kind,
          label: APP[kind],
          detail: t(`migrate.app_hint_${kind}`),
        }))}
      />
      <p className="migr__muted">
        {t(k("intro"))}{" "}
        <a href={importHelp(i18n.language, app)} target="_blank" rel="noreferrer">
          {t("migrate.how")}
        </a>
      </p>
      {local && (
        <Field label={t("migrate.folder")} wrong={wrong}>
          {(input) => (
            <span className="migr__pick">
              <input
                {...input}
                className="fld"
                placeholder={t(k("folder_placeholder"))}
                value={path}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => {
                  setWrong(null);
                  setPath(e.target.value);
                }}
              />
              {/* only the desktop app has a folder dialog: what it answers goes on at once */}
              {picker.available && (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t("migrate.folder_pick")}
                  isDisabled={picker.open}
                  onPress={async () => {
                    const chosen = await picker.pick(path);
                    if (!chosen) return;
                    setPath(chosen);
                    take(chosen);
                  }}
                >
                  {t("migrate.pick")}
                </Button>
              )}
            </span>
          )}
        </Field>
      )}
      {picker.failed && <p className="migr__muted migr__meta">{t("migrate.folder_typed")}</p>}
      <Row label={t(k("zip"))}>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t("migrate.zip_pick")}
          onPress={() => file.current?.click()}
        >
          {t("migrate.pick")}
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
      </Row>
      {i18n.exists(k("skipped")) && <p className="migr__muted migr__meta">{t(k("skipped"))}</p>}
      {local && (
        <div className="migr__foot">
          <Button type="submit" size="sm">
            {t("migrate.folder_next")}
          </Button>
        </div>
      )}
    </form>
  );
}

/** A path keeps its last folder when it does not fit: its beginning is cut, so the cut stands in the middle. */
function PathText({ text }: { text: string }) {
  const last = text.length - 2;
  const at = Math.max(text.lastIndexOf("/", last), text.lastIndexOf("\\", last)) + 1;
  return (
    <span className="migr__path" data-tip="">
      <span data-part>{text.slice(0, at)}</span>
      <span data-part>{text.slice(at)}</span>
    </span>
  );
}

function SourceLine({ picked, onChange }: { picked: Picked; onChange: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="migr__source">
      <Icon name={picked.zip ? "zip" : "folder"} />
      <PathText text={picked.label} />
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

type Skip = { path: string; code: "cloud" | "cloud_detached" | "away"; crystal?: string };
type TFn = (key: string, options?: Record<string, unknown>) => string;

/** Why a note was skipped, in the reader's language (the service sends a code). */
const skipText = (t: TFn, x: Skip) =>
  x.code === "away" ? t("migrate.skip_away", { crystal: x.crystal ?? "" }) : t(`migrate.skip_${x.code}`);

type Report = Migration["report"];
/** The notes the run did not bring in: refused by the check, lying in another crystal, edited in amemo. */
const leftOut = (r: Report) => (r?.rejected.length ?? 0) + (r?.skipped?.length ?? 0) + (r?.kept?.length ?? 0);

/** Notes of cloud crystals: connected ones are changed there, disconnected ones after connecting them again. */
function CloudNotes({ items }: { items: Skip[] }) {
  const { t } = useTranslation();
  const detached = items.filter((x) => x.code === "cloud_detached");
  const connected = items.filter((x) => x.code !== "cloud_detached");
  return (
    <>
      {connected.length > 0 && (
        <Warning
          text={t("migrate.into_cloud", { count: connected.length })}
          example={connected[0]?.path}
          all={connected.map((x) => x.path)}
        />
      )}
      {detached.length > 0 && (
        <Warning
          text={t("migrate.into_cloud_detached", { count: detached.length })}
          example={detached[0]?.path}
          all={detached.map((x) => x.path)}
        />
      )}
    </>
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
        {example && <p className="migr__muted migr__meta">{example}</p>}
        <Unfold open={open}>
          <ul className="migr__all">
            {all.slice(1).map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Unfold>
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
  taken,
  local,
  onChange,
  onFiles,
  onStart,
}: {
  picked: Picked;
  preview: MigrationPreview;
  /** The name the service refused: it stands in the field with the reason under it. */
  taken?: string;
  local: boolean;
  onChange: () => void;
  onFiles: (files: File[]) => void;
  onStart: (
    target: { name: string } | { crystal: string; overwrite?: boolean; replace_other?: boolean },
  ) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { crystals } = useCrystal();
  // a migration again into an existing crystal pulls changes: its preview says what is new, changed and gone.
  // Cloud crystals and Catalyst's memory are not targets.
  const own = sortCrystals(
    crystals.filter((x) => !x.remote && x.purpose !== "catalyst"),
    lang,
  );
  // only a crystal that already holds notes of this source is chosen for the person; otherwise they choose
  const holder = (preview.holders ?? []).find((h) => own.some((x) => x.id === h.id))?.id ?? "";
  /** null — a new crystal; "" — an existing one, not chosen yet. */
  const [into, setInto] = useState<string | null>(null);
  // kept while the person looks at an existing crystal
  const [name, setName] = useState(taken ?? preview.name);
  const file = useRef<HTMLInputElement>(null);
  const kind = kindOf(picked);
  const c = preview.counts;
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
  const where = (
    <Radios
      label={t("migrate.target")}
      value={into === null ? "new" : "into"}
      onChange={(v) => setInto(v === "into" ? holder : null)}
      options={[
        { value: "new", label: t("migrate.target_new") },
        { value: "into", label: t("migrate.target_into"), disabled: !own.length },
      ]}
    />
  );
  return (
    <div className="migr__body">
      <SourceLine picked={picked} onChange={onChange} />
      {into === null ? (
        <NewStep
          app={APP[kind]}
          preview={preview}
          crystals={crystals}
          name={name}
          onName={setName}
          taken={taken === name}
          where={where}
          onStart={(name) => onStart({ name })}
        />
      ) : (
        <IntoStep
          picked={picked}
          preview={preview}
          crystal={into}
          crystals={own}
          where={where}
          onCrystal={setInto}
          onStart={(crystal, overwrite, replaceOther) =>
            onStart({ crystal, overwrite, replace_other: replaceOther })
          }
        />
      )}
    </div>
  );
}

/** Numbers with their nouns in one line; what is not there is not named. */
const sum = (parts: (string | false)[]) => {
  const line = parts.filter(Boolean).join(", ");
  return line.charAt(0).toLocaleUpperCase() + line.slice(1);
};

/** What the source holds and what of it cannot be carried: under «Подробно» of both targets. */
function SourceFacts({ preview }: { preview: MigrationPreview }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const c = preview.counts;
  const n = (x: number | undefined) => (x ?? 0).toLocaleString(lang);
  const unsupported = preview.unsupported.filter((u) => u.count > 0);
  const dangling = preview.dangling.map((d) => t("migrate.dangling_example", { text: d.text, path: d.path }));
  const filesHint = [
    c.files_size ? formatSize(c.files_size, lang) : "",
    c.in_place ? t("migrate.in_place", { count: c.in_place }) : "",
    c.unused ? t("migrate.unused", { count: c.unused }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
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
      {(c.dangling ?? 0) > 0 && (
        <Warning
          text={t("migrate.dangling_warn", { count: c.dangling })}
          example={dangling[0]}
          all={dangling}
        />
      )}
      {preview.warnings.map((w) => (
        <Warning key={w} text={serviceText(t, w)} all={[]} />
      ))}
    </>
  );
}

/** Into a new crystal: its name, and the button with the number of the notes it gets. */
function NewStep({
  app,
  preview,
  crystals,
  name,
  onName,
  taken,
  where,
  onStart,
}: {
  app: string;
  preview: MigrationPreview;
  crystals: Crystal[];
  name: string;
  onName: (name: string) => void;
  /** The service has just refused this name. */
  taken: boolean;
  where: ReactNode;
  onStart: (name: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [wrong, setWrong] = useState<Wrong | null>(taken ? { text: t("migrate.name_taken") } : null);
  const c = preview.counts;
  const n = (x: number | undefined) => (x ?? 0).toLocaleString(i18n.language);
  const atoms = c.atoms ?? 0;
  /** Notes with amemo_id that change records of other crystals (counted by the crystal of the record). */
  const elsewhere = c.elsewhere ?? 0;
  /** Notes whose records were made or edited in amemo: they stay as they are. */
  const stays = preview.edited_list ?? [];
  const rejected = preview.rejected.map((r) => `${r.path} — ${serviceText(t, r.reason)}`);
  const start = () => {
    const trimmed = name.trim();
    const same = trimmed.toLocaleLowerCase();
    if (!trimmed) setWrong({ text: t("migrate.name_none") });
    else if (crystals.some((x) => x.name.toLocaleLowerCase() === same))
      setWrong({ text: t("migrate.name_taken") });
    else onStart(trimmed);
  };
  return (
    <>
      <p>
        {sum([
          t("migrate.notes_n", { count: atoms }),
          !!c.folders && t("migrate.folders_n", { count: c.folders }),
          !!c.files && t("migrate.files_n", { count: c.files }),
        ])}
      </p>
      {elsewhere > 0 && (
        <>
          <Line name={t("migrate.into_elsewhere")} value={n(elsewhere)} />
          <Warning
            text={t("migrate.into_elsewhere_list")}
            example={preview.elsewhere_list?.[0]}
            all={preview.elsewhere_list ?? []}
          />
        </>
      )}
      <Fold summary={t("migrate.details")}>
        <SourceFacts preview={preview} />
        {(c.rejected ?? 0) > 0 && (
          <Warning
            text={t("migrate.rejected_warn", { count: c.rejected, app })}
            example={rejected[0]}
            all={rejected}
          />
        )}
        {stays.length > 0 && (
          <>
            <Line name={t("migrate.edited_stay")} value={n(stays.length)} />
            <Warning text={t("migrate.edited_stay_list")} example={stays[0]} all={stays} />
          </>
        )}
        {(c.same_elsewhere ?? 0) > 0 && (
          <Line name={t("migrate.same_elsewhere")} value={n(c.same_elsewhere)} quiet />
        )}
        <CloudNotes items={(preview.cloud_list ?? []) as Skip[]} />
      </Fold>
      <form
        className="migr__foot"
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        {where}
        <Field label={t("migrate.name")} wrong={wrong}>
          {(input) => (
            <input
              {...input}
              className="fld"
              value={name}
              maxLength={80}
              onChange={(e) => {
                setWrong(null);
                onName(e.target.value);
              }}
            />
          )}
        </Field>
        <Button type="submit" size="sm" isDisabled={!atoms && !elsewhere}>
          {atoms
            ? t("migrate.start", { count: atoms })
            : elsewhere
              ? t("migrate.into_start", { count: elsewhere })
              : t("migrate.into_nothing")}
        </Button>
      </form>
    </>
  );
}

/** Again into an existing crystal (amemo migrate --into): the service compares the source with what the crystal
 * holds from it, by the rules of the run. Notes edited in amemo since the import, and notes moved before the source
 * was recorded, stay as they are unless the person chooses the text of the source. Nothing is chosen for the person
 * unless the crystal already holds notes of this source. */
function IntoStep({
  picked,
  preview,
  crystal,
  crystals,
  where,
  onCrystal,
  onStart,
}: {
  picked: Picked;
  preview: MigrationPreview;
  crystal: string;
  crystals: Crystal[];
  where: ReactNode;
  onCrystal: (id: string) => void;
  onStart: (crystal: string, overwrite: boolean, replaceOther: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number | undefined) => (x ?? 0).toLocaleString(i18n.language);
  const mine = useId();
  const app = APP[kindOf(picked)];
  const [overwrite, setOverwrite] = useState(false);
  const [replaceOther, setReplaceOther] = useState(false);
  const against = useQuery({
    queryKey: ["migration-into", kindOf(picked), picked.source, crystal],
    queryFn: () => migrationApi.inspect(kindOf(picked), picked.source, crystal),
    enabled: !!crystal,
    retry: false,
    // the comparison changes with every run and every edit in the vault: never shown from a cache
    staleTime: 0,
    gcTime: 0,
  });
  const into = crystal ? against.data?.into : undefined;
  // notes of another vault are written either way: apart (new records) or in place of those
  const apart = replaceOther ? 0 : (into?.other ?? 0);
  // changed counts the notes moved in the source too
  const work =
    (into?.new ?? 0) +
    (into?.changed ?? 0) +
    (into?.elsewhere ?? 0) +
    (into?.other ?? 0) +
    (overwrite ? (into?.edited ?? 0) : 0);
  // the crystal does not hold this source yet: the run moves the notes (also those written apart)
  // a first move only when everything to do is a new note (also those written apart)
  const first = !!into && !into.known && !!work && work === into.new + apart;
  // when their text is replaced, edited records of other crystals change there too
  const changesElsewhere = [
    ...(into?.elsewhere_list ?? []),
    ...(overwrite ? (into?.edited_elsewhere_list ?? []) : []),
  ];
  // cloud notes are skipped before the check: listed once, under their own line
  const cloudPaths = new Set((into?.cloud_list ?? []).map((x) => x.path));
  const refused = crystal ? (against.data?.rejected ?? []).filter((r) => !cloudPaths.has(r.path)) : [];
  const label = !into
    ? t("migrate.into_choose")
    : first
      ? t("migrate.start", { count: work })
      : work
        ? t("migrate.into_start", { count: work })
        : into.links
          ? t("migrate.into_links", { count: into.links })
          : t("migrate.into_nothing");
  const totals = into
    ? sum([
        into.new + apart > 0 && t("migrate.new_n", { n: n(into.new + apart) }),
        into.changed > 0 && t("migrate.changed_n", { n: n(into.changed) }),
      ])
    : "";
  return (
    <>
      {!crystal ? null : against.isPending ? (
        <RegionState state="loading" />
      ) : against.isError ? (
        <RegionState
          state="error"
          message={errorText(against.error, t("region.offline"))}
          retry={() => against.refetch()}
        />
      ) : (
        into && (
          <section className="migr__changes" aria-label={t("migrate.into_title")}>
            {totals && <p>{totals}</p>}
            {changesElsewhere.length > 0 && (
              <>
                <Line name={t("migrate.into_elsewhere")} value={n(changesElsewhere.length)} />
                <Warning
                  text={t("migrate.into_elsewhere_list")}
                  example={changesElsewhere[0]}
                  all={changesElsewhere}
                />
              </>
            )}
            {into.edited > 0 && (
              <>
                <h4 id={mine} className="migr__sub">
                  {t("migrate.mine", { n: n(into.edited) })}
                </h4>
                <Radios
                  labelledBy={mine}
                  value={overwrite ? "replace" : "keep"}
                  onChange={(v) => setOverwrite(v === "replace")}
                  options={[
                    { value: "keep", label: t("migrate.mine_keep") },
                    { value: "replace", label: t("migrate.mine_replace", { app }) },
                  ]}
                />
              </>
            )}
            {into.other > 0 && !replaceOther && (
              <Warning
                text={t("migrate.into_other", { count: into.other })}
                example={into.other_list[0]}
                all={into.other_list}
              />
            )}
            {into.other > 0 && (
              <Check className="migr__overwrite" checked={replaceOther} onChange={setReplaceOther}>
                {t("migrate.into_replace_other")}
              </Check>
            )}
            <Fold summary={t("migrate.details")}>
              {first && <p className="migr__muted migr__meta">{t("migrate.into_first_hint")}</p>}
              {into.foreign && !replaceOther && <Warning text={t("migrate.into_foreign")} all={[]} />}
              <Line name={t("migrate.into_new")} value={n(into.new + apart)} quiet={!(into.new + apart)} />
              <Line
                name={t("migrate.into_changed")}
                hint={into.changed ? t("migrate.into_changed_hint") : undefined}
                value={n(into.changed)}
                quiet={!into.changed}
              />
              {into.changed > 0 && (
                <Warning
                  text={t("migrate.into_changed_list")}
                  example={into.changed_list[0]}
                  all={into.changed_list}
                />
              )}
              <Line name={t("migrate.into_same")} value={n(into.same)} quiet />
              {into.same_elsewhere > 0 && (
                <Line name={t("migrate.same_elsewhere")} value={n(into.same_elsewhere)} quiet />
              )}
              {into.links > 0 && <Line name={t("migrate.links_short")} value={n(into.links)} />}
              {into.edited > 0 && (
                <Warning
                  text={t("migrate.edited_stay_list")}
                  example={into.edited_list[0]}
                  all={into.edited_list}
                />
              )}
              <CloudNotes items={into.cloud_list} />
              {into.away > 0 && (
                <Warning
                  text={t("migrate.into_away", { count: into.away })}
                  example={into.away_list[0] && `${into.away_list[0].path} — ${into.away_list[0].crystal}`}
                  all={into.away_list.map((x) => `${x.path} — ${x.crystal}`)}
                />
              )}
              {refused.length > 0 && (
                <Warning
                  text={t("migrate.rejected_warn", { count: refused.length, app })}
                  example={`${refused[0]?.path} — ${serviceText(t, refused[0]?.reason ?? "")}`}
                  all={refused.map((r) => `${r.path} — ${serviceText(t, r.reason)}`)}
                />
              )}
              {into.retired > 0 && <Line name={t("migrate.into_retired")} value={n(into.retired)} quiet />}
              <Line name={t("migrate.into_missing")} value={n(into.missing)} quiet={!into.missing} />
              {into.missing > 0 && (
                <Warning
                  text={t("migrate.into_missing_warn", { count: into.missing })}
                  example={into.missing_list[0]?.path}
                  all={into.missing_list.map((m) => m.path)}
                />
              )}
              <h4 className="migr__sub">{t("migrate.in_source")}</h4>
              <Line name={t("migrate.notes")} value={n(preview.counts.notes)} />
              <Line name={t("migrate.folders")} value={n(preview.counts.folders)} />
              <SourceFacts preview={preview} />
            </Fold>
          </section>
        )
      )}
      <div className="migr__foot">
        {where}
        <div className="uifield">
          <span aria-hidden="true">{t("migrate.into_crystal")}</span>
          <Select
            label={t("migrate.into_crystal")}
            value={crystal}
            onChange={(v) => {
              setOverwrite(false);
              setReplaceOther(false);
              onCrystal(v);
            }}
          >
            {!crystal && <option value="">{t("migrate.into_choose")}</option>}
            {crystals.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <Button
          size="sm"
          isDisabled={!into || against.isFetching || (!work && !into.links)}
          onPress={() => onStart(crystal, overwrite, replaceOther)}
        >
          {label}
        </Button>
      </div>
    </>
  );
}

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
  /** Continue: the service carries over the choice of that run (a new crystal or not, the box). */
  onAgain: (crystal: string, run: string) => void;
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
          <Button size="sm" onPress={() => onAgain(m.crystal.id, m.id)}>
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
  const refused = report?.rejected ?? [];
  const passed = [
    ...(report?.skipped ?? []).map((x) => ({ path: x.path, why: skipText(t, x) })),
    ...(report?.kept ?? []).map((path) => ({ path, why: t("migrate.skip_kept") })),
  ];
  const left = leftOut(report);
  if (rejected && left) {
    const list = [
      ...refused.map((r) => `${r.path} — ${r.reason}`),
      ...passed.map((x) => `${x.path} — ${x.why}`),
    ].join("\n");
    return (
      <div className="migr__body">
        {refused.length > 0 && (
          <p className="migr__muted">
            {t("migrate.rejected_intro", { app: APP[app], count: refused.length })}
          </p>
        )}
        <ul className="migr__rejected">
          {[...refused.map((r) => ({ path: r.path, why: serviceText(t, r.reason) })), ...passed].map((x) => (
            <li key={x.path}>
              <span>{x.path}</span>
              <span className="migr__muted migr__meta">{x.why}</span>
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
  const brought = (c.atoms ?? 0) + (c.revised ?? 0) + (c.same ?? 0);
  const links = !!c.links && t("migrate.links_n", { count: c.links });
  // the title follows the choice the run was started with, not a guess from the numbers
  const totals = m.existing
    ? sum([
        !!c.atoms && t("migrate.new_n", { n: n(c.atoms) }),
        !!c.revised && t("migrate.changed_n", { n: n(c.revised) }),
        links,
      ])
    : [crystal, sum([!!c.files && t("migrate.files_n", { count: c.files }), links])]
        .filter(Boolean)
        .join(" · ");
  return (
    <div className="migr__body">
      <div className="migr__done">
        <Icon name="check" />
        <strong>
          {m.existing ? t("migrate.updated", { crystal }) : t("migrate.brought", { count: brought })}
        </strong>
      </div>
      {totals && <p>{totals}</p>}
      {left > 0 && <PageRow label={t("migrate.not_in", { count: left })} onOpen={() => onRejected(true)} />}
      <Fold summary={t("migrate.details")}>
        {m.existing && <Line name={t("migrate.into_same")} value={n(c.same)} quiet />}
        {(c.same_elsewhere ?? 0) > 0 && (
          <Line name={t("migrate.same_elsewhere")} value={n(c.same_elsewhere)} quiet />
        )}
        {(c.retired ?? 0) > 0 && <Line name={t("migrate.into_retired")} value={n(c.retired)} quiet />}
        <Line
          name={t("migrate.links_short")}
          hint={c.dangling ? t("migrate.as_text", { count: c.dangling }) : undefined}
          value={n(c.links)}
        />
        <Line
          name={t("migrate.files")}
          hint={c.in_place ? t("migrate.in_place", { count: c.in_place }) : undefined}
          value={n(c.files)}
        />
        <Line name={t("migrate.tags")} value={n(c.tags)} />
        {(c.elsewhere ?? 0) > 0 && (
          <>
            <Line name={t("migrate.changed_elsewhere")} value={n(c.elsewhere)} />
            <Warning
              text={t("migrate.into_elsewhere_list")}
              example={report?.elsewhere?.[0]}
              all={report?.elsewhere ?? []}
            />
          </>
        )}
        {(report?.missing.length ?? 0) > 0 && (
          <Warning
            text={t("migrate.into_missing_warn", { count: report?.missing.length ?? 0 })}
            example={report?.missing[0]?.path}
            all={(report?.missing ?? []).map((x) => x.path)}
          />
        )}
        {(report?.warnings ?? []).map((w) => (
          <Warning key={w} text={serviceText(t, w)} all={[]} />
        ))}
      </Fold>
      <div className="migr__foot">
        <Button
          size="sm"
          onPress={() => {
            rememberCrystal(m.crystal.id);
            onLeave();
            settingsWindow.close();
            void navigate({ to: "/records", search: { crystal: m.crystal.id } as never });
          }}
        >
          {t("migrate.open")}
        </Button>
      </div>
    </div>
  );
}
