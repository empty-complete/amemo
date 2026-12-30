// The first promise of the versions of a record: no own text is lost, changed or sent without a click. The joining,
// sending and the crystal summary against the mocks of the contract (mocks/versions.ts); the history of a record is
// in Desk.test.tsx.

import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { refreshVersions } from "../../api/queries/versions";
import { i18n } from "../../app/i18n";
import mainRu from "../../i18n/ru.json";
import { problem } from "../../mocks/documents";
import { server } from "../../mocks/node";
import {
  ADDED,
  CLOUD_REF,
  ITEM,
  LAB,
  mergePreview,
  R,
  resultDigest,
  VERSIONED,
  versionsMock,
} from "../../mocks/versions";
import { renderWithApp } from "../../test/render";
import { waitingSave } from "../../test/waitingSave";
import { Author } from "../../ui/Author";
import { RecordPage } from "../record/RecordPage";
import { JOINING } from "../write/drafts";
import { resetQueue } from "../write/submitQueue";
import { CrystalSummary } from "./CrystalSummary";
import ru from "./i18n/ru.json";
import { Joining, JoinRows } from "./Joining";
import { forgetSaved } from "./kept";
import { ProposalPane } from "./ProposalPane";
import { SendVersion } from "./SendVersion";
import { personName } from "./words";

const V = ru.versions;
const M = mainRu;
const calls = (path: string) => versionsMock.calls.filter((c) => c.path === path);
/** Nothing that writes a text was asked of the service. */
const WRITES = ["take", "merge", "keep", "own", "send", "proposals", "different", "crystal"];
const writes = () => versionsMock.calls.filter((c) => WRITES.includes(c.path));

// --- the joining ---

const merge = (onDone = vi.fn(), onCancel = vi.fn()) => (
  <Joining
    aim={{
      kind: "merge",
      page: VERSIONED,
      recordRef: VERSIONED,
      other: R.lab3,
      names: { mine: "Борис", other: "Анна" },
    }}
    title="Стекло"
    crystal={LAB.name}
    onDone={onDone}
    onCancel={onCancel}
    onBack={vi.fn()}
  />
);
const choice = (at: number, name: string | RegExp) =>
  within(screen.getAllByRole("radiogroup")[at] as HTMLElement).getByRole("radio", { name });
const saveButton = (name = V.merge.save) => screen.findByRole("button", { name });
const dimmed = (button: HTMLElement) => button.getAttribute("aria-disabled") === "true";

test("merge: nothing is chosen for me, and a press on the dimmed «Сохранить» leads to the next place", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 2;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  expect(await screen.findAllByRole("radiogroup")).toHaveLength(2);
  const save = await saveButton();
  expect(screen.queryAllByRole("radio", { checked: true })).toHaveLength(0);
  expect(screen.getByText("Объединение: Борис и Анна")).toBeInTheDocument();
  expect(dimmed(save)).toBe(true);
  const at = () => screen.getAllByRole("radiogroup").findIndex((x) => x.contains(document.activeElement));
  await user.click(save);
  expect(at()).toBe(0);
  await user.click(choice(0, /^Моё/));
  await user.click(save);
  expect(at()).toBe(1);
  expect(writes()).toEqual([]);
  await user.click(choice(1, /^Анна/));
  expect(dimmed(save)).toBe(false);
  expect(screen.queryByRole("button", { name: /^Осталось/ })).toBeNull();
  await user.click(save);
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  // the result was asked again with the choices, and that one is written
  const asked = calls("merge/preview").map((x) => x.body);
  expect(asked).toContainEqual(expect.objectContaining({ digest: "sha256:mock" }));
  expect(calls("merge")[0]?.body).toMatchObject({
    with: R.lab3,
    heads: { mine: R.mine3, other: R.lab3 },
    digest: resultDigest(2),
    choices: [
      { id: "p1", take: "mine" },
      { id: "p2", take: "other" },
    ],
  });
});

test("merge: what one side alone wrote is taken, unless it is left out", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  await user.click(await screen.findByRole("button", { name: V.merge.leave_out }));
  await user.click(screen.getByRole("button", { name: V.merge.take }));
  await user.click(screen.getByRole("button", { name: V.merge.leave_out }));
  await user.click(choice(0, /^Анна/));
  await user.click(await saveButton());
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls("merge")[0]?.body).toMatchObject({
    choices: [
      { id: "p1", take: "other" },
      { id: ADDED.id, take: "mine" },
    ],
  });
});

test("merge: a title renamed on both sides asks once, and answers for the short text that repeats it", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 2;
  server.use(
    http.post("/api/v1/records/:ref/versions/merge/preview", async ({ request }) => {
      const preview = mergePreview((await request.json()) as Record<string, unknown>);
      const both = { mine: "Стекло 6", other: "Стекло 8" };
      const places = preview.places.map((x, i) => ({ ...x, ...both, field: i ? "label" : "summary_plain" }));
      return HttpResponse.json({ ...preview, places, texts: {} });
    }),
  );
  await renderWithApp(merge());
  expect(await screen.findAllByRole("radiogroup")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /^Осталось 1/ })).toBeVisible();
  await user.click(choice(0, /^Анна/));
  await user.click(await saveButton());
  await waitFor(() => expect(calls("merge")).toHaveLength(1));
  expect(calls("merge")[0]?.body).toMatchObject({
    choices: [
      { id: "p1", take: "other" },
      { id: "p2", take: "other" },
    ],
  });
});

