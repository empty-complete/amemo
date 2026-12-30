// A record to choose, as a step of a menu: «Связать с ›», «Объединить с записью ›». The field has the focus; the first
// row is lit while one types, and Enter takes it.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Autocomplete, Button, Input, Menu, MenuItem, SearchField } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { FirstLine } from "../../ui/FirstLine";
import { Icon } from "../../ui/icons";
import "./i18n/load";

export type Picked = { ref: string; label: string; kind: string };

const ROWS = 8;

export function PickRecord({
  kinds = [],
  without,
  crystal,
  onPick,
}: {
  /** Only records of these kinds; empty: of any. */
  kinds?: readonly string[];
  without: ReadonlySet<string>;
  crystal?: string | null;
  onPick: (record: Picked) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const one = kinds.length === 1 ? kinds[0] : undefined;
  const found = useQuery({
    ...q.pick("atom", text.trim(), 50, one, crystal),
    placeholderData: keepPreviousData,
  });
  const rows = (found.data?.items ?? [])
    .filter((r) => !without.has(r.ref) && (!kinds.length || kinds.includes(r.kind ?? "")))
    .slice(0, ROWS);
  return (
    <Autocomplete inputValue={text} onInputChange={setText}>
      <SearchField aria-label={t("page.find_record")} className="pickrec">
        <Input ref={field} className="fld" placeholder={t("page.find_record")} />
        {text && (
          <Button className="iconbtn" aria-label={t("folders.wipe")} data-tip={t("folders.wipe")}>
            <Icon name="cross" />
          </Button>
        )}
      </SearchField>
      <Menu
        aria-label={t("page.find_record")}
        className="palette__list"
        renderEmptyState={() => (found.isPending ? null : <p className="muted">{t("page.found_none")}</p>)}
        onAction={(key) => {
          const row = rows.find((r) => r.ref === key);
          if (row) onPick({ ref: row.ref, label: row.label, kind: row.kind ?? "" });
        }}
      >
        {rows.map((r) => (
          <MenuItem key={r.ref} id={r.ref} textValue={r.label} className="palette__opt stepmenu__row">
            <span className="pickrec__words">
              <span className="palette__label">{r.label}</span>
              <FirstLine recordRef={r.ref} fallback={r.ref.slice(-7)} />
            </span>
          </MenuItem>
        ))}
      </Menu>
    </Autocomplete>
  );
}
