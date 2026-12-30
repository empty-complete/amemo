import { Button } from "@heroui/react";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "../../ui/Check";
import { IconButton } from "../../ui/IconButton";
import { Sign } from "../../ui/InfoTip";
import { Icon, type IconName } from "../../ui/icons";
import { recordPath } from "../record/ref";
import type { DocumentRowData } from "./useDocuments";

const TYPE_ICONS: Record<string, IconName> = {
  "article-journal": "text",
  book: "stack",
  chapter: "stack",
  "paper-conference": "text",
  standard: "shield",
  legislation: "shield",
  thesis: "text",
  patent: "flag",
  pamphlet: "archive",
  graphic: "ruler",
  personal_communication: "chat",
  dataset: "hash",
  webpage: "link",
};

export function rowState(doc: DocumentRowData) {
  if (doc.retracted) return "retracted";
  if (doc.state === "not_found") return "not_found";
  if (doc.zotero?.trash) return "zotero_trash";
  if (doc.state === "no_place") return "no_place";
  if (doc.changed || doc.state === "changing") return "changed";
  if (doc.scan) return "scans";
  if (!doc.card) return "no_card";
  if (doc.state === "no_file") return "no_file";
}

function useClippedText() {
  const ref = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || open) return;
    const measure = () => {
      const clipped = box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight + 1;
      if (clipped !== cut) setCut(clipped);
    };
    const size = new ResizeObserver(measure);
    size.observe(box);
    document.fonts?.addEventListener("loadingdone", measure);
    measure();
    return () => {
      size.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [cut, open]);
  return { ref, cut, open, toggle: () => setOpen(!open) };
}

/** Removed rows have no link to open. Only clipped text needs a separate stop before Restore. */
function RemovedText({ id, className, text }: { id: string; className: string; text: string }) {
  const { ref, cut, open, toggle } = useClippedText();
  const words = (
    <span ref={ref} id={id} className={className} data-tip="" data-lines={open ? undefined : "2"}>
      {text}
    </span>
  );
  if (!cut) return words;
  return (
    <button type="button" className="docs-row__expand" aria-expanded={open} onClick={toggle}>
      {words}
    </button>
  );
}

function DocumentName({ doc, id }: { doc: DocumentRowData; id: string }) {
  const { t } = useTranslation();
  const { ref, cut, open, toggle } = useClippedText();
  const label = (
    <span ref={ref} id={id} className="docs-row__label" data-tip="" data-lines={open ? undefined : "2"}>
      {doc.label}
    </span>
  );
  return (
    <span className="docs-row__title" data-open={open || undefined}>
      {doc.card ? (
        <Link {...recordPath(`atm:${doc.card}`)} className="docs-row__name">
          {label}
        </Link>
      ) : (
        <Link to="/object/$id" params={{ id: doc.object ?? doc.id }} className="docs-row__name">
          {label}
        </Link>
      )}
      {cut && (
        <IconButton
          className="docs-row__reveal"
          icon="down"
          label={t("docs.page.full_title")}
          aria-controls={id}
          aria-describedby={id}
          aria-expanded={open}
          onPress={toggle}
        />
      )}
    </span>
  );
}

export function DocumentRow({
  doc,
  chosen,
  selecting,
  onChoose,
  onRestore,
}: {
  doc: DocumentRowData;
  chosen: boolean;
  selecting: boolean;
  onChoose: (on: boolean, range: boolean) => void;
  onRestore?: () => void;
}) {
  const { t } = useTranslation();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const shift = useRef(false);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  const icon = doc.kind === "web" ? "link" : (TYPE_ICONS[doc.type ?? ""] ?? "file");
  const state = rowState(doc);
  const titleId = useId();
  const stateId = useId();
  const joined = doc.merged && t("docs.page.joined", { label: doc.merged.label });
  return (
    <li
      className="docs-row"
      data-card={doc.card ? "yes" : "no"}
      data-removed={!!onRestore || undefined}
      data-chosen={chosen || undefined}
      data-selecting={selecting || undefined}
      onPointerDown={(e) => {
        held.current = false;
        if (!onRestore && e.pointerType === "touch" && !(e.target as Element).closest(".docs-row__reveal")) {
          timer.current = setTimeout(() => {
            held.current = true;
            onChoose(!chosen, false);
          }, 500);
        }
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onTouchMove={cancel}
      onClickCapture={(e) => {
        if (held.current) {
          e.preventDefault();
          e.stopPropagation();
          held.current = false;
        }
      }}
    >
      <span
        className="docs-row__sign"
        onClickCapture={(e) => {
          if (e.shiftKey) shift.current = true;
        }}
        onPointerDownCapture={(e) => {
          shift.current = e.shiftKey;
        }}
        onKeyDownCapture={(e) => {
          shift.current = e.shiftKey;
        }}
      >
        <Icon name={icon} size={16} />
        {!onRestore && (
          <Check
            label={doc.label}
            checked={chosen}
            onChange={(on) => {
              onChoose(on, shift.current);
              shift.current = false;
            }}
          />
        )}
      </span>
      {onRestore ? (
        <RemovedText key={doc.label} id={titleId} className="docs-row__label" text={doc.label} />
      ) : (
        <DocumentName key={doc.label} doc={doc} id={titleId} />
      )}
      <span className="docs-row__meta">
        <span className="docs-row__by muted">
          {doc.cloud && (
            <span role="img" aria-label={t("source.state.in_cloud")} data-tip={t("source.state.in_cloud")}>
              <Icon name="cloud" size={14} />
            </span>
          )}
          {doc.author && (
            <span className="docs-row__author" data-tip="">
              {doc.author}
            </span>
          )}
          {doc.year && (
            <span className="docs-row__year">
              {doc.author && ", "}
              {doc.year}
            </span>
          )}
        </span>
        {onRestore ? (
          joined ? (
            <RemovedText key={joined} id={stateId} className="docs-row__state" text={joined} />
          ) : (
            <span id={stateId} className="docs-row__state" data-tip="">
              {doc.object && t("docs.page.safe")}
            </span>
          )
        ) : (
          <>
            <span className="docs-row__state" data-state={state}>
              {state === "retracted" && <Sign />}
              {state && t(`docs.page.${state}`)}
            </span>
            <span className="muted docs-row__records">
              {doc.records > 0 && t("docs.page.records", { count: doc.records })}
            </span>
          </>
        )}
      </span>
      {onRestore && (
        <Button size="sm" variant="outline" aria-describedby={`${titleId} ${stateId}`} onPress={onRestore}>
          {t("docs.page.back")}
        </Button>
      )}
    </li>
  );
}
