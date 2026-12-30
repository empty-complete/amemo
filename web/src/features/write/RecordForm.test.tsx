// The fields of a stored record in writing: each where it is read, the empty ones under «Все поля» in the same order.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import templates from "../../mocks/fixtures/templates.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { type Draft, fromPayload, type Template, toProposal } from "./proposal";
import { RecordForm } from "./RecordForm";

type Payload = Record<string, unknown>;
const formOf = (kind: string) => (templates as Template[]).find((t) => t.code === kind);

type Out = { payload: () => Payload };

type Given = { base: Payload; out: Out; onSource: () => void; lost?: boolean; kept?: Partial<Draft> };
/** The form over a stored record; out: what would go out of it now; kept: what was typed before it opened again. */
function Page({ base, out, onSource, lost, kept }: Given) {
  const template = formOf(String(base.kind));
  const [d, setD] = useState<Draft>(() => ({ ...fromPayload(base, template, "atom"), ...kept }));
  const [wide, setWide] = useState<boolean | null>(null);
  out.payload = () => toProposal(d, template, { base }).proposal.payload;
  return (
    <RecordForm
      template={template}
      draft={d}
      labels={{}}
      issues={null}
      onChange={setD}
      body={<p>текст</p>}
      kind={<button type="button">Вид записи</button>}
      lost={lost}
      wide={wide}
      onWide={setWide}
      onSource={onSource}
      onAddSource={vi.fn()}
    />
  );
}
async function form(base: Payload, lost?: boolean, kept?: Partial<Draft>) {
  const out: Out = { payload: () => ({}) };
  const onSource = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(<Page base={base} out={out} onSource={onSource} lost={lost} kept={kept} />);
  return { user, out, onSource };
}
const words = () => [...document.querySelectorAll(".facts--edit dt")].map((x) => x.textContent);

const NOTE = {
  kind: "note",
  label: { ru: "Обход" },
  body: { ru: "текст" },
  codes: ["ОБ-7"],
  tags: ["опора"],
};

test.each([true, false])("a new draft opens with its summary in view, lost access: %s", async (lost) => {
  const template = formOf("note");
  const draft = fromPayload({ ...NOTE, summary_plain: { ru: "Подъём" } }, template, "atom");
  await renderWithApp(
    <RecordForm
      fresh
      template={template}
      draft={draft}
      labels={{}}
      issues={null}
      onChange={vi.fn()}
      body={<p>текст</p>}
      kind={null}
      lost={lost}
      wide={false}
      onWide={vi.fn()}
      onAddSource={vi.fn()}
    />,
  );
  const summary = await screen.findByDisplayValue("Подъём");
  expect(summary.closest(".facts--all")).toBeNull();
  expect(summary).toBeVisible();
});

test.each([
  ["Обход", false],
  ["Раз в неделю", true],
])("a kept draft with a new title: the short text «%s» stands over the text: %s", async (gist, stands) => {
  await form({ ...NOTE, summary_plain: { ru: gist } }, false, { label: "Обход опор" });
  expect(await screen.findByText("Шифр")).toBeVisible();
  expect(!!document.querySelector(".rec__lead")).toBe(stands);
});

