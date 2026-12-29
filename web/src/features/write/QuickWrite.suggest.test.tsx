import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { TopBar } from "../../app/shell/TopBar";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { SettingsView } from "../settings/SettingsView";
import { mentionKind, setMentionKind } from "./mentionKind";
import { resetQueue } from "./submitQueue";

vi.mock("../map/MapCanvas", () => ({ default: () => null }));

const GLEB = "atm:0193b7c2-5e1a-7d40-9f2e-000000000a01";
const ANNA = "atm:0193b7c2-5e1a-7d40-9f2e-000000000a02";
const MAST = "atm:0193b7c2-5e1a-7d40-9f2e-000000000005";
const DEW = "Точка росы";

afterEach(() => {
  window.localStorage.clear();
  resetQueue();
  server.events.removeAllListeners("request:start");
});

/** Bodies of the /submit requests, to see the links the capture sends. */
function watchSubmits() {
  const bodies: {
    links?: { rel: string; src: string; dst: string }[];
    proposals?: { payload?: Record<string, unknown> }[];
  }[] = [];
  server.events.on("request:start", async ({ request }) => {
    if (request.method === "POST" && new URL(request.url).pathname === "/api/v1/submit")
      bodies.push(await request.clone().json());
  });
  return bodies;
}

/** Two atoms of the preset kind person, which `@` marks by default. */
function addPeople() {
  const first = db.records[0];
  if (!first) throw new Error("no sample records");
  db.records.push(
    { ...first, ref: GLEB, label: "Глеб", kind_or_class: "person", about: [], tags: [] },
    { ...first, ref: ANNA, label: "Анна Петрова", kind_or_class: "person", about: [], tags: [] },
  );
}

async function startCapture() {
  fireEvent.keyDown(window, { code: "KeyN", ctrlKey: true });
  const sheet = await screen.findByRole("dialog");
  return within(sheet).getByRole("textbox");
}

const noteWith = (text: string) =>
  db.records.find(
    (r) =>
      r.kind_or_class === "note" &&
      (db.views[r.ref]?.payload as { body?: { ru?: string } })?.body?.ru === text,
  );

/** How long a save may take on a busy runner: the device copy, the session and the submit come first. */
const SAVED = 3000;

// The list appears once the typed names are resolved (a name still being looked up is not shown), which is
// asynchronous: wait for it instead of reading it at once.
const found = () => screen.findByRole("list", { name: "Распознано" });

test("@ suggests atoms of the person kind; the pick stays in the text and goes to about", async () => {
  addPeople();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Созвон с @гле");
  await userEvent.click(await screen.findByRole("option", { name: "Глеб" }));
  expect(field).toHaveValue("Созвон с @Глеб ");
  expect(screen.queryByRole("listbox")).toBeNull();
  await userEvent.type(field, "и @анн");
  await userEvent.click(await screen.findByRole("option", { name: "Анна Петрова" }));
  // a name of several words is written in brackets
  expect(field).toHaveValue("Созвон с @Глеб и @[[Анна Петрова]] ");
  expect(within(await found()).getByText("О чём: Глеб")).toBeVisible();
  expect(within(await found()).getByText("О чём: Анна Петрова")).toBeVisible();
  expect(document.querySelectorAll('.quick__mark[data-state="mention"]')).toHaveLength(2);

  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  const text = "Созвон с @Глеб и @[[Анна Петрова]] ";
  await waitFor(() => expect(noteWith(text)).toBeDefined(), { timeout: SAVED });
  expect(noteWith(text)?.about.map((a) => a.ref)).toEqual([GLEB, ANNA]);
});

test("an @name with no atom of that kind is shown as not found and is neither created nor sent", async () => {
  addPeople();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  const before = db.records.length;
  await userEvent.type(field, "Спросить @Глеб и @Незнакомец");
  expect(await within(await found()).findByText("Не найдено: Незнакомец")).toBeVisible();
  expect(within(await found()).getByText("О чём: Глеб")).toBeVisible();
  expect(document.querySelector('.quick__mark[data-state="missing"]')).toHaveTextContent("@Незнакомец");

  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  const text = "Спросить @Глеб и @Незнакомец";
  await waitFor(() => expect(noteWith(text)).toBeDefined(), { timeout: SAVED });
  expect(noteWith(text)?.about.map((a) => a.ref)).toEqual([GLEB]);
  expect(db.records).toHaveLength(before + 1); // only the note
  expect(db.records.some((r) => r.label === "Незнакомец")).toBe(false);
});

