import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { personPage, usePersonPage } from "../features/people/store";
import { renderWithApp } from "../test/render";
import { Author, AuthorCheck, CreditAuthor, PersonName } from "./Author";

afterEach(() => act(() => personPage.enable(false)));

function Shown() {
  return <span data-testid="open">{usePersonPage() ?? ""}</span>;
}

test("a text of an agent: the bubble says «агент», its tooltip and the screen reader name the model", async () => {
  const { container } = await renderWithApp(
    <Author name="Анна" agent="model:claude-code" model="claude-opus-5-6" effort="xhigh" lang="ru" />,
  );
  expect(container.querySelector(".author__ai")?.getAttribute("data-tip")).toBe("Opus\u00a05.6 XHigh");
  expect(container.querySelector(".author__ai")?.textContent).toBe("агент");
  expect(container.textContent).not.toMatch(/Claude Code/i);
  expect(container.querySelector(".sr-only")?.textContent).toBe(", агент, Opus\u00a05.6 XHigh");
});

test("an unknown model: no tooltip and never the program's name", async () => {
  const { container } = await renderWithApp(<Author name="Анна" agent="model:claude-code" lang="ru" />);
  expect(container.querySelector(".author__ai")?.hasAttribute("data-tip")).toBe(false);
  expect(container.querySelector(".sr-only")?.textContent).toBe(", агент");
  expect(container.textContent).not.toMatch(/Claude/);
});

test("a name carries its number and «Имя у меня»; pressed, it opens the person's page", async () => {
  const user = userEvent.setup();
  const anna = { uid: "0193b000-0000-7000-8000-0000000000b2", name: "Анна", num: 2 };
  const { rerender } = render(<PersonName person={anna} />);
  expect(screen.getByText("Анна (2)").tagName).not.toBe("BUTTON"); // no «Люди» here: plain text
  act(() => personPage.enable(true));
  rerender(
    <>
      <PersonName person={{ ...anna, label: "Аня с кухни" }} />
      <Shown />
    </>,
  );
  await user.click(screen.getByRole("button", { name: "Аня с кухни" }));
  expect(screen.getByTestId("open").textContent).toBe(anna.uid);
});

test("people-repairs-0: a record written by a person shows the number and opens the person's page", async () => {
  const user = userEvent.setup();
  act(() => personPage.enable(true));
  const anna = { uid: "0193b000-0000-7000-8000-0000000000b2", name: "Анна", num: 2 };
  await renderWithApp(
    <>
      <CreditAuthor credit={{ writer: "person:anna", person: anna } as never} />
      <Shown />
    </>,
  );
  await user.click(screen.getByRole("button", { name: "Анна (2)" }));
  expect(screen.getByTestId("open").textContent).toBe(anna.uid);
});

test("net-11: one mark at the name, and none for a right signature", () => {
  const bad = render(<AuthorCheck check={{ mark: "unconfirmed", why: "bad", date: null }} />);
  expect(bad.container.querySelectorAll(".author__check")).toHaveLength(1);
  expect(bad.container.textContent).toBe("Автор не подтверждён");
  const fresh = render(<AuthorCheck check={{ mark: "new_id", why: "waiting", date: "2026-12-24" }} />);
  expect(fresh.container.textContent).toMatch(/^Новый номер · 24 декабря/);
  const right = render(<AuthorCheck check={undefined} />);
  expect(right.container.querySelector(".author__check")).toBeNull();
});