test("merge: a text of one's own begins with mine, and what was chosen is there when one comes back", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onCancel = vi.fn();
  const { unmount } = await renderWithApp(merge(vi.fn(), onCancel));
  await screen.findByRole("radiogroup");
  await user.click(choice(0, V.merge.text));
  const field = () => screen.getByRole("textbox", { name: V.merge.text });
  expect(field()).toHaveValue("Толщина 6 мм.");
  await user.type(field(), " Проверено.");
  // Esc in the field leaves only the field
  await user.keyboard("{Escape}");
  expect(onCancel).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  expect(onCancel).toHaveBeenCalled();
  unmount();
  // it lies in the browser: a closed window does not take it away
  const kept = () => Object.keys(window.localStorage).filter((key) => key.startsWith(JOINING));
  expect(kept().map((key) => window.localStorage.getItem(key))).toEqual([
    expect.stringContaining("Толщина 6 мм. Проверено."),
  ]);
  await renderWithApp(merge());
  await screen.findByRole("radiogroup");
  expect(field()).toHaveValue("Толщина 6 мм. Проверено.");
  await user.click(await saveButton());
  await waitFor(() => expect(calls("merge")).toHaveLength(1));
  expect(calls("merge")[0]?.body).toMatchObject({
    choices: [{ id: "p1", take: "text", text: "Толщина 6 мм. Проверено." }],
  });
  // written: the next start of the program finds nothing of it
  await waitFor(() => {
    forgetSaved();
    expect(kept()).toEqual([]);
  });
});

test("merge: a version that moved writes nothing and keeps the choices that still fit", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  await screen.findByRole("radiogroup");
  await user.click(choice(0, /^Моё/));
  await waitFor(() => expect(calls("merge/preview")).toHaveLength(2));
  versionsMock.fail = "version_moved";
  await user.click(await saveButton());
  expect(await screen.findByRole("alert")).toHaveTextContent(V.merge.moved);
  expect(onDone).not.toHaveBeenCalled();
  // the places were read again and my choice is still there
  await waitFor(() => expect(calls("merge/preview").length).toBeGreaterThan(2));
  expect(choice(0, /^Моё/)).toBeChecked();
});

test("merge: a refused result says so in the line and reads the places again", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  await renderWithApp(merge());
  await screen.findByRole("radiogroup");
  const before = calls("merge/preview").length;
  // the second preview (with the choice) finds the text moved
  versionsMock.fail = "version_moved";
  await user.click(choice(0, /^Анна/));
  expect(await screen.findByRole("alert")).toHaveTextContent(V.merge.moved);
  await waitFor(() => expect(calls("merge/preview").length).toBeGreaterThan(before + 1));
});

test("merge: a failed save leaves the joining open with the choices", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  await screen.findByRole("radiogroup");
  await user.click(choice(0, /^Анна/));
  await waitFor(() => expect(calls("merge/preview")).toHaveLength(2));
  versionsMock.fail = "template_check";
  await user.click(await saveButton());
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(onDone).not.toHaveBeenCalled();
  expect(choice(0, /^Анна/)).toBeChecked();
});

// --- sending ---

