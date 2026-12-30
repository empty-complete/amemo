// The rows of a long history (FINAL 6.2, 6.3): 40 versions of three crystals. A choice never moves the list, and each
// «Ещё N» opens its own run.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { renderWithApp } from "../../test/render";
import { forty, MY } from "../../test/versionGraph";
import { VersionCard } from "./VersionCard";
import { useVersionRows, VersionList } from "./VersionList";
import { shortDate } from "./words";

const GRAPH = forty();

/** The list as the page has it: what is chosen is seen from then on. */
function Page({ first = "v40", graph = GRAPH }: { first?: string; graph?: typeof GRAPH }) {
  const [chosen, choose] = useState(first);
  const [shown, show] = useState<ReadonlySet<string>>(new Set([first]));
  const history = useVersionRows(graph, shown);
  const head = useRef<HTMLButtonElement>(null);
  const node = graph.nodes.find((n) => n.id === chosen);
  return (
    <VersionCard
      node={node}
      withTime={!!node && history.withTime(node)}
      present={chosen === "v40"}
      open
      head={head}
      onOpen={vi.fn()}
      onBack={vi.fn()}
    >
      <VersionList
        graph={graph}
        recordRef={MY}
        chosen={chosen}
        compared={undefined}
        history={history}
        menu={() => []}
        onChoose={choose}
        onUnfold={(ids) => show((was) => new Set([...was, ...ids]))}
      />
    </VersionCard>
  );
}

let moved: string[] = [];
beforeEach(() => {
  moved = [];
  Object.assign(Element.prototype, {
    scrollIntoView(this: HTMLElement, { block }: ScrollIntoViewOptions) {
      moved.push(`${this.dataset.version} ${block}`);
    },
  });
});
afterEach(() => {
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

/** The rows from the top: a version, or how many a closed run has. */
const rows = () =>
  [...document.querySelectorAll<HTMLElement>(".vs [data-row]")].map(
    (x) => x.dataset.version ?? Number(x.textContent?.replace(/\D/g, "")),
  );
const row = (id: string) => document.querySelector(`[data-version="${id}"]`) as HTMLElement;
const chosen = () => document.querySelector<HTMLElement>(".vs [aria-current]")?.dataset.version;
const v = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => `v${from - i}`);

test("only days with several versions show times, even when one version is folded", async () => {
  const graph = forty();
  const at = (hours: number) => new Date(new Date().getFullYear(), 11, 26, hours, 5).toISOString();
  for (const node of graph.nodes) {
    if (node.id === "v37") node.at = at(14);
    if (node.id === "v36") node.at = at(13);
  }
  await renderWithApp(<Page graph={graph} />);
  expect(row("v37").querySelector("time")).toHaveTextContent("26 дек., 14:05");
  expect(row("v38").querySelector("time")?.textContent).not.toContain(":");
  expect(shortDate(at(14), "en")).toBe("Dec 26");
  expect(shortDate(at(14), "en", true)).toBe("Dec 26, 14:05");
  await userEvent.click(row("v37"));
  const head = screen.getByRole("button", { name: /^История/ });
  expect(head).toHaveTextContent("26 дек., 14:05");
  await userEvent.click(row("v38"));
  expect(head.textContent).not.toContain(":");
  await userEvent.click(screen.getByRole("button", { name: "Ещё 17" }));
  expect(row("v36").querySelector("time")).toHaveTextContent("26 дек., 13:05");
  expect(head).toHaveTextContent("26 дек., 13:05");
});

test("a run opens at the end one comes from, and no other one with it", async () => {
  await renderWithApp(<Page />);
  const closed = ["v40", "v39", "v38", "v37", 17, "v19", "v18", "v17", 15, "v1"];
  expect(rows()).toEqual(closed);
  row("v40").focus();
  // the arrow goes on from the row over the run into it
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
  expect(rows()).toEqual([...v(40, 17), 15, "v1"]);
  expect(chosen()).toBe("v36");
  await waitFor(() => expect(row("v36")).toHaveFocus());
  // and from below to its last one
  await userEvent.keyboard("{End}{ArrowUp}");
  expect(rows()).toEqual(v(40, 1));
  expect(chosen()).toBe("v2");
  await waitFor(() => expect(row("v2")).toHaveFocus());
});

test("pressed, it opens where one is: from the row over it the newest one is chosen", async () => {
  await renderWithApp(<Page />);
  await userEvent.click(screen.getByRole("button", { name: "Ещё 15" }));
  expect(rows()).toEqual(["v40", "v39", "v38", "v37", 17, ...v(19, 1)]);
  expect(chosen()).toBe("v16");
});

test("a press moves nothing, an arrow only as far as the next row, and the rows stay the same ones", async () => {
  await renderWithApp(<Page first="v30" />);
  expect(rows()).toEqual(["v40", "v39", "v38", "v37", 6, "v30", 10, "v19", "v18", "v17", 15, "v1"]);
  const list = screen.getByRole("list");
  const before = [...list.children];
  await userEvent.click(row("v18"));
  expect(chosen()).toBe("v18");
  await userEvent.click(row("v30"));
  expect(moved).toEqual([]);
  expect(screen.getByRole("list")).toBe(list);
  expect(before.every((x, i) => x === list.children[i])).toBe(true);
  await userEvent.click(row("v18"));
  await userEvent.keyboard("{ArrowUp}");
  expect(chosen()).toBe("v19");
  expect(moved).toEqual(["v19 nearest"]);
});

test("one line goes past the rows, with a point for each version that is seen", async () => {
  await renderWithApp(<Page />);
  expect(document.querySelectorAll(".vs__way path")).toHaveLength(1);
  expect(document.querySelectorAll(".vs__way circle")).toHaveLength(8);
  expect(document.querySelectorAll(".vs__way circle[data-on]")).toHaveLength(1);
  // three lines side by side: the words of every row begin on one edge after them
  expect(document.querySelector<HTMLElement>(".vs__box")?.style.getPropertyValue("--gx")).toBe("45px");
});
