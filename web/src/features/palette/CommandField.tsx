import { useNavigate, useRouter } from "@tanstack/react-router";
import { forwardRef, type KeyboardEvent, useContext, useEffect, useMemo, useState } from "react";
import {
  ComboBox,
  ComboBoxStateContext,
  Group,
  Header,
  Input,
  type Key,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Popover,
} from "react-aria-components";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import type { Command } from "../../app/plugin";
import { registry } from "../../app/registry-instance";
import { openBeside } from "../../app/tabs/deeds";
import { markAt } from "../../app/tabs/names";
import { Icon } from "../../ui/icons";
import { KindChip } from "../../ui/KindChip";
import { MOD_KEY } from "../../ui/platform";
import { kindLabel, recordPath } from "../records/RecordList";
import { readScope } from "../search/scope";
import "./palette.css";
import { useKindVocab } from "../crystals/kindVocab";

type Hit = components["schemas"]["SearchHit"];
type Item = { id: string; kind: "record"; hit: Hit } | { id: string; kind: "command"; cmd: Command };

function useDebounced<T>(v: T, ms: number) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const id = setTimeout(() => setD(v), ms);
    return () => clearTimeout(id);
  }, [v, ms]);
  return d;
}

/** Record hits arrive after the keystroke, when the combo box has already decided to stay closed on an empty
 *  list: a pasted or quickly typed query would never show them. Open the list when new hits reach a focused field. */
function OpenOnHits({ hits, settled }: { hits: readonly unknown[]; settled: boolean }) {
  const state = useContext(ComboBoxStateContext);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new result set may open the list
  useEffect(() => {
    if (state && hits.length && !settled && state.isFocused && !state.isOpen && state.inputValue.trim())
      state.open(null, "input");
  }, [hits]);
  return null;
}

interface FieldProps {
  /** Выбор сделан: окно с полем закрывается. */
  onDone?: () => void;
  /** Найденное открывается в новой вкладке. */
  beside?: boolean;
}

