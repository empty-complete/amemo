import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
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
import { Sign } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { useFolderPicker } from "../../ui/pickFolder";
import { Radios } from "../../ui/Radios";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { useCopy } from "../../ui/useCopy";
import { Window, WindowFoot } from "../../ui/Window";
import { Guard, useLoss } from "../connections/Guard";
import { PageRow, Row } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { type Crystal, rememberCrystal, sortCrystals, useCrystal } from "./choice";
import "./migration.css";
import "../settings/i18n/load";
import "./i18n/load";
import { readRun, type SavedRun, writeRun } from "./savedRun";
import { serviceText } from "./serviceText";

/** What was chosen: the app, the source as the service takes it and how to show it (kind is absent in a run saved
 * before Notion and Evernote — it was Obsidian). */
type Picked = { kind?: MigrationKind; source: MigrationSource; label: string; zip: boolean };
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
const nameKey = (name: string) => name.normalize("NFC").trim().toLowerCase();

type Target =
  | { name: string }
  | { crystal: string; overwrite?: boolean; replace_other?: boolean; again_of?: string };

export function MigrationFlow({
  onExit,
  initial,
}: {
  onExit: () => void;
  initial?: { picked: Picked; preview: MigrationPreview };
}) {
  const { t, i18n } = useTranslation();
  const query = useQueryClient();
  const session = useQuery(q.session());
  const picker = useFolderPicker();
  const file = useRef<HTMLInputElement>(null);
  const [app, setApp] = useState(kindOf(initial?.picked));
  const [picked, setPicked] = useState(initial?.picked);
  const [preview, setPreview] = useState(initial?.preview);
  const [name, setName] = useState<string>();
  const [into, setInto] = useState<string | null>(null);
  const [taken, setTaken] = useState<string[]>([]);
  const [run, setRun] = useState(() => (initial ? null : savedRun()));
  const [rejected, setRejected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState<{ text: string; retry?: () => void }>();
  const loss = useLoss(!!picked || !!failure?.retry || name !== undefined || into !== null, onExit);
  const [empty, setEmpty] = useState(!!initial && !initial.preview.counts.notes);
  const zip = app === "obsidian" ? "migrate.zip" : `migrate.zip_${app}`;
  // Only a list requested after the refusal can release a name. Edits to the cache are not a fresh list.
  useEffect(() => {
    if (!taken.length) return;
    let reading = false;
    return query.getQueryCache().subscribe((event) => {
      if (event.type !== "updated") return;
      const { action, query: list } = event;
      if (list.queryKey.length !== 1 || list.queryKey[0] !== "crystals") return;
      if (action.type === "fetch") reading = true;
      if (!reading || action.type !== "success" || action.manual) return;
      reading = false;
      const current = query.getQueryData(q.crystals().queryKey);
      if (!current) return;
      const names = new Set(current.crystals.map((c) => nameKey(c.name)));
      const remaining = taken.filter((key) => names.has(key));
      if (remaining.length !== taken.length) setTaken((old) => (old === taken ? remaining : old));
    });
  }, [query, taken]);
  const start = async (source: Picked, target: Target) => {
    setBusy(true);
    fail(undefined);
    try {
      const { id } = await migrationApi.start(kindOf(source), source.source, target);
      saveRun({ id, picked: source });
      setRun({ id, picked: source });
    } catch (e) {
      if ("name" in target && e instanceof ApiError && e.code === "crystal_exists") {
        setTaken((names) => [...names, nameKey(target.name)]);
      } else fail({ text: errorText(e, t("region.offline")) });
    } finally {
      setBusy(false);
    }
  };
  const change = (source?: Picked) => {
    setPicked(source);
    setPreview(undefined);
    setEmpty(false);
    fail(undefined);
  };
  const inspect = async (source: Picked) => {
    change(source);
    setBusy(true);
    try {
      const result = await migrationApi.inspect(kindOf(source), source.source);
      if (result.counts.notes) setPreview(result);
      else setEmpty(true);
    } catch (e) {
      if (e instanceof ApiError && e.code === "migration_empty") setEmpty(true);
      else fail({ text: errorText(e, t("region.offline")), retry: () => void inspect(source) });
    } finally {
      setBusy(false);
    }
  };
  // Each .enex is uploaded once. Their ids together are one Evernote source.
  const upload = async (files: File[]) => {
    change();
    setBusy(true);
    try {
      const ids: string[] = [];
      for (const f of files) ids.push(await migrationApi.upload(f));
      const source = { upload_id: ids.length === 1 ? (ids[0] as string) : ids };
      await inspect({ kind: app, source, label: files.map((f) => f.name).join(", "), zip: true });
    } catch (e) {
      fail({ text: errorText(e, t("region.offline")), retry: () => void upload(files) });
      setBusy(false);
    }
  };
  const leave = () => {
    if (run) saveRun(null);
    onExit();
  };
  const close = () => {
    if (rejected) setRejected(false);
    else if (run) {
      const state = query.getQueryData(migrationQuery(run.id).queryKey)?.state;
      if (state === "done") leave();
      else onExit(); // closing a running or interrupted move keeps it available
    } else loss.close();
  };
  const other = !!picked && !picked.zip;
  const emptyMessage = empty && (
    <div className="migr__warn" role="alert">
      <Sign tone="warning" />
      {t(picked?.zip ? "migrate.empty_zip" : "migrate.empty")}
    </div>
  );
  return (
    <Window title={t("migrate.entry")} busy={busy || picker.open} onOpenChange={close}>
      <div hidden={loss.asking}>
        <fieldset className="migr" disabled={busy || picker.open}>
          {failure && (
            <div className="migr__empty" role="alert">
              <strong>{t("migrate.failed")}</strong>
              <p>{failure.text}</p>
              {failure.retry && <Cure text={failure.text} retry={failure.retry} variant="secondary" />}
            </div>
          )}
          {run ? (
            <RunStep
              id={run.id}
              app={kindOf(run.picked)}
              rejected={rejected}
              onRejected={setRejected}
              onAgain={(crystal, again) => void start(run.picked, { crystal, again_of: again })}
              onLeave={leave}
            />
          ) : (
            <>
              <Row
                label={t("migrate.app_label")}
                info={i18n.exists(`migrate.skipped_${app}`) && t(`migrate.skipped_${app}`)}
              >
                <Select
                  label={t("migrate.app_label")}
                  value={app}
                  onChange={(v) => {
                    if (v === app) return;
                    change();
                    setApp(v as MigrationKind);
                  }}
                >
                  {MIGRATION_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {APP[kind]}
                    </option>
                  ))}
                </Select>
              </Row>
              {session.data?.local && picker.available && (
                <Row label={t("migrate.folder")} hint={other && <PathText text={picked.label} />}>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={t(other ? "migrate.other_folder" : "migrate.folder_pick")}
                    onPress={async () => {
                      const path = await picker.pick(other ? picked.label : null);
                      if (path) void inspect({ kind: app, source: { path }, label: path, zip: false });
                    }}
                  >
                    {t(other ? "migrate.other_folder" : "migrate.pick")}
                  </Button>
                </Row>
              )}
              {other && emptyMessage}
              {picker.failed && <p className="migr__error">{t("migrate.folder_failed")}</p>}
              <Row label={t(zip)} hint={picked?.zip && <PathText text={picked.label} />}>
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
                  aria-label={t(zip)}
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    if (files.length) void upload(files);
                  }}
                />
              </Row>
              {picked?.zip && emptyMessage}
              {picked && preview?.counts.notes ? (
                <Preview
                  picked={picked}
                  preview={preview}
                  name={name ?? preview.name}
                  onName={setName}
                  taken={taken}
                  into={into}
                  setInto={setInto}
                  onStart={(target) => void start(picked, target)}
                />
              ) : (
                <WindowFoot>
                  <Button size="sm" isDisabled isPending={busy}>
                    {t("migrate.start")}
                  </Button>
                </WindowFoot>
              )}
            </>
          )}
        </fieldset>
      </div>
      {loss.asking && (
        <WindowFoot>
          <Guard
            text={t(name !== undefined ? "apps.own.lose" : "apps.own.lose_choice")}
            back={loss.back}
            onClose={onExit}
          />
        </WindowFoot>
      )}
    </Window>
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
      <Sign tone="warning" />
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

