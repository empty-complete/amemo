// «Атомы»: теги, виды записей, папка для новых и вид, который отмечает «@».
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { ComboBox, Input, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../../api/errors";
import { q } from "../../../api/queries";
import type { components } from "../../../api/schema";
import { useNewNoteFolder } from "../../../app/shell/folderTree";
import { useText } from "../../../ui/lang";
import { RegionState } from "../../../ui/RegionState";
import { Select } from "../../../ui/Select";
import { personKinds, sentence } from "../../kinds/shown";
import { useMentionKind } from "../../write/mentionKind";
import { useNeeds } from "../needs";
import type { PageProps } from "../places";
import { Group, PageFace, PageRow, Row } from "../Row";
import { settingsWindow } from "../store";
import { TagsSection } from "../TagsSection";
import "../../palette/palette.css";

const KindDrawer = lazy(() => import("../../kinds/KindDrawer").then((m) => ({ default: m.KindDrawer })));

type Folder = components["schemas"]["Folder"];
const flat = (fs: Folder[]): string[] => fs.flatMap((f) => [f.path, ...flat(f.children)]);

export function AtomsPage({ page, go }: PageProps) {
  if (page === "tags") return <TagsSection />;
  if (page === "kinds") return <Kinds go={go} />;
  if (page === "kinds/mine")
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <KindDrawer />
      </Suspense>
    );
  return <Rows go={go} />;
}

function Rows({ go }: Pick<PageProps, "go">) {
  const { t } = useTranslation();
  const tags = useQuery(q.tagsAll());
  const kinds = useQuery(q.templates("atom"));
  return (
    <Group>
      <PageRow label={t("tags.title")} value={tags.data?.length} to="atoms/tags" onOpen={() => go("tags")} />
      <PageRow
        label={t("settings.s_kinds")}
        value={kinds.data && personKinds(kinds.data).length}
        to="atoms/kinds"
        onOpen={() => go("kinds")}
      />
      <Row label={t("settings.new_in")}>
        <NewInField />
      </Row>
      <Row label={t("settings.mention_kind")}>
        <MentionKind />
      </Row>
    </Group>
  );
}

/** «Виды»: the name, the number of records and the way to them. Service kinds of the packs without records are hidden
 * (kinds/shown.ts); own kinds are made and changed in «Мои виды», the last row. */
function Kinds({ go }: Pick<PageProps, "go">) {
  const { t } = useTranslation();
  const { lang, text } = useText();
  const { met } = useNeeds();
  const types = useQuery({ ...q.templates("atom"), staleTime: 0 });
  if (types.error)
    return (
      <RegionState
        state="error"
        message={errorText(types.error, t("region.offline"))}
        retry={() => void types.refetch()}
      />
    );
  if (!types.data) return <RegionState state="loading" />;
  const byName = new Intl.Collator(lang);
  const rows = personKinds(types.data)
    .map((type) => ({ type, label: sentence(text(type.label) || type.code, lang) }))
    .sort(
      (a, b) =>
        Number(b.type.code === "note") - Number(a.type.code === "note") || byName.compare(a.label, b.label),
    );
  return (
    <Group>
      <ul className="setlist" aria-label={t("settings.s_kinds")}>
        {rows.map(({ type, label }) => (
          <li key={type.code}>
            <Link
              className="settings__row settings__row--page"
              to="/records"
              search={{ target: "atom", kind: [type.code] }}
              onClick={() => settingsWindow.close()}
            >
              <PageFace
                label={label}
                value={
                  typeof type.records === "number" ? t("records.count", { count: type.records }) : undefined
                }
              />
            </Link>
          </li>
        ))}
      </ul>
      {met.has("writes") && (
        <PageRow label={t("kinds.title")} to="atoms/kinds/mine" onOpen={() => go("kinds/mine")} />
      )}
    </Group>
  );
}

/** Папка для новых записей этого интерфейса: путь, пусто — корень; подсказки — уже заведённые папки (общий список
 * подсказок, не системный). Сохраняется по Enter, выбором подсказки и при уходе из поля. */
export function NewInField() {
  const { t } = useTranslation();
  const [newIn, setNewIn] = useNewNoteFolder();
  const [text, setText] = useState(newIn);
  const tree = useQuery(q.folders());
  const tidy = (value: string) =>
    value
      .split("/")
      .map((x) => x.trim())
      .filter(Boolean)
      .join("/");
  const save = (value = text) => {
    const path = tidy(value);
    setText(path);
    if (path !== newIn) setNewIn(path);
  };
  const needle = text.trim().toLowerCase();
  const paths = flat(tree.data?.folders ?? []).filter((p) => !needle || p.toLowerCase().includes(needle));
  return (
    <ComboBox
      aria-label={t("settings.new_in")}
      inputValue={text}
      onInputChange={setText}
      allowsCustomValue
      menuTrigger="focus"
      onSelectionChange={(key) => {
        if (key != null) save(String(key));
      }}
    >
      <Input
        className="fld"
        placeholder={t("settings.new_in_root")}
        spellCheck={false}
        onBlur={() => save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
        }}
      />
      <Popover className="palette" placement="bottom start">
        <ListBox className="palette__list">
          {paths.map((p) => (
            <ListBoxItem key={p} id={p} textValue={p} className="palette__opt">
              <span className="palette__label">{p}</span>
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}

/** Which kind of atom `@` marks in the quick capture (write/mentionKind.ts): the kinds a person sees. */
export function MentionKind() {
  const { t } = useTranslation();
  const { lang, text } = useText();
  const [kind, setKind] = useMentionKind();
  const types = useQuery(q.templates("atom"));
  const byName = new Intl.Collator(lang);
  const rows = personKinds(types.data ?? [])
    .map((type) => ({ code: type.code, label: sentence(text(type.label) || type.code, lang) }))
    .sort((a, b) => byName.compare(a.label, b.label));
  if (!rows.some((r) => r.code === kind)) rows.unshift({ code: kind, label: kind });
  return (
    <Select label={t("settings.mention_kind")} value={kind} onChange={(v) => setKind(v)}>
      {rows.map((r) => (
        <option key={r.code} value={r.code}>
          {r.label}
        </option>
      ))}
    </Select>
  );
}
