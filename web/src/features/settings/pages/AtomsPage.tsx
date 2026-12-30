// «Атомы»: теги, виды записей, папка для новых и вид, который отмечает «@».
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { ComboBox, Input, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../../api/errors";
import { q } from "../../../api/queries";
import type { components } from "../../../api/schema";
import { useNewNoteFolder } from "../../../app/shell/folderTree";
import { Icon } from "../../../ui/icons";
import { useText } from "../../../ui/lang";
import { RegionState } from "../../../ui/RegionState";
import { Select } from "../../../ui/Select";
import { kindRows } from "../../kinds/shown";
import { useKindList } from "../../kinds/useKindList";
import { useMentionKind } from "../../write/mentionKind";
import { useNeeds } from "../needs";
import { PageHead } from "../PageHead";
import { KIND_NEW, kindOf, kindPage, type PageProps } from "../places";
import { GrayRows, Group, Item, PageRow, Row } from "../Row";
import { kindPlace } from "../store";
import { TagsSection } from "../TagsSection";
import "../../kinds/i18n/load";

const KindPage = lazy(() => import("../../kinds/KindPage").then((m) => ({ default: m.KindPage })));

type Folder = components["schemas"]["Folder"];
const flat = (fs: Folder[]): string[] => fs.flatMap((f) => [f.path, ...flat(f.children)]);

export function AtomsPage({ page, go, back, become }: PageProps) {
  if (page === "tags") return <TagsSection />;
  if (page === "kinds") return <Kinds go={go} />;
  const kind = kindOf(page);
  if (kind)
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <KindPage code={kind} go={go} back={back} become={become} />
      </Suspense>
    );
  return <Rows go={go} />;
}

function Rows({ go }: Pick<PageProps, "go">) {
  const { t } = useTranslation();
  const tags = useQuery(q.tagsAll());
  const kinds = useKindList();
  return (
    <Group>
      <PageHead lead={t("settings.atoms_lead")} />
      <PageRow label={t("tags.title")} value={tags.data?.length} to="atoms/tags" onOpen={() => go("tags")} />
      <PageRow
        label={t("settings.s_kinds")}
        value={kinds.data?.length}
        to="atoms/kinds"
        onOpen={() => go("kinds")}
      />
      <Row label={t("settings.new_in")}>
        <NewInField />
      </Row>
      <Row label={t("settings.mention_kind")} info={t("settings.mention_tip")}>
        <MentionKind />
      </Row>
    </Group>
  );
}

/** «Виды записей»: a list of templates, and a template opens as a page. */
function Kinds({ go }: Pick<PageProps, "go">) {
  const { t } = useTranslation();
  const { lang } = useText();
  const { met } = useNeeds();
  const kinds = useKindList();
  if (!kinds.data)
    return kinds.error ? (
      <RegionState
        state="error"
        message={errorText(kinds.error, t("region.offline"))}
        retry={() => void kinds.refetch()}
      />
    ) : (
      <GrayRows />
    );
  const names = new Intl.Collator(lang);
  const rows = kindRows(kinds.data, lang).sort((a, b) => names.compare(a.name, b.name));
  return (
    <>
      {met.has("kinds") && (
        <PageHead>
          <Button size="sm" variant="secondary" onPress={() => go(kindPage(KIND_NEW), ".title--edit")}>
            <Icon name="plus" size={14} />
            {t("kindpage.new")}
          </Button>
        </PageHead>
      )}
      <Group>
        <ul className="setlist" aria-label={t("settings.s_kinds")}>
          {rows.map(({ kind: { code, records, family }, name }) => (
            <Item
              key={code}
              name={name}
              mark={<Icon name={family === "source" ? "file" : family === "object" ? "thing" : "stack"} />}
              state={
                records == null
                  ? undefined
                  : records
                    ? t("crystals.atoms", { count: records })
                    : t("settings.kind_empty")
              }
              to={kindPlace(code)}
              onOpen={() => go(kindPage(code))}
            />
          ))}
        </ul>
      </Group>
    </>
  );
}

/** Папка для новых записей этого интерфейса: путь, пусто — корень; подсказки — уже заведённые папки (общий список
 * подсказок, не системный). Сохраняется по Enter, выбором подсказки и при уходе из поля. */
function NewInField() {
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
      <Popover className="crymenu uisel__menu" placement="bottom start" offset={4}>
        <ListBox className="crymenu__list">
          {paths.map((p) => (
            <ListBoxItem key={p} id={p} textValue={p} className="crymenu__item">
              <span className="crymenu__name" data-tip="">
                {p}
              </span>
              {p === newIn && <Icon name="tick" />}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}

/** Which kind of atom `@` marks in the quick capture (write/mentionKind.ts). */
export function MentionKind() {
  const { t } = useTranslation();
  const { lang } = useText();
  const [kind, setKind] = useMentionKind();
  const kinds = useKindList();
  const rows = kindRows(kinds.data ?? [], lang).map((x) => ({ code: x.kind.code, label: x.name }));
  if (!rows.some((r) => r.code === kind)) rows.unshift({ code: kind, label: kind });
  rows.sort((a, b) => a.label.localeCompare(b.label, lang));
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