test("filled rows stand in their places; «Все поля» opens the empty ones, and nothing moves", async () => {
  const { user } = await form(NOTE);
  expect(words()).toEqual(["Шифр", "Теги"]);
  await user.click(await screen.findByRole("button", { name: "Убрать ОБ-7" }));
  expect(words()).toEqual(["Шифр", "Теги"]); // emptied under the hand: it stays where it is
  await user.click(screen.getByRole("button", { name: "Все поля" }));
  expect(words().slice(0, 8)).toEqual([
    "Шифр",
    "Теги",
    "Вид",
    "О чём",
    "Действует",
    "Другие названия",
    "Источник",
    "Суть",
  ]);
  await user.click(screen.getByRole("button", { name: "Вид записи" }));
  await user.tab();
  const about = screen.getByRole("combobox", { name: "О чём" });
  expect(about).toHaveFocus();
  expect(about).toHaveAttribute("placeholder", "Добавить");
  await user.keyboard("{Escape}");
  await user.tab();
  expect(screen.getByRole("textbox", { name: "Действует" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Свернуть" }));
  await waitFor(() => expect(words()).toEqual(["Шифр", "Теги"]));
});

test("names of a kind whose form has none are saved, a comma ends each as it was typed", async () => {
  const { user, out } = await form(NOTE);
  await user.click(screen.getByRole("button", { name: "Все поля" }));
  const names = screen.getByRole("textbox", { name: "Другие названия" });
  await user.type(names, "Осмотр Б,Малый обход");
  fireEvent.blur(names);
  expect(out.payload()).toMatchObject({ aliases: ["Осмотр Б", "Малый обход"], codes: ["ОБ-7"] });
});

test("the value of a fact is typed as it is read, with its unit, and its condition beside it", async () => {
  const { user, out } = await form({
    kind: "fact",
    label: { ru: "Скорость" },
    content: {
      values: [
        {
          property: "speed",
          amount: 6.5,
          unit: "m/s",
          qualifiers: [{ property: "where", value_text: "на спуске" }],
        },
      ],
    },
  });
  const value = await screen.findByRole("textbox", { name: "Значение" });
  expect(value).toHaveValue("6,5 м/с");
  await user.clear(value);
  await user.type(value, "7");
  await user.clear(screen.getByRole("textbox", { name: "Условие" }));
  await user.type(screen.getByRole("textbox", { name: "Условие" }), "у причала");
  const qualifiers = [{ property: "where", value_text: "у причала" }];
  expect(out.payload()).toMatchObject({
    content: { values: [{ property: "speed", amount: 7, unit: "m/s", qualifiers }] },
  });
});

test("a day is typed in the order of the language; what is no day stays as it was typed, with a mark", async () => {
  const { user, out } = await form({ ...NOTE, valid_from: "2026-11-05" });
  const day = await screen.findByRole("textbox", { name: "Действует" });
  expect(day).toHaveValue("05.11.2026");
  await user.clear(day);
  await user.type(day, "7.12.2026");
  await user.tab();
  expect(day).toHaveValue("07.12.2026");
  expect(day).toBeValid();
  expect(out.payload()).toMatchObject({ valid_from: "2026-12-07" });
  await user.clear(day);
  await user.type(day, "31.02.2026");
  await user.tab();
  expect(day).toHaveValue("31.02.2026");
  expect(day).toBeInvalid();
  expect(day).toHaveAccessibleDescription(/^Такой даты нет/);
});

test("a source in writing opens its page, and is taken away by its cross", async () => {
  const source = { object: "obj:pass", object_name: "Паспорт", selectors: [{ type: "page", value: "3" }] };
  const { user, out, onSource } = await form({ ...NOTE, sources: [source] });
  const row = (await screen.findByText("Источник")).closest(".facts__row") as HTMLElement;
  await user.click(within(row).getByRole("button", { name: /^Паспорт/ }));
  expect(onSource).toHaveBeenCalledWith(expect.objectContaining({ object: "obj:pass" }));
  await user.click(within(row).getByRole("button", { name: /^Убрать Паспорт/ }));
  expect(out.payload().sources ?? []).toEqual([]);
});

test("where one may not write any more the rows are only read, and a source still opens", async () => {
  const source = { object: "obj:pass", object_name: "Паспорт", selectors: [{ type: "page", value: "3" }] };
  const { user, out, onSource } = await form({ ...NOTE, sources: [source] }, true);
  const row = (await screen.findByText("Источник")).closest(".facts__row") as HTMLElement;
  await user.click(within(row).getByRole("button", { name: /^Паспорт/ }));
  expect(onSource).toHaveBeenCalled();
  expect(within(row).getAllByRole("button")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Все поля" })).toBeNull();
  expect(screen.getByText("ОБ-7").closest("[inert]")).not.toBeNull();
  expect(out.payload()).toMatchObject({ codes: ["ОБ-7"], tags: ["опора"] });
});

test("a source without a name goes by the name of its document, never by its id", async () => {
  const id = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";
  const source = { object: `obj:${id}`, object_version: 1, selectors: [{ type: "page", value: "3" }] };
  await form({ ...NOTE, sources: [source] });
  const row = (await screen.findByText("Источник")).closest(".facts__row") as HTMLElement;
  expect(row).not.toHaveTextContent(id);
  const name = "Руководство_МС-1.pdf, стр. 3";
  expect(await within(row).findByRole("button", { name })).toBeInTheDocument();
  expect(within(row).getByRole("button", { name: /^Убрать Руководство_МС-1\.pdf/ })).toBeInTheDocument();
});

test("a page keeps its address and a missing standard keeps its number, including on removal", async () => {
  const url = "https://example.org/standards";
  const identifier = "ГОСТ 12.1.005";
  server.use(
    http.get("/api/v1/objects/site", () =>
      HttpResponse.json({ id: "obj:site", kind: "web", url, versions: [] }),
    ),
    http.get("/api/v1/objects/standard", () =>
      HttpResponse.json(
        { type: "about:blank", title: "x", status: 404, code: "not_found", detail: "x" },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const source = { object_version: 1, selectors: [] };
  await form({
    ...NOTE,
    sources: [
      { ...source, object: "site" },
      { ...source, object: "standard", identifier },
    ],
  });
  for (const name of [url, identifier]) {
    expect(await screen.findByRole("button", { name })).toBeVisible();
    expect(screen.getByRole("button", { name: `Убрать ${name}` })).toBeVisible();
  }
});

test("leaving the field of tags takes the lit row; after Esc, the word as it was typed", async () => {
  server.use(
    http.get("/api/v1/tags", () =>
      HttpResponse.json([
        { tag: "лебёдка-2", count: 9 },
        { tag: "Лебёдка", count: 1 },
      ]),
    ),
  );
  const { user, out } = await form(NOTE);
  const field = await screen.findByRole("combobox", { name: "Теги" });
  await user.type(field, "лебёд");
  expect((await screen.findAllByRole("option"))[0]).toHaveTextContent("#лебёдка-2");
  await user.clear(field);
  await user.type(field, "лебёдка");
  await waitFor(() => expect(screen.getAllByRole("option")[0]).toHaveTextContent("#Лебёдка"));
  fireEvent.blur(field);
  expect(out.payload().tags).toEqual(["опора", "Лебёдка"]);
  await user.type(field, "лебёд");
  await screen.findAllByRole("option");
  await user.keyboard("{Escape}");
  fireEvent.blur(field);
  expect(out.payload().tags).toEqual(["опора", "Лебёдка", "лебёд"]);
});
