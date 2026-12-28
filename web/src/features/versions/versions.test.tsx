// The first promise of the versions of a record: no own text is lost, changed or sent without a click. The strip,
// the merge step, sending and the crystal summary against the mocks of the contract (mocks/versions.ts).

import { QueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { refreshVersions } from "../../api/queries/versions";
import mainRu from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import {
  CLOUD_REF,
  ITEM,
  LAB,
  R,
  recordVersions,
  resultDigest,
  VERSIONED,
  versionsMock,
} from "../../mocks/versions";
import { renderWithApp } from "../../test/render";
import { waitingSave } from "../../test/waitingSave";
import { Author } from "../../ui/Author";
import { RecordPage } from "../record/RecordPage";
import { flushAll, resetQueue } from "../write/submitQueue";
import { CrystalSummary } from "./CrystalSummary";
import ru from "./i18n/ru.json";
import { MergeStep } from "./MergeStep";
import { SendVersion } from "./SendVersion";
import { stripShown } from "./VersionBar";
import { VersionsView } from "./VersionsView";
import { personName, personSpoken } from "./words";

const V = ru.versions;
const M = mainRu;
const calls = (path: string) => versionsMock.calls.filter((c) => c.path === path);
/** Nothing that writes a text was asked of the service. */
const WRITES = ["take", "merge", "keep", "own", "send", "proposals", "different", "crystal"];
const writes = () => versionsMock.calls.filter((c) => WRITES.includes(c.path));

// --- the strip ---

test("no other version: no strip and nothing asked", async () => {
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: V.title })).toBeNull();
  expect(writes()).toEqual([]);
});

test("newer in the cloud: the strip says who and where, and nothing changes until a click", async () => {
  versionsMock.state = "newer";
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  expect(strip).toHaveTextContent("Анна");
  expect(within(strip).getByRole("button", { name: V.strip.update })).toBeInTheDocument();
  expect(writes()).toEqual([]);
});

test("no common text proven (state unknown): «Сравнить» is the one action, never «Обновить»", async () => {
  versionsMock.state = "unknown";
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  expect(
    within(strip)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual([V.strip.compare]);
  expect(within(strip).queryByRole("button", { name: V.strip.update })).toBeNull();
  expect(strip).not.toHaveTextContent("[object Object]");
  expect(writes()).toEqual([]);
});

test("«Обновить мою» takes the cloud head over my current revision and offers one undo", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  await user.click(within(strip).getByRole("button", { name: V.strip.update }));
  await waitFor(() => expect(calls("take")).toHaveLength(1));
  expect(calls("take")[0]?.body).toMatchObject({ revision: R.lab3 });
  const done = await screen.findByText(V.done.take);
  await user.click(within(done).getByRole("button", { name: V.act.undo }));
  await waitFor(() => expect(calls("undo")).toHaveLength(1));
  expect(calls("undo")[0]?.body).toMatchObject({ changeset: expect.any(String) });
});

test("«Оставить мою» only answers; my text is not sent and not changed", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  await user.click(within(strip).getByRole("button", { name: V.strip.keep }));
  await waitFor(() => expect(calls("keep")).toHaveLength(1));
  expect(writes().map((c) => c.path)).toEqual(["keep"]);
});

test("a cloud record out of use: the strip says why and names the one in its place", async () => {
  versionsMock.state = "retired";
  versionsMock.retired = { status: "superseded", into: { ref: CLOUD_REF, label: "Новый порядок" } };
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  expect(strip).toHaveTextContent("запись заменена: «Новый порядок». Ваша осталась.");
  expect(within(strip).getByRole("link", { name: "«Новый порядок»" })).toBeInTheDocument();
});