test("sending shows what goes and sends the digest of what was shown, only on a click", async () => {
  const user = userEvent.setup();
  versionsMock.state = "mine_newer";
  const onDone = vi.fn();
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={onDone} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  await within(dialog).findByText(V.send.changes);
  expect(dialog.querySelector(".diff__set ins")).toHaveTextContent("закалка");
  // who will see it stands before what changes
  const audience = `Увидят все участники кристалла «${LAB.name}»`;
  const warning = `${audience} Отозвать можно, но текст у них останется`;
  const seen = within(dialog).getByText(warning);
  expect(dialog).toHaveAccessibleDescription(warning);
  expect(seen.previousElementSibling).toHaveAttribute("data-tone", "warning");
  const changes = within(dialog).getByText(V.send.changes);
  expect(seen.compareDocumentPosition(changes)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(within(dialog).getByText(V.send.files_title)).toBeInTheDocument();
  expect(within(dialog).getByText("паспорт-стекла.pdf")).toBeInTheDocument();
  // a page keeps its address beside the name, as in the publish window
  const page = within(dialog).getByText(/ГОСТ 30698/);
  expect(page).toHaveTextContent("ГОСТ 30698 · https://example.org/gost-30698");
  expect(dialog).not.toHaveTextContent("[object Object]");
  const personal = within(dialog).getByText(/Мой черновик/);
  expect(personal).toHaveClass("vsend__note");
  expect(personal.querySelector("svg")).toBeNull();
  expect(calls("send")).toHaveLength(0);
  await user.click(within(dialog).getByRole("button", { name: V.send.do }));
  await waitFor(() => expect(calls("send")).toHaveLength(1));
  expect(calls("send")[0]?.body).toEqual({ crystal: LAB.id, digest: "sha256:3f1c", head: R.mine3 });
});

test.each(["needs_connection", "send_refused", "send_unknown", "version_moved"] as const)(
  "a refused send (%s) shows its own short line, never the text of the server",
  async (code) => {
    const user = userEvent.setup();
    versionsMock.state = "mine_newer";
    await renderWithApp(
      <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={() => {}} />,
    );
    const dialog = await screen.findByRole("dialog", { name: V.send.title });
    const go = await within(dialog).findByRole("button", { name: V.send.do });
    await waitFor(() => expect(go).toBeEnabled());
    versionsMock.fail = code;
    await user.click(go);
    // send_refused without a known reason: «the server did not take the version», never a guessed cause
    const line = code === "send_refused" ? V.error.send.other : V.error[code];
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(line);
    expect(within(dialog).getByRole("alert")).not.toHaveTextContent(code);
  },
);

test("an answer the screens do not know shows one short line, not the text of the server", async () => {
  const user = userEvent.setup();
  versionsMock.state = "mine_newer";
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={() => {}} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  const go = await within(dialog).findByRole("button", { name: V.send.do });
  await waitFor(() => expect(go).toBeEnabled());
  versionsMock.fail = "strange_case";
  await user.click(go);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(V.error.failed);
});

test("the comparison also names tags listed only in the outgoing text", async () => {
  server.use(
    http.post("/api/v1/records/:ref/versions/send/preview", () =>
      HttpResponse.json({
        crystal: LAB,
        digest: "sha256:3f1c",
        body: {},
        changes: [],
        new_tags: ["снег"],
        files: [],
        mentions: [],
        mentions_total: 0,
        blocked: null,
      }),
    ),
  );
  await renderWithApp(<SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  await within(dialog).findByText(V.send.changes);
  expect(dialog.querySelector(".diff__set ins")).toHaveTextContent("снег");
});

test("more personal records than the list carries: «И ещё N» from mentions_total", async () => {
  server.use(
    http.post("/api/v1/records/:ref/versions/send/preview", () =>
      HttpResponse.json({
        crystal: LAB,
        digest: "sha256:3f1c",
        body: {},
        changes: [],
        new_tags: [],
        files: [],
        mentions: [{ label: "Мой черновик", ref: "atm:0193b7c2-5e1a-7d40-9f2e-000000000016" }],
        mentions_total: 31,
        blocked: null,
      }),
    ),
  );
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={() => {}} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  expect(await within(dialog).findByText(/Мой черновик/)).toHaveTextContent("И ещё 30.");
  expect(within(dialog).queryByText(V.send.changes)).toBeNull();
  expect(within(dialog).getByText(V.send.no_changes)).toBeVisible();
});

test("sending that cannot be: only the reason and one button, which tries again without a connection", async () => {
  const user = userEvent.setup();
  versionsMock.state = "mine_newer";
  versionsMock.role = "reader";
  const onClose = vi.fn();
  const { unmount } = await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={onClose} onDone={() => {}} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  expect(await within(dialog).findByText(V.send.blocked.reader)).toBeInTheDocument();
  expect(within(dialog).queryByText(V.send.changes)).toBeNull();
  expect(within(dialog).queryByRole("button", { name: V.send.do })).toBeNull();
  await user.click(within(dialog).getByText(M.window.close));
  expect(onClose).toHaveBeenCalled();
  unmount();
  versionsMock.role = "member";
  versionsMock.connection = "offline";
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={() => {}} />,
  );
  expect(await screen.findByText(V.send.blocked.offline)).toBeInTheDocument();
  versionsMock.connection = "online";
  await user.click(screen.getByRole("button", { name: M.region.retry }));
  expect(await screen.findByRole("button", { name: V.send.do })).toBeEnabled();
  expect(calls("send")).toHaveLength(0);
});

// --- the summary of a crystal ---

/** The rows of the summary stand behind «Открыть» of its one line. */
const openRows = async () => userEvent.click(await screen.findByRole("button", { name: V.summary.open }));

test("the summary lists only rows with records; «Обновить» carries the stamp of the numbers shown", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  await openRows();
  const summary = await screen.findByRole("group", {
    name: V.summary.title.replace("{{crystal}}", LAB.name),
  });
  expect(within(summary).getByText(V.summary.newer)).toBeInTheDocument();
  expect(within(summary).getByText(V.summary.sets_only)).toBeInTheDocument();
  expect(within(summary).queryByText(V.summary.kept)).toBeNull();
  // rows of the settings: the number, then the deed at the right, a button and a link alike
  const newer = within(summary).getByText(V.summary.newer).closest(".settings__row");
  expect(newer?.querySelector(".setvalue")).toHaveTextContent("20");
  for (const deed of [
    within(summary).getByRole("button", { name: V.summary.update }),
    ...within(summary).getAllByRole("link", { name: V.summary.show }),
  ])
    expect(deed.closest(".settings__ctl")?.firstElementChild).toBe(deed);
  expect(writes()).toEqual([]);
  await user.click(within(summary).getByRole("button", { name: V.summary.update }));
  await waitFor(() => expect(calls("crystal")).toHaveLength(1));
  expect(calls("crystal")[0]?.body).toEqual({ action: "update", stamp: "stamp-1" });
});

test("records the server refused: one line with the number, «Показать» lists them", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/v1/crystals/:id/sync/records", () =>
      HttpResponse.json({
        records: [
          {
            ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000a1",
            label: "Отчёт",
            state: "rejected",
            reason: "x",
            item: null,
          },
          {
            ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000a2",
            label: "План",
            state: "unsent",
            reason: null,
            item: null,
          },
        ],
      }),
    ),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText("Не приняты: 1.")).toBeInTheDocument();
  await user.click(screen.getAllByRole("button", { name: V.summary.show }).at(-1) as HTMLElement);
  expect(await screen.findByRole("link", { name: "Отчёт" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "План" })).toBeNull();
  expect(writes()).toEqual([]);
});

