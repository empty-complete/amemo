import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { db, MAIN_CRYSTAL, newId } from "../../mocks/db";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { Leaving } from "../../ui/Leaving";
import { MoveDialog } from "./MoveDialog";
import type { Moving } from "./moveTree";

const crystal = { id: MAIN_CRYSTAL, name: "Основной" };
const one = { records: [{ ref: "a", label: "Смета", crystal, folder: null }] };

function Page({ of, move }: { of: Moving; move: (to: string | null, id?: string) => void }) {
  const [open, show] = useState(false);
  return (
    <>
      <button type="button" onClick={() => show(true)}>
        Открыть
      </button>
      <Leaving>{open && <MoveDialog of={of} onMove={move} onClose={() => show(false)} />}</Leaving>
    </>
  );
}

async function start(of: Moving = one) {
  const move = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(<Page of={of} move={move} />);
  const button = screen.getByRole("button", { name: "Открыть" });
  await user.click(button);
  return { move, user, button };
}

const row = (name: string) => screen.findByRole("row", { name });
const submit = () => screen.getByRole("button", { name: "Перенести" });
const many = () => db.folders.push("Архив/Отчёты", "Проекты/Отчёты", "Летние обходы", "Запасы");

test("a move has no initial tick, arrows select and ← Enter uses the parent under the ring", async () => {
  const { user, move } = await start();
  expect(await screen.findByRole("dialog", { name: "Перенести «Смета»" })).toBeVisible();
  expect(await row("Основной, здесь")).toHaveFocus();
  expect(submit()).toBeDisabled();
  await user.keyboard("{ArrowDown}{ArrowRight}");
  expect(await row("Метеоплощадка")).toHaveFocus();
  expect(await row("Метеоплощадка")).toHaveAttribute("aria-level", "2");
  await user.keyboard("{ArrowLeft}");
  expect(await row("Проекты")).toHaveFocus();
  expect(await row("Проекты")).toHaveAttribute("aria-selected", "true");
  await user.keyboard("{Home}{Enter}");
  expect(submit()).toBeDisabled();
  expect(move).not.toHaveBeenCalled();
  await user.keyboard("{End}{ArrowLeft}{Enter}");
  expect(move).toHaveBeenCalledWith("Архив");
});

test("a pale row explains why, can fold, and hiding the tick clears it", async () => {
  db.folders.push("Проекты/Приборы");
  const { user, move } = await start({ folder: { path: "Области/Приборы", crystal: MAIN_CRYSTAL } });
  const tree = within(await screen.findByRole("treegrid", { name: "Куда" }));
  expect(await row("Области, здесь")).toHaveFocus();
  const taken = tree.getByRole("row", { name: "Проекты, «Приборы» уже есть" });
  expect(taken).toHaveAttribute("aria-disabled", "true");
  await user.dblClick(await row("Метеоплощадка"));
  expect(move).not.toHaveBeenCalled();
  expect(submit()).toBeEnabled();
  const fold = tree.getByRole("button", { name: "Свернуть «Проекты»" });
  expect(fold).toHaveAttribute("tabindex", "-1");
  await user.click(fold);
  expect(submit()).toBeDisabled();
  expect(tree.queryByRole("row", { name: "Метеоплощадка" })).toBeNull();
  await user.keyboard("{ArrowRight}{ArrowRight} ");
  expect(await row("Метеоплощадка")).toHaveAttribute("aria-selected", "true");
});

test("folding and reopening the current branch does not scroll the tree, a new search does", async () => {
  many();
  const scrolled: Element[] = [];
  const before = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  try {
    const { user } = await start({ records: [{ ref: "a", crystal, folder: "Проекты/Метеоплощадка" }] });
    const field = await screen.findByRole("searchbox");
    const here = await row("Метеоплощадка, здесь");
    await waitFor(() => expect(scrolled).toEqual([here]));
    await user.click(screen.getByRole("button", { name: "Свернуть «Проекты»" }));
    expect(here).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Раскрыть «Проекты»" }));
    expect(await row("Метеоплощадка, здесь")).toBeVisible();
    expect(scrolled).toHaveLength(1);
    await user.type(field, "з");
    const found = await row("Запасы");
    await waitFor(() => expect(scrolled).toEqual([here, found]));
  } finally {
    Element.prototype.scrollIntoView = before;
  }
});

test("letters keep the paths, announce only hits, and Enter first chooses between namesakes", async () => {
  many();
  const { user, move } = await start();
  const field = await screen.findByRole("searchbox", { name: "Найти папку" });
  expect(field).toHaveFocus();
  await user.keyboard("отч");
  expect(await screen.findByText("Нашлось: 2")).toBeInTheDocument();
  expect(screen.getAllByRole("row")).toHaveLength(4);
  expect(submit()).toBeDisabled();
  await user.keyboard("{Enter}");
  const first = screen.getAllByRole("row", { name: "Отчёты" })[0];
  expect(first).toHaveFocus();
  expect(first).toHaveAttribute("aria-selected", "true");
  expect(move).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect(move).toHaveBeenCalledWith("Проекты/Отчёты");
});

test("the list keeps its height while letters filter it, and takes that of its rows again after them", async () => {
  many();
  const high = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(240);
  try {
    const { user } = await start();
    await screen.findByRole("searchbox");
    const list = screen.getByRole("treegrid");
    await user.keyboard("отч");
    expect(list.style.getPropertyValue("--held")).toBe("240px");
    await user.keyboard("{Escape}");
    expect(list.style.getPropertyValue("--held")).toBe("0px");
  } finally {
    high.mockRestore();
  }
});