test("«Отклонить и мою» asks first and rejects my record through the review", async () => {
  const user = userEvent.setup();
  versionsMock.state = "retired";
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/review/enqueue", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ item_id: ITEM });
    }),
    http.post("/api/v1/review/items/:id/resolve", async ({ request, params }) => {
      asked.push({ id: params.id, ...((await request.json()) as object) });
      return HttpResponse.json({ verification_id: ITEM, status: "rejected", queued: [] });
    }),
  );
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  expect(strip).toHaveTextContent("запись отклонена. Ваша осталась.");
  await user.click(within(strip).getByRole("button", { name: V.strip.reject }));
  expect(within(strip).getByText(V.strip.reject_ask)).toBeInTheDocument();
  expect(asked).toEqual([]);
  await user.click(within(strip).getByRole("button", { name: V.strip.reject_yes }));
  expect(await screen.findByText(V.done.reject)).toBeInTheDocument();
  expect(asked).toEqual([
    { ref: VERSIONED, reason: "audit" },
    { id: ITEM, outcome: "refuted" },
  ]);
});

test("after «Оставить мою» there is no strip, only a dot on the versions icon", () => {
  const base = {
    total: 2,
    dot: true,
    can: { update: true, merge: false, keep: false, send: false, own: false, compare: true },
    send_off: null,
  };
  const other = { state: "newer", kept: true, mine: false } as never;
  expect(stripShown({ ...base, other } as never)).toBe(false);
  expect(stripShown({ ...base, other: { state: "newer", kept: false, mine: false } } as never)).toBe(true);
  // a reader never sees «mine newer»: there is nothing to do
  expect(
    stripShown({
      ...base,
      send_off: "reader",
      other: { state: "mine_newer", kept: false, mine: false },
    } as never),
  ).toBe(false);
});

// --- the merge step ---

const merge = (onDone = vi.fn()) => (
  <MergeStep
    aim={{ kind: "merge", recordRef: VERSIONED, other: R.lab3, otherName: "Лаборатория" }}
    crystal={LAB.name}
    onDone={onDone}
  />
);

test("merge: nothing is chosen for me and saving waits until every place is chosen", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 2;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  const save = await screen.findByRole("button", { name: V.merge.save });
  expect(screen.queryAllByRole("radio", { checked: true })).toHaveLength(0);
  expect(save).toBeDisabled();
  const groups = screen.getAllByRole("radiogroup");
  expect(groups).toHaveLength(2);
  await user.click(
    within(groups[0] as HTMLElement).getByRole("radio", { name: new RegExp(`^${V.merge.mine}`) }),
  );
  expect(save).toBeDisabled();
  await user.click(within(groups[1] as HTMLElement).getByRole("radio", { name: /^Лаборатория/ }));
  // the result is asked again with the choices before it can be saved
  await waitFor(() => expect(save).toBeEnabled());
  expect(calls("merge/preview").at(-1)?.body).toMatchObject({ digest: "sha256:mock" });
  expect(writes()).toEqual([]);
  await user.click(save);
  await waitFor(() => expect(onDone).toHaveBeenCalled());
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

test("merge without a proven base: every difference is a place, saving carries the digest", async () => {
  const user = userEvent.setup();
  versionsMock.state = "unknown";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  expect(await screen.findByText(V.merge.no_base)).toBeInTheDocument();
  const save = screen.getByRole("button", { name: V.merge.save });
  expect(save).toBeDisabled();
  await user.click(within(screen.getByRole("radiogroup")).getByRole("radio", { name: /^Лаборатория/ }));
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls("merge")[0]?.body).toMatchObject({
    digest: resultDigest(1),
    choices: [{ id: "p1", take: "other" }],
  });
});

test("merge: a version that moved writes nothing and keeps the choices that still fit", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  const group = await screen.findByRole("radiogroup");
  await user.click(within(group).getByRole("radio", { name: new RegExp(`^${V.merge.mine}`) }));
  await waitFor(() => expect(screen.getByRole("button", { name: V.merge.save })).toBeEnabled());
  const before = calls("merge/preview").length;
  versionsMock.fail = "version_moved";
  await user.click(screen.getByRole("button", { name: V.merge.save }));
  expect(await screen.findByRole("alert")).toHaveTextContent(V.merge.moved);
  expect(onDone).not.toHaveBeenCalled();
  // the places were read again and my choice is still there
  await waitFor(() => expect(calls("merge/preview").length).toBeGreaterThan(before));
  expect(within(screen.getByRole("radiogroup")).getByRole("radio", { checked: true })).toBeInTheDocument();
});