function Preview({
  picked,
  preview,
  name,
  onName,
  taken,
  into,
  setInto,
  onStart,
}: {
  picked: Picked;
  preview: MigrationPreview;
  name: string;
  onName: (name: string) => void;
  taken: string[];
  into: string | null;
  setInto: (id: string | null) => void;
  onStart: (target: Target) => void;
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
  const [last, remember] = useState(into);
  const target = own.find((x) => x.id === last)?.id ?? holder;
  const where = (
    <>
      <span>{t("migrate.target")}</span>
      <Radios
        row
        label={t("migrate.target")}
        value={into === null ? "new" : "into"}
        onChange={(v) => setInto(v === "into" ? target : null)}
        options={[
          { value: "new", label: t("migrate.target_new") },
          { value: "into", label: t("migrate.target_into"), disabled: !own.length },
        ]}
      />
    </>
  );
  return (
    <div className="migr__body">
      {into === null ? (
        <NewStep
          app={APP[kindOf(picked)]}
          preview={preview}
          crystals={crystals}
          name={name}
          onName={onName}
          taken={taken}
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
          onCrystal={(id) => {
            remember(id);
            setInto(id);
          }}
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

function Summary({ totals, left }: { totals: string; left: number }) {
  const { t } = useTranslation();
  return (
    <>
      {totals && <p>{totals}</p>}
      {left > 0 && <p>{t("migrate.left", { count: left })}</p>}
    </>
  );
}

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
  /** Names refused by the service since the last list that showed them free. */
  taken: string[];
  where: ReactNode;
  onStart: (name: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [missing, setMissing] = useState<Wrong | null>(null);
  const trimmed = name.trim();
  const same = nameKey(name);
  const refused = taken.includes(same);
  const occupied = refused || crystals.some((x) => nameKey(x.name) === same);
  // Only a refusal after submitting should move focus back to the field.
  const conflict = useMemo(
    () => (occupied ? { text: t("storage.taken"), quiet: !refused } : null),
    [occupied, refused, t],
  );
  const c = preview.counts;
  const n = (x: number | undefined) => (x ?? 0).toLocaleString(i18n.language);
  const atoms = c.atoms ?? 0;
  const totals = c.links
    ? t("migrate.summary", { notes: n(atoms), links: n(c.links) })
    : t("migrate.notes_n", { count: atoms });
  /** Notes with amemo_id that change records of other crystals (counted by the crystal of the record). */
  const elsewhere = c.elsewhere ?? 0;
  /** Notes whose records were made or edited in amemo: they stay as they are. */
  const stays = preview.edited_list ?? [];
  const rejected = preview.rejected.map((r) => `${r.path} — ${serviceText(t, r.reason)}`);
  const disabled = !!conflict || (!atoms && !elsewhere);
  const start = () => {
    if (disabled) return;
    if (!trimmed) setMissing({ text: t("migrate.name_none") });
    else onStart(trimmed);
  };
  return (
    <>
      <Summary
        totals={totals}
        left={
          (c.rejected ?? 0) +
          (c.same_elsewhere ?? 0) +
          stays.length +
          (preview.cloud_list?.length ?? 0) +
          (preview.away_list?.length ?? 0)
        }
      />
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
        <Line name={t("migrate.notes")} value={n(c.notes)} />
        <Line name={t("migrate.folders")} value={n(c.folders)} />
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
        className="migr__form"
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <div className="migr__target">{where}</div>
        <Field label={t("migrate.name")} wrong={conflict ?? missing}>
          {(input) => (
            <input
              {...input}
              className="fld"
              value={name}
              maxLength={80}
              onChange={(e) => {
                setMissing(null);
                onName(e.target.value);
              }}
            />
          )}
        </Field>
        <WindowFoot>
          <Button type="submit" size="sm" isDisabled={disabled}>
            {atoms || elsewhere ? t("migrate.start") : t("migrate.into_nothing")}
          </Button>
        </WindowFoot>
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
  const added = (into?.new ?? 0) + apart;
  // Only edits in this crystal count here. Changes to other crystals have their own line.
  const edits = overwrite && into ? into.edited - into.edited_elsewhere_list.length : 0;
  const revised = (into?.changed ?? 0) + (replaceOther ? (into?.other ?? 0) : 0) + edits;
  const changesElsewhere = [
    ...(into?.elsewhere_list ?? []),
    ...(overwrite ? (into?.edited_elsewhere_list ?? []) : []),
  ];
  const work = added + revised + changesElsewhere.length;
  const first = !!into && !into.known && !!work && work === added;
  // cloud notes are skipped before the check: listed once, under their own line
  const cloudPaths = new Set((into?.cloud_list ?? []).map((x) => x.path));
  const refused = crystal ? (against.data?.rejected ?? []).filter((r) => !cloudPaths.has(r.path)) : [];
  const label = into && !work && !into.links ? t("migrate.into_nothing") : t("migrate.start");
  const totals = sum([
    added > 0 && t("migrate.new_n", { n: n(added) }),
    revised > 0 && t("migrate.changed_n", { n: n(revised) }),
    !!into?.links && t("migrate.links_n", { count: into.links }),
  ]);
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
            <Summary
              totals={totals}
              left={
                refused.length + into.cloud + into.away + into.same_elsewhere + (overwrite ? 0 : into.edited)
              }
            />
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
              <Line name={t("migrate.into_new")} value={n(added)} quiet={!added} />
              <Line
                name={t("migrate.into_changed")}
                hint={revised ? t("migrate.into_changed_hint") : undefined}
                value={n(revised)}
                quiet={!revised}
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
      <div className="migr__target">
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
      </div>
      <WindowFoot>
        <Button
          size="sm"
          isDisabled={!into || against.isFetching || (!work && !into.links)}
          onPress={() => onStart(crystal, overwrite, replaceOther)}
        >
          {label}
        </Button>
      </WindowFoot>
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
  const [stopError, setStopError] = useState("");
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
    const { done, total } = m.progress;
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
        {stopError && <p role="alert">{stopError}</p>}
        <WindowFoot>
          <Button
            size="sm"
            variant="ghost"
            isPending={stopping}
            onPress={async () => {
              setStopping(true);
              setStopError("");
              try {
                await migrationApi.stop(id);
                await run.refetch();
              } catch (e) {
                setStopError(errorText(e, t("region.offline")));
              } finally {
                setStopping(false);
              }
            }}
          >
            {t("migrate.stop")}
          </Button>
        </WindowFoot>
      </div>
    );
  }
  if (m.state === "interrupted" || m.state === "failed") {
    const failed = m.state === "failed";
    return (
      <div className="migr__body" role={failed ? "alert" : undefined}>
        <div className="migr__done">
          <Sign tone="warning" />
          <strong>{t(failed ? "migrate.failed_in" : "migrate.stopped", { crystal })}</strong>
        </div>
        {m.progress.brought != null && <p>{t("migrate.brought", { count: m.progress.brought })}</p>}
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
  const sameElsewhere = c.same_elsewhere ?? 0;
  const left = refused.length + passed.length + sameElsewhere;
  if (rejected && left) {
    // The report gives a count for unchanged notes in other crystals, without paths.
    const unchanged = sameElsewhere ? `${t("migrate.same_elsewhere")} — ${n(sameElsewhere)}` : "";
    const list = [
      ...refused.map((r) => `${r.path} — ${r.reason}`),
      ...passed.map((x) => `${x.path} — ${x.why}`),
      unchanged,
    ]
      .filter(Boolean)
      .join("\n");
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
          {unchanged && (
            <li>
              <span>{unchanged}</span>
            </li>
          )}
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
  const written = (c.atoms ?? 0) + (c.revised ?? 0);
  const brought = m.progress.brought ?? written + (m.existing ? 0 : (c.same ?? 0));
  const links = !!c.links && t("migrate.links_n", { count: c.links });
  // the title follows the choice the run was started with, not a guess from the numbers
  const totals = m.existing
    ? brought > written
      ? sum([t("migrate.notes_n", { count: brought }), links])
      : sum([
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
        {sameElsewhere > 0 && <Line name={t("migrate.same_elsewhere")} value={n(sameElsewhere)} quiet />}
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
      <WindowFoot>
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
      </WindowFoot>
    </div>
  );
}