test("«Показать» of the summary closes the windows over the page it opens", async () => {
  const user = userEvent.setup();
  const onLeave = vi.fn();
  await renderWithApp(<CrystalSummary crystal={LAB} onLeave={onLeave} />);
  await openRows();
  await user.click(await screen.findByRole("link", { name: V.summary.show }));
  expect(onLeave).toHaveBeenCalledTimes(1);
});

test("in the crystal row the summary is one line with «Открыть»", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  const count = await screen.findByText("Отличаются: 32");
  const open = screen.getByRole("button", { name: V.summary.open });
  expect(count.closest(".settings__row > .setvalue")?.nextElementSibling).toContainElement(open);
  await user.click(open);
  expect(await screen.findByText(V.summary.newer)).toBeInTheDocument();
  expect(screen.queryByText("Отличаются: 32")).toBeNull();
  expect(screen.getByText("Общих записей: 412")).toBeVisible();
  try {
    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(screen.getByText("Records in both: 412")).toBeVisible();
  } finally {
    await act(async () => {
      await i18n.changeLanguage("ru");
    });
  }
});

// --- the summary against the real answers of the service ---

const summaryOf = (over: Record<string, unknown> = {}) => ({
  crystal: LAB,
  running: null,
  done: 0,
  total: 30,
  shared: 30,
  counts: { same: 10, newer: 20, mine_newer: 0, sets_only: 0, look: 0, kept: 0, equal: 0 },
  stamp: "stamp-1",
  synced_at: "2026-12-23T09:00:00Z",
  later: false,
  last: null,
  exposes: { chats: [], catalyst: false },
  ...over,
});

const noRecords = { same: 0, newer: 0, mine_newer: 0, sets_only: 0, look: 0, kept: 0, equal: 0 };

test("a crystal with only cards keeps the result after the last changed card is sent", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  let changed = 2;
  let shared = 0;
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({
          total: shared,
          shared,
          counts: { ...noRecords, same: shared },
          documents: { changed, newer: 0, look: 0 },
        }),
      ),
    ),
    http.post("/api/v1/crystals/:id/versions", async ({ request }) => {
      sent.push(await request.json());
      changed = 0;
      return HttpResponse.json({
        action: "send_cards",
        state: "done",
        done: 2,
        total: 2,
        skipped: 0,
        changeset_id: null,
        pairing: null,
      });
    }),
  );
  const { client } = await renderWithApp(<CrystalSummary crystal={LAB} />);
  const line = "Документы изменены у вас: 2";
  expect(await screen.findByText(line)).toBeVisible();
  expect(screen.queryByText(V.title)).toBeNull();
  expect(screen.queryByText(V.summary.line_quiet)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Отправить" }));
  await waitFor(() => expect(screen.queryByText(line)).toBeNull());
  expect(screen.queryByRole("button", { name: "Отправить" })).toBeNull();
  expect(sent).toEqual([{ action: "send_cards" }]);
  const result = screen.getByText("Отправлено: 2.");
  expect(result).toHaveAttribute("role", "status");
  expect(result).toBeVisible();
  expect(screen.queryByText(V.summary.line_quiet)).toBeNull();
  shared = 1;
  refreshVersions(client);
  expect(await screen.findByText(V.summary.line_quiet)).toBeVisible();
  expect(result).toBeVisible();
  shared = 0;
  refreshVersions(client);
  await waitFor(() => expect(screen.queryByText(V.title)).toBeNull());
  expect(result).toBeVisible();
});

test("a mixed summary keeps the card actions separate from the record counts", async () => {
  const summary = summaryOf({ documents: { changed: 0, newer: 3, look: 1 } });
  server.use(http.get("/api/v1/crystals/:id/versions", () => HttpResponse.json(summary)));
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText("Документы новее в кристалле: 3")).toBeVisible();
  expect(screen.getByRole("button", { name: "Обновить" })).toBeVisible();
  expect(screen.getByText("Отличаются: 20")).toBeVisible();
  await openRows();
  expect(screen.getByText("Общих записей: 30")).toBeVisible();
  const same = screen.getByText(V.summary.same).closest(".settings__row");
  expect(same?.querySelector(".setvalue")).toHaveTextContent("10");
  expect(screen.getByText("Документы, нужно посмотреть: 1")).toBeVisible();
});

test("the quiet line is for equal records and disappears when the summary is empty", async () => {
  let shared = 1;
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(summaryOf({ shared, counts: { ...noRecords, same: shared } })),
    ),
  );
  const { client } = await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText(V.summary.line_quiet)).toBeVisible();
  shared = 0;
  refreshVersions(client);
  await waitFor(() => expect(screen.queryByText(V.title)).toBeNull());
  expect(screen.queryByText(V.summary.line_quiet)).toBeNull();
});

test.each([
  { newer: 0, line: "Записаны отдельно: 3" },
  { newer: 2, line: "Отличаются: 2" },
])("the closed line excludes equal pairs with $newer newer records", async ({ newer, line }) => {
  const counts = { same: 0, newer, mine_newer: 0, sets_only: 0, look: 0, kept: 0, equal: 3 };
  const summary = summaryOf({ shared: newer, counts });
  server.use(http.get("/api/v1/crystals/:id/versions", () => HttpResponse.json(summary)));
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect((await screen.findByText(line)).closest(".setvalue")).toBeVisible();
  await openRows();
  expect(screen.getByText(V.summary.equal)).toBeVisible();
  expect(screen.getByRole("button", { name: V.summary.pair })).toBeVisible();
});

