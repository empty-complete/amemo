// «В запись» from the PDF view (literature 7.1, lit-19): П7.1 — a selection on a page gives the button, the draft
// opens with the card, the page and the quote; П7.2 — a record shows «с. 114» with a printed page and «стр. файла 3»
// without one.
import { fireEvent, screen } from "@testing-library/react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { renderWithApp } from "../../test/render";
import { loadDraft } from "../write/drafts";
import { type Picked, Selection } from "./Selection";
import { placeText } from "./SourcePanel";
import { cardFor, quoteDraft, quoteDraftKey } from "./toRecord";

type Obj = components["schemas"]["ObjectView"];

const OBJ: Obj = {
  id: "obj:0193b7c2-5e1a-7d40-9f2e-0000000000b1",
  kind: "file",
  original_name: "proc.pdf",
  media_type: "application/pdf",
  versions: [],
  cards: [
    { id: "atm:whole", label: "Сборник", part: null, short: "Сборник, 2020" },
    { id: "atm:part", label: "proc, 3–5", part: "3-5", short: "Иванов, 2020" },
  ],
};

function Sheets({ onPick }: { onPick: (p: Picked) => void }) {
  const root = useRef<HTMLElement>(null);
  return (
    <section ref={root}>
      <div data-page="1">первая страница</div>
      <div data-page="4">
        <span id="quote">Ветровая нагрузка на фасад</span>
      </div>
      <Selection root={root} onPick={onPick} />
    </section>
  );
}

test("П7.1: a selection on a page gives «В запись», and the draft holds the card, the page and the quote", async () => {
  const picks: Picked[] = [];
  await renderWithApp(<Sheets onPick={(p) => picks.push(p)} />);
  const range = document.createRange();
  range.selectNodeContents(document.getElementById("quote") as Node);
  const sel = window.getSelection() as Selection;
  sel.removeAllRanges();
  sel.addRange(range);
  fireEvent.mouseUp(document.querySelector("section") as Element);
  fireEvent.click(await screen.findByRole("button", { name: "В запись" }));
  expect(picks).toEqual([{ text: "Ветровая нагрузка на фасад", page: 4 }]);

  const id = quoteDraft(OBJ, { n: 2, digest: "sha256:abc" }, picks[0] as Picked);
  const draft = loadDraft(quoteDraftKey(id));
  expect(draft?.sources).toEqual([
    expect.objectContaining({
      object: OBJ.id,
      object_version: 2,
      digest: "sha256:abc",
      selectors: [{ type: "page", value: "4" }],
      quote: "Ветровая нагрузка на фасад",
      edition: "atm:part",
    }),
  ]);
  // outside every range — the card of the whole file; two whole cards — none, the service decides
  expect(cardFor(OBJ.cards, 8)?.id).toBe("atm:whole");
  expect(
    cardFor([...(OBJ.cards ?? []), { id: "atm:b", label: "", part: null, short: "" }], 8),
  ).toBeUndefined();
});

function Place({ selectors }: { selectors: unknown[] }) {
  const { t } = useTranslation();
  return <p>{placeText(selectors, t)}</p>;
}

test("П7.2: a printed page reads «с. 114», a page without one «стр. файла 3»", async () => {
  await renderWithApp(<Place selectors={[{ type: "page", value: "2", label: "114" }]} />);
  expect(screen.getByText("с. 114")).toBeInTheDocument();
  await renderWithApp(<Place selectors={[{ type: "page", value: "3" }]} />);
  expect(screen.getByText("стр. файла 3")).toBeInTheDocument();
});
