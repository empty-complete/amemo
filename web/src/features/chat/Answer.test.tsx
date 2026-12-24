import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { i18n } from "../../app/i18n";
import { renderWithApp } from "../../test/render";
import { Answer } from "./Answer";
import { terms } from "./glossary";
import { citedAll, listed, renderAnswer } from "./render";

const ref = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
// запись из моков (records-b.json): её название приходит по /records/{ref}
const other = "atm:0193b7c2-5e1a-7d40-9f2e-000000000016";
const options = {
  sources: [{ ref, label: "Seminar" }],
  terms: terms("en"),
  href: (r: string) => `/x/${r}`,
  unknown: "record",
};

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

test("Markdown becomes paragraphs, lists, emphasis, modest headings, code and tables", () => {
  const box = document.createElement("div");
  box.append(
    renderAnswer(
      "# Plan\n\nI can **find** notes:\n\n- one\n- two\n\n`code`\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[site](https://example.com)",
      options,
    ),
  );
  expect(box.querySelector("h1")).toBeNull();
  expect(box.querySelector("p.chat-heading strong")).toHaveTextContent("Plan");
  expect(box.querySelector("strong")).not.toBeNull();
  expect(box.querySelectorAll("li")).toHaveLength(2);
  expect(box.querySelector("code")).toHaveTextContent("code");
  expect(box.querySelector(".chat-table table td")).toHaveTextContent("1");
  const link = box.querySelector<HTMLAnchorElement>(
    'a[href="https://example.com"]',
  );
  expect(link?.target).toBe("_blank");
  expect(link?.rel).toBe("noopener noreferrer");
  expect(box.textContent).not.toContain("**");
});

test("raw HTML in an answer is shown as text and a script never runs", () => {
  const w = window as unknown as { pwned?: boolean };
  const box = document.createElement("div");
  document.body.append(box);
  box.append(
    renderAnswer(
      '<script>window.pwned = true</script><img src=x onerror="window.pwned=true"> [x](javascript:alert(1))',
      options,
    ),
  );
  expect(box.querySelector("script, img, iframe")).toBeNull();
  expect(box.textContent).toContain("<script>window.pwned = true</script>");
  expect(box.querySelector('a[href^="javascript"]')).toBeNull();
  expect(w.pwned).toBeUndefined();
  box.remove();
});

test("citations and record references become chips with the record title", () => {
  const box = document.createElement("div");
  box.append(
    renderAnswer(`At nine [1], see ${other} and [7]. \`${ref}\``, options),
  );
  const chips = box.querySelectorAll<HTMLAnchorElement>("a.chat-ref");
  expect([...chips].map((a) => a.textContent)).toEqual(["Seminar", "record"]);
  expect(chips[0]?.getAttribute("href")).toBe(`/x/${ref}`);
  expect(chips[1]?.dataset.pending).toBe("");
  expect(box.textContent).not.toContain("[7]"); // no such source: the bare mark is dropped
  expect(box.querySelector("code")?.textContent).toBe(ref); // code is left as it is
});

test("only the first use of a term is marked, and its definition shows on focus and on tap", async () => {
  const user = userEvent.setup();

  await renderWithApp(
    <Answer
      text={`A seed has no links. Another seed stays a seed. See ${other}.`}
      sources={[]}
    />,
  );
  const marks = await screen.findAllByRole("button", { name: /seed|links/i });
  expect(marks.map((m) => m.textContent)).toEqual(["seed", "links"]);
  // the chip of an unknown record gets its title
  expect(
    await screen.findByRole("link", {
      name: "В-2 завышает влажность при обмерзании",
    }),
  ).toBeInTheDocument();
  const seed = marks[0] as HTMLElement;
  await user.tab();
  expect(seed).toHaveFocus();
  const tip = await screen.findByRole("tooltip");
  expect(tip).toHaveTextContent("A seed is a record with no accepted links.");
  expect(seed).toHaveAttribute("aria-describedby", tip.id);
  fireEvent.keyDown(seed, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  await user.click(marks[1] as HTMLElement);
  expect(
    within(await screen.findByRole("tooltip")).getByText("link"),
  ).toBeInTheDocument();
});

test("a run of citations is a list: its marks leave the text and its records go to the cards", () => {
  const text = "Found three notes [1], [2] and [3]. One is older [2].";
  expect(listed(text)).toEqual([0, 1, 2]);
  expect(citedAll(text)).toEqual([0, 1, 2]);
  const box = document.createElement("div");
  box.append(renderAnswer(text, options));
  expect(box.textContent?.trim()).toBe("Found three notes. One is older .");
  expect(box.querySelectorAll("a.chat-ref")).toHaveLength(0);
});