test("pairing two independent cards keeps undo after all counts reach zero and can be repeated", async () => {
  const user = userEvent.setup();
  const pairing = "0193b7c2-0000-7000-8000-0000000c5011";
  const applied: unknown[] = [];
  const undone: unknown[] = [];
  let equal = 1;
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({
          total: 0,
          shared: 0,
          counts: { ...noRecords, equal },
          documents: { changed: 0, newer: 0, look: 0 },
          stamp: undone.length ? "stamp-2" : "stamp-1",
        }),
      ),
    ),
    http.post("/api/v1/crystals/:id/versions", async ({ request }) => {
      applied.push(await request.json());
      equal = 0;
      return HttpResponse.json({
        action: "pair_equal",
        state: "done",
        done: 1,
        total: 1,
        skipped: 0,
        changeset_id: null,
        pairing: applied.length === 1 ? pairing : "0193b7c2-0000-7000-8000-0000000c5012",
      });
    }),
    http.post("/api/v1/versions/undo", async ({ request }) => {
      undone.push(await request.json());
      equal = 1;
      return HttpResponse.json({ undone: 1, skipped: 0 });
    }),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  await openRows();
  await user.click(screen.getByRole("button", { name: V.summary.pair }));
  await waitFor(() => expect(screen.queryByText(V.title)).toBeNull());
  expect(screen.getByText("Одна запись: 1.")).toBeVisible();
  expect(screen.queryByText(V.summary.line_quiet)).toBeNull();
  await user.click(screen.getByRole("button", { name: V.act.undo }));
  const again = await screen.findByRole("button", { name: V.summary.pair });
  expect(undone).toEqual([{ pairing }]);
  expect(screen.getByText(V.done.undone)).toBeVisible();
  expect(screen.queryByRole("button", { name: V.act.undo })).toBeNull();
  await user.click(again);
  await waitFor(() => expect(screen.queryByText(V.title)).toBeNull());
  expect(applied).toEqual([
    { action: "pair_equal", stamp: "stamp-1" },
    { action: "pair_equal", stamp: "stamp-2" },
  ]);
  expect(screen.getByRole("button", { name: V.act.undo })).toBeVisible();
  expect(screen.queryByText(V.done.undone)).toBeNull();
});

test("a failed action stays visible when the refreshed summary has no rows", async () => {
  const user = userEvent.setup();
  let equal = 1;
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(summaryOf({ total: 0, shared: 0, counts: { ...noRecords, equal } })),
    ),
    http.post("/api/v1/crystals/:id/versions", () => {
      equal = 0;
      return problem(409, "version_moved");
    }),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  await openRows();
  await user.click(screen.getByRole("button", { name: V.summary.pair }));
  await waitFor(() => expect(screen.queryByText(V.title)).toBeNull());
  expect(screen.getByRole("alert")).toHaveTextContent(V.error.version_moved);
  expect(screen.queryByRole("button", { name: V.act.undo })).toBeNull();
});

test("a finished bulk run is read from the summary: its state, the skipped and one «Отменить»", async () => {
  const user = userEvent.setup();
  let undone: unknown = null;
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({
          last: {
            action: "update",
            state: "done",
            done: 18,
            skipped: 2,
            total: 20,
            changeset_id: "0193b7c2-0000-7000-8000-0000000c5001",
          },
        }),
      ),
    ),
    http.post("/api/v1/versions/undo", async ({ request }) => {
      undone = await request.json();
      return HttpResponse.json({ undone: 18, skipped: 0 });
    }),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText(/Пропущено, изменились: 2/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: V.act.undo }));
  await waitFor(() => expect(undone).toEqual({ changeset: "0193b7c2-0000-7000-8000-0000000c5001" }));
});

test("after «Обновить» the pairing shows its own result, not the earlier run", async () => {
  const user = userEvent.setup();
  Object.assign(versionsMock.summary, {
    counts: { ...versionsMock.summary.counts, equal: 3 },
    last: {
      action: "update",
      state: "done",
      done: 18,
      skipped: 0,
      total: 18,
      changeset_id: "0193b7c2-0000-7000-8000-0000000c5001",
      pairing: null,
    },
  });
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText(/Обновлено: 18/)).toBeInTheDocument();
  await openRows();
  await user.click(screen.getByRole("button", { name: V.summary.pair }));
  expect(await screen.findByText(/Одна запись: 3/)).toBeInTheDocument();
  expect(screen.queryByText(/Обновлено: 18/)).toBeNull();
});

test("a refused send reads the record again, so the next click carries the new head", async () => {
  const user = userEvent.setup();
  versionsMock.state = "mine_newer";
  const { client } = await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={vi.fn()} />,
  );
  const spy = vi.spyOn(client, "invalidateQueries");
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  const go = await within(dialog).findByRole("button", { name: V.send.do });
  await waitFor(() => expect(go).toBeEnabled());
  versionsMock.fail = "version_moved";
  await user.click(go);
  expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
  expect(spy.mock.calls.some(([f]) => (f?.queryKey as unknown[] | undefined)?.[0] === "record")).toBe(true);
});

test("a run that ended on an error is not shown as done", async () => {
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({
          last: {
            action: "update",
            state: "failed",
            done: 7,
            skipped: 0,
            total: 20,
            changeset_id: "0193b7c2-0000-7000-8000-0000000c5002",
          },
        }),
      ),
    ),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText(/Прервано ошибкой/)).toBeInTheDocument();
  expect(screen.queryByText(/^Обновлено/)).toBeNull();
});

