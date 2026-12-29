// The page of a kind in the settings: who may change what, what goes to the service and when, what is said when the
// service does not take it.
import { EditorView } from "@codemirror/view";
import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { KIND_NEW } from "../settings/places";
import { SettingsView } from "../settings/SettingsView";
import { kindPlace } from "../settings/store";
import { NAME, openKind, TEXT } from "./kindStore";

type Kind = components["schemas"]["TemplateView"];
type Field = components["schemas"]["FormField"];
type Sent = { code: string; body: Partial<components["schemas"]["TemplateDraft"]> & { added?: unknown } };

const OWN = "*/api/v1/packs/mine/templates/:code";
const SHIPPED = "*/api/v1/templates/:code/page";
const field = (code: string, label: Field["label"], more: Partial<Field> = {}): Field => ({
  key: code,
  path: `qualifiers[property=${code}]`,
  type: "text",
  label,
  ...more,
});
const ABOUT: Field = { key: "about", path: "about", type: "object", label: { ru: "О чём", en: "About" } };
const PRESSURE = field("pressure", { ru: "Давление", en: "Pressure" }, { type: "quantity", unit: "hPa" });
const MAST = field(
  "mast",
  { ru: "Мачта" },
  { type: "object", required: true, accepts: { entity_classes: [], kinds: ["artifact"] } },
);

let made = 0;
/** An own kind in the service. Each test has a code of its own: a page that was left may still be saving. */
function ownKind(more: Partial<Kind> = {}): string {
  made += 1;
  const code = `nablyudenie_${made}`;
  const kind: Kind = {
    code,
    label: { ru: "Наблюдение", en: "Observation" },
    family: "source",
    pack: "mine",
    target: "atom",
    applies_to: code,
    description: { ru: "Что видно с мачты" },
    form: [ABOUT, PRESSURE, MAST],
    body: "required",
    widgets: ["sources", "values_table"],
    start: { ru: "Погода:", en: "Weather:" },
    editable: true,
    ...more,
  };
  db.templates.push(structuredClone(kind) as never);
  return code;
}
/** The kind as the service has it: the object itself, so another window can change it. */
function stored(code: string): Kind {
  const kind = db.templates.find((x) => x.code === code) as unknown as Kind | undefined;
  if (!kind) throw new Error(`There is no kind ${code}`);
  return kind;
}
const isThere = (code: string) => db.templates.some((x) => x.code === code);

/** The saves in their order; the usual handlers answer them. */
function watch(): Sent[] {
  const sent: Sent[] = [];
  const saves = [OWN, SHIPPED].map((path) =>
    http.put(path, async ({ params, request }) => {
      sent.push({ code: String(params.code), body: (await request.clone().json()) as Sent["body"] });
      return undefined;
    }),
  );
  server.use(...saves);
  return sent;
}
/** The saves wait until what it gives back is called. */
function hold(): () => void {
  let answer = () => {};
  const held = new Promise<void>((ok) => {
    answer = ok;
  });
  server.use(
    http.put(OWN, async () => {
      await held;
      return undefined;
    }),
  );
  return answer;
}
const signedIn = (more: object) =>
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, ...more })));
const asLocalPerson = () => signedIn({ local: true, person: db.person });

async function open(code: string) {
  const user = userEvent.setup();
  const view = await renderWithApp(<SettingsView initial={kindPlace(code)} />);
  return { user, unmount: view.unmount };
}
const PROP = { name: "Имя свойства" };
const title = () => screen.findByRole("textbox", { name: "Название" });
const lines = () => screen.queryAllByRole<HTMLInputElement>("textbox", PROP).map((x) => x.value);
async function editor(): Promise<EditorView> {
  const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "Текст новой записи" }));
  if (!view) throw new Error("Missing CodeMirror editor");
  return view;
}
const text = async () => (await editor()).state.doc.toString();
/** Another text is typed, and the cursor stands in it. */
async function write(insert: string) {
  const view = await editor();
  act(() => {
    view.focus();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
  });
}
const leave = () => act(() => (document.activeElement as HTMLElement).blur());
const said = (words: string) =>
  waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(new RegExp(`^${words}$`)));
const nothingSaid = () => waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
const draft = (code: string) => localStorage.getItem(`amemo.kind:${code}`);

afterEach(() => localStorage.clear());

