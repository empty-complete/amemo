// The history of a record as one reads it (FINAL 6): the column is the chosen version, its row says whose it is, and
// every deed says what becomes of the text, goes over the true head and can be taken back, the taking back too.
import { useRouterState } from "@tanstack/react-router";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import mainRu from "../../i18n/ru.json";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { CLOUD_REF, ITEM, LAB, R, VERSIONED, versionsMock } from "../../mocks/versions";
import { watchPlays } from "../../test/played";
import { renderWithApp } from "../../test/render";
import { type Sent, waitingSave } from "../../test/waitingSave";
import pageRu from "../record/i18n/ru.json";
import { RecordPage } from "../record/RecordPage";
import { flushAll, resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import ru from "./i18n/ru.json";
import { joinKey } from "./kept";
import { Who } from "./Who";

const V = ru.versions;
const P = pageRu.page;
const LINK = V.act.copy_link;
const LAB_NAME = { crystal: LAB.name };
const say = (text: string, values: Record<string, string>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? "");

const calls = (path: string) => versionsMock.calls.filter((c) => c.path === path);
/** What the service was asked to write. */
const WRITES = ["take", "merge", "keep", "own", "send", "proposals", "different"];
const writes = () => versionsMock.calls.filter((c) => WRITES.includes(c.path));

/** The page as the route draws it: the record, and the version its address names. */
function Page() {
  const { pathname, search } = useRouterState({ select: (s) => s.location });
  const asked = search as { view?: "versions"; at?: string; revision?: number };
  return (
    <>
      <RecordPage recordRef={decodeURIComponent(pathname.split("/").pop() ?? "")} {...asked} />
      <UndoToasts />
    </>
  );
}
const open = (search = "?view=versions", ref = VERSIONED) => renderWithApp(<Page />, `/atom/${ref}${search}`);

const row = (id: string) =>
  screen.findByRole("button", { name: (_, el) => (el as HTMLElement).dataset.version === id });
const chosen = async (id: string) =>
  await waitFor(() =>
    expect(document.querySelector('.vs [aria-current="true"]')).toHaveAttribute("data-version", id),
  );
/** The same, and an old one stands in the column: «⋯» is its own by then. */
const stands = async (id: string) => {
  await chosen(id);
  await waitFor(() => expect(document.querySelector(".rec__col > .vline")).not.toBeNull());
};
/** What is marked in the column: «-часто», «+почти всегда». */
const marks = () =>
  [...document.querySelectorAll(".rec__col ins, .rec__col del")].map(
    (x) => `${x.tagName === "DEL" ? "-" : "+"}${x.textContent}`,
  );
const named = () => [...document.querySelectorAll(".rec__col .vline .smallbtn")].map((x) => x.textContent);
const press = async (name: string | RegExp) =>
  await userEvent.click(await screen.findByRole("button", { name }));
const pick = async (name: string) => await userEvent.click(await screen.findByRole("menuitem", { name }));
/** The button of the toast with these words. */
const back = async (toast: string, button: string) => {
  const line = (await screen.findByText(toast)).closest<HTMLElement>(".undo");
  await userEvent.click(within(line as HTMLElement).getByRole("button", { name: button }));
};

afterEach(() => {
  resetQueue();
  window.localStorage.clear();
  document.getElementById("main")?.remove();
});

test("V opens my present text, «Есть другой текст» opens the other one; nothing is written", async () => {
  versionsMock.state = "newer";
  const { router } = await open("");
  await screen.findByRole("button", { name: P.other_text });
  await userEvent.keyboard("[KeyV]");
  await chosen(R.mine3);
  // the text of today needs no address of its own, and its deeds are those of the record
  expect(router.state.location.search).toEqual({});
  expect(await row(R.mine3)).toHaveTextContent(V.now);
  await waitFor(() => expect(marks()).toEqual(["-иногда", "+часто"]));
  expect(named()).toEqual([]);
  // what the rows say is not said again over them
  expect(screen.queryByRole("button", { name: P.other_text })).toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: /^5 версий/ })).toBeNull();
  await press(P.other_text);
  await chosen(R.lab3);
  expect(router.state.location.search).toEqual({ view: "versions", at: R.lab3 });
  expect(writes()).toEqual([]);
});