test("the progress counts against the total fixed at the click", async () => {
  let shared = 15;
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({
          running: "update",
          total: shared,
          shared,
          counts: shared ? { ...noRecords, same: 10, newer: 5 } : noRecords,
          last: { action: "update", state: "running", done: 15, skipped: 0, total: 20, changeset_id: null },
        }),
      ),
    ),
  );
  const { client } = await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText(/15 из 20/)).toBeInTheDocument();
  expect(screen.getByText(V.title)).toBeVisible();
  shared = 0;
  refreshVersions(client);
  await waitFor(() => expect(screen.queryByText(V.title)).toBeNull());
  expect(screen.getByText(/15 из 20/)).toBeVisible();
  expect(screen.getByRole("button", { name: V.summary.stop })).toBeVisible();
});

test("a changed retired copy still opens the look list with no live records", async () => {
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(summaryOf({ total: 0, shared: 0, counts: { ...noRecords, look: 1 } })),
    ),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText("Отличаются: 1")).toBeVisible();
  await openRows();
  expect(screen.getByText(V.summary.look)).toBeVisible();
  const link = screen.getByRole("link", { name: V.summary.show });
  expect(link.getAttribute("href")).toContain("versions=look");
  expect(screen.queryByText(V.summary.line_quiet)).toBeNull();
});

test("«Показать» opens the records of this crystal", async () => {
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({
          counts: { same: 10, newer: 0, mine_newer: 0, sets_only: 0, look: 5, kept: 0, equal: 0 },
        }),
      ),
    ),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  await openRows();
  const link = await screen.findByRole("link", { name: V.summary.show });
  expect(link.getAttribute("href")).toContain(`crystal=${LAB.id}`);
});

test("the row never says «Всё совпадает.» while kept records differ", async () => {
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({
          counts: { same: 10, newer: 0, mine_newer: 0, sets_only: 0, look: 0, kept: 3, equal: 0 },
        }),
      ),
    ),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText("Отличаются: 3")).toBeInTheDocument();
  expect(screen.queryByText(V.summary.line_quiet)).toBeNull();
  expect(screen.getByRole("button", { name: V.summary.open })).toBeInTheDocument();
});

test("the bulk «Обновить» names the chats that would read the cloud text, and writes only after «ОК»", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({ exposes: { chats: [{ id: "c1", name: "Рабочий чат" }], catalyst: false } }),
      ),
    ),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  await openRows();
  await user.click(await screen.findByRole("button", { name: V.summary.update }));
  expect(await screen.findByText(/Рабочий чат/)).toBeInTheDocument();
  expect(calls("crystal")).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: M.versions.exposes_ok }));
  await waitFor(() => expect(calls("crystal")).toHaveLength(1));
});

test("after an answer the queue, its counters and every record are read again", () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, "invalidateQueries");
  refreshVersions(qc, VERSIONED);
  const keys = spy.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey[0]);
  for (const k of ["review-items", "review-item", "review-stats", "record", "versions"])
    expect(keys).toContain(k);
});

afterEach(() => {
  resetQueue();
  window.localStorage.clear();
});

test("a refused save of mine stops the merge: nothing is written, the choices stay", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  await user.click(await screen.findByRole("radio", { name: /^Анна/ }));
  const sent = waitingSave(VERSIONED, true);
  await user.click(await saveButton());
  expect(await screen.findByText("Не записалось")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(calls("merge")).toEqual([]);
  expect(onDone).not.toHaveBeenCalled();
  expect(screen.getByRole("radio", { checked: true })).toBeInTheDocument();
});

test("sending with places both changed says «Сначала объедините.» with «Объединить»", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  const onMerge = vi.fn();
  await renderWithApp(
    <SendVersion
      recordRef={VERSIONED}
      crystal={LAB}
      head={R.mine3}
      onClose={() => {}}
      onMerge={onMerge}
      onDone={vi.fn()}
    />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  expect(await within(dialog).findByText(V.send.blocked.places_open)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: V.send.merge }));
  expect(onMerge).toHaveBeenCalled();
  expect(calls("send")).toHaveLength(0);
});

test("the merge opened from the send window compares from the taken text in all three calls", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  await renderWithApp(
    <RecordPage recordRef={VERSIONED} view="versions" at={R.lab3} step="merge" base="taken" />,
    `/atom/${VERSIONED}`,
  );
  await screen.findByRole("radiogroup");
  await user.click(choice(0, /^Анна/));
  await user.click(await saveButton());
  await waitFor(() => expect(calls("merge")).toHaveLength(1));
  const sent = [...calls("merge/preview"), ...calls("merge")].map((c) => (c.body as { base?: string }).base);
  expect(sent.length).toBeGreaterThanOrEqual(3);
  expect(sent.every((b) => b === "taken")).toBe(true);
});

test("a merge opened from the versions carries no base", async () => {
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  await renderWithApp(
    <RecordPage recordRef={VERSIONED} view="versions" at={R.lab3} step="merge" />,
    `/atom/${VERSIONED}`,
  );
  await saveButton();
  await waitFor(() => expect(calls("merge/preview").length).toBeGreaterThan(0));
  expect(calls("merge/preview").every((c) => !("base" in (c.body as object)))).toBe(true);
});

