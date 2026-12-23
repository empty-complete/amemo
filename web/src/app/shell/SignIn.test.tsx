import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { auth } from "../../api/auth";
import { draftFile, draftText, leftDrafts } from "../../features/write/drafts";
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
  return screen.getByRole("region", { name: "Черновики в этом браузере" });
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
  expect(rows.map((r) => r.textContent)).toEqual(["Без названия", "Замер у мачты"]);
  await user.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Скопировать" }));
  expect(write).toHaveBeenCalledWith("# Замер у мачты\n\nКратко\n\nВетер 18 м/с.");
  expect(await within(list).findByRole("status")).toHaveTextContent("Скопировано");
  expect(leftDrafts()).toHaveLength(2);
  for (const key of ["amemo.draft:new:none", "amemo.draft:edit:atm:1", "amemo.draft:new:ent:2"])
    expect(localStorage.getItem(key)).not.toBeNull();
});

test("«Скачать» saves the draft as a text file named after it", async () => {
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
  await userEvent.click(within(row).getByRole("button", { name: "Скачать" }));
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
  expect(screen.getByRole("dialog", { name: "Вход в общую службу" })).toBeInTheDocument();
  expect(screen.queryByRole("region")).toBeNull();
});
