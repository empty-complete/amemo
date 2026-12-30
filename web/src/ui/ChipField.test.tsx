// The field of chips: typing searches every group, a choice becomes a chip, Esc closes only the list, the
// last chip of a required field stays, and the list says when it waits or failed.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { ChipField, type ChipGroup } from "./ChipField";
import { watchChips } from "./motion/chips";

const tags = ["зима в городе", "зима", "лето", "осень", "весна", "снег", "дождь", "ветер"];
const groups: ChipGroup[] = [
  {
    id: "kind",
    title: "Виды",
    options: [
      { id: "kind:fact", text: "Факт", note: "наблюдение", count: 1200 },
      { id: "kind:rule", text: "Правило", count: 0, rare: true },
    ],
  },
  { id: "tag", title: "Теги", options: tags.map((tag) => ({ id: `tag:${tag}`, text: `#${tag}` })) },
  { id: "project", title: "Проекты", options: [{ id: "p1", text: "Кампус", chip: "Проект: Кампус" }] },
];

type Given = Partial<Parameters<typeof ChipField>[0]> & { start?: string[]; seen?: (v: string[]) => void };

function Field({ start = [], seen, ...rest }: Given) {
  const [value, setValue] = useState(start);
  return (
    <ChipField
      label="Фильтры"
      groups={groups}
      allLabel="Вид, тег, проект…"
      value={value}
      onChange={(v) => {
        seen?.(v);
        setValue(v);
      }}
      {...rest}
    />
  );
}
const field = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Фильтры" });
const options = () => screen.getAllByRole("option").map((o) => o.textContent);
/** The open list hides the rest of the page from a screen reader, so the chips are read by their class. */
const chips = () => [...document.querySelectorAll(".chipfield__text")].map((c) => c.textContent);

test("a press opens the groups with the first of each; typing searches all of them and Enter takes the closest", async () => {
  const seen = vi.fn();
  const user = userEvent.setup();
  render(<Field seen={seen} />);
  expect(field()).toHaveAttribute("placeholder", "Вид, тег, проект…");
  await user.click(field());
  expect(within(screen.getByRole("group", { name: "Теги" })).getAllByRole("option")).toHaveLength(6);
  // a kind without records waits until it is typed for
  expect(screen.queryByRole("option", { name: /Правило/ })).toBeNull();
  await user.click(screen.getByRole("option", { name: "Ещё 3" }));
  expect(screen.getByRole("option", { name: "#ветер" })).toBeInTheDocument();
  expect(seen).not.toHaveBeenCalled();
  await user.type(field(), "прав");
  expect(options()).toEqual([expect.stringContaining("Правило")]);
  await user.clear(field());
  // the other name of a kind finds it too
  await user.type(field(), "наблюд");
  expect(options()).toEqual([expect.stringContaining("Факт")]);
  await user.clear(field());
  // «#зима» is the whole tag, so it goes before «#зима в городе»
  await user.type(field(), "Зима{Enter}");
  expect(seen).toHaveBeenLastCalledWith(["tag:зима"]);
  expect(field()).toHaveValue("");
  // the list stays open for the next one, without the chosen one
  await user.keyboard("камп{Enter}");
  expect(chips()).toEqual(["#зима", "Проект: Кампус"]);
  expect(screen.getByText("Добавлено: Проект: Кампус")).toBeInTheDocument();
  expect(options()).not.toContain("#зима");
  await user.type(field(), "ничего такого{Enter}");
  expect(screen.getByText("Нет такого")).toBeInTheDocument();
  expect(seen).toHaveBeenCalledTimes(2);
});

test("Esc clears the text and closes only the list; Tab does not take the marked option", async () => {
  const seen = vi.fn();
  const above = vi.fn();
  const user = userEvent.setup();
  render(
    // biome-ignore lint/a11y/noStaticElementInteractions: stands for the settings window that Esc would close
    <div onKeyDown={(e) => e.key === "Escape" && above()}>
      <Field start={["p1"]} seen={seen} />
      <button type="button">дальше</button>
    </div>,
  );
  await user.type(field(), "зим");
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(field()).toHaveValue("");
  expect(chips()).toEqual(["Проект: Кампус"]);
  expect(above).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  expect(above).toHaveBeenCalledTimes(1);
  await user.keyboard("{ArrowDown}");
  expect(field()).toHaveAttribute("aria-activedescendant");
  await user.tab();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("button", { name: "дальше" })).toHaveFocus();
  expect(seen).not.toHaveBeenCalled();
});