test("the send window prints what leaves, each thing once", async () => {
  versionsMock.state = "mine_newer";
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={vi.fn()} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  await within(dialog).findByText(V.send.files_title);
  expect(within(dialog).getByText(V.send.changes)).toBeVisible();
  expect(dialog.querySelector(".diff ins")).toHaveTextContent("8");
  expect(dialog.querySelector(".diff del")).toHaveTextContent("6");
  expect(dialog.querySelector(".diff__slot")?.parentElement).toHaveClass("sr-only");
  expect(dialog.textContent?.match(/закалка/g)).toHaveLength(1);
  // the source page does not repeat its kind or retrieval date
  const page = within(dialog)
    .getByText(/ГОСТ 30698/)
    .closest("li") as HTMLElement;
  expect(page).not.toHaveTextContent(mainRu.review.file_kind.web);
  expect(page).not.toHaveTextContent("text/html");
  const pdf = within(dialog).getByText(/паспорт-стекла\.pdf/);
  expect(pdf.closest("li")).not.toHaveTextContent(" · PDF");
  expect(page).not.toHaveTextContent(new Date("2026-12-20T10:00:00Z").toLocaleDateString("ru"));
  expect(page).not.toHaveTextContent(/\bweb\b|2026-12-20T/);
});

test("a new title is said once in the send window: not by the short text, nor by the first paragraph", async () => {
  const change = { slot: "ru", kind: "text", added: [], removed: [] };
  const [was, now] = ["Стекло сырое", "Стекло закалённое"];
  server.use(
    http.post("/api/v1/records/:ref/versions/send/preview", () =>
      HttpResponse.json({
        crystal: LAB,
        digest: "sha256:3f1c",
        body: {},
        changes: [
          { ...change, field: "body", from: `${was}.\n\nХранить лёжа.`, to: `${now}.\n\nХранить стоя.` },
          { ...change, field: "label", from: was, to: now },
          { ...change, field: "summary_plain", from: was, to: now },
        ],
        new_tags: [],
        files: [],
        mentions: [],
        mentions_total: 0,
        blocked: null,
      }),
    ),
  );
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} label={now} crystal={LAB} head={R.mine3} onClose={() => {}} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  await within(dialog).findByText(V.send.changes);
  expect(dialog.textContent?.match(/Стекло/g)).toHaveLength(1);
  expect([...dialog.querySelectorAll(".diff ins")].at(-1)).toHaveTextContent("закалённое");
  expect(dialog).toHaveTextContent("Хранить");
  expect(dialog).toHaveTextContent("стоя");
});

test("in a suggestion the sides are «Сейчас» and its author; Ctrl+Enter goes to the open place, then saves", async () => {
  // the proposal preview answers places as the merge preview does
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(
    <JoinRows
      aim={{
        kind: "proposal",
        page: VERSIONED,
        recordRef: VERSIONED,
        item: ITEM,
        names: { mine: LAB.name, other: "Пётр" },
      }}
      label={V.act.accept}
      onDone={onDone}
    />,
  );
  await screen.findAllByRole("radiogroup");
  const names = within(screen.getAllByRole("radiogroup")[0] as HTMLElement)
    .getAllByRole("radio")
    .map((x) => x.getAttribute("aria-label") ?? "");
  expect(names[0]).toMatch(/^Сейчас/);
  expect(names[1]).toMatch(/^Пётр/);
  expect(dimmed(await saveButton(V.act.accept))).toBe(true);
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(screen.getByRole("radiogroup")).toContainElement(document.activeElement as HTMLElement);
  expect(writes()).toEqual([]);
  await user.click(choice(0, /^Пётр/));
  await user.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls("proposals")[0]?.body).toMatchObject({ choices: [{ id: "p1", take: "other" }] });
});

test("Ctrl+Enter on «Не принимать» presses it and accepts nothing", async () => {
  versionsMock.state = "suggested_other";
  await renderWithApp(<ProposalPane recordRef={CLOUD_REF} itemId={ITEM} who="Пётр" crystal={LAB.name} />);
  await saveButton(V.act.accept);
  const decline = screen.getByRole("button", { name: V.act.decline });
  act(() => decline.focus());
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]?.body).toMatchObject({ answer: "branch" });
});

test("an accepted suggestion that somebody has written over since is not called taken back", async () => {
  versionsMock.state = "suggested_other";
  server.use(
    http.post("/api/v1/changesets/:id/revert", ({ params }) =>
      HttpResponse.json({
        changeset_id: ITEM,
        reverted: String(params.id),
        retired: [],
        restored: [],
        declined: [],
        skipped: [{ ref: CLOUD_REF, why: "changed_later" }],
        links: 0,
        reopened: [],
      }),
    ),
  );
  await renderWithApp(<ProposalPane recordRef={CLOUD_REF} itemId={ITEM} who="Пётр" crystal={LAB.name} />);
  await userEvent.click(await screen.findByRole("button", { name: V.act.accept }));
  await userEvent.click(await screen.findByRole("button", { name: M.write.undo }));
  expect(await screen.findByRole("alert")).toHaveTextContent(V.done.not_undone);
  expect(screen.queryByText(M.session.undone)).toBeNull();
});

test("without questions an older server still shows the words being taken", async () => {
  Object.assign(versionsMock, { state: "apart_same", places: 0, laid: false });
  await renderWithApp(merge());
  await waitFor(() => expect(document.querySelector(".join .diff ins")).toHaveTextContent("8"));
  expect(document.querySelector(".join .diff del")).toHaveTextContent("6");
  expect(screen.queryByRole("radiogroup")).toBeNull();
  expect(screen.queryByText(/закалка/)).toBeNull();
  expect(dimmed(await saveButton())).toBe(false);
});

