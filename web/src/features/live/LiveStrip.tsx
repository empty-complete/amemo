// The line of who edits a cloud record (spec «Сейчас», «Что видит человек»), in the one strip of the record, after
// unsaved text and before a failed exchange and the version. «Анна правит» with «с 14:05» on hover; in the open
// editor «Анна тоже правит». Buttons only in reading, for a person who may edit: «Вместе» (the pencil and the question
// in one press, Together.tsx) and «Своя версия» (an own record from the cloud one, its editor opens); on a phone the
// second one stands in the menu of the page alone. A reader sees only the line. In the open editor «Вместе» stands
// above the text.
//
// On an own version (a record of a personal crystal paired with a cloud one) the line names the cloud record:
// «Анна правит в кристалле «Лаборатория»» · «Открыть».
import { Button } from "@heroui/react";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { recordPath } from "../records/RecordLinks";
import { type LiveLine, liveLine, sinceTime } from "./state";
import { useLive } from "./stream";
import "./i18n/load";

const id = (ref: string) => ref.replace(/^(atm|ent):/, "");

function useLine(crystal: string | undefined, record: string, editing: boolean) {
  const { t } = useTranslation();
  const live = useLive(crystal);
  if (!live?.live) return null;
  return liveLine(live.editing[id(record)], live.you?.uid, editing, t("live.someone"));
}

/** The sentence of a line; the bar of the shared text says it the same way (Together.tsx). */
export function words(line: LiveLine, t: TFunction): string {
  switch (line.key) {
    case "you_there":
      return t("live.you_there", { name: line.name });
    case "one":
      return t("live.one", { a: line.a });
    case "too":
      return t("live.too", { name: line.a });
    case "few":
      return t("live.few", { names: line.names });
    case "many":
      return t("live.many", { a: line.a, count: line.count });
  }
}

export function LiveStrip({
  crystal,
  record,
  editing,
  onTogether,
  onOwn,
}: {
  crystal: string | undefined;
  record: string;
  /** The editor of this record is open here: «тоже правит». */
  editing: boolean;
  /** «Вместе» in reading; none when nobody can be asked now. */
  onTogether?: () => void;
  /** «Своя версия» for a person who may edit; none for a reader and on the server page. */
  onOwn?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const line = useLine(crystal, record, editing);
  if (!line) return null;
  const time = line.key === "one" || line.key === "too" ? sinceTime(line.since, i18n.language) : null;
  return (
    <section className="recsync livestrip" data-state="live">
      <p className="recsync__line" role="status" data-tip={time ? t("live.since", { time }) : undefined}>
        <Icon name="pencil" />
        <span>{words(line, t)}</span>
      </p>
      {(onTogether || onOwn) && !editing && line.key !== "you_there" && (
        <div className="recsync__acts">
          {onTogether && (
            <Button size="sm" variant="secondary" onPress={onTogether}>
              {t("live.together")}
            </Button>
          )}
          {onOwn && (
            <Button size="sm" variant="ghost" className="livestrip__own" onPress={onOwn}>
              {t("live.own")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** On an own version: who edits the cloud record it is paired with. */
export function LiveElsewhere({
  crystal,
  crystalName,
  record,
}: {
  crystal: string;
  crystalName: string;
  record: string;
}) {
  const { t } = useTranslation();
  const line = useLine(crystal, record, false);
  if (!line || line.key === "you_there") return null;
  const name = line.key === "few" ? line.names : line.a;
  return (
    <section className="recsync livestrip" data-state="live">
      <p className="recsync__line" role="status">
        <Icon name="pencil" />
        <span>{t("live.in_crystal", { name, crystal: crystalName })}</span>
      </p>
      <div className="recsync__acts">
        <Link className="pillbtn" {...recordPath(record)}>
          {t("live.open")}
        </Link>
      </div>
    </section>
  );
}

/** In the open editor: the record was saved by another meanwhile; «Объединить» takes the merge step. */
export function ChangedLine({ name, onMerge }: { name: string; onMerge: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="recsync livestrip" data-state="changed">
      <p className="recsync__line" role="status">
        <Icon name="merge" />
        <span>{t("live.changed", { name })}</span>
      </p>
      <div className="recsync__acts">
        <Button size="sm" variant="secondary" onPress={onMerge}>
          {t("live.merge")}
        </Button>
      </div>
    </section>
  );
}
