// Выбор записи для форм командного набора: отклонение («Было», «К чему относится») и ответ на вопрос.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { FirstLine, twins } from "../../ui/FirstLine";
import { IconButton } from "../../ui/IconButton";
import "./parts.css";
import "./team-work.css";

export type Picked = { ref: string; label: string } | null;

/** Выбор записи: поле поиска с выпадающим списком (combobox: стрелки, Enter, Esc). Выбранная запись — output с тем
 * же id: подпись поля остаётся на ней. */
export function RecordPick({
  id,
  value,
  onChange,
  search,
  invalid,
  describedBy,
  kind,
  crystal,
  documents,
}: {
  id: string;
  value: Picked;
  onChange: (p: Picked) => void;
  search: string;
  invalid?: boolean;
  describedBy?: string;
  /** Only records of this kind. */
  kind?: string;
  /** Only records of this crystal. */
  crystal?: string | null;
  /** Files (documents, drawings) too: a deviation may depart from one. */
  documents?: boolean;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const found = useQuery({
    ...q.pick("atom", text.trim(), 8, kind, crystal),
    enabled: text.trim().length > 1,
  });
  const files = useQuery({ ...q.objects(text.trim()), enabled: !!documents && text.trim().length > 1 });
  if (value)
    return (
      <div className="tw-form__picked">
        <output className="tw-form__chip" id={id} tabIndex={-1} aria-describedby={describedBy}>
          {value.label || value.ref}
          <IconButton icon="cross" label={t("teamwork.deviation.clear")} onPress={() => onChange(null)} />
        </output>
      </div>
    );
  const items = [
    ...(found.data?.items ?? []),
    ...(documents ? (files.data?.items ?? []) : []).map((o) => ({
      ref: o.id.startsWith("obj:") ? o.id : `obj:${o.id}`,
      label: o.original_name ?? o.url ?? o.id,
    })),
  ];
  const same = twins(items.map((x) => x.label));
  const open = text.trim().length > 1 && found.isSuccess;
  const list = `${id}-list`;
  const pick = (x: { ref: string; label: string }) => {
    onChange({ ref: x.ref, label: x.label });
    setText("");
  };
  return (
    <div className="tw-form__field">
      <input
        id={id}
        className="fld"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open && items.length > 0}
        aria-controls={list}
        aria-activedescendant={open && items[active] ? `${list}-${active}` : undefined}
        aria-describedby={describedBy}
        placeholder={search}
        aria-invalid={invalid || undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (!open || !items.length) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive((n) => (n + step + items.length) % items.length);
          } else if (e.key === "Enter" && items[active]) {
            e.preventDefault();
            pick(items[active]);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            setText("");
          }
        }}
      />
      {open && (
        <div className="tw-form__options" id={list} role="listbox" aria-label={search}>
          {items.length ? (
            items.map((x, n) => (
              <div
                key={x.ref}
                id={`${list}-${n}`}
                role="option"
                tabIndex={-1}
                aria-selected={n === active}
                data-active={n === active || undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(x)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") pick(x);
                }}
              >
                {x.label}
                {same.has(x.label) && x.ref.startsWith("atm:") && <FirstLine recordRef={x.ref} />}
              </div>
            ))
          ) : (
            <p className="tw-form__help">{t("teamwork.deviation.nothing_found")}</p>
          )}
        </div>
      )}
    </div>
  );
}