test("another text in a second crystal: the grey line opens the rows of the other crystals", async () => {
  const kin = { crystal: LAB.id, crystal_name: "Склад", same: false, folded: false, apart: false };
  const family = [{ ...kin, record: VERSIONED, found: "id" }];
  Object.assign(versionsMock, { state: "newer", ownMissing: true, family });
  const { router } = await open("", CLOUD_REF);
  await press(P.other_text);
  const there = await screen.findByRole("button", { name: `${V.elsewhere} 1` });
  expect(there).toHaveAttribute("aria-expanded", "true");
  await waitFor(() => expect(there).toHaveFocus());
  expect(screen.getByText("Склад")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: V.act.one })).toBeInTheDocument();
  expect(router.state.location.search).toEqual({ view: "versions", step: "elsewhere" });
  expect(writes()).toEqual([]);
});

test("a proposal is named in the grey line and opens with its author; my text stays the first one", async () => {
  versionsMock.state = "suggested_other";
  await open("");
  await press("Пётр предлагает правку");
  await chosen(R.proposal);
  expect(await row(R.proposal)).toHaveTextContent(V.proposes);
});

test("one version: the grey line says nothing of it, and an old address shows its row", async () => {
  const { router } = await open("");
  expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /верси/ })).toBeNull();
  await act(() => router.history.push(`/atom/${VERSIONED}?revision=1`));
  await chosen(R.shared);
  expect(await screen.findByRole("heading", { name: "Суть источника" })).toBeInTheDocument();
});

test("a row says who, when, the code, and one word when there is something to say", async () => {
  Object.assign(versionsMock, { state: "newer", technical: true, connection: "offline" });
  const change = { action: "set", before: "note", after: "fact", revision: 2, agent: "person:anna" };
  const kind = {
    ref: VERSIONED,
    kind: "fact",
    revision: 3,
    status: "draft",
    pin: null,
    history: [{ ...change, at: "2026-12-19T09:00:00Z" }],
    proposals: [],
    can_change: true,
  };
  server.use(http.get("/api/v1/records/:ref/kind", () => HttpResponse.json(kind)));
  await open();
  const cloud = await row(R.lab3);
  expect(cloud).toHaveTextContent("Анна");
  expect(cloud).toHaveTextContent(R.lab3.slice(-7));
  expect(cloud).toHaveTextContent(/Лаборатория, данные от 23 дек/);
  expect(await row(R.shared)).toHaveTextContent(V.event.created);
  expect(await screen.findByText(say(V.event.kind, { kind: "Факт" }))).toBeInTheDocument();
  // the update of amemo is no version: it stands under a line of its own
  expect(document.querySelector(`[data-version="${R.service}"]`)).toBeNull();
  expect(screen.queryByText(V.other.update)).toBeNull();
  await press(new RegExp(`^${V.others_line}`));
  expect(await screen.findByText(V.other.update)).toBeInTheDocument();
});

test("the version of Catalyst says what he did at the words of the note", async () => {
  Object.assign(versionsMock, { state: "newer", obeyed: true });
  await open();
  expect(await row(R.mine2)).toHaveTextContent(/^Каталист19 дек\..*Связь, теги/);
});

test("a bad signature explains what changed under the mark of that version", async () => {
  Object.assign(versionsMock, { state: "newer", badSign: true });
  await open();
  const bad = await row(R.mine2);
  expect(bad).toHaveTextContent(P.signature);
  expect(bad).toHaveAccessibleName(new RegExp(V.after_sign));
  const sign = bad.querySelector(".infotip") as HTMLElement;
  expect(sign.querySelector("[role=tooltip]")).toHaveTextContent(V.after_sign);
  await userEvent.click(sign.querySelector(".infotip__btn") as HTMLElement);
  expect(sign).toHaveAttribute("data-open");
  expect(bad).not.toHaveAttribute("aria-current");
  expect(await row(R.lab3)).not.toHaveTextContent(V.after_sign);
});

