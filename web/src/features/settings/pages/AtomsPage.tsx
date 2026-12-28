// «Атомы»: теги, виды записей, папка для новых и вид, который отмечает «@».
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { ComboBox, Input, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { createPortal } from "react-dom";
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
import { KIND_NEW, kindOf, kindPage, type PageProps } from "../places";
import { Group, PageRow, Row } from "../Row";
import { kindPlace } from "../store";
import { TagsSection } from "../TagsSection";
import "../../kinds/i18n/load";
import "../../palette/palette.css";

const KindPage = lazy(() => import("../../kinds/KindPage").then((m) => ({ default: m.KindPage })));

type Folder = components["schemas"]["Folder"];
const flat = (fs: Folder[]): string[] => fs.flatMap((f) => [f.path, ...flat(f.children)]);

export function AtomsPage({ page, go, back, become, acts }: PageProps) {
  if (page === "tags") return <TagsSection />;
  if (page === "kinds") return <Kinds go={go} acts={acts} />;
  const kind = kindOf(page);
  if (kind)
    return (
      <Suspense fallback={<RegionState state="loading" />}>
        <KindPage code={kind} go={go} back={back} become={become} acts={acts} />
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
      <Row label={t("settings.mention_kind")}>
        <MentionKind />
      </Row>
    </Group>
  );
}

/** «Виды записей»: a list of templates, and a template opens as a page. */
function Kinds({ go, acts }: Pick<PageProps, "go" | "acts">) {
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
      <RegionState state="loading" />
    );
  return (
    <>
      {acts &&
        met.has("kinds") &&
        createPortal(
          <Button size="sm" variant="secondary" onPress={() => go(kindPage(KIND_NEW), ".title--edit")}>
            <Icon name="plus" size={14} />
            {t("kindpage.new")}
          </Button>,
          acts,
        )}
      <Group>
        <ul className="setlist" aria-label={t("settings.s_kinds")}>
          {kindRows(kinds.data, lang).map(({ kind: { code }, name }) => (
            <li key={code}>
              <PageRow label={name} to={kindPlace(code)} onOpen={() => go(kindPage(code))} />
            </li>
          ))}
        </ul>
      </Group>
    </>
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

/** Which kind of atom `@` marks in the quick capture (write/mentionKind.ts). */
export function MentionKind() {
  const { t } = useTranslation();
  const { lang } = useText();
  const [kind, setKind] = useMentionKind();
  const kinds = useKindList();
  const rows = kindRows(kinds.data ?? [], lang).map((x) => ({ code: x.kind.code, label: x.name }));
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
