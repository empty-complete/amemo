import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { auth } from "../../api/auth";
import { draftFile, draftText, holdSignIn, leftDrafts } from "../../features/write/drafts";
import { SignIn } from "./SignIn";

afterEach(() => {
  act(() => auth.clear());
  localStorage.clear();
  vi.restoreAllMocks();
});

const NOTE = JSON.stringify({
  kind: "note",
  label: "Замер у мачты",
  summary: "Кратко",
  body: "Ветер 18 м/с.",
});

function seed() {
  localStorage.setItem("amemo.draft:new:none", NOTE);
  // no text: nothing to save, not listed
  localStorage.setItem("amemo.draft:edit:atm:1", JSON.stringify({ kind: "note", label: "", body: "" }));
  // a draft whose title is empty still shows its text under a plain name
  localStorage.setItem(
    "amemo.draft:new:ent:2",
    JSON.stringify({ kind: "note", label: "", body: "Без заголовка." }),
  );
  localStorage.setItem("amemo.theme", "dark");
}

function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SignIn />
    </QueryClientProvider>,
  );
  act(() => auth.require());
  return screen.getByRole("region", { name: "Черновики на этом устройстве" });
}

test("the text of a draft: title as a heading, summary, body; a stored value that is not a draft stays as is", () => {
  expect(draftText(NOTE)).toEqual({
    name: "Замер у мачты",
    text: "# Замер у мачты\n\nКратко\n\nВетер 18 м/с.",
  });
  expect(draftText("просто текст")).toEqual({ name: "", text: "просто текст" });
  expect(draftFile('a/b: "c"?')).toBe("a b c.md");
  expect(draftFile("")).toBe("amemo-draft.md");
});

test("without access the sign-in screen lists the drafts with text, copies one and keeps them all", async () => {
  seed();
  // user-event puts a clipboard into jsdom
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const list = open();
  const rows = within(list).getAllByRole("listitem");
  expect(rows.map((r) => r.querySelector(".signin__name")?.textContent)).toEqual([
    "Без названия",
    "Замер у мачты",
  ]);
  await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Скопировать" }));
  expect(write).toHaveBeenCalledWith("# Замер у мачты\n\nКратко\n\nВетер 18 м/с.");
  expect(await within(list).findByRole("status")).toHaveTextContent("Скопировано");
  expect(leftDrafts()).toHaveLength(2);
  for (const key of ["amemo.draft:new:none", "amemo.draft:edit:atm:1", "amemo.draft:new:ent:2"])
    expect(localStorage.getItem(key)).not.toBeNull();
});

test("«Скачать» under ⋯ saves the draft as a text file named after it", async () => {
  seed();
  const made: Blob[] = [];
  const url = vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
    made.push(b as Blob);
    return "blob:draft";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    expect(this.download).toBe("Замер у мачты.md");
    expect(this.href).toBe("blob:draft");
  });
  const list = open();
  const row = within(list).getAllByRole("listitem")[1] as HTMLElement;
  const more = within(row).getByRole("button", { name: "Ещё" });
  more.focus();
  await userEvent.keyboard("{ArrowDown}");
  const item = await screen.findByRole("menuitem", { name: "Скачать" });
  expect(item).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(url).toHaveBeenCalledTimes(1);
  expect(click).toHaveBeenCalledTimes(1);
  expect(await made[0]?.text()).toBe("# Замер у мачты\n\nКратко\n\nВетер 18 м/с.");
  expect(localStorage.getItem("amemo.draft:new:none")).toBe(NOTE);
});

test("no drafts: no list", () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SignIn />
    </QueryClientProvider>,
  );
  act(() => auth.require());
  const box = within(screen.getByRole("dialog", { name: "Вход" }));
  expect(box.getByLabelText("Ключ доступа")).toHaveFocus();
  // who gives the key is said by the small mark, not by a line of its own
  expect(box.getByRole("button", { name: "Подсказка" })).toHaveAccessibleDescription(
    "Его даёт тот, у кого служба.",
  );
  expect(box.getByRole("button", { name: "Войти" })).toBeDisabled();
  expect(screen.queryByRole("region")).toBeNull();
});

