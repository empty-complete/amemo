import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { type RecordFilter, VERSIONS_ROWS } from "../api/queries";
import { addressAuthor, treeAuthor, useLibraryAuthor } from "../app/shell/folderTree";
import { usePageName } from "../app/tabs/names";
import { crystalParam, rememberCrystal, useCrystal } from "../features/crystals/choice";
import { useKindVocab } from "../features/crystals/kindVocab";
import { oneAuthor } from "../features/records/RecordFilters";
import { kindLabel } from "../features/records/RecordLinks";
import { RecordList } from "../features/records/RecordList";
import { PERIODS, STATUSES } from "../features/records/useFilterOptions";
import { list } from "../features/search/params";
import type { IconName } from "../ui/icons";

export const Route = createFileRoute("/records")({
  validateSearch: z.object({
    folder: z.string().optional(),
    target: z.literal("atom").optional().catch(undefined),
    tag: list.optional(),
    kind: list.optional(),
    status: list.optional(),
    about: z.string().optional(),
    crystal: crystalParam,
    writers: list.optional(),
    crystals: list.optional(),
    subjects: list.optional(),
    period: z.enum(PERIODS).optional().catch(undefined),
    away: z.literal(true).optional().catch(undefined),
    words: z.string().optional(),
    /** Whose records, from the library tree; library,keeper — Catalyst's records without its own notes. */
    author: z.string().transform(addressAuthor).optional().catch(undefined),
    /** Records with another version in a cloud crystal: «Показать список» of a crystal's summary. */
    versions: z
      .enum(VERSIONS_ROWS as [string, ...string[]])
      .optional()
      .catch(undefined),
  }),
  component: Records,
});

/** «Все записи» и содержимое папки — список с фильтрами в адресе: ссылка и перезагрузка открывают тот же набор. */
function Records() {
  const { t, i18n } = useTranslation();
  const s = Route.useSearch();
  const navigate = Route.useNavigate();
  const { folder } = s;
  // the author filter of the library acts on the open list too: its counts and the list say the same
  const [author, setAuthor] = useLibraryAuthor();
  const applied = useRef(author);
  const own = s.author === "memory" || !!s.versions;
  useEffect(() => {
    if (applied.current === author) return;
    applied.current = author;
    if (own) return;
    navigate({
      search: (prev) => ({ ...prev, author: author === "all" ? undefined : treeAuthor(author) }),
      replace: true,
    });
  }, [author, own, navigate]);
  const title =
    folder === "-"
      ? t("folders.unfiled")
      : folder
        ? (folder.split("/").pop() ?? folder)
        : s.author === "memory"
          ? t("library.catalyst")
          : t("folders.all");
  const target = s.kind?.length ? s.target : undefined;
  const vocab = useKindVocab(s.crystal ?? null, !!target);
  const kind = target && s.kind?.length === 1 ? s.kind[0] : undefined;
  const heading = kind ? kindLabel(vocab.data, kind, i18n.language) : title;
  const { crystals, ready } = useCrystal();
  const place = crystals.find((c) => c.id === s.crystal);
  // the tab says what this list is of: a folder, a crystal, a tag
  const [name, mark] = ((): [string | undefined, IconName] => {
    if (folder) return [title, "folder"];
    if (kind || s.author === "memory") return [heading, "stack"];
    if (place) return [place.name, place.remote ? "cloud" : "crystal"];
    if (s.crystal && !ready) return [undefined, "crystal"];
    if (s.tag?.length) return [s.tag.map((tag) => `#${tag}`).join(" "), "tag"];
    return [title, "stack"];
  })();
  usePageName(name, mark);
  const filter = {
    target,
    tag: s.tag,
    kind: s.kind,
    status: STATUSES.filter((st) => s.status?.includes(st)),
    writers: s.writers,
    subjects: s.subjects,
    crystals: s.crystals,
    period: s.period,
    words: s.words,
    away: s.away,
    about: s.about,
    author: s.author,
    versions: s.versions,
  } as RecordFilter;
  return (
    <RecordList
      folder={folder ?? null}
      title={heading}
      filter={filter}
      onFilter={(f) => {
        // a change of the authors, and its «Отменить», change the library and the address together
        const everyone = "author" in f && !f.author;
        const next = everyone ? "all" : oneAuthor(f);
        if (!own && !f.versions && s.author !== f.author && next && next !== author) {
          applied.current = next;
          setAuthor(next);
        }
        if (f.crystal !== s.crystal) rememberCrystal(f.crystal ?? null);
        navigate({
          search: (prev) => ({
            // a versions row is listed on its own: folder and author do not stay with it
            folder: f.versions ? undefined : prev.folder,
            crystal: f.crystal,
            crystals: f.crystals?.length ? f.crystals : undefined,
            writers: f.writers?.length ? f.writers : undefined,
            subjects: f.subjects?.length ? f.subjects : undefined,
            period: f.period,
            away: f.away || undefined,
            words: f.words || undefined,
            author: f.versions || everyone ? undefined : (f.author ?? prev.author),
            target: f.kind?.length ? f.target : undefined,
            // пустые фильтры не пишутся в адрес
            tag: f.tag?.length ? f.tag : undefined,
            kind: f.kind?.length ? f.kind : undefined,
            status: f.status?.length ? f.status : undefined,
            about: f.about || undefined,
            versions: f.versions || undefined,
          }),
          replace: true,
        });
      }}
    />
  );
}