test("a text written together names the others after its author", async () => {
  const node = { who: { agent: "person:boris", name: "Борис" }, together: { with: ["Анна"], more: true } };
  await renderWithApp(
    <p>
      <Who node={node as never} />
      <span>
        <Who node={{ who: { others: true } } as never} />
      </span>
      <span>
        <Who node={{ who: {} } as never} />
      </span>
    </p>,
  );
  expect(screen.getByText("Вы")).toBeInTheDocument();
  expect(screen.getByText("Другие участники")).toBeInTheDocument();
  expect(screen.getByText(/вместе/)).toHaveTextContent("Борис, вместе: Анна, другие участники");
});

test("what changed is marked against the base of the version, and stays off when switched off", async () => {
  versionsMock.state = "suggested_other";
  await open(`?view=versions&at=${R.proposal}`);
  // the change of its author alone: what others wrote in the crystal since is not marked
  await waitFor(() => expect(marks().join()).toMatch(/^\+[^-]*весной/));
  await userEvent.click(await row(R.lab3));
  await waitFor(() => expect(marks()).toEqual(["-часто", "+почти всегда", "-85", "+90"]));
  // «Сравнить с этой» holds until another version is chosen
  await press(say(V.menu_of, { code: R.shared.slice(-7) }));
  await pick(V.act.compare_with);
  await waitFor(() => expect(marks()).toEqual(["-иногда", "+почти всегда", "-80", "+90"]));
  expect(within(await row(R.shared)).getByRole("img", { name: V.compared })).toBeInTheDocument();
  await userEvent.click(await row(R.mine2));
  await waitFor(() => expect(marks()).toEqual(["-80", "+90"]));
  await userEvent.click(await row(R.lab3));
  await waitFor(() => expect(marks()).toEqual(["-часто", "+почти всегда", "-85", "+90"]));
  expect(screen.queryByRole("img", { name: V.compared })).toBeNull();
  await press(V.changed);
  await waitFor(() => expect(marks()).toEqual([]));
  await userEvent.click(await row(R.mine2));
  await waitFor(() => expect(document.querySelector(".rec__col")).toHaveTextContent("иногда выше 90 %"));
  expect(marks()).toEqual([]);
  expect(screen.getByRole("button", { name: V.changed })).toHaveAttribute("aria-pressed", "false");
});

const { take, restore, accept, decline, merge, merge_mine, keep, withdraw, different } = V.act;
test.each<[string, Partial<typeof versionsMock>, string, string[], string[]]>([
  ["an older text of mine", { state: "newer" }, R.mine2, [restore], []],
  ["a text of another crystal", { state: "newer" }, R.lab3, [take], [merge_mine, keep]],
  ["one I have left as it is", { state: "newer", kept: true }, R.lab3, [take], [merge_mine]],
  ["one with no text in common", { state: "unknown" }, R.lab3, [take], [merge_mine, different]],
  ["a proposal", { state: "suggested_other" }, R.proposal, [decline, accept], [take]],
  ["one others wrote after", { state: "suggested_other", since: true }, R.proposal, [decline, merge], [take]],
  ["a declined one", { state: "suggested_other", declined: true }, R.proposal, [take], [merge_mine]],
  ["my own that waits", { state: "suggested_mine" }, R.proposal, [], [withdraw]],
  ["one a reader may not answer", { state: "suggested_other", role: "reader" }, R.proposal, [], []],
])("the deeds of %s", async (_, mock, id, buttons, more) => {
  Object.assign(versionsMock, mock);
  await open(`?view=versions&at=${id}`);
  await stands(id);
  await press(P.more);
  const rows = (await screen.findAllByRole("menuitem")).map((x) => x.textContent);
  expect(rows).toEqual([...more, LINK]);
  expect(named()).toEqual(buttons);
  expect(writes()).toEqual([]);
});