test("a full list of 200 people is not all of them: the 201st name is asked from the service", async () => {
  const first = db.records[0];
  if (!first) throw new Error("no sample records");
  db.records.push(
    ...Array.from({ length: 200 }, (_, i) => ({
      ...first,
      ref: `atm:0193b7c2-0000-7000-8000-${String(900000000000 + i)}`,
      label: `Человек ${i}`,
      kind_or_class: "person",
      about: [],
      tags: [],
    })),
  );
  server.use(
    http.get("/api/v1/duplicates/candidates", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const there = query.get("kind") === "person" && query.get("label") === "сидоров";
      return HttpResponse.json({
        items: there ? [{ ref: GLEB, label: "Сидоров", kind: "person", rule: "same_name" }] : [],
      });
    }),
  );
  const sent = watchSubmits();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Спросить @Сидоров и @Незнакомец");
  expect(await within(await found()).findByText("О чём: Сидоров")).toBeVisible();
  expect(await within(await found()).findByText("Не найдено: Незнакомец")).toBeVisible();
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(sent).toHaveLength(1), { timeout: SAVED });
  expect(sent[0]?.proposals?.[0]?.payload?.about).toEqual([GLEB]);
});

test("the kind @ marks is chosen in Settings: person by default", async () => {
  expect(mentionKind()).toBe("person");
  await renderWithApp(<SettingsView initial="files" />);
  const select = await waitFor(() => selectTrigger("Знак @ в записи"));
  await userEvent.click(select);
  await userEvent.click(await screen.findByRole("option", { name: "Изделие" }));
  expect(mentionKind()).toBe("artifact");
});

test("with another kind chosen, @ suggests that kind and sends the pick in about", async () => {
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Про @мачт");
  // person is the default: the sample mast is an artifact, so nothing is offered
  await new Promise((done) => setTimeout(done, 400));
  expect(screen.queryByRole("option", { name: "Мачта М-2" })).toBeNull();
  act(() => setMentionKind("artifact"));
  await userEvent.type(field, "а");
  await userEvent.click(await screen.findByRole("option", { name: "Мачта М-2" }));
  expect(field).toHaveValue("Про @[[Мачта М-2]] ");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(noteWith("Про @[[Мачта М-2]] ")).toBeDefined(), { timeout: SAVED });
  expect(noteWith("Про @[[Мачта М-2]] ")?.about.map((a) => a.ref)).toEqual([MAST]);
});

test("# suggests tags with counts; the tag stays highlighted in the text and is saved as a tag", async () => {
  const sent = watchSubmits();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Иней #мет");
  await userEvent.click(await screen.findByRole("option", { name: /#метео/ }));
  expect(field).toHaveValue("Иней #метео ");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.querySelector('.quick__mark[data-state="tag"]')).toHaveTextContent("#метео");
  expect(within(await found()).getByText("#метео")).toBeVisible();
  await userEvent.type(field, "#зима");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(sent).toHaveLength(1), { timeout: SAVED });
  expect(sent[0]?.proposals?.[0]?.payload).toMatchObject({
    body: { ru: "Иней #метео #зима" },
    tags: ["метео", "зима"],
  });
});

test("a typed #tag takes the spelling the pool has: #work beside #Work is saved as Work", async () => {
  const [a] = db.records;
  if (!a) throw new Error("нет образцов");
  a.tags = ["Work"];
  const sent = watchSubmits();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Созвон #work и #новый ");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(sent).toHaveLength(1), { timeout: SAVED });
  expect(sent[0]?.proposals?.[0]?.payload).toMatchObject({ tags: ["Work", "новый"] });
});

test("+ suggests records, inserts +[[Label]] and sends a see_also link from the new note", async () => {
  const bodies = watchSubmits();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "См. +Точка");
  await userEvent.click(await screen.findByRole("option", { name: DEW }));
  expect(field).toHaveValue(`См. +[[${DEW}]] `);
  expect(within(await found()).getByText(`Связь: ${DEW}`)).toBeVisible();
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  const text = `См. +[[${DEW}]] `;
  await waitFor(() => expect(noteWith(text)).toBeDefined(), { timeout: SAVED });
  const dew = db.records.find((r) => r.label === DEW)?.ref;
  expect(bodies.at(-1)?.links).toEqual([{ rel: "see_also", src: "@n0", dst: dew }]);
});