test("an own kind is a page one writes in: its name, its lines, its text, and nothing else", async () => {
  await open(ownKind());
  expect(await title()).toHaveValue("Наблюдение");
  // «О чём» is in every record
  expect(lines()).toEqual(["Давление", "Мачта"]);
  expect(await text()).toBe("Погода:");
  expect(screen.getAllByRole("textbox")).toHaveLength(4);
  for (const name of ["Свойство", "Удалить вид"])
    expect(screen.getByRole("button", { name })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Сохранить" })).toBeNull();
});

test("a kind out of the box: its own lines are only read, those added and the text are fields", async () => {
  asLocalPerson();
  db.kindPages.decision = { added: [{ property: "cost", label: { ru: "Цена" } }] };
  const sent = watch();
  const { user } = await open("decision");
  expect(await screen.findByText("Действует с")).toBeInTheDocument();
  expect(await text()).toBe("");
  expect(lines()).toEqual(["Цена"]);
  expect(screen.queryByRole("textbox", { name: "Название" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Удалить вид" })).toBeNull();
  await write("Почему: ");
  leave();
  await waitFor(() => expect(sent).toHaveLength(1));
  const price = await screen.findByDisplayValue("Цена");
  await user.clear(price);
  await user.type(price, "Стоимость");
  leave();
  await waitFor(() => expect(db.kindPages.decision?.added?.[0]?.label.ru).toBe("Стоимость"));
  const stamp = expect.any(String);
  expect(sent).toEqual([
    {
      code: "decision",
      body: { start: { ru: "Почему:" }, added: [{ property: "cost", label: { ru: "Цена" } }], stamp },
    },
    { code: "decision", body: { added: [{ property: "cost", label: { ru: "Стоимость" } }], stamp } },
  ]);
});

test("a kind whose records have no text takes lines alone", async () => {
  asLocalPerson();
  await open("sensor_reading");
  expect(await screen.findByRole("button", { name: "Свойство" })).toBeInTheDocument();
  expect(screen.queryAllByRole("textbox")).toEqual([]);
});

test("a reader sees the same page without a field", async () => {
  signedIn({ can_write: false });
  await open(ownKind());
  for (const words of ["Давление", "Мачта", "Погода:"])
    expect(await screen.findByText(words)).toBeInTheDocument();
  expect(screen.queryAllByRole("textbox")).toEqual([]);
  for (const name of ["Свойство", "Удалить вид"]) expect(screen.queryByRole("button", { name })).toBeNull();
});

test("the text is saved when its field is left; what the page does not show goes back as read", async () => {
  const code = ownKind();
  const { label, target, family, description, form, body, widgets } = structuredClone(stored(code));
  const sent = watch();
  await open(code);
  await write("\nВетер и облака  \n");
  expect(sent).toEqual([]);
  expect(draft(code)).toContain("Ветер и облака");
  leave();
  await waitFor(() => expect(sent).toHaveLength(1));
  const rest = { label, target, family, description, form, body, widgets, stamp: expect.any(String) };
  expect(sent[0]).toEqual({ code, body: { ...rest, start: { ru: "Ветер и облака", en: "Weather:" } } });
  await waitFor(() => expect(draft(code)).toBeNull());
  // an emptied field takes out its own text; the one in the other language stays and is shown
  await write("");
  leave();
  await waitFor(async () => expect(await text()).toBe("Weather:"));
  expect(stored(code).start).toEqual({ en: "Weather:" });
  await write("");
  leave();
  await waitFor(() => expect(stored(code).start).toBeUndefined());
  expect(sent.map((x) => x.body.start).slice(1)).toEqual([{ en: "Weather:" }, {}]);
});

test("a rename changes the word alone, «Вернуть» gives a line back with its type and unit", async () => {
  const code = ownKind();
  const sent = watch();
  const { user, unmount } = await open(code);
  const mast = await screen.findByDisplayValue("Мачта");
  await user.clear(mast);
  await user.type(mast, "Опора");
  await user.click(screen.getByRole("button", { name: "Убрать «Давление»" }));
  expect(screen.getByText(/^Убрано/)).toBeInTheDocument();
  const back = screen.getByRole("button", { name: "Вернуть: Давление" });
  expect(back).toHaveFocus();
  await user.click(back);
  expect(lines()).toEqual(["Давление", "Опора"]);
  leave();
  const renamed = { ...MAST, label: { ru: "Опора" } };
  await waitFor(() => expect(stored(code).form).toEqual([ABOUT, PRESSURE, renamed]));
  // a line that was taken away goes with the page, not at the press
  await user.click(screen.getByRole("button", { name: "Убрать «Давление»" }));
  leave();
  unmount();
  await waitFor(() => expect(stored(code).form).toEqual([ABOUT, renamed]));
  expect(sent).toHaveLength(2);
});

test("«+ Свойство»: a line without a name goes, a name gets a known code or its own", async () => {
  const code = ownKind({ form: [] });
  const { user } = await open(code);
  const add = await screen.findByRole("button", { name: "Свойство" });
  await user.click(add);
  expect(screen.getByRole("textbox", PROP)).toHaveFocus();
  leave();
  expect(lines()).toEqual([]);
  await user.click(add);
  await user.keyboard("Высота{Enter}");
  expect(add).toHaveFocus();
  await user.keyboard("{Enter}");
  await user.keyboard("Высота{Enter}");
  await waitFor(() => expect(stored(code).form.map((f) => f.key)).toEqual(["height", "vysota"]));
  expect(stored(code).form[1]).toEqual(field("vysota", { ru: "Высота" }));
});

test("one request at a time: the second waits for the first and carries its stamp", async () => {
  const code = ownKind();
  const answer = hold();
  const sent = watch();
  const { user } = await open(code);
  await user.type(await title(), " с мачты");
  await write("Ветер и облака");
  leave();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body.start).toBeUndefined();
  answer();
  await waitFor(() => expect(stored(code).start?.ru).toBe("Ветер и облака"));
  expect(stored(code).label).toEqual({ ru: "Наблюдение с мачты", en: "Observation" });
  expect(sent).toHaveLength(2);
  expect(sent[1]?.body.stamp).not.toBe(sent[0]?.body.stamp);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a kind changed in another window: the typed stays in its field, the rest is taken over", async () => {
  const code = ownKind();
  const { user } = await open(code);
  const name = await title();
  await user.clear(name);
  await user.type(name, "Осмотр");
  stored(code).form.push(field("wind", { ru: "Ветер" }));
  stored(code).start = { ru: "Из другого окна" };
  leave();
  await said("Вид изменили в другом окне. Ваш текст в поле");
  expect(name).toHaveValue("Осмотр");
  expect(lines()).toEqual(["Давление", "Мачта", "Ветер"]);
  await waitFor(async () => expect(await text()).toBe("Из другого окна"));
  // the next time the field is left, it is saved over the new state
  act(() => name.focus());
  leave();
  await waitFor(() => expect(stored(code).label.ru).toBe("Осмотр"));
  expect(stored(code).form).toHaveLength(4);
  await nothingSaid();
});

test("what the service did not get is said under the field and is there again on a new opening", async () => {
  const code = ownKind();
  let tries = 0;
  server.use(
    http.put(OWN, () => {
      tries += 1;
      return HttpResponse.error();
    }),
  );
  const first = await open(code);
  await write("Ветер и облака");
  leave();
  await said("Не сохранилось: amemo не отвечает");
  first.unmount();
  await waitFor(() => expect(tries).toBe(2));
  server.resetHandlers();
  await open(code);
  await waitFor(async () => expect(await text()).toBe("Ветер и облака"));
  const view = await editor();
  act(() => view.focus());
  leave();
  await waitFor(() => expect(stored(code).start).toEqual({ ru: "Ветер и облака", en: "Weather:" }));
  await waitFor(() => expect(draft(code)).toBeNull());
});

test("a new kind is made when its name is left, and the page goes on under it", async () => {
  const sent = watch();
  const { user } = await open(KIND_NEW);
  const name = await title();
  await waitFor(() => expect(name).toHaveFocus());
  await user.type(name, "Осмотр мачты");
  leave();
  expect(await screen.findByRole("region", { name: "Осмотр мачты" })).toBeInTheDocument();
  const plain = { target: "atom", family: "work", form: [], body: "wanted" };
  const widgets = ["sources", "links", "around"];
  expect(sent).toEqual([
    { code: "osmotr_machty", body: { label: { ru: "Осмотр мачты" }, ...plain, widgets } },
  ]);
  // nothing on it is drawn anew: the cursor stays where it is
  expect(await title()).toBe(name);
  await write("Что видно:");
  leave();
  await waitFor(() => expect(stored("osmotr_machty").start).toEqual({ ru: "Что видно:" }));
  expect(isThere("osmotr_machty_2")).toBe(false);
});

test("a new kind without a name is called «Новый вид», the next one «Новый вид 2»", async () => {
  const sent = watch();
  for (const n of [1, 2]) {
    const { unmount } = await open(KIND_NEW);
    await write("Что видно:");
    leave();
    unmount();
    await waitFor(() => expect(sent).toHaveLength(n));
    await waitFor(() => expect(draft(KIND_NEW)).toBeNull());
  }
  expect(sent.map((x) => [x.code, x.body.label])).toEqual([
    ["novyj_vid", { ru: "Новый вид" }],
    ["novyj_vid_2", { ru: "Новый вид 2" }],
  ]);
});

test("a new page nobody wrote in makes nothing", async () => {
  const sent = watch();
  const first = await open(KIND_NEW);
  await title();
  leave();
  first.unmount();
  const { user } = await open(KIND_NEW);
  await user.type(await title(), "Осмотр");
  leave();
  await waitFor(() => expect(isThere("osmotr")).toBe(true));
  expect(sent).toHaveLength(1);
});

test("a name another kind has is refused under the field, and the typed stays", async () => {
  const sent = watch();
  const { user } = await open(KIND_NEW);
  const name = await title();
  await user.type(name, "решение");
  leave();
  await said("Вид «решение» уже есть");
  expect(name).toHaveValue("решение");
  await user.type(name, " совета");
  leave();
  await waitFor(() => expect(sent.map((x) => x.code)).toEqual(["reshenie_soveta"]));
  await nothingSaid();
});

// «mine» and «new» are addresses of the settings, «note» is the code of «Заметка»
test.each([
  ["Mine", "mine_2"],
  ["New", "new_2"],
  ["Note!", "note_2"],
])("a new kind «%s» gets the code %s", async (word, code) => {
  const { user } = await open(KIND_NEW);
  await user.type(await title(), word);
  leave();
  await waitFor(() => expect(isThere(code)).toBe(true));
  await waitFor(() => expect(draft(KIND_NEW)).toBeNull());
});

async function pressDelete(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: "Удалить вид" }));
}
const question = async () =>
  within(await screen.findByRole("alertdialog", { name: "Удалить вид «Наблюдение»?" }));

