// The autobackup on the sample. autobackupMock.show: off — never turned on; paused — it has a folder, the switch
// is off; idle; running — a copy that does not end; a reason — the last copy failed with it. A copy that was
// pressed takes two questions of the page: the first finds it running, the second finds it ended.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { problem } from "./documents";

type View = components["schemas"]["Autobackup"];
type Reason = NonNullable<View["reason"]>;
export type AutobackupState = "off" | "paused" | "idle" | "running" | Reason;

const OFF: View = {
  on: false,
  folder: null,
  every: "day",
  keep: 10,
  last: null,
  state: "idle",
  reason: null,
  name: null,
};
const USUAL: View = { ...OFF, on: true, folder: "D:\\Бэкапы", last: "2026-12-27T15:05:11Z" };

const quiet = (view: View): View => ({ ...view, state: "idle", reason: null, name: null });
const failed = (view: View, reason: Reason): View => ({
  ...view,
  state: "failed",
  reason,
  name: reason === "store" ? "СП 20.13330.pdf" : null,
});

const fresh = () => ({
  view: OFF,
  /** questions of the page before the copy ends; null — none is being made, or it does not end */
  left: null as number | null,
  /** a new folder is refused with this code: path, no_folder, no_right, folder_taken, away */
  refuse: null as string | null,
  /** the next copy fails with this reason */
  ends: null as Reason | null,
});

export const autobackupMock = {
  ...fresh(),
  reset() {
    Object.assign(autobackupMock, fresh());
  },
  show(state: AutobackupState) {
    autobackupMock.reset();
    if (state === "off") return;
    if (state === "paused") autobackupMock.view = { ...USUAL, on: false };
    else if (state === "idle" || state === "running") autobackupMock.view = { ...USUAL, state };
    else autobackupMock.view = failed(USUAL, state);
  },
};

function begin() {
  autobackupMock.view = { ...quiet(autobackupMock.view), state: "running" };
  autobackupMock.left = 1;
}

export const handlersAutobackup = [
  http.get("*/api/v1/autobackup", () => {
    const { view, left, ends } = autobackupMock;
    if (left === 0) {
      autobackupMock.view = ends ? failed(view, ends) : { ...quiet(view), last: new Date().toISOString() };
      autobackupMock.left = null;
    } else if (left) autobackupMock.left = left - 1;
    return HttpResponse.json(autobackupMock.view);
  }),
  http.put("*/api/v1/autobackup", async ({ request }) => {
    const asked = (await request.json()) as Partial<View>;
    if (asked.folder && autobackupMock.refuse) return problem(409, autobackupMock.refuse);
    const next = { ...autobackupMock.view, ...asked };
    if (next.on && !next.folder) return problem(409, "folder_needed");
    autobackupMock.view = next;
    // the switch and a new folder end a copy and forget a failure; the first copy into a folder begins at once
    if (asked.on !== undefined || asked.folder) {
      autobackupMock.view = quiet(next);
      autobackupMock.left = null;
      if (asked.folder && next.on) begin();
    }
    return HttpResponse.json(autobackupMock.view);
  }),
  http.post("*/api/v1/autobackup/run", () => {
    if (!autobackupMock.view.folder) return problem(409, "folder_needed");
    if (autobackupMock.view.state !== "running") begin();
    return HttpResponse.json(autobackupMock.view, { status: 202 });
  }),
];
