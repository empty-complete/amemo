import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { Icon } from "../../ui/icons";
import { LANGS, useText } from "../../ui/lang";
import { byTouch } from "../field/keys";
import { kindRows, sentence } from "../kinds/shown";
import { kindPlace, settingsWindow } from "../settings/store";
import type { Template } from "./proposal";

/** В шапке вид стоит плашкой, в «Все поля» — в таком же поле, как и остальные свойства. */
export function KindPicker({
  value,
  field,
  onChange,
  onConfigure,
  kinds,
  crystal,
}: {
  crystal?: string | null;
  value: string;
  field?: boolean;
  onChange: (t: Template) => void;
  onConfigure?: () => void;
  /** Только эти виды: что принимает кристалл, или поле, из которого запись начата. */
  kinds?: string[];
}) {
  const { t } = useTranslation();
  const { text: pick, lang } = useText();
  // names of kinds with a capital first letter, as on the record (kindLabel): the vocabularies write them small
  const shown = (label: Parameters<typeof pick>[0]) => sentence(pick(label), lang);
  const all = useQuery(q.templates(undefined, crystal));
  const list = {
    data: all.data?.filter((x) => !kinds || kinds.includes(x.code)),
  };
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const cur = list.data?.find((x) => x.code === value);
  const rows = useMemo(() => {
    const s = text.trim().toLowerCase();
    const items = (list.data ?? []).filter(
      (x) => !s || LANGS.some((l) => x.label[l]?.toLowerCase().includes(s)) || x.code.includes(s),
    );
    return kindRows(items, lang);
  }, [list.data, text, lang]);
  const current = shown(cur?.label) || value;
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
        {rows.map(({ kind, name }) => (
          <button
            key={kind.code}
            type="button"
            className="palette__opt kindopt"
            data-family={kind.family}
            aria-pressed={kind.code === value}
            data-tip={shown(kind.description) || undefined}
            onClick={() => {
              onChange(kind);
              setOpen(false);
            }}
          >
            <i aria-hidden="true" />
            <span className="palette__label">{name}</span>
          </button>
        ))}
      </div>
      <button
        type="button"
        className="navlink"
        onClick={() => {
          setOpen(false);
          if (onConfigure) onConfigure();
          else settingsWindow.open(kindPlace(value));
        }}
      >
        <Icon name="pencil" />
        {t("edit.kind_configure")}
      </button>
    </>
  );
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <Button
        className={field ? "fld kindbtn kindopt" : "pill kind kindbtn"}
        data-family={cur?.family ?? "work"}
        aria-label={t("edit.kind_change", { kind: current })}
      >
        {field && <i aria-hidden="true" />}
        <span className="pill__t">{current}</span>
        <Icon name="down" size={12} />
      </Button>
      <Popover className="palette kindpop" placement="bottom start" maxHeight={420}>
        <Dialog aria-label={t("record.p_kind")} className="kindpop__in">
          {list_}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