test("a key that did not work: one red line under its field, gone with the next letter", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SignIn />
    </QueryClientProvider>,
  );
  act(() => auth.require());
  await user.type(screen.getByLabelText("Ключ доступа"), "wrong");
  await user.click(screen.getByRole("button", { name: "Войти" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => auth.require());
  const field = screen.getByLabelText("Ключ доступа");
  expect(screen.getByRole("alert")).toHaveTextContent("Ключ не подошёл.");
  expect(field).toHaveAttribute("aria-describedby", screen.getByRole("alert").id);
  await user.type(field, "a");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the copy keeps the fields, the extra properties and the sources of a draft", () => {
  const raw = JSON.stringify({
    kind: "sensor_reading",
    label: "Замер",
    summary: "",
    body: "Текст.",
    values: {
      tags: ["зима", "мачта"],
      value: { amount: 18, unit: "м/с" },
      range: { lower_bound: 1, upper_bound: 3, unit: "°C" },
      period: { from: "2026-01-01", to: "2026-02-01" },
      empty: "",
    },
    extra: [
      { property: "place", label: "Место", value: "Крыша" },
      { property: "none", label: "", value: "" },
    ],
    sources: [
      { object: "obj:1", object_name: "Отчёт.pdf", object_version: 1, selectors: [], quote: "ветер 18" },
    ],
  });
  expect(draftText(raw).text).toBe(
    [
      "# Замер",
      "Текст.",
      [
        "tags: зима, мачта",
        "value: 18 м/с",
        "range: 1…3 °C",
        "period: 2026-01-01 – 2026-02-01",
        "Место: Крыша",
        "«ветер 18» — Отчёт.pdf",
      ].join("\n"),
    ].join("\n\n"),
  );
  // a draft whose only text is in its fields is listed
  expect(draftText(JSON.stringify({ label: "", body: "", values: { note: "только поле" } })).text).toBe(
    "note: только поле",
  );
});

test("unsent captures are listed first, newest first, named by their first line; a published one is not", () => {
  const capture = (id: string, d: object) =>
    localStorage.setItem(`amemo.capture:${id}`, JSON.stringify({ id, ...d }));
  capture("a", { text: "Старая мысль\nвторая строка", updated: "2026-12-01T10:00:00Z" });
  capture("b", { text: "Новая мысль", updated: "2026-12-20T10:00:00Z", files: [{ name: "фото.jpg" }] });
  capture("c", { text: "Уже записана", delivery: "published", updated: "2026-12-21T10:00:00Z" });
  capture("d", { text: "", files: [{ name: "только файл.jpg" }], updated: "2026-12-22T10:00:00Z" });
  localStorage.setItem("amemo.draft:new:none", NOTE);
  expect(leftDrafts().map((d) => [d.name, d.text])).toEqual([
    ["Новая мысль", "Новая мысль"],
    ["Старая мысль", "Старая мысль\nвторая строка"],
    ["Замер у мачты", "# Замер у мачты\n\nКратко\n\nВетер 18 м/с."],
  ]);
  const rows = within(open()).getAllByRole("listitem");
  expect(rows.map((r) => r.querySelector(".signin__name")?.textContent)).toEqual([
    "Новая мысль",
    "Старая мысль",
    "Замер у мачты",
  ]);
});

test("an unsent shared text is listed: its name and its live text (read-15 live-editor-2)", () => {
  const kept = (id: string, d: object) => localStorage.setItem(`amemo.live.kept:${id}`, JSON.stringify(d));
  const label = { ru: "Мачта" };
  kept("a", { slot: "en", payload: { label, body: { ru: "по-русски", en: "in English" } } });
  kept("b", { slot: "en", payload: { body: { ru: "только русский" } } });
  kept("c", { slot: "ru", payload: { label, body: { ru: "" } } });
  localStorage.setItem("amemo.live.kept:d", "{");
  expect(leftDrafts().map((d) => [d.name, d.text])).toEqual([
    ["Мачта", "# Мачта\n\nin English"],
    ["", "только русский"],
  ]);
});

test("an editor with unsaved text stays usable: the sign-in waits in a corner and takes no focus", async () => {
  const release = holdSignIn(() => true);
  try {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SignIn />
      </QueryClientProvider>,
    );
    act(() => auth.require());
    expect(screen.queryByRole("dialog")).toBeNull();
    const box = screen.getByRole("region", { name: "Вход" });
    expect(within(box).getByText("Текст в редакторе остаётся здесь.")).toBeVisible();
    expect(within(box).getByLabelText("Ключ доступа")).not.toHaveFocus();
    // the key stops working while the person writes
    await userEvent.type(within(box).getByLabelText("Ключ доступа"), "old");
    await userEvent.click(within(box).getByRole("button", { name: "Войти" }));
    act(() => auth.require());
    expect(screen.getByRole("alert")).toHaveTextContent("Ключ не подошёл.");
    expect(screen.getByLabelText("Ключ доступа")).not.toHaveFocus();
  } finally {
    release();
  }
});