test.each(["take", "accept", "copy"])("a failed version hides %s until retry succeeds", async (action) => {
  const id = action === "take" ? R.lab3 : R.proposal;
  const copy = say(P.copy_to, { name: "Основной" });
  versionsMock.state = action === "take" ? "newer" : "suggested_other";
  versionsMock.declined = action === "copy";
  let refuse = true;
  server.use(
    http.get("/api/v1/records/:ref", ({ request }) => {
      if (refuse && new URL(request.url).searchParams.has("revision")) return HttpResponse.error();
    }),
  );
  await open(`?view=versions&at=${id}`, action === "copy" ? CLOUD_REF : VERSIONED);
  await screen.findByText(P.text_failed);
  expect(screen.queryByRole("button", { name: take })).toBeNull();
  expect(screen.queryByRole("button", { name: accept })).toBeNull();
  if (action === "accept") expect(screen.getByRole("button", { name: decline })).toBeVisible();
  await press(say(V.menu_of, { code: id.slice(-7) }));
  await screen.findByRole("menuitem", { name: LINK });
  expect(screen.queryByRole("menuitem", { name: take })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: accept })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: copy })).toBeNull();
  await userEvent.keyboard("{Escape}");
  refuse = false;
  await press("Повторить");
  if (action === "copy") {
    await waitFor(() => expect(screen.queryByText(P.text_failed)).toBeNull());
    await press(say(V.menu_of, { code: id.slice(-7) }));
    expect(await screen.findByRole("menuitem", { name: copy })).toBeVisible();
  } else {
    const name = action === "accept" ? accept : take;
    expect(await screen.findByRole("button", { name })).toBeVisible();
  }
});

test("a text is taken over the true head, a revision of the program, and both ways back work", async () => {
  Object.assign(versionsMock, { state: "newer", technical: true });
  await open(`?view=versions&at=${R.lab3}`);
  await press(take);
  await back(V.done.take, mainRu.write.undo);
  await back(mainRu.session.undone, mainRu.session.back);
  await waitFor(() => expect(calls("take")).toHaveLength(2));
  expect(calls("undo").map((c) => c.body)).toEqual([{ changeset: expect.any(String) }]);
  for (const { body } of calls("take")) expect(body).toMatchObject({ revision: R.lab3, head: R.service });
  expect(await screen.findByText(V.done.take)).toBeInTheDocument();
});

test("«Оставить мою» ends the words of the other text, and «Отменить» brings them back", async () => {
  Object.assign(versionsMock, { state: "newer" });
  await open(`?view=versions&at=${R.lab3}`);
  await stands(R.lab3);
  await press(P.more);
  await pick(keep);
  await waitFor(() => expect(calls("keep").map((c) => c.body)).toEqual([{ with: R.lab3 }]));
  await userEvent.keyboard("{Escape}");
  await screen.findByRole("button", { name: /^5 версий/ });
  await waitFor(() => expect(screen.queryByRole("button", { name: P.other_text })).toBeNull());
  await back(V.done.keep, mainRu.write.undo);
  expect(await screen.findByRole("button", { name: P.other_text })).toBeInTheDocument();
  expect(writes().map((c) => c.path)).toEqual(["keep"]);
});

test("somebody wrote since: the taking back changes nothing and says so", async () => {
  versionsMock.state = "newer";
  server.use(http.post("/api/v1/versions/undo", () => HttpResponse.json({ undone: 0, skipped: 1 })));
  await open(`?view=versions&at=${R.lab3}`);
  await press(take);
  await back(V.done.take, mainRu.write.undo);
  expect(await screen.findByRole("alert")).toHaveTextContent(V.done.not_undone);
  expect(screen.queryByText(mainRu.session.undone)).toBeNull();
});

test("a proposal that was not accepted waits again after «Отменить», and is declined once more", async () => {
  versionsMock.state = "suggested_other";
  await open(`?view=versions&at=${R.proposal}`);
  await press(decline);
  const line = await screen.findByText(V.done.decline, { selector: ".undo *" });
  await waitFor(() => expect(versionsMock.declined).toBe(true));
  await userEvent.click(
    within(line.closest(".undo") as HTMLElement).getByRole("button", { name: mainRu.write.undo }),
  );
  await waitFor(() => expect(versionsMock.declined).toBe(false));
  await back(mainRu.session.undone, mainRu.session.back);
  await waitFor(() => expect(versionsMock.declined).toBe(true));
  expect(calls("proposals").map((c) => c.body)).toEqual([
    { answer: "branch" },
    { answer: "reopen" },
    { answer: "branch" },
  ]);
});

