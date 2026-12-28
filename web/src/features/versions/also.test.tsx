// net-2: the lines of a record held by two cloud crystals: the summary of the crystal, the publish window, a row of
// the list and the card of the map.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { server } from "../../mocks/node";
import { LAB } from "../../mocks/versions";
import { renderWithApp } from "../../test/render";
import { RecordList } from "../records/RecordList";
import { thereOf } from "../team/PublishThere";
import { CrystalSummary } from "./CrystalSummary";
import { MapVersionLine } from "./marks";

const STORE = { id: "0193b7c2-0000-7000-8000-0000000000c2", name: "Склад" };
const ROW = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000a7";

test("also in another crystal: a line per crystal, «Текст другой» with «Показать»", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json({
        crystal: LAB,
        running: null,
        done: 0,
        total: 400,
        shared: 0,
        counts: { same: 0, newer: 0, mine_newer: 0, sets_only: 0, look: 0, kept: 0, equal: 0 },
        stamp: "s",
        synced_at: null,
        later: false,
        last: null,
        exposes: { chats: [], catalyst: false },
        also: [{ crystal: STORE, count: 312 }],
        also_differ: { count: 1, records: [{ ref: ROW, label: { ru: "Насос" } }] },
      }),
    ),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText("Есть и в кристалле «Склад»: 312")).toBeInTheDocument();
  expect(screen.getByText("Текст другой: 1")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Показать" }));
  expect(screen.getByRole("link", { name: "Насос" })).toHaveAttribute(
    "href",
    expect.stringContaining("versions"),
  );

  // the window: records already there come from the preview or from the refusal of a preview
  const there = [{ ref: ROW, label: "Насос" }];
  expect(thereOf({ there }, null)).toEqual(there);
  expect(thereOf(undefined, { code: "version_there", extra: { there } })).toEqual(there);
});

const CAN = { update: false, merge: false, keep: false, send: false, own: false, compare: true };

test("a row of the list names the other crystal of the record; a dot — the person joined the two", async () => {
  const row = (n: number, label: string, state: "also" | "other_text") => ({
    ref: `atm:0193b7c2-5e1a-7d40-9f2e-0000000000b${n}`,
    target: "atom",
    label,
    kind_or_class: "note",
    status: "verified",
    recorded_at: "2026-12-20T10:00:00Z",
    agent: "person:sample",
    about: [],
    tags: [],
    other_version: { ref: ROW, crystal: STORE, state },
  });
  server.use(
    http.get("/api/v1/records", () =>
      HttpResponse.json({ items: [row(1, "Насос", "also"), row(2, "Клапан", "other_text")], total: 2 }),
    ),
  );
  await renderWithApp(<RecordList folder={null} title="Все записи" />);
  const also = await screen.findByRole("img", { name: "Есть и в кристалле «Склад»" });
  expect(also).not.toHaveAttribute("data-dot");
  expect(screen.getByRole("img", { name: "В кристалле «Склад» другой текст" })).toHaveAttribute("data-dot");
});

test("the map card says that another crystal holds the record with another text", async () => {
  const member = {
    record: ROW,
    crystal: STORE.id,
    crystal_name: STORE.name,
    same: false,
    apart: false,
    found: "id" as const,
  };
  const line = (folded: boolean) => (
    <MapVersionLine
      recordRef={ROW}
      versions={{ total: 2, other: null, dot: false, family: [{ ...member, folded }], can: CAN }}
    />
  );
  const { unmount } = await renderWithApp(line(false));
  expect(screen.getByRole("link", { name: "Есть и в кристалле «Склад»" })).toHaveAttribute(
    "href",
    expect.stringContaining("step=elsewhere"),
  );
  unmount();
  // the two stand as one row: the other text is behind it
  await renderWithApp(line(true));
  expect(screen.getByRole("link", { name: "В кристалле «Склад» другой текст" })).toBeInTheDocument();
});