test("merge: a refused result says so next to the buttons and reads the places again", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  await renderWithApp(merge(vi.fn()));
  const group = await screen.findByRole("radiogroup");
  const before = calls("merge/preview").length;
  // the second preview (with the choice) finds the text moved
  versionsMock.fail = "version_moved";
  await user.click(within(group).getByRole("radio", { name: /^Лаборатория/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent(V.merge.moved);
  await waitFor(() => expect(calls("merge/preview").length).toBeGreaterThan(before));
});

test("merge: a failed save leaves the step open with the choices", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  const group = await screen.findByRole("radiogroup");
  await user.click(within(group).getByRole("radio", { name: /^Лаборатория/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: V.merge.save })).toBeEnabled());
  versionsMock.fail = "template_check";
  await user.click(screen.getByRole("button", { name: V.merge.save }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(onDone).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: V.merge.save })).toBeEnabled());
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
  expect(await within(dialog).findByText("Новые теги: #закалка")).toBeInTheDocument();
  // who will see it stands before what changes
  const seen = within(dialog).getByText(V.send.seen_by.replace("{{crystal}}", LAB.name));
  const changes = within(dialog).getByText(V.send.changes);
  expect(seen.compareDocumentPosition(changes)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(within(dialog).getByText(V.send.files_title)).toBeInTheDocument();
  expect(within(dialog).getByText("паспорт-стекла.pdf")).toBeInTheDocument();
  // a page shows its name, its kind and its address, as in the publish window
  const page = within(dialog).getByText(/ГОСТ 30698/);
  expect(page).toHaveTextContent("ГОСТ 30698 · страница · получено:");
  expect(page).toHaveTextContent("https://example.org/gost-30698");
  expect(dialog).not.toHaveTextContent("[object Object]");
  expect(within(dialog).getByText(/Мой черновик/)).toBeInTheDocument();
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
  const summary = await screen.findByRole("region", {
    name: V.summary.title.replace("{{crystal}}", LAB.name),
  });
  expect(within(summary).getByText(V.summary.newer)).toBeInTheDocument();
  expect(within(summary).getByText(V.summary.sets_only)).toBeInTheDocument();
  expect(within(summary).queryByText(V.summary.kept)).toBeNull();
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
  expect(await screen.findByText(/Новее: 20\..*Посмотреть: 5\./)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: V.summary.open }));
  expect(await screen.findByText(V.summary.newer)).toBeInTheDocument();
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

test("«Вернуть» is offered beside «Взять эту» and «Объединить» when the service gives it", async () => {
  versionsMock.state = "newer";
  await renderWithApp(<VersionsView recordRef={VERSIONED} at={R.lab2} />, `/atom/${VERSIONED}`);
  expect(await screen.findByRole("button", { name: V.act.restore })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: V.act.take })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: V.act.merge })).toBeInTheDocument();
});

test("the version of Catalyst says what he did at the words of the note", async () => {
  versionsMock.state = "newer";
  versionsMock.obeyed = true;
  await renderWithApp(<VersionsView recordRef={VERSIONED} />, `/atom/${VERSIONED}`);
  const row = await screen.findByRole("option", { name: /Каталист: связь, теги/ });
  expect(row.querySelector(".vrow__meta")).toHaveTextContent("Каталист: связь, теги, 19 дек.");
});

test("a quote of a record written once shows its text above «Других версий нет.»", async () => {
  versionsMock.single = true;
  await renderWithApp(<VersionsView recordRef={VERSIONED} atN={1} />, `/atom/${VERSIONED}`);
  expect(await screen.findByText(V.single)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: V.whole })).toHaveAttribute("aria-expanded", "true");
  // drawn as on the record page: a heading of the text is a heading, not «## …»
  expect(await screen.findByRole("heading", { name: "Суть источника" })).toBeInTheDocument();
  expect(document.querySelector(".vpane")).not.toHaveTextContent("## ");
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
  server.use(
    http.get("/api/v1/crystals/:id/versions", () =>
      HttpResponse.json(
        summaryOf({
          running: "update",
          counts: { same: 10, newer: 5, mine_newer: 0, sets_only: 0, look: 0, kept: 0, equal: 0 },
          last: { action: "update", state: "running", done: 15, skipped: 0, total: 20, changeset_id: null },
        }),
      ),
    ),
  );
  await renderWithApp(<CrystalSummary crystal={LAB} />);
  expect(await screen.findByText(/15 из 20/)).toBeInTheDocument();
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
  expect(await screen.findByText(/Оставлены свои: 3/)).toBeInTheDocument();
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

