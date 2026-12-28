// What stands beside a record (FINAL 5): a page of its source, an attached file, «Сведения», near ones, its plain text.
import { Link } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { launchContext } from "../chat/context";
import { Beside } from "./Beside";
import { Near } from "./Near";
import { bare, SourcePage, useTakeQuote } from "./SourcePage";
import { type Attached, sourceName } from "./Sources";
import { CopySource, SourceText } from "./SourceText";
import type { useNoteContext } from "./useNoteContext";
import "./i18n/load";

const Details = lazy(() => import("./Details"));

type View = components["schemas"]["RecordView"];

export type Place =
  | { is: "details" | "near" | "text" }
  /** n: which one of the record's sources it is; none of them (-1): its place with other words of the document. */
  | { is: "source"; source: View["sources"][number]; n?: number }
  | { is: "file"; file: Attached };

export function PlaceBeside({
  place,
  view,
  saved,
  may,
  context,
  owner,
  onOpen,
  onClose,
}: {
  place: Place;
  view: View;
  /** The stored record: a quote is taken into it. */
  saved: View;
  /** This person may change the record now. */
  may: boolean;
  context?: Pick<ReturnType<typeof useNoteContext>, "scope" | "entries">;
  /** The person of this computer: a file may go to Catalyst's talk. */
  owner: boolean;
  onOpen: (place: Place) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const take = useTakeQuote(saved);
  const ask = (file: Attached) => {
    if (!context) return;
    const { label: name, object_version: version } = file;
    const object = bare(file.object);
    launchContext(context.scope, [...context.entries, { kind: "document", object, version, name }]);
  };
  /** The name in the head leads to the page of the file: there it is opened, saved and managed. */
  const toFile = (id: string, name: string) => (
    <Link to="/object/$id" params={{ id }}>
      {name}
    </Link>
  );
  switch (place.is) {
    case "source": {
      // as the record has it now: a quote taken here is its quote at once
      const now = place.n === undefined ? undefined : view.sources[place.n];
      const source = now?.object === place.source.object ? now : place.source;
      const name = sourceName(source, t);
      return (
        <Beside name={name} heading={toFile(source.object, name)} onClose={onClose}>
          <SourcePage key={place.n} source={source} onTake={may ? take : undefined} />
        </Beside>
      );
    }
    case "file": {
      const { file } = place;
      return (
        <Beside name={file.label} heading={toFile(bare(file.object), file.label)} onClose={onClose}>
          <SourcePage file={file} onAsk={owner && context ? ask : undefined} />
        </Beside>
      );
    }
    case "details":
      return (
        <Beside name={t("page.details")} onClose={onClose}>
          <Suspense fallback={null}>
            <Details view={view} blocked={!may} onSource={() => onOpen({ is: "text" })} />
          </Suspense>
        </Beside>
      );
    case "near":
      return (
        <Beside name={t("page.similar")} onClose={onClose}>
          <Near view={view} canTie={may} />
        </Beside>
      );
    case "text":
      return (
        <Beside name={t("page.source_text")} actions={<CopySource view={view} />} onClose={onClose}>
          <SourceText view={view} />
        </Beside>
      );
  }
}