test("an accepted proposal is taken back by the changeset of its merge", async () => {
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
  await open(`?view=versions&at=${R.proposal}`);
  await press(accept);
  await back(say(V.done.accept_mine, LAB_NAME), mainRu.write.undo);
  await waitFor(() => expect(reverted).toHaveLength(1));
  expect(await screen.findByText(mainRu.session.undone)).toBeInTheDocument();
  expect(calls("undo")).toEqual([]);
});

test("others wrote after a proposal: the line says since when, and «Объединить…» joins that one", async () => {
  Object.assign(versionsMock, { state: "suggested_other", since: true });
  await open(`?view=versions&at=${R.proposal}`);
  expect(await screen.findByText(/^Текст с 20 дек\. изменился$/)).toBeInTheDocument();
  await press(merge);
  await waitFor(() => expect(calls("proposals/preview")).toHaveLength(1));
  expect(calls("merge/preview")).toEqual([]);
});

test("the joined text can be taken back and brought again", async () => {
  Object.assign(versionsMock, { state: "apart_same", places: 1 });
  await open(`?view=versions&at=${R.lab3}&step=merge`);
  await userEvent.click(await screen.findByRole("radio", { name: /^Анна/ }));
  await press(V.merge.save);
  await back(V.done.merge, mainRu.write.undo);
  await waitFor(() => expect(calls("undo")).toHaveLength(1));
  // taken back, it is begun and not finished: a row of «Черновики», until it is written again
  const begun = () => JSON.parse(window.localStorage.getItem(joinKey(VERSIONED, "")) ?? "{}");
  await waitFor(() => expect(begun().choices).toMatchObject({ p1: { take: "other" } }));
  expect(begun()).not.toHaveProperty("over");
  await back(mainRu.session.undone, mainRu.session.back);
  // the choices are not asked twice: the joined text itself is taken
  await waitFor(() => expect(calls("take")).toHaveLength(1));
  await waitFor(() => expect(begun().over).toBe(true));
  expect(calls("merge")).toHaveLength(1);
});

test("«Отмена» of a joining goes back to the version, «Вернуться» opens it with what was chosen", async () => {
  Object.assign(versionsMock, { state: "apart_same", places: 1 });
  await open(`?view=versions&at=${R.lab3}&step=merge`);
  await userEvent.click(await screen.findByRole("radio", { name: /^Анна/ }));
  await press(mainRu.versions.cancel);
  await chosen(R.lab3);
  await back(V.merge.kept, V.merge.back);
  expect(await screen.findByRole("radio", { name: /^Анна/ })).toBeChecked();
  expect(writes()).toEqual([]);
});

test("«Отмена» of a joining from the history gives the page back: the pencil opens its editor", async () => {
  versionsMock.state = "newer";
  await open("");
  await screen.findByRole("button", { name: P.other_text });
  await userEvent.keyboard("[KeyV]");
  await press(say(V.menu_of, { code: R.lab3.slice(-7) }));
  await pick(merge_mine);
  await press(mainRu.versions.cancel);
  const text = await waitFor(() => {
    const read = document.querySelector<HTMLElement>(".rec__text > .prose[data-body]");
    expect(read?.querySelector("[data-block]")).toBeInTheDocument();
    return read as HTMLElement;
  });
  // the picture of the page that holds it still is taken only of a text that has a width
  Object.defineProperty(text, "clientWidth", { value: 390 });
  await press(P.edit);
  const still = () => document.querySelector(".rec__page--still, .rec__page[data-turn]");
  await waitFor(() => expect(still()).not.toBeNull());
  await screen.findByRole("textbox", { name: mainRu.edit.body });
  await waitFor(() => expect(still()).toBeNull());
});