// --- the versions screen ---

test("«Взять эту» on a cloud dot names the chats that read only my crystal, from the line of that dot", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  // only the cloud line names the chat: my own record (the opened one) names nobody
  versionsMock.lineExposes = CHAT;
  await renderWithApp(<VersionsView recordRef={VERSIONED} at={R.lab3} />, `/atom/${VERSIONED}`);
  await user.click(await screen.findByRole("button", { name: V.act.take }));
  expect(await screen.findByText(/Рабочий чат/)).toBeInTheDocument();
  expect(calls("take")).toHaveLength(0);
  // «Отмена» writes nothing
  await user.click(screen.getByRole("button", { name: M.versions.cancel }));
  expect(calls("take")).toHaveLength(0);
  await user.click(await screen.findByRole("button", { name: V.act.take }));
  await user.click(await screen.findByRole("button", { name: M.versions.exposes_ok }));
  await waitFor(() => expect(calls("take")).toHaveLength(1));
});

afterEach(resetQueue);

test("«Вернуть» lets my save that still waits go first and goes over the revision it made", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  await serveCloudPage();
  const address = `/api/v1/records/${encodeURIComponent(CLOUD_REF)}`;
  const page = await (await fetch(`${location.origin}${address}`)).json();
  const sent = waitingSave(CLOUD_REF);
  server.use(http.get(address, () => HttpResponse.json({ ...page, revision: 3 + sent.length })));
  await renderWithApp(<VersionsView recordRef={VERSIONED} at={R.lab2} />, `/atom/${VERSIONED}`);
  await user.click(await screen.findByRole("button", { name: V.act.restore }));
  await waitFor(() => expect(sent).toHaveLength(1));
  // «Вернуть» has a time to undo of its own
  await waitFor(() => {
    flushAll();
    expect(sent).toHaveLength(2);
  });
  expect(sent[1]).toMatchObject({ base_revision: 4, restore_revision: 2 });
});

test("a refused save of mine stops «Взять эту»: nothing is written past it", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  const sent = waitingSave(VERSIONED, true);
  await renderWithApp(<VersionsView recordRef={VERSIONED} at={R.lab3} />, `/atom/${VERSIONED}`);
  await user.click(await screen.findByRole("button", { name: V.act.take }));
  expect(await screen.findByText("Не записалось, текст у вас")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(calls("take")).toEqual([]);
});

test("a refused save of mine stops «Обновить мою» of the strip too", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  const sent = waitingSave(VERSIONED, true);
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  await user.click(within(strip).getByRole("button", { name: V.strip.update }));
  expect(await screen.findByText("Не записалось, текст у вас")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(calls("take")).toEqual([]);
});

test("a refused save of mine stops the merge: nothing is written, the choices stay", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  await user.click(await screen.findByRole("radio", { name: /^Лаборатория/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: V.merge.save })).toBeEnabled());
  const sent = waitingSave(VERSIONED, true);
  await user.click(screen.getByRole("button", { name: V.merge.save }));
  expect(await screen.findByText("Не записалось, текст у вас")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(calls("merge")).toEqual([]);
  expect(onDone).not.toHaveBeenCalled();
  expect(screen.getByRole("radio", { checked: true })).toBeInTheDocument();
});

/** The cloud record's page as the service answers it (the shared mock serves only my record's page). */
async function serveCloudPage() {
  const mine = await (
    await fetch(`${location.origin}/api/v1/records/${encodeURIComponent(VERSIONED)}`)
  ).json();
  server.use(
    http.get(`/api/v1/records/${encodeURIComponent(CLOUD_REF)}`, () =>
      HttpResponse.json({ ...mine, ref: CLOUD_REF, crystal: LAB, versions: recordVersions(CLOUD_REF) }),
    ),
  );
}
const CHAT = { chats: [{ id: "c1", name: "Рабочий чат" }], catalyst: false };