test("what comes without a question is named under the choices, without tags or a second text", async () => {
  versionsMock.state = "apart_same";
  const preview = mergePreview();
  const empty = { slot: null, from: null, to: null, added: [], removed: [] };
  preview.result.changes = [
    ...preview.result.changes,
    { ...empty, field: "kind", kind: "value", from: "fact", to: "note" },
    { ...empty, field: "sources", kind: "sources", added: [{ label: "Паспорт" }] },
  ];
  server.use(http.post("/api/v1/records/:ref/versions/merge/preview", () => HttpResponse.json(preview)));
  await renderWithApp(merge());
  expect(await screen.findByText("Вид · Источники")).toBeVisible();
  expect(document.querySelector(".join .diff")).toBeNull();
  expect(screen.queryByText(/закалка/)).toBeNull();
});

test("an older server still names the two parts of a deviation and the other language", async () => {
  Object.assign(versionsMock, { state: "apart_same", places: 3, laid: false });
  const preview = mergePreview();
  preview.result.payload = { kind: "deviation", body: { ru: "Скол", en: "Chip" } };
  preview.places = preview.places.map((place, i) => {
    if (i === 1) return { ...place, field: "description" };
    if (i === 2) return { ...place, slot: "en", lang: "en" };
    return place;
  });
  server.use(http.post("/api/v1/records/:ref/versions/merge/preview", () => HttpResponse.json(preview)));
  await renderWithApp(merge());
  const { failed, decided } = M.teamwork.deviation;
  for (const name of [failed, decided, `${failed} · EN`])
    expect(await screen.findByRole("radiogroup", { name })).toBeVisible();
  // what it took of the text without a question is named in the line, not printed a second time under the choices
  expect(document.querySelector(".join .diff")).toBeNull();
  expect(screen.getByText(M.review.field.body)).toBeVisible();
});

test("a server of 0.1.0a19: the places stand by their names, a text of one's own only where it is taken", async () => {
  versionsMock.state = "apart_same";
  versionsMock.places = 2;
  server.use(
    http.post("/api/v1/records/:ref/versions/merge/preview", async () =>
      HttpResponse.json({
        digest: "sha256:mock",
        base: null,
        heads: { mine: R.mine3, other: R.lab3 },
        joined: 0,
        places: [
          {
            id: "p1",
            field: "body",
            slot: "ru",
            name: null,
            lang: "ru",
            part: 2,
            own_text: true,
            base: null,
            mine: "а",
            other: "б",
            both_allowed: true,
          },
          {
            id: "p2",
            field: "properties",
            slot: "price",
            name: "Цена",
            lang: null,
            part: null,
            own_text: false,
            base: null,
            mine: "1",
            other: "2",
            both_allowed: false,
          },
          {
            id: "p3",
            field: "bib",
            slot: "issued",
            name: null,
            lang: null,
            part: null,
            own_text: false,
            base: null,
            mine: JSON.stringify({ bib: { "date-parts": [[2021]] } }),
            other: JSON.stringify({ bib: { "date-parts": [[2022]] } }),
            both_allowed: false,
          },
        ],
        result: {
          payload: {},
          changes: mergePreview().result.changes.filter((c) => c.field === "tags"),
          digest: "sha256:r",
          open: 3,
        },
        status: "draft",
        exposes: { chats: [], catalyst: false },
      }),
    ),
  );
  await renderWithApp(merge());
  const group = (name: RegExp) => within(screen.getByRole("radiogroup", { name }));
  await screen.findAllByRole("radiogroup");
  const body = within(screen.getByRole("radiogroup", { name: V.merge.what }));
  expect(body.getByRole("radio", { name: V.merge.text })).toBeInTheDocument();
  expect(screen.queryByText(/RU · строка/)).toBeNull();
  expect(screen.queryByText(/закалка/)).toBeNull();
  expect(group(/Цена$/).queryByRole("radio", { name: V.merge.text })).toBeNull();
  // a value of the bibliography is read as words, not as it lies in the record
  const year = screen.getByRole("radio", { name: /^Анна\. 2022/ });
  expect(year).not.toBeChecked();
});

// --- names ---

test("a program with no known person is named by its model, never «вы»; «вы» only with no name and no program", () => {
  const t = ((k: string) => (k === "versions.you" ? "вы" : k)) as never;
  const program = {
    name: null,
    others: false,
    agent: "model:claude-code",
    observed_model: "claude-opus-5-6",
    effort: "xhigh",
  };
  expect(personName(t, program as never)).not.toBe("вы");
  expect(personName(t, program as never)).toMatch(/Opus/);
  expect(personName(t, { name: null, others: false, agent: null } as never)).toBe("вы");
});

test("the «агент» tooltip holds only the model; with an unknown model there is none", async () => {
  const { container: known } = await renderWithApp(
    <Author name="Анна" agent="model:claude-code" model="claude-opus-5-6" effort="xhigh" lang="ru" />,
  );
  expect(known.querySelector(".author__ai")?.getAttribute("data-tip")).toMatch(/Opus/);
  const { container: unknown } = await renderWithApp(
    <Author name="Анна" agent="model:claude-code" lang="ru" />,
  );
  expect(unknown.querySelector(".author__ai")?.hasAttribute("data-tip")).toBe(false);
});
