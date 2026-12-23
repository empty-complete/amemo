import { Disclosure } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { contentUrl, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { FileLink } from "../../ui/FileLink";
import { Fold } from "../../ui/Fold";
import { creditName, formatDate, formatTime } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { KindChip } from "../../ui/KindChip";
import { type LangString, pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { eventText } from "../changes/event";
import { LinkEvidence } from "../linkreview/LinkEvidence";
import { WithdrawLink, WithdrawnLinks } from "../linkreview/OwnerActions";
import { recordPath } from "../records/RecordList";
import { DiffFields } from "../review/DiffFields";
import { fieldDiff } from "../review/diff";
import { fileType, placeText, VerdictText } from "../source/SourcePanel";
import { useSubmit } from "../write/useSubmit";
import { type AtomPayload, recordToDocument } from "./doc";

type Source = components["schemas"]["SourceView"];
type Link_ = components["schemas"]["LinkView"];

/** Источники записи карточками; нажатие выбирает источник в панели справа. */
export function SourcesWidget({
  sources,
  active,
  onActive,
}: {
  sources: Source[];
  active: number;
  onActive: (i: number) => void;
}) {
  const { t, i18n } = useTranslation();
  if (!sources.length) return null;
  return (
    <section className="widget" aria-labelledby="w-src">
      <h2 id="w-src">{t("record.sources")}</h2>
      <ul className="srcs">
        {sources.map((s, i) => (
          <li key={`${s.object}-${JSON.stringify(s.selectors)}`}>
            <button type="button" className="src" aria-pressed={i === active} onClick={() => onActive(i)}>
              <span className="ft" aria-hidden="true">
                {fileType(s, i18n.language)}
              </span>
              <span className="src__main">
                <span className="name">{s.object_name ?? s.object}</span>
                <span className="place">
                  {[placeText(s.selectors, t), t("source.version", { n: s.object_version })]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {s.quote && <q>{s.quote}</q>}
              </span>
              <span className="st">
                <VerdictText verdict={s.verdict} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AttachmentsWidget({
  files,
  onAttach,
}: {
  files: NonNullable<View["attachments"]>;
  onAttach?: (file: NonNullable<View["attachments"]>[number]) => void;
}) {
  const { t } = useTranslation();
  if (!files.length) return null;
  return (
    <section className="widget" aria-labelledby="w-attachments">
      <h2 id="w-attachments">{t("record.attachments")}</h2>
      <ul className="srcs">
        {files.map((file, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a revision fixes the order and can contain repeated files.
          <li key={`${file.object}-${file.object_version}-${i}`}>
            <FileLink
              className="src attached-file"
              href={contentUrl(file.object.replace(/^obj:/, ""), file.object_version)}
              target="_blank"
              rel="noreferrer"
            >
              <Icon name="file" />
              <span className="src__main">
                <span className="name">{file.label}</span>{" "}
                <span className="place">{t("source.version", { n: file.object_version })}</span>
              </span>
              <Icon name="external" />
            </FileLink>
            {onAttach && (
              <button type="button" className="chat-textbtn" onClick={() => onAttach(file)}>
                {t("dialogue.ask")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Связи в обе стороны: «см. также → …», «← подтверждает …». */
export function LinksWidget({ recordRef }: { recordRef: string }) {
  const { t } = useTranslation();
  const links = useQuery(q.links(recordRef));
  const groups: [string, Link_[]][] = [
    [t("record.out"), links.data?.filter((l) => l.direction === "out") ?? []],
    [t("record.in"), links.data?.filter((l) => l.direction === "in") ?? []],
  ];
  return (
    <section className="widget" aria-label={t("record.links")}>
      <h2>{t("record.links")}</h2>
      {links.isPending ? (
        <RegionState state="loading" />
      ) : links.isError ? (
        <RegionState
          state="error"
          message={errorText(links.error, t("region.offline"))}
          retry={() => links.refetch()}
        />
      ) : links.data.length === 0 ? (
        <p className="muted">{t("record.no_links")}</p>
      ) : (
        <div className="rels">
          {groups.map(([dir, ls]) =>
            ls.map((l) => (
              <div className="rel" key={l.id}>
                <span className="r">
                  {l.direction === "in" ? "← " : ""}
                  {t(`record.rel.${l.rel}`, { defaultValue: l.rel })}
                  {l.direction === "out" ? " →" : ""}
                </span>
                <Link {...recordPath(l.other.ref)} title={dir}>
                  {l.other.label}
                </Link>
                <LinkEvidence recordRef={recordRef} link={l}>
                  <WithdrawLink recordRef={recordRef} link={l} />
                </LinkEvidence>
              </div>
            )),
          )}
        </div>
      )}
      <WithdrawnLinks recordRef={recordRef} />
    </section>
  );
}

function Lazy({ title, children }: { title: string; children: (open: boolean) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure className="widget fold" isExpanded={open} onExpandedChange={setOpen}>
      <Disclosure.Heading>
        <Disclosure.Trigger className="fold__trigger">
          {title}
          <Disclosure.Indicator />
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Disclosure.Content>
        <Disclosure.Body>{children(open)}</Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  );
}

type View = components["schemas"]["RecordView"];

function RevisionDiff({ view, n, revisions }: { view: View; n: number; revisions: number[] }) {
  const { t, i18n } = useTranslation();
  const [to, setTo] = useState(view.revision);
  const old = useQuery(q.recordAt(view.ref, n));
  const other = useQuery({ ...q.recordAt(view.ref, to), enabled: to !== view.revision });
  const target = to === view.revision ? view : other.data;
  const changes =
    target && old.data
      ? fieldDiff(old.data.payload as Record<string, unknown>, target.payload as Record<string, unknown>)
      : [];
  return (
    <div className="hist__compare">
      {old.data && (
        <Fold level={4} summary={`${t("record.version_number", { n })} · ${creditName(old.data.credit, t)}`}>
          <pre>
            {recordToDocument(
              old.data.payload as AtomPayload,
              old.data.about,
              old.data.sources as never,
              i18n.language,
            )}
          </pre>
        </Fold>
      )}
      <div className="vdiff__pick">
        <span aria-hidden="true">{t("record.version_from", { n })}</span>
        <Select label={t("record.version_from", { n })} value={String(to)} onChange={(v) => setTo(Number(v))}>
          {revisions
            .filter((v) => v !== n)
            .map((v) => (
              <option key={v} value={v}>
                {t("record.version_number", { n: v })}
              </option>
            ))}
        </Select>
      </div>
      {old.isError || (to !== view.revision && other.isError) ? (
        <RegionState state="error" message={t("region.offline")} />
      ) : !old.data || !target ? (
        <RegionState state="loading" />
      ) : changes.length ? (
        <DiffFields changes={changes} />
      ) : (
        <p className="muted">{t("record.same_versions")}</p>
      )}
    </div>
  );
}

/** Ревизии записи; у прежних — «Сравнить с текущей» и, человеку, «Вернуть эту ревизию» (новой ревизией). */
export function HistoryList({ recordRef, view }: { recordRef: string; view?: View }) {
  const { t, i18n } = useTranslation();
  const h = useQuery(q.history(recordRef));
  const session = useQuery(q.session());
  const qc = useQueryClient();
  const submit = useSubmit();
  const [open, setOpen] = useState<number | null>(null);
  const [failure, setFailure] = useState("");
  const [restoring, setRestoring] = useState(false);
  const person = !!session.data?.can_write && session.data.agent.startsWith("person:");
  const restore = async (n: number) => {
    if (!view || restoring) return;
    setFailure("");
    setRestoring(true);
    try {
      const old = await qc.fetchQuery(q.recordAt(view.ref, n));
      const label = pickText((old.payload as { label?: LangString }).label, i18n.language) || view.ref;
      submit(
        {
          proposals: [
            {
              target: view.target,
              payload: old.payload as never,
              record_id: view.ref.replace(/^(atm|ent):/, ""),
              base_revision: view.revision,
              restore_revision: n,
            },
          ],
          reason: t("record.restored", { n }),
        },
        {
          label,
          what: t("record.restored", { n }),
          kind: "revert",
          about: [],
          onIssues: (issues, message) => {
            if (issues.some((issue) => issue.code === "revision_stale")) {
              setFailure(t("record.restore_stale"));
              void qc.invalidateQueries({ queryKey: q.record(view.ref).queryKey });
              void qc.invalidateQueries({ queryKey: q.history(view.ref).queryKey });
            } else setFailure(message);
          },
        },
      );
    } catch (e) {
      setFailure(errorText(e, t("region.offline")));
    } finally {
      setRestoring(false);
    }
  };
  if (h.isPending) return <RegionState state="loading" />;
  if (h.isError) return <RegionState state="error" message={errorText(h.error, t("region.offline"))} />;
  if (!h.data.events.length) return <p className="muted">{t("record.no_history")}</p>;
  const revisions = h.data.events.flatMap((e) =>
    e.type === "revision" && e.revision != null ? [e.revision] : [],
  );
  return (
    <>
      {failure && (
        <p className="fielderr" role="alert">
          {failure}
        </p>
      )}
      <ol className="hist">
        {h.data.events.map((e) => (
          <li key={`${e.type}-${e.id}`}>
            <time dateTime={e.at}>
              {formatDate(e.at, i18n.language)}, {formatTime(e.at, i18n.language)}
            </time>
            <span>{eventText(e, t, i18n.language, session.data?.agent)}</span>
            {view && e.type === "revision" && e.revision != null && e.revision !== view.revision && (
              <span className="hist__acts">
                <button
                  type="button"
                  className="linkbtn"
                  aria-expanded={open === e.revision}
                  onClick={() => setOpen(open === e.revision ? null : (e.revision ?? null))}
                >
                  {t("record.compare_now")}
                </button>
                {person && (
                  <button
                    type="button"
                    className="linkbtn"
                    disabled={restoring}
                    onClick={() => void restore(e.revision as number)}
                  >
                    {t("record.restore")}
                  </button>
                )}
              </span>
            )}
            {view && open === e.revision && e.revision != null && (
              <RevisionDiff view={view} n={e.revision} revisions={revisions} />
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

function SimilarList({ recordRef }: { recordRef: string }) {
  const { t } = useTranslation();
  const s = useQuery(q.similar(recordRef));
  if (s.isPending) return <RegionState state="loading" />;
  if (s.isError) return <RegionState state="error" message={errorText(s.error, t("region.offline"))} />;
  const items = s.data.items.filter((i) => i.ref !== recordRef);
  if (!items.length) return <p className="muted">{t("record.no_similar")}</p>;
  return (
    <ul className="simil">
      {items.map((i) => (
        <li key={i.ref}>
          <Link {...recordPath(i.ref)}>
            {i.kind && <KindChip kind={i.kind} />}
            <span>{i.label ?? i.snippet}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function HistoryWidget({ recordRef, view }: { recordRef: string; view?: View }) {
  const { t } = useTranslation();
  return (
    <Lazy title={t("record.history")}>
      {(open) => open && <HistoryList recordRef={recordRef} view={view} />}
    </Lazy>
  );
}

export function SimilarWidget({ recordRef }: { recordRef: string }) {
  const { t } = useTranslation();
  return <Lazy title={t("record.similar")}>{(open) => open && <SimilarList recordRef={recordRef} />}</Lazy>;
}