test.each<[string, string, () => Promise<unknown>]>([
  ["a deed", take, () => waitFor(() => expect(calls("take")).toHaveLength(1))],
  ["a joining", merge_mine, () => press(mainRu.versions.cancel)],
])("%s from a row while one writes: what is typed goes out first, the writing is over", async (...way) => {
  const [, name, done] = way;
  versionsMock.state = "newer";
  const before: string[][] = [];
  server.use(
    http.post("/api/v1/submit", () => {
      before.push(writes().map((c) => c.path));
      return HttpResponse.json({
        changeset_id: ITEM,
        complete: true,
        records: [{ ref: VERSIONED, record_id: VERSIONED.slice(4) }],
        queued: [],
        report: {},
      });
    }),
  );
  await open("");
  await screen.findByRole("button", { name: P.other_text });
  await userEvent.keyboard("[KeyV]");
  await press(P.edit);
  await userEvent.type(await screen.findByRole("textbox", { name: mainRu.edit.title }), "!");
  await press(say(V.menu_of, { code: R.lab3.slice(-7) }));
  await pick(name);
  await done();
  await waitFor(() => expect(before).toEqual([[]]));
  await waitFor(() => expect(document.querySelector(".rec__text")).toBeInTheDocument());
  expect(screen.queryByRole("textbox", { name: mainRu.edit.title })).toBeNull();
});

test("«Вернуться» after the panel was folded opens the joining again, from the same text", async () => {
  Object.assign(versionsMock, { state: "apart_same", places: 1 });
  const { router } = await open(`?view=versions&at=${R.lab3}&step=merge&base=taken`);
  await userEvent.click(await screen.findByRole("radio", { name: /^Анна/ }));
  await press(mainRu.versions.cancel);
  await chosen(R.lab3);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  await back(V.merge.kept, V.merge.back);
  expect(await screen.findByRole("radio", { name: /^Анна/ })).toBeChecked();
  const bases = calls("merge/preview").map((c) => (c.body as { base?: string }).base);
  expect(new Set(bases)).toEqual(new Set(["taken"]));
});

const CHAT = { chats: [{ id: "c1", name: "Рабочий чат" }], catalyst: false };

test("before a text goes where a program reads it, the program is named and nothing is written", async () => {
  versionsMock.state = "newer";
  // only the line of the crystal names it: my own record names nobody
  versionsMock.lineExposes = CHAT;
  await open(`?view=versions&at=${R.lab3}`);
  await press(take);
  expect(await screen.findByText(/Рабочий чат/)).toBeInTheDocument();
  await press(mainRu.versions.cancel);
  expect(screen.queryByText(/Рабочий чат/)).toBeNull();
  expect(calls("take")).toEqual([]);
  await press(take);
  await press(mainRu.versions.exposes_ok);
  await waitFor(() => expect(calls("take")).toHaveLength(1));
});