test("«Своя версия» on a cloud line names the chats; nothing is written before «Взять» or after «Отмена»", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  versionsMock.ownMissing = true;
  versionsMock.lineExposes = CHAT;
  await serveCloudPage();
  await renderWithApp(<VersionsView recordRef={CLOUD_REF} at={R.lab3} />, `/atom/${CLOUD_REF}`);
  await user.click(await screen.findByRole("button", { name: V.act.own }));
  expect(await screen.findByText(/Рабочий чат/)).toBeInTheDocument();
  expect(calls("own")).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: M.versions.cancel }));
  expect(calls("own")).toHaveLength(0);
  await user.click(await screen.findByRole("button", { name: V.act.own }));
  await user.click(await screen.findByRole("button", { name: M.versions.exposes_ok }));
  await waitFor(() => expect(calls("own")).toHaveLength(1));
});

/** The page of the record the address names. */
function ByAddress() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  return <RecordPage recordRef={decodeURIComponent(path.split("/").pop() ?? "")} view="human" />;
}

test("«Своя версия» in the record menu asks in Russian first; the own record opens with its editor (spec-28 live-6)", async () => {
  const user = userEvent.setup();
  versionsMock.ownMissing = true;
  versionsMock.exposes = CHAT;
  await serveCloudPage();
  const { router } = await renderWithApp(<ByAddress />, `/atom/${CLOUD_REF}`);
  await user.click(await screen.findByRole("button", { name: mainRu.record.more }));
  await user.click(await screen.findByRole("menuitem", { name: mainRu.version.menu_own }));
  expect(await screen.findByText(/Рабочий чат/)).toBeInTheDocument();
  expect(screen.getByText(/Текст увидят/)).toBeInTheDocument();
  expect(calls("own")).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: M.versions.cancel }));
  expect(calls("own")).toHaveLength(0);
  await user.click(await screen.findByRole("button", { name: mainRu.record.more }));
  await user.click(await screen.findByRole("menuitem", { name: mainRu.version.menu_own }));
  await user.click(await screen.findByRole("button", { name: M.versions.exposes_ok }));
  await waitFor(() => expect(calls("own")).toHaveLength(1));
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${VERSIONED}`));
  expect(await screen.findByRole("textbox", { name: M.edit.title })).toBeInTheDocument();
  expect(screen.getByText(new RegExp(`^${M.version.own_made}`))).toBeInTheDocument();
});

test("a revision the record does not have is said, not replaced by another text", async () => {
  versionsMock.state = "newer";
  await renderWithApp(<VersionsView recordRef={VERSIONED} atN={99} />, `/atom/${VERSIONED}`);
  expect(await screen.findByText(V.not_here)).toBeInTheDocument();
});

test("sending with places both changed says «Сначала объедините.» and offers «Объединить»", async () => {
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
  await user.click(within(dialog).getByRole("button", { name: V.act.merge }));
  expect(onMerge).toHaveBeenCalled();
  expect(calls("send")).toHaveLength(0);
});

test("the merge opened from the send window compares from the taken text in all three calls", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  await renderWithApp(
    <VersionsView recordRef={VERSIONED} at={R.lab3} step="merge" base="taken" />,
    `/atom/${VERSIONED}`,
  );
  const save = await screen.findByRole("button", { name: V.merge.save });
  await user.click(within(screen.getByRole("radiogroup")).getByRole("radio", { name: /^Лаборатория/ }));
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  await waitFor(() => expect(calls("merge")).toHaveLength(1));
  const sent = [...calls("merge/preview"), ...calls("merge")].map((c) => (c.body as { base?: string }).base);
  expect(sent.length).toBeGreaterThanOrEqual(3);
  expect(sent.every((b) => b === "taken")).toBe(true);
});

test("a merge opened from the dots carries no base", async () => {
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  await renderWithApp(<VersionsView recordRef={VERSIONED} at={R.lab3} step="merge" />, `/atom/${VERSIONED}`);
  await screen.findByRole("button", { name: V.merge.save });
  await waitFor(() => expect(calls("merge/preview").length).toBeGreaterThan(0));
  expect(calls("merge/preview").every((c) => !("base" in (c.body as object)))).toBe(true);
});

test("the send window prints the text that leaves", async () => {
  versionsMock.state = "mine_newer";
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={vi.fn()} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  expect(await within(dialog).findByText(V.send.text)).toBeInTheDocument();
  // a file leaves with its kind and date of retrieval: each is printed in plain words, no codes
  const page = within(dialog)
    .getByText(/ГОСТ 30698/)
    .closest("li") as HTMLElement;
  expect(page).toHaveTextContent(mainRu.review.file_kind.web);
  expect(page).not.toHaveTextContent("text/html");
  expect(
    within(dialog)
      .getByText(/паспорт-стекла\.pdf/)
      .closest("li"),
  ).toHaveTextContent("паспорт-стекла.pdf · PDF");
  expect(page).toHaveTextContent(new Date("2026-12-20T10:00:00Z").toLocaleDateString("ru"));
  expect(page).not.toHaveTextContent(/\bweb\b|2026-12-20T/);
});

test("in a suggestion the sides are «Сейчас» and its author, and places carry their names", async () => {
  // the proposal preview answers places as the merge preview does
  versionsMock.state = "apart_same";
  versionsMock.places = 2;
  await renderWithApp(
    <MergeStep
      aim={{ kind: "proposal", recordRef: VERSIONED, item: ITEM, otherName: "Пётр" }}
      crystal={LAB.name}
      onDone={vi.fn()}
    />,
  );
  const groups = await screen.findAllByRole("radiogroup");
  const first = groups[0] as HTMLElement;
  expect(within(first).getByRole("radio", { name: new RegExp(`^${V.merge.now}`) })).toBeInTheDocument();
  expect(within(first).getByRole("radio", { name: /^Пётр/ })).toBeInTheDocument();
  expect(within(first).queryByRole("radio", { name: new RegExp(`^${V.merge.mine}`) })).toBeNull();
});

test("«Написать самому» is offered only where the place takes a written text", async () => {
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
            field: "text",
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
        ],
        result: { payload: {}, changes: [], digest: "sha256:r", open: 2 },
        status: "draft",
        exposes: { chats: [], catalyst: false },
      }),
    ),
  );
  await renderWithApp(merge());
  const groups = await screen.findAllByRole("radiogroup");
  expect(within(groups[0] as HTMLElement).getByRole("radio", { name: V.merge.text })).toBeInTheDocument();
  expect(within(groups[1] as HTMLElement).queryByRole("radio", { name: V.merge.text })).toBeNull();
  expect(screen.getAllByText(/Цена/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/RU · строка 2/).length).toBeGreaterThan(0);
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
  expect(personSpoken(t, program as never, "ru")).toBe(personName(t, program as never));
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

test("in a suggestion «Сравнить» opens the suggested text and names its author", async () => {
  const user = userEvent.setup();
  versionsMock.state = "suggested_other";
  const { router } = await renderWithApp(
    <RecordPage recordRef={VERSIONED} view="human" />,
    `/atom/${VERSIONED}`,
  );
  const strip = await screen.findByRole("region", { name: V.title });
  expect(strip).toHaveTextContent("Пётр");
  await user.click(within(strip).getByRole("button", { name: V.strip.compare }));
  await waitFor(() => expect(JSON.stringify(router.state.location.search)).toContain(R.proposal));
});

test("others wrote after a suggestion began: «Объединить» opens its own merge", async () => {
  const user = userEvent.setup();
  versionsMock.state = "suggested_other";
  versionsMock.since = true;
  await renderWithApp(<VersionsView recordRef={VERSIONED} at={R.proposal} />, `/atom/${VERSIONED}`);
  const merge = await screen.findByRole("button", { name: V.act.merge });
  expect(screen.queryByRole("button", { name: V.act.accept })).toBeNull();
  await user.click(merge);
  await waitFor(() => expect(calls("proposals/preview")).toHaveLength(1));
  expect(calls("merge/preview")).toEqual([]);
});

test("a suggestion that was not accepted waits again after «Отменить»", async () => {
  const user = userEvent.setup();
  versionsMock.state = "suggested_other";
  await renderWithApp(<VersionsView recordRef={VERSIONED} at={R.proposal} />, `/atom/${VERSIONED}`);
  await user.click(await screen.findByRole("button", { name: V.act.branch }));
  const done = await screen.findByText(V.done.branch);
  await user.click(within(done).getByRole("button", { name: V.act.undo }));
  expect(await screen.findByText(V.done.undone)).toBeInTheDocument();
  expect(calls("proposals").map((c) => c.body)).toEqual([{ answer: "branch" }, { answer: "reopen" }]);
  expect(versionsMock.declined).toBe(false);
});

test("an accepted suggestion is taken back by the changeset of its merge", async () => {
  const user = userEvent.setup();
  versionsMock.state = "suggested_other";
  const reverted: string[] = [];
  server.use(
    http.post("/api/v1/changesets/:id/revert", ({ params }) => {
      reverted.push(String(params.id));
      return HttpResponse.json({
        changeset_id: ITEM,
        reverted: String(params.id),
        retired: [],
        restored: [CLOUD_REF],
        declined: [],
        skipped: [],
        links: 0,
        reopened: [CLOUD_REF],
      });
    }),
  );
  await renderWithApp(<VersionsView recordRef={VERSIONED} at={R.proposal} />, `/atom/${VERSIONED}`);
  await user.click(await screen.findByRole("button", { name: V.act.accept }));
  const step = await screen.findByRole("region", { name: V.merge.title });
  await user.click(within(step).getByRole("button", { name: V.act.accept }));
  const done = await screen.findByText(V.done.accept);
  await user.click(within(done).getByRole("button", { name: V.act.undo }));
  await waitFor(() => expect(reverted).toHaveLength(1));
  expect(calls("undo")).toEqual([]);
});

// --- quote links: every link opens the dot its address names ---

/** The page as the route draws it: the record and ?revision= from the address. */
function Quoted() {
  const loc = useRouterState({ select: (s) => s.location });
  const ref = decodeURIComponent(loc.pathname.split("/").pop() ?? "");
  const n = Number((loc.search as { revision?: unknown }).revision) || undefined;
  return <RecordPage recordRef={ref} view="versions" revision={n} />;
}

test("a second quote of the same record with another number opens that revision", async () => {
  versionsMock.state = "newer";
  const { router } = await renderWithApp(<Quoted />, `/atom/${VERSIONED}?revision=2`);
  expect(await screen.findByRole("heading", { level: 2, name: /^Моя 2/ })).toBeInTheDocument();
  await act(() => router.history.push(`/atom/${VERSIONED}?revision=1`));
  expect(await screen.findByRole("heading", { level: 2, name: /^Моя 1/ })).toBeInTheDocument();
  expect(screen.queryByText(V.not_here)).toBeNull();
});

test("a quote of another record opens its revision, nothing of the first one stays", async () => {
  versionsMock.state = "newer";
  // the cloud record's page, as the service answers it (the shared mock has only my record's page)
  const mine = await (
    await fetch(`${location.origin}/api/v1/records/${encodeURIComponent(VERSIONED)}`)
  ).json();
  server.use(
    http.get(`/api/v1/records/${encodeURIComponent(CLOUD_REF)}`, () =>
      HttpResponse.json({ ...mine, ref: CLOUD_REF, crystal: LAB }),
    ),
  );
  const { router } = await renderWithApp(<Quoted />, `/atom/${VERSIONED}?revision=1`);
  expect(await screen.findByRole("heading", { level: 2, name: /^Моя 1/ })).toBeInTheDocument();
  await act(() => router.history.push(`/atom/${CLOUD_REF}?revision=2`));
  expect(
    await screen.findByRole("heading", { level: 2, name: new RegExp(`^${LAB.name} 2`) }),
  ).toBeInTheDocument();
  expect(screen.queryByText(V.not_here)).toBeNull();
});