test("a kind without records is deleted after a question; a record that came since keeps it", async () => {
  const code = ownKind();
  const [record] = db.records;
  if (!record) throw new Error("records.json is empty");
  const { user, unmount } = await open(code);
  await pressDelete(user);
  const first = await question();
  record.kind_or_class = code;
  await user.click(first.getByRole("button", { name: "Удалить" }));
  await screen.findByRole("link", { name: "Показать 1 запись" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(isThere(code)).toBe(true);
  record.kind_or_class = "fact";
  unmount();
  await open(code);
  await pressDelete(user);
  await user.click((await question()).getByRole("button", { name: "Удалить" }));
  expect(await screen.findByRole("region", { name: "Виды записей" })).toBeInTheDocument();
  expect(isThere(code)).toBe(false);
  expect(await screen.findByRole("button", { name: "Заметка" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Наблюдение" })).toBeNull();
});

test("records hold their kind: a line counts them, and its number leads to exactly these", async () => {
  asLocalPerson();
  const code = ownKind();
  const two = db.records.slice(0, 2);
  for (const record of two) record.kind_or_class = code;
  const search = (link: HTMLElement) =>
    Object.fromEntries(new URL((link as HTMLAnchorElement).href).searchParams);
  const these = {
    target: "atom",
    kind: JSON.stringify([code]),
    crystals: JSON.stringify([MAIN_CRYSTAL]),
  };
  const { unmount } = await open(code);
  expect(search(await screen.findByRole("link", { name: "Показать 2 записи" }))).toEqual(these);
  expect(screen.queryByRole("button", { name: "Удалить вид" })).toBeNull();
  unmount();
  for (const { ref } of two) db.away[ref] = { before: "verified", at: "2026-12-01T09:00:00Z" };
  await open(code);
  const away = await screen.findByRole("link", { name: "Показать 2 записи" });
  expect(screen.queryByRole("button", { name: "Удалить вид" })).toBeNull();
  expect(search(away)).toEqual({ ...these, away: "true" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// the rest is the store alone, without a drawing
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
/** The kind as the list has it, with its stamp. */
const read = async (code: string) =>
  (await client().fetchQuery(q.templates("atom", undefined, "library"))).find((x) => x.code === code);

test("a mark <private> and a text over 20 000 characters are said and not sent", async () => {
  const code = ownKind();
  const sent = watch();
  const page = openKind(code, client(), stored(code));
  const marked = "Уберите метку <private>: этот текст попадёт в каждую новую запись";
  page.call("<private>Осмотр");
  await page.save();
  expect(page.read().said).toEqual({ at: NAME, words: marked });
  page.call("Наблюдение");
  page.write("Ключ: </private>");
  await page.save();
  expect(page.read().said).toEqual({ at: TEXT, words: marked });
  page.write("а".repeat(20_001));
  await page.save();
  expect(page.read().said).toEqual({ at: TEXT, words: "Текст длиннее 20 000 знаков" });
  expect(sent).toEqual([]);
  // a character that takes two places here is one for the service
  page.write("\u{1D6FC}".repeat(20_000));
  await page.save();
  expect(page.read().said).toBeUndefined();
  expect(sent).toHaveLength(1);
});

test("an old value put back while its save is on the way is saved after it", async () => {
  const code = ownKind();
  const answer = hold();
  const sent = watch();
  const page = openKind(code, client(), stored(code));
  const fill = (name: string, text: string, line: string) => {
    page.call(name);
    page.write(text);
    page.rename({ id: PRESSURE.path, path: PRESSURE.path, name: "" }, line);
  };
  fill("Осмотр", "Ветер", "Атмосфера");
  const saved = page.save();
  await waitFor(() => expect(sent).toHaveLength(1));
  fill("Наблюдение", "Погода:", "Давление");
  // the window may be closed before the answer comes
  expect(draft(code)).toContain("Погода:");
  void page.save();
  answer();
  await saved;
  expect(sent.map((x) => x.body.label?.ru)).toEqual(["Осмотр", "Наблюдение"]);
  const { label, start, form } = stored(code);
  expect([label.ru, start?.ru, form[1]?.label.ru]).toEqual(["Наблюдение", "Погода:", "Давление"]);
  expect(draft(code)).toBeNull();
});

test("a field emptied twice, as an answer was lost, does not take out the other language", async () => {
  const code = ownKind();
  server.use(
    http.put(
      OWN,
      async ({ request }) => {
        stored(code).start = ((await request.clone().json()) as Kind).start;
        return HttpResponse.error();
      },
      { once: true },
    ),
  );
  const page = openKind(code, client(), await read(code));
  page.write("");
  await page.save();
  expect(page.read()).toMatchObject({ text: "", said: { at: TEXT } });
  await page.save();
  expect(page.read()).toMatchObject({ text: "Weather:", said: undefined });
  await page.save();
  expect(stored(code).start).toEqual({ en: "Weather:" });
});

test.each(["Осмотр", "Осмотр мачты"])("a lost answer makes no second kind, called «%s» now", async (word) => {
  server.use(
    http.put(
      OWN,
      async ({ params, request }) => {
        const { stamp: _, ...kind } = (await request.clone().json()) as Kind;
        const code = String(params.code);
        db.templates.push({ ...kind, code, pack: "mine", applies_to: code, editable: true } as never);
        return HttpResponse.error();
      },
      { once: true },
    ),
  );
  const page = openKind(KIND_NEW, client());
  page.call("Осмотр");
  await page.save();
  expect(page.read()).toMatchObject({ code: KIND_NEW, said: { words: "Не сохранилось: amemo не отвечает" } });
  page.call(word);
  await page.save();
  expect(page.read().code).toBe("osmotr");
  expect(page.read().said).toBeUndefined();
  const kinds = db.templates.filter((x) => x.code.startsWith("osmotr"));
  expect(kinds.map((x) => x.label.ru)).toEqual([word]);
});

test("a new page emptied after a failure makes nothing", async () => {
  server.use(http.put(OWN, () => HttpResponse.error(), { once: true }));
  const sent = watch();
  const page = openKind(KIND_NEW, client());
  page.call("Осмотр");
  page.write("Что видно:");
  await page.save();
  page.call("");
  page.write("");
  expect(draft(KIND_NEW)).toBeNull();
  await page.save({ leave: true });
  expect(sent).toHaveLength(1);
});

test("a page that is left saves over a kind changed meanwhile: nobody is there to do it", async () => {
  const code = ownKind();
  const page = openKind(code, client(), await read(code));
  page.call("Осмотр");
  stored(code).start = { ru: "Из другого окна" };
  await page.save({ leave: true });
  expect(stored(code)).toMatchObject({ label: { ru: "Осмотр" }, start: { ru: "Из другого окна" } });
});
