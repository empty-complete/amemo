import { Disclosure } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { attachmentUrl, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { FileLink } from "../../ui/FileLink";
import { Icon } from "../../ui/icons";
import { KindChip } from "../../ui/KindChip";
import { RegionState } from "../../ui/RegionState";
import { useKindVocab } from "../crystals/kindVocab";
import { LinkEvidence } from "../linkreview/LinkEvidence";
import { WithdrawLink, WithdrawnLinks } from "../linkreview/OwnerActions";
import { kindLabel, recordPath } from "../records/RecordList";
import { fileType, placeText, VerdictText } from "../source/SourcePanel";

type Source = components["schemas"]["SourceView"];
type Link_ = components["schemas"]["LinkView"];
type View = components["schemas"]["RecordView"];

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
              href={attachmentUrl(file.object.replace(/^obj:/, ""), file.object_version)}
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

/** Kinds of links that read the same from both sides. */
const SYMMETRIC = new Set(["contradicts", "see_also", "same_as", "related"]);

/** The words of a link. An incoming one reads from this record's side: «заменено на», «ответ»; a kind without such a word
 * keeps its own one with an arrow back, or it would say the opposite. */
function relWords(t: TFunction, rel: string, incoming: boolean) {
  const own = t(`record.rel.${rel}`, { defaultValue: rel });
  if (!incoming) return `${own} →`;
  return t(`record.rel_in.${rel}`, { defaultValue: SYMMETRIC.has(rel) ? own : `← ${own}` });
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
                <span className="r">{relWords(t, l.rel, l.direction === "in")}</span>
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

function SimilarList({ recordRef }: { recordRef: string }) {
  const { t, i18n } = useTranslation();
  const s = useQuery(q.similar(recordRef));
  const kinds = useKindVocab();
  if (s.isPending) return <RegionState state="loading" />;
  if (s.isError) return <RegionState state="error" message={errorText(s.error, t("region.offline"))} />;
  const items = s.data.items.filter((i) => i.ref !== recordRef);
  if (!items.length) return <p className="muted">{t("record.no_similar")}</p>;
  return (
    <ul className="simil">
      {items.map((i) => (
        <li key={i.ref}>
          <Link {...recordPath(i.ref)}>
            {i.kind && <KindChip kind={i.kind} label={kindLabel(kinds.data, i.kind, i18n.language)} />}
            <span>{i.label ?? i.snippet}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function SimilarWidget({ recordRef }: { recordRef: string }) {
  const { t } = useTranslation();
  return <Lazy title={t("record.similar")}>{(open) => open && <SimilarList recordRef={recordRef} />}</Lazy>;
}