test("Ctrl+A and Shift with the arrows select the text and choose nothing", async () => {
  const seen = vi.fn();
  const user = userEvent.setup();
  render(<Field seen={seen} />);
  await user.type(field(), "зим");
  await user.keyboard("{Control>}a{/Control}");
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, 3]);
  await user.keyboard("{Shift>}{ArrowDown}{ArrowUp}{/Shift}");
  expect(seen).not.toHaveBeenCalled();
  expect(field()).toHaveValue("зим");
});

test("chips go by the cross, by Delete and by Backspace in the empty text; the arrows move between them", async () => {
  const seen = vi.fn();
  const user = userEvent.setup();
  render(<Field start={["kind:fact", "tag:зима", "tag:лето", "p1"]} seen={seen} />);
  await user.click(screen.getByRole("button", { name: /^Убрать #лето/ }));
  expect(seen).toHaveBeenLastCalledWith(["kind:fact", "tag:зима", "p1"]);
  expect(screen.getByText("Убрано: #лето")).toBeInTheDocument();
  await user.click(field());
  await user.keyboard("{Escape}{ArrowLeft}");
  expect(screen.getByRole("row", { name: "Проект: Кампус" })).toHaveFocus();
  await user.keyboard("{ArrowRight}");
  expect(field()).toHaveFocus();
  await user.keyboard("{ArrowLeft}{ArrowLeft}{Delete}");
  expect(seen).toHaveBeenLastCalledWith(["kind:fact", "p1"]);
  await user.click(field());
  await user.keyboard("{Backspace}{Backspace}");
  expect(chips()).toEqual([]);
  expect(field()).toHaveFocus();
});

test("a required field keeps its last chip; a field that cannot be changed has no crosses", async () => {
  const seen = vi.fn();
  const user = userEvent.setup();
  const { unmount } = render(<Field start={["kind:fact"]} seen={seen} required />);
  expect(screen.queryByRole("button", { name: /^Убрать/ })).toBeNull();
  await user.click(field());
  await user.keyboard("{Backspace}");
  expect(seen).not.toHaveBeenCalled();
  unmount();
  render(<Field start={["kind:fact", "tag:зима"]} disabled />);
  expect(field()).toBeDisabled();
  expect(screen.queryByRole("button", { name: /^Убрать/ })).toBeNull();
});

test("the list says that it waits, that nothing is left and that it failed, with «Повторить» for the keyboard too", async () => {
  const again = vi.fn();
  const seen = vi.fn();
  const user = userEvent.setup();
  const none: ChipGroup[] = [];
  const { rerender } = render(<Field groups={none} loading seen={seen} />);
  await user.click(field());
  expect(screen.getByText("Загрузка…")).toBeInTheDocument();
  rerender(<Field groups={none} seen={seen} />);
  expect(screen.getByText("Всё выбрано")).toBeInTheDocument();
  rerender(<Field groups={none} error onRetry={again} seen={seen} />);
  expect(screen.getByRole("option", { name: /^Не удалось загрузить\s*Повторить$/ })).toBeInTheDocument();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(again).toHaveBeenCalledTimes(1);
  expect(seen).not.toHaveBeenCalled();
});

describe("more than three lines of chips", () => {
  const start = tags.map((tag) => `tag:${tag}`);
  let room = 14;
  let resized = () => {};
  /** jsdom has no layout: the chips stand in lines of so many letters here. */
  function topOf(this: HTMLElement) {
    if (!this.classList.contains("chipfield__chip")) return 0;
    let [line, used] = [0, 0];
    for (const chip of this.parentElement?.children ?? []) {
      const letters = (chip.textContent ?? "").length;
      if (used + letters > room) [line, used] = [line + 1, 0];
      used += letters;
      if (chip === this) break;
    }
    return line * 26;
  }
  beforeEach(() => {
    room = 14;
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(topOf);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        run: () => void;
        constructor(run: () => void) {
          this.run = run;
        }
        observe(el: Element) {
          if (el.classList.contains("chipfield")) resized = this.run;
        }
        unobserve() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("they wait behind «Ещё N», and Backspace never takes one out of sight", async () => {
    const user = userEvent.setup();
    render(<Field start={start} />);
    const rest = await screen.findByRole("button", { name: "Ещё 4" });
    expect(chips()).toHaveLength(4);
    await user.click(field());
    await user.keyboard("{Escape}{Backspace}");
    await waitFor(() => expect(chips()).toHaveLength(8));
    expect(rest).not.toBeInTheDocument();
  });

  test("a field of one line keeps the rest of them behind «Ещё N»", async () => {
    const { rerender } = render(<Field start={start} lines={1} />);
    const rest = await screen.findByRole("button", { name: /^Ещё/ });
    expect(chips().length).toBeLessThan(4);
    expect(rest).toHaveAccessibleName(`Ещё ${start.length - chips().length}`);
    room = 1000;
    rerender(<Field key="wide" start={start} lines={1} />);
    expect(chips()).toHaveLength(start.length);
  });

  test("a chip that gets its name later and a narrower field are measured again", async () => {
    const waiting = groups.map((g) => ({ ...g, options: g.options.map((o) => ({ ...o, text: "…" })) }));
    const { rerender } = render(<Field start={start} groups={waiting} />);
    expect(chips()).toHaveLength(8);
    rerender(<Field start={start} />);
    expect(await screen.findByRole("button", { name: "Ещё 4" })).toBeInTheDocument();
    const resize = (px: number, letters: number) => {
      const box = document.querySelector(".chipfield") as HTMLElement;
      Object.defineProperty(box, "clientWidth", { configurable: true, value: px });
      room = letters;
      act(() => resized());
    };
    resize(800, 100);
    await waitFor(() => expect(chips()).toHaveLength(8));
    resize(200, 14);
    expect(await screen.findByRole("button", { name: "Ещё 4" })).toBeInTheDocument();
    expect(chips()).toHaveLength(4);
  });
});

describe("the motion of the chips", () => {
  const played: { el: Element; frames: Keyframe[]; ms: number }[] = [];
  const box = document.createElement("div");
  const [list, ghosts] = [document.createElement("div"), document.createElement("span")];
  let end = () => {};
  beforeEach(async () => {
    played.length = 0;
    box.append(list, ghosts);
    document.body.append(box);
    list.innerHTML = "<i>1</i><i>2</i>";
    Object.assign(Element.prototype, {
      animate(this: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
        played.push({ el: this, frames, ms: Number(timing.duration) });
        return { cancel() {} };
      },
    });
    end = watchChips(box, list, ghosts, { fold: () => false, width: () => {} });
    await new Promise((done) => requestAnimationFrame(done));
  });
  afterEach(() => {
    end();
    box.remove();
    delete (Element.prototype as Partial<Element>).animate;
    delete document.documentElement.dataset.move;
  });
  const change = async () => {
    const added = document.createElement("b");
    await act(async () => {
      list.firstElementChild?.remove();
      list.append(added);
    });
    return added;
  };

  test("a new chip opens from .96, a removed one fades where it stood and is not a chip any more", async () => {
    expect(played).toEqual([]);
    const added = await change();
    expect(played.filter((p) => p.el === added).map((p) => p.frames[0])).toEqual([
      { opacity: 0 },
      { scale: "0.96" },
    ]);
    expect(played.find((p) => ghosts.contains(p.el))?.frames[1]).toEqual({ opacity: 0, scale: "0.96" });
    expect(list.children).toHaveLength(2);
  });

  test("with less motion only the opacity changes; with none nothing plays", async () => {
    document.documentElement.dataset.move = "fade";
    await change();
    const moved = new Set(played.flatMap((p) => p.frames.flatMap((f) => Object.keys(f))));
    expect([...moved]).toEqual(["opacity"]);
    played.length = 0;
    document.documentElement.dataset.move = "still";
    await change();
    expect(played).toEqual([]);
  });
});

test("a field with nothing to offer takes what is typed, in the form the caller gives it", async () => {
  const seen = vi.fn();
  const user = userEvent.setup();
  const free = (text: string) => (text.includes(".") ? text.toLowerCase().replace(/^https:\/\//, "") : null);
  render(<Field groups={[]} seen={seen} free={free} none="Впишите адрес целиком" />);
  await user.type(field(), "forum");
  expect(screen.getByText("Впишите адрес целиком")).toBeInTheDocument();
  await user.keyboard("{Enter}");
  expect(seen).not.toHaveBeenCalled();
  await user.clear(field());
  await user.type(field(), "https://Forum.example");
  expect(options()).toEqual(["forum.example"]);
  await user.keyboard("{Enter}");
  expect(seen).toHaveBeenCalledWith(["forum.example"]);
  expect(chips()).toEqual(["forum.example"]);
});