/** Поле поиска и командная строка: записи по запросу и команды реестра; Enter без выбора — все результаты. */
export const CommandField = forwardRef<HTMLInputElement, FieldProps>(function CommandField(
  { onDone, beside },
  ref,
) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const lang = i18n.language.startsWith("en") ? "en" : "ru";
  const [text, setText] = useState("");
  const kinds = useKindVocab();
  // a leading ! switches the field to Mine; the mark stays visible until removed or Backspace on an empty field
  const [mine, setMine] = useState(false);
  const [hits, setHits] = useState<Hit[]>([]);
  // the text at which the person pressed Enter or Escape: hits for it arriving later must not reopen the list
  const [settled, setSettled] = useState<string | null>(null);
  const query = useDebounced(text.trim(), 150);
  const type = (value: string) => {
    const read = readScope(value);
    if (read.scope === "mine") {
      setMine(true);
      setText(read.q);
    } else setText(value);
  };

  useEffect(() => {
    if (!query) {
      setHits([]);
      return;
    }
    let live = true;
    const src = registry.dataSources.get("amemo.records");
    src
      ?.search(query, mine ? { author: "mine" } : undefined)
      .then((r) => live && setHits((r.items as Hit[]).slice(0, 6)))
      .catch(() => live && setHits([]));
    return () => {
      live = false;
    };
  }, [query, mine]);

  const commands = useMemo(() => {
    const s = text.trim().toLowerCase();
    if (!s) return [];
    return [...registry.commands.values()].filter(
      (c) => (c.when?.() ?? true) && c.title[lang].toLowerCase().includes(s),
    );
  }, [text, lang]);

  const sections: { name: string; items: Item[] }[] = [
    {
      name: t("palette.records"),
      items: hits.map((hit) => ({ id: `r:${hit.ref}`, kind: "record" as const, hit })),
    },
    {
      name: t("palette.commands"),
      items: commands.map((cmd) => ({ id: `c:${cmd.id}`, kind: "command" as const, cmd })),
    },
  ].filter((s) => s.items.length);

  const open = (to: object, name?: string) => {
    if (!beside) return void navigate(to as never);
    const href = router.buildLocation(to as never).publicHref;
    openBeside(href, { go: true, name, mark: markAt(href) });
  };
  const all = sections.flatMap((s) => s.items);
  const pick = (key: Key | null) => {
    const it = all.find((i) => i.id === key);
    if (!it) return;
    setText("");
    setMine(false);
    onDone?.();
    if (it.kind === "record") open(recordPath(it.hit.ref), it.hit.label ?? undefined);
    else it.cmd.run({ navigate: (to) => open({ to }, it.cmd.title[lang]) });
  };
  const toResults = () => {
    const v = text.trim();
    if (!v && !mine) return;
    onDone?.();
    open({
      to: "/search",
      search: { q: v, kind: [], status: [], limit: 10, author: mine ? "mine" : "all" },
    });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && mine && !e.currentTarget.value) {
      setMine(false);
      return;
    }
    if (e.key === "Escape") setSettled(e.currentTarget.value);
    // Enter без подсвеченного варианта — к странице результатов
    if (e.key === "Enter" && !e.currentTarget.getAttribute("aria-activedescendant")) {
      setSettled(e.currentTarget.value);
      toResults();
    }
  };

  return (
    <ComboBox
      className="bar__combo"
      aria-label={t("nav.search")}
      inputValue={text}
      onInputChange={type}
      onSelectionChange={pick}
      selectedKey={null}
      allowsCustomValue
      allowsEmptyCollection={false}
      menuTrigger="input"
      items={sections}
    >
      <OpenOnHits hits={hits} settled={settled === text} />
      <Group className="bar__search">
        <Icon name="search" />
        {mine && (
          <button
            type="button"
            className="bar__scope"
            aria-label={t("palette.mineRemove")}
            title={t("search.scopeHint")}
            onClick={() => setMine(false)}
          >
            {t("search.scope_mine")}
          </button>
        )}
        <Input ref={ref} type="search" placeholder={t("nav.search")} onKeyDown={onKeyDown} />
        {text ? (
          // the thin crossed circle of every other close mark, instead of the browser's own cross
          <button
            type="button"
            className="bar__clear"
            aria-label={t("palette.clear")}
            title={t("palette.clear")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              setText("");
              e.currentTarget.parentElement?.querySelector("input")?.focus();
            }}
          >
            <Icon name="cross" />
          </button>
        ) : (
          <>
            <kbd>{MOD_KEY}</kbd>
            <kbd>K</kbd>
          </>
        )}
      </Group>
      {/* the list grows out of the field: same width and left edge, no gap, one frame */}
      <Popover className="palette palette--search" placement="bottom start" offset={-1} containerPadding={8}>
        <ListBox<{ name: string; items: Item[] }> className="palette__list">
          {(section) => (
            <ListBoxSection id={section.name}>
              <Header className="palette__head">{section.name}</Header>
              {section.items.map((it) =>
                it.kind === "record" ? (
                  <ListBoxItem
                    key={it.id}
                    id={it.id}
                    textValue={it.hit.label ?? it.hit.snippet}
                    className="palette__opt palette__opt--record"
                  >
                    <span className="palette__label">{it.hit.label ?? it.hit.snippet}</span>
                    {(it.hit.kind || it.hit.about?.[0]?.label) && (
                      <span className="palette__sub">
                        {it.hit.kind && (
                          <KindChip
                            kind={it.hit.kind}
                            label={kindLabel(kinds.data, it.hit.kind, i18n.language)}
                          />
                        )}
                        {it.hit.about?.[0]?.label && (
                          <span className="palette__meta">{it.hit.about[0].label}</span>
                        )}
                      </span>
                    )}
                  </ListBoxItem>
                ) : (
                  <ListBoxItem key={it.id} id={it.id} textValue={it.cmd.title[lang]} className="palette__opt">
                    <Icon name="chev" />
                    <span className="palette__label">{it.cmd.title[lang]}</span>
                    {it.cmd.keys && <kbd>{it.cmd.keys}</kbd>}
                  </ListBoxItem>
                ),
              )}
            </ListBoxSection>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
});
