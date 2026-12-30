// What stands in the panel of a record (FINAL 5): the rows of its history, a page of its source, its neighbours, and
// over them «Сведения», near ones and its plain text.
import { Link } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { launchContext } from "../chat/context";
import { useDocumentNames } from "../source/documentNames";
import { Around } from "./Around";
import { Beside } from "./Beside";
import { Near } from "./Near";
import type { Neighbour } from "./neighbours";
import { bare, SourcePage, useTakeQuote } from "./SourcePage";
import type { Attached } from "./Sources";
import { CopySource, SourceText } from "./SourceText";
import type { useNoteContext } from "./useNoteContext";
import type { Panel, Paper } from "./usePanel";
import "./i18n/load";

const Details = lazy(() => import("./Details"));

type View = components["schemas"]["RecordView"];

/** The document that stands in the panel when none was pressed. */
export function firstPaper(view: View): Paper | undefined {
  const source = view.sources[0];
  if (source) return { is: "source", source, n: 0 };
  const file = view.attachments?.[0];
  return file && { is: "file", file };
}

/** What its page is opened by, and its name. */
function fileOf(paper: Paper, name: ReturnType<typeof useDocumentNames>) {
  if (paper.is === "file") return { id: bare(paper.file.object), name: paper.file.label };
  return { id: paper.source.object, name: name(paper.source) };
}

export function PanelBeside({
  panel,
  phone,
  view,
  shown,
  saved,
  may,
  context,
  owner,
  neighbours,
  rows,
}: {
  panel: Panel;
  phone: boolean;
  view: View;
  /** The version in the middle: the document and the plain text are its own. */
  shown: View;
  /** The stored record: a quote is taken into it. */
  saved: View;
  /** This person may change the record now. */
  may: boolean;
  context: Pick<ReturnType<typeof useNoteContext>, "scope" | "entries">;
  /** The person of this computer: a file may go to Catalyst's talk. */
  owner: boolean;
  /** The records around this one. */
  neighbours: readonly Neighbour[];
  /** The history: its rows come with the versions (versions/Desk.tsx). */
  rows: ReactNode;
}) {
  const { t } = useTranslation();
  const take = useTakeQuote(saved);
  const ask = (file: Attached) => {
    const { label: name, object_version: version } = file;
    const object = bare(file.object);
    launchContext(context.scope, [...context.entries, { kind: "document", object, version, name }]);
  };
  const { over, name, paper } = panel;
  const what = over ?? name;
  const documentName = useDocumentNames(what === "source" && paper?.is === "source" ? [paper.source] : []);
  if (!what) return null;
  const file = paper && fileOf(paper, documentName);
  /** The name of the document leads to its page: there it is opened, saved and managed. */
  const toFile = file && (
    <Link to="/object/$id" params={{ id: file.id }}>
      {file.name}
    </Link>
  );
  const inside = (): ReactNode => {
    switch (what) {
      case "versions":
        return rows;
      case "around":
        return <Around neighbours={neighbours} />;
      case "source": {
        if (!paper) return null;
        const lead = !phone && (
          <p className="srcpage__doc" data-tip={file?.name}>
            {toFile}
          </p>
        );
        if (paper.is === "file")
          return <SourcePage lead={lead} file={paper.file} onAsk={owner ? ask : undefined} />;
        // as the record has it now: a quote taken here is its quote at once
        const now = paper.n === undefined ? undefined : shown.sources[paper.n];
        const source = now?.object === paper.source.object ? now : paper.source;
        const takes = may && shown.revision === saved.revision;
        return <SourcePage key={paper.n} lead={lead} source={source} onTake={takes ? take : undefined} />;
      }
      case "details":
        return (
          <Suspense fallback={null}>
            <Details view={view} blocked={!may} onSource={() => panel.extra("text")} />
          </Suspense>
        );
      case "near":
        return <Near view={view} canTie={may} onEmpty={panel.back ?? panel.fold} />;
      case "text":
        return <SourceText view={shown} />;
    }
  };
  const words = { details: t("page.details"), near: t("page.similar"), text: t("page.source_text") };
  const own = what === "versions" || what === "source" || what === "around" ? what : undefined;
  return (
    <Beside
      name={own ? (phone && file?.name) || t(`page.panel.${own}`) : words[what as keyof typeof words]}
      heading={phone && own ? toFile : undefined}
      names={own && { all: panel.names, now: own, show: panel.show }}
      actions={what === "text" && <CopySource view={shown} />}
      focus={panel.focus}
      onBack={over ? panel.back : undefined}
      onFold={panel.fold}
    >
      {inside()}
    </Beside>
  );
}
