// The search of a Select with a long list (its prop «around»): the field has the focus, the first entry left is lit,
// the arrows go on and Enter takes it. Apart from Select.tsx, so the pages without such a list do not load it.
import { type ReactNode, useEffect, useRef } from "react";
import { Autocomplete, Input, SearchField, useFilter } from "react-aria-components";

export function SelectFind({ label, children }: { label: string; children: ReactNode }) {
  const { contains } = useFilter({ sensitivity: "base" });
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <Autocomplete filter={contains}>
      <SearchField aria-label={label} className="uisel__find">
        <Input ref={field} className="fld" placeholder={label} />
      </SearchField>
      {children}
    </Autocomplete>
  );
}
