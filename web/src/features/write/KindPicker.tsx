import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { Family } from "../../ui/families";
import { Icon } from "../../ui/icons";
import { LANGS, useText } from "../../ui/lang";
import { byTouch } from "../field/keys";
import { MY_KINDS, settingsWindow } from "../settings/store";
import type { Template } from "./proposal";

const PACK_ORDER = (p: string) => (p === "core" ? 0 : p === "mine" ? 2 : 1);

/** Вид записи плашкой; нажатие — список по пакетам с поиском и «настроить» (не ряд из всех видов: антипример v7). */
export function KindPicker({
  value,
  onChange,
  onConfigure,
  inline = false,
  kinds,
  family,
  placeholder,
  crystal,
}: {
  crystal?: string | null;
  value: string;
  onChange: (t: Template) => void;
  onConfigure?: () => void;
  /** Внутри другого всплывающего окна — список раскрывается на месте, а не вторым окном. */
  inline?: boolean;
  /** Только эти виды (правило поля kinds). */
  kinds?: string[];
  /** Только виды этой семьи (например, object — новый объект из поля «о чём»). */
  family?: Family;
  /** Подпись плашки, пока вид не выбран. */
  placeholder?: string;
}) {
  const { t } = useTranslation();
  const { text: pick, lang } = useText();
  // names of kinds with a capital first letter, as on the record (kindLabel): the vocabularies write them small
  const shown = (label: Parameters<typeof pick>[0]) => {
    const name = pick(label);
    return name && name.charAt(0).toLocaleUpperCase(lang) + name.slice(1);
  };
  const all = useQuery(q.templates(undefined, crystal));
  const list = {
    data: all.data?.filter(
      (x) => (!kinds || kinds.includes(x.code)) && (!family || (x.family ?? "work") === family),
    ),
  };
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const cur = list.data?.find((x) => x.code === value);
  const groups = useMemo(() => {
    const s = text.trim().toLowerCase();
    const items = (list.data ?? []).filter(
      (x) => !s || LANGS.some((l) => x.label[l]?.toLowerCase().includes(s)) || x.code.includes(s),
    );
    const by = new Map<string, Template[]>();
    for (const x of items) by.set(x.pack, [...(by.get(x.pack) ?? []), x]);
    return [...by.entries()].sort((a, b) => PACK_ORDER(a[0]) - PACK_ORDER(b[0]));
  }, [list.data, text]);
  const current = shown(cur?.label) || value || placeholder || "";
  const packName = (p: string) =>
    p === "core" ? t("edit.pack_core") : p === "mine" ? t("edit.pack_mine") : p;
  const list_ = (
    <>
      <input
        className="fld"
        // biome-ignore lint/a11y/noAutofocus: список видов открыт нажатием — сразу искать
        autoFocus={!byTouch()}
        placeholder={t("edit.kind_search")}
        aria-label={t("edit.kind_search")}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="kindpop__list">
        {groups.map(([pack, items]) => (
          <section key={pack} aria-label={packName(pack)}>
            {groups.length > 1 && <h4 className="palette__head">{packName(pack)}</h4>}
            {items.map((x) => (
              <button
                key={x.code}
                type="button"
                className="palette__opt kindopt"
                data-family={x.family}
                aria-pressed={x.code === value}
                data-tip={shown(x.description) || undefined}
                onClick={() => {
                  onChange(x);
                  setOpen(false);
                }}
              >
                <i aria-hidden="true" />
                <span className="palette__label">{shown(x.label) || x.code}</span>
              </button>
            ))}
          </section>
        ))}
      </div>
      <button
        type="button"
        className="navlink"
        onClick={() => {
          setOpen(false);
          if (onConfigure) onConfigure();
          else settingsWindow.open(MY_KINDS);
        }}
      >
        <Icon name="pencil" />
        {t("edit.kind_configure")}
      </button>
    </>
  );
  const chip = (
    <>
      {current}
      <Icon name="down" size={12} />
    </>
  );
  if (inline)
    return (
      <div className="kindinline">
        <button
          type="button"
          className="pill kind kindbtn"
          data-family={cur?.family ?? "work"}
          aria-expanded={open}
          aria-label={t("edit.kind_change", { kind: current })}
          onClick={() => setOpen((o) => !o)}
        >
          {chip}
        </button>
        {open && (
          <fieldset className="kindpop__in kindinline__list">
            <legend className="sr-only">{t("record.p_kind")}</legend>
            {list_}
          </fieldset>
        )}
      </div>
    );
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <Button
        className="pill kind kindbtn"
        data-family={cur?.family ?? "work"}
        aria-label={t("edit.kind_change", { kind: current })}
      >
        {chip}
      </Button>
      <Popover className="palette kindpop" placement="bottom start" maxHeight={420}>
        <Dialog aria-label={t("record.p_kind")} className="kindpop__in">
          {list_}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
