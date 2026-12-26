// net-2: the lines of a record held by two cloud crystals: the summary of the crystal, the publish window and the
// words of the versions icon.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { i18n } from "../../app/i18n";
import { server } from "../../mocks/node";
import { LAB } from "../../mocks/versions";
import { renderWithApp } from "../../test/render";
import { versionsTip } from "../record/versionsTip";
import { thereOf } from "../team/PublishThere";
import { CrystalSummary } from "./CrystalSummary";

const STORE = { id: "0193b7c2-0000-7000-8000-0000000000c2", name: "Склад" };
const ROW = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000a7";

test("also in another crystal: a line per crystal, «Текст другой» with «Показать», the words of the dot", async () => {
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
  await renderWithApp(<CrystalSummary crystal={LAB} place="row" />);
  expect(await screen.findByText("Есть и в кристалле «Склад»: 312")).toBeInTheDocument();
  expect(screen.getByText("Текст другой: 1")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Показать" }));
  expect(screen.getByRole("link", { name: "Насос" })).toHaveAttribute(
    "href",
    expect.stringContaining("versions"),
  );

  const t = i18n.getFixedT("ru");
  const kin = {
    record: ROW,
    crystal: STORE.id,
    crystal_name: STORE.name,
    apart: false,
    found: "same" as const,
  };
  expect(versionsTip({ dot: true, family: [{ ...kin, same: false, folded: true }] }, t)).toBe(
    "В кристалле «Склад» другой текст",
  );
  expect(versionsTip({ dot: false, family: [{ ...kin, same: false, folded: false }] }, t)).toBe(
    "Есть и в кристалле «Склад»",
  );
  expect(versionsTip({ dot: false, family: [{ ...kin, same: true, folded: true }] }, t)).toBe("Версии");
  // the window: records already there come from the preview or from the refusal of a preview
  const there = [{ ref: ROW, label: "Насос" }];
  expect(thereOf({ there }, null)).toEqual(there);
  expect(thereOf(undefined, { code: "version_there", extra: { there } })).toEqual(there);
});