test("[[ stays an alias of +; [[Label|text]] shows its display text and links to the label", async () => {
  const bodies = watchSubmits();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  // [ opens a key descriptor in user-event: [[ types one bracket
  await userEvent.type(field, "См. [[[[Точка");
  await userEvent.click(await screen.findByRole("option", { name: DEW }));
  expect(field).toHaveValue(`См. [[${DEW}]] `);
  await userEvent.clear(field);
  await userEvent.type(field, `Про [[[[${DEW}|росу]]`);
  // a typed label not picked from the list is looked up after a pause, so the chips appear a moment later
  const chips = await screen.findByRole("list", { name: "Распознано" }, { timeout: 3000 });
  expect(await within(chips).findByText("Связь: росу")).toBeVisible();
  expect(document.querySelector('.quick__mark[data-state="link"]')).toHaveTextContent(`[[${DEW}|росу]]`);
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(noteWith(`Про [[${DEW}|росу]]`)).toBeDefined(), { timeout: SAVED });
  const dew = db.records.find((r) => r.label === DEW)?.ref;
  expect(bodies.at(-1)?.links?.map((l) => [l.rel, l.dst])).toEqual([["see_also", dew]]);
});

test("removing a chip removes its token from the text", async () => {
  addPeople();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Обсудить @Глеб #смм итоги");
  expect(await within(await found()).findByText("О чём: Глеб")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Убрать #смм" }));
  expect(field).toHaveValue("Обсудить @Глеб итоги");
  await userEvent.click(screen.getByRole("button", { name: "Убрать О чём: Глеб" }));
  expect(field).toHaveValue("Обсудить итоги");
  expect(screen.queryByRole("list", { name: "Распознано" })).toBeNull();
});

test("Escape closes the list and keeps the text and the sheet", async () => {
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Про #мет");
  await screen.findByRole("option", { name: /#метео/ });
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(field).toHaveValue("Про #мет");
  // typing again reopens the list
  await userEvent.type(field, "е");
  expect(await screen.findByRole("option", { name: /#метео/ })).toBeVisible();
});

test("arrows and Enter pick a suggestion; Enter never submits while the list is open", async () => {
  addPeople();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Про @");
  const first = await screen.findByRole("option", { name: "Анна Петрова" });
  expect(first).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowDown}");
  const second = screen.getByRole("option", { name: "Глеб" });
  expect(second).toHaveAttribute("aria-selected", "true");
  expect(field).toHaveAttribute("aria-activedescendant", second.id);
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(field).toHaveValue("Про @Глеб ");
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(db.submits).toBe(0);
  await userEvent.type(field, "#мет");
  await screen.findByRole("option", { name: /#метео/ });
  await userEvent.keyboard("{Enter}");
  expect(field).toHaveValue("Про @Глеб #метео ");
  expect(db.submits).toBe(0);
});

test("a private span sends no search with its text and its tokens are not recognised", async () => {
  const asked: string[] = [];
  const record = ({ request }: { request: Request }) => {
    asked.push(new URL(request.url).searchParams.get("q") ?? "");
    return HttpResponse.json([]);
  };
  server.use(http.get("/api/v1/suggest", record), http.get("/api/v1/tags", record));
  addPeople();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Открыто <private>тайна @Глеб +секрет #скрыт");
  await new Promise((done) => setTimeout(done, 600));
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(asked.join(" ")).not.toMatch(/секрет|скрыт/);
  expect(screen.queryByRole("list", { name: "Распознано" })).toBeNull();
  expect(document.querySelector(".quick__mark")).toBeNull();
  // after the span closes, the public word is searched again
  await userEvent.type(field, "</private> +мачт");
  await waitFor(() => expect(asked).toContain("мачт"));
  expect(asked.join(" ")).not.toMatch(/секрет|скрыт/);
});