test("↓ and ↑ join the field and the tree, letters find a single word, Esc clears then closes", async () => {
  many();
  const { user, button, move } = await start();
  const field = await screen.findByRole("searchbox");
  await user.keyboard("{ArrowDown}");
  expect(await row("Основной, здесь")).toHaveFocus();
  await user.keyboard("{ArrowUp}");
  expect(field).toHaveFocus();
  await user.keyboard("{ArrowDown}обх");
  expect(field).toHaveValue("обх");
  const found = await row("Летние обходы");
  expect(found).toHaveAttribute("aria-selected", "true");
  expect(found.querySelector("b")).toHaveTextContent("обх");
  await user.keyboard("х");
  expect(submit()).toBeDisabled();
  expect(within(screen.getByRole("treegrid")).getByText("Ничего не нашлось")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(field).toHaveValue("");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(button).toHaveFocus());
  expect(move).not.toHaveBeenCalled();
  await user.click(button);
  await screen.findByRole("searchbox");
  await user.keyboard("обх{Enter}");
  expect(move).toHaveBeenCalledWith("Летние обходы");
});

test("records in two crystals offer only their common places, with no initial tick", async () => {
  connectTeam({ role: "admin" });
  const other = db.records[0];
  if (!other) throw new Error("no sample record");
  db.placement[other.ref] = TEAM;
  other.folder = "Проекты";
  const { user, move } = await start({
    records: [
      { ref: "a", folder: "Архив", crystal },
      { ref: other.ref, folder: other.folder, crystal: { id: TEAM, name: TEAM_NAME } },
    ],
  });
  const dialog = within(await screen.findByRole("dialog", { name: "Перенести 2 записи" }));
  const top = await dialog.findByRole("row", { name: "Без папки" });
  expect(top).toHaveFocus();
  expect(top).toHaveAttribute("aria-selected", "false");
  expect(submit()).toBeDisabled();
  expect(dialog.getByRole("row", { name: "Проекты" })).toBeVisible();
  expect(dialog.getAllByRole("row")).toHaveLength(2);
  await user.keyboard(" {Enter}");
  expect(move).toHaveBeenCalledWith(null);
});

test("on a phone the tree takes focus without bringing up the keyboard", async () => {
  many();
  const resize = (width: number) =>
    act(() => {
      window.innerWidth = width;
      window.dispatchEvent(new Event("resize"));
    });
  const before = window.innerWidth;
  resize(390);
  try {
    const { user } = await start();
    expect(await row("Основной, здесь")).toHaveFocus();
    expect(screen.getByRole("searchbox")).not.toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Отмена" })).toHaveFocus();
  } finally {
    resize(before);
  }
});

test("a new record sees writable crystals in library order and keeps its current place", async () => {
  const inbox = newId("obj");
  db.crystals.push(
    { id: newId("obj"), name: "Obsidian", main: false, created_at: "2026-01-11T09:00:00Z" },
    { id: inbox, name: "Входящие", main: false, purpose: "inbox", created_at: "2026-01-12T09:00:00Z" },
    {
      id: newId("obj"),
      name: "Каталист",
      main: false,
      purpose: "catalyst",
      created_at: "2026-01-13T09:00:00Z",
    },
  );
  connectTeam({ role: "reader" });
  await start({ place: { path: "", crystal: inbox } });
  expect(await row("Входящие")).toHaveAttribute("aria-selected", "true");
  const roots = screen.getAllByRole("row").filter((r) => r.getAttribute("aria-level") === "1");
  expect(roots).toHaveLength(3);
  expect(roots[0]).toHaveAccessibleName("Основной");
  expect(roots[1]).toHaveAccessibleName("Входящие");
  expect(roots[2]).toHaveAccessibleName("Obsidian");
});

test("a new record starts in its place and can choose another crystal without moving a record", async () => {
  connectTeam();
  const { user, move } = await start({ place: { path: "Проекты", crystal: MAIN_CRYSTAL } });
  expect(await screen.findByRole("dialog", { name: "Куда записать" })).toBeVisible();
  expect(await row("Проекты")).toHaveAttribute("aria-selected", "true");
  const choose = screen.getByRole("button", { name: "Выбрать" });
  expect(choose).toBeEnabled();
  await user.click(await row(TEAM_NAME));
  await user.click(choose);
  expect(move).toHaveBeenCalledWith(null, TEAM);
});

test("a failed read gives focus to Retry, then the empty tree names the crystal", async () => {
  db.folders = [];
  let fail = () => {};
  const wait = new Promise<void>((done) => {
    fail = done;
  });
  server.use(
    http.get(
      "/api/v1/folders",
      async () => {
        await wait;
        return HttpResponse.error();
      },
      { once: true },
    ),
  );
  const { user } = await start();
  expect(await screen.findByRole("status", { name: "Загрузка" })).toBeInTheDocument();
  expect(screen.getByText("Перенести «Смета»")).toHaveFocus();
  fail();
  const retry = await screen.findByRole("button", { name: "Повторить" });
  expect(retry).toHaveFocus();
  expect(submit()).toBeDisabled();
  await user.click(retry);
  expect(await row("Основной, здесь")).toHaveFocus();
  expect(screen.getByText("Папок пока нет")).toBeInTheDocument();
});