test("«Скопировать в «Основной»» asks the same; the copy opens with its editor", async () => {
  Object.assign(versionsMock, { ownMissing: true, exposes: CHAT });
  const { router } = await open("", CLOUD_REF);
  const copy = say(P.copy_to, { name: "Основной" });
  await press(P.more);
  await pick(copy);
  expect(await screen.findByText(/Рабочий чат/)).toBeInTheDocument();
  await press(mainRu.versions.cancel);
  expect(calls("own")).toEqual([]);
  await press(P.more);
  await pick(copy);
  await press(mainRu.versions.exposes_ok);
  await waitFor(() => expect(calls("own")).toHaveLength(1));
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/atom/${VERSIONED}`));
  expect(await screen.findByRole("textbox", { name: mainRu.edit.title })).toBeInTheDocument();
});

test("an older text of a crystal goes over the revision my waiting save has made", async () => {
  versionsMock.state = "newer";
  const address = `/api/v1/records/${encodeURIComponent(CLOUD_REF)}`;
  const today = await (await fetch(`${location.origin}${address}`)).json();
  const sent = waitingSave(CLOUD_REF);
  server.use(
    http.get(address, ({ request }) =>
      new URL(request.url).searchParams.has("revision")
        ? undefined
        : HttpResponse.json({ ...today, revision: 3 + sent.length }),
    ),
  );
  await open(`?view=versions&at=${R.lab2}`, CLOUD_REF);
  await press(restore);
  await waitFor(() => expect(sent).toHaveLength(1));
  // it has a time to undo of its own
  expect(await screen.findByText(V.done.restore)).toBeInTheDocument();
  await waitFor(() => {
    flushAll();
    expect(sent).toHaveLength(2);
  });
  expect(sent[1]).toMatchObject({
    base_revision: 4,
    restore_revision: 2,
    payload: { body: { ru: expect.stringContaining("часто выше 85 %") } },
  });
});

test("a refused save of mine stops the deed: nothing is written past it", async () => {
  versionsMock.state = "newer";
  const sent = waitingSave(VERSIONED, true);
  await open(`?view=versions&at=${R.lab3}`);
  await press(take);
  expect(await screen.findByText("Не записалось")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(calls("take")).toEqual([]);
});

test("one stop of Tab: the arrows choose at once; V, D, N work by the place of the key, Esc folds", async () => {
  versionsMock.state = "newer";
  const { router } = await open("");
  const keys = userEvent.setup();
  await screen.findByRole("button", { name: P.other_text });
  await userEvent.keyboard("[KeyV]");
  const mine = await row(R.mine3);
  await waitFor(() => expect(mine).toHaveFocus());
  expect(document.querySelectorAll('.vs [data-row][tabindex="0"]')).toHaveLength(1);
  await keys.keyboard("{ArrowDown}");
  await chosen(R.lab3);
  expect(await row(R.lab3)).toHaveFocus();
  await keys.keyboard("{End}");
  await chosen(R.shared);
  await waitFor(() => expect(router.state.location.search).toEqual({ view: "versions", at: R.shared }));
  await keys.keyboard("[KeyV]");
  await chosen(R.mine3);
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  await waitFor(() => expect(marks()).toEqual(["-иногда", "+часто"]));
  // the marks are counted a frame after they are drawn
  expect(await screen.findByText(V.said.replace("{{count}}", "1"))).toBeInTheDocument();
  await keys.keyboard("[KeyN]");
  expect(await screen.findByText(say(V.said_at, { n: "1", total: "1" }))).toBeInTheDocument();
  await keys.keyboard("[KeyD]");
  await waitFor(() => expect(marks()).toEqual([]));
  await keys.keyboard("{Escape}");
  await waitFor(() => expect(screen.getByRole("button", { name: P.other_text })).toHaveFocus());
  // the same key opens it and, at the present text, folds it
  await keys.keyboard("[KeyV]");
  await chosen(R.mine3);
  await waitFor(() => expect(marks()).toEqual(["-иногда", "+часто"]));
  await keys.keyboard("[KeyV]");
  await waitFor(() => expect(document.querySelector(".vs")).toBeNull());
});

test("another version comes by its text alone, the title and the line stand; the arrows bring it at once", async () => {
  versionsMock.state = "newer";
  await open();
  await chosen(R.mine3);
  // the present text stands in the middle, with what its last step changed
  await waitFor(() => expect(marks()).toEqual(["-иногда", "+часто"]));
  const played = watchPlays();
  await userEvent.click(await row(R.lab3));
  await chosen(R.lab3);
  await waitFor(() => expect(played.length).toBeGreaterThan(0));
  for (const { el, from, ms } of played) {
    expect([from, ms]).toEqual([{ opacity: 0 }, 120]);
    expect(el.closest(".rec__title, .rec__meta")).toBeNull();
  }
  played.length = 0;
  await userEvent.keyboard("{End}");
  await waitFor(() => expect(document.querySelector(".rec__col")).toHaveTextContent("иногда выше 80 %"));
  expect(played).toEqual([]);
});

test("a phone: the rows stand in a card over the title; a choice shuts it, the arrows do not", async () => {
  const main = document.createElement("div");
  main.id = "main";
  Object.defineProperty(main, "clientWidth", { value: 390 });
  document.body.append(main);
  versionsMock.state = "suggested_other";
  const { router } = await open();
  const keys = userEvent.setup();
  const card = within(await screen.findByRole("region", { name: P.panel.versions }));
  const head = await card.findByRole("button", { name: /^История/ });
  expect(head).toHaveTextContent(V.now);
  expect(head).toHaveAttribute("aria-expanded", "false");
  expect(document.querySelector(".vs")).toBeNull();
  head.focus();
  await keys.keyboard("{ArrowDown}");
  const mine = await row(R.mine3);
  await waitFor(() => expect(mine).toHaveFocus());
  await keys.keyboard("{ArrowDown}");
  await chosen(R.lab3);
  expect(head).toHaveAttribute("aria-expanded", "true");
  await keys.click(await row(R.proposal));
  await waitFor(() => expect(head).toHaveAttribute("aria-expanded", "false"));
  expect(head).toHaveTextContent("Пётр предлагает правку");
  await waitFor(() => expect(named()).toEqual([decline, accept]));
  await keys.keyboard("{Escape}");
  await waitFor(() => expect(router.state.location.search).toEqual({}));
  expect(screen.queryByRole("region", { name: P.panel.versions })).toBeNull();
});

test("a version the record does not have is said, never another text; the next address opens its own", async () => {
  versionsMock.state = "newer";
  const { router } = await open("?revision=99");
  expect(await screen.findByText(V.not_here)).toBeInTheDocument();
  expect(await row(R.mine3)).toBeInTheDocument();
  await act(() => router.history.push(`/atom/${VERSIONED}?revision=1`));
  await chosen(R.shared);
  await waitFor(() => expect(document.querySelector(".rec__col")).toHaveTextContent("иногда выше 80 %"));
  await waitFor(() => expect(document.querySelector(".rec__col")).toHaveAttribute("data-shown-version", "1"));
  // the same number of another record is a version of that one
  await act(() => router.history.push(`/atom/${CLOUD_REF}?revision=2`));
  await chosen(R.lab2);
  expect(screen.queryByText(V.not_here)).toBeNull();
});

test("a service of before the versions: the rows come from the history, an old text comes back by a save", async () => {
  const view = db.views[VERSIONED] as (typeof db.views)[string];
  view.revision = 2;
  db.revisions[VERSIONED] = { 1: { ...view.payload, body: { ru: "Старый текст." } } };
  const revision = (n: number) => ({
    type: "revision",
    id: `ev-${n}`,
    at: `2026-11-0${n}T08:30:00Z`,
    ref: VERSIONED,
    label: "Погрешность",
    agent: "person:anna",
    revision: n,
  });
  const sent: Sent = [];
  server.use(
    http.get("/api/v1/records/:ref/versions", () =>
      HttpResponse.json(
        { type: "about:blank", title: "not_ready", status: 501, code: "not_ready" },
        { status: 501, headers: { "content-type": "application/problem+json" } },
      ),
    ),
    http.get("/api/v1/records/:ref/history", () =>
      HttpResponse.json({ ref: VERSIONED, since: null, until: null, events: [revision(2), revision(1)] }),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push(...((await request.json()) as { proposals: Sent }).proposals);
      return HttpResponse.json({
        changeset_id: ITEM,
        complete: true,
        records: [{ ref: VERSIONED, record_id: VERSIONED.slice(4) }],
        queued: [],
        report: {},
      });
    }),
  );
  await open();
  await userEvent.click(await row("legacy:1"));
  await waitFor(() => expect(document.querySelector(".rec__col")).toHaveTextContent("Старый текст."));
  await press(restore);
  expect(await screen.findByText(V.done.restore)).toBeInTheDocument();
  flushAll();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ base_revision: 2, restore_revision: 1 });
});

test("no word of the service stands on the screen", async () => {
  versionsMock.state = "suggested_other";
  await open(`?view=versions&at=${R.proposal}`);
  await chosen(R.proposal);
  await waitFor(() => expect(marks()).not.toEqual([]));
  expect(document.body.textContent).not.toMatch(
    /entity_class|primary|sha256:|obj:|atm:|\bAI\b|ветк|черновик/i,
  );
});

test("other changes count only events that have words", async () => {
  const at = "2026-11-02T08:30:00Z";
  const events = [
    { type: "status", id: "1", status: "needs_review", at },
    { type: "status", id: "2", status: "auto_verified", at },
    { type: "review", id: "3", at },
    { type: "link_retired", id: "4", at },
  ];
  server.use(
    http.get("/api/v1/records/:ref/history", () =>
      HttpResponse.json({ ref: VERSIONED, since: null, until: null, events }),
    ),
  );
  await open();
  await press(new RegExp(`^${V.others_line}`));
  expect(await screen.findByText(V.other.unlink)).toBeInTheDocument();
  expect(document.querySelectorAll(".vs__events li")).toHaveLength(1);
});
