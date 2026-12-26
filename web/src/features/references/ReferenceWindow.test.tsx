import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose } from "../../test/select";
import ReferenceWindow from "./ReferenceWindow";

const style = (id: string, name: string, sorts = false, own_locale = false) => ({
  id,
  origin: "shipped" as const,
  name,
  name_en: name,
  updated: "2026-12-26",
  purpose: null,
  sorts,
  own_locale,
});

const STYLES = [
  style("elsevier-with-titles", "Elsevier"),
  style("apa", "APA 7", true),
  style("gost-2018", "ГОСТ Р 7.0.100-2018", false, true),
];

function serve() {
  const sent: Record<string, unknown>[] = [];
  server.use(
    http.get("*/api/v1/references/styles", () =>
      HttpResponse.json({ styles: STYLES, last: "elsevier-with-titles" }),
    ),
    http.post("*/api/v1/references/list", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      const text = `[1] ${String(body.style)} ${String(body.order)} ${String(body.language)}`;
      return HttpResponse.json({
        style: body.style,
        sorts: body.style === "apa",
        order: body.order,
        language: body.language,
        lines: [
          { id: "atm:a", text, html: `<i>${text}</i>`, latex: text, marks: ["no_year"] },
          { id: "atm:b", text: "[2] B", html: "[2] B", latex: "[2] B", marks: [] },
        ],
        text: `${text}\n[2] B`,
        html: `<p><i>${text}</i></p>\n<p>[2] B</p>`,
      });
    }),
  );
  return sent;
}

beforeEach(() => localStorage.clear());

test("П8.20: Elsevier first; the order and the language change the list and are remembered", async () => {
  const sent = serve();
  const user = userEvent.setup();
  await renderWithApp(<ReferenceWindow source={{ refs: ["atm:n"] }} onClose={() => {}} />);
  expect(await screen.findByText(/elsevier-with-titles cited en/)).toBeInTheDocument();
  expect(sent[0]).toMatchObject({
    refs: ["atm:n"],
    style: "elsevier-with-titles",
    order: "cited",
    language: "en",
  });

  await user.click(screen.getByRole("radio", { name: "По алфавиту" }));
  await choose(user, "Язык", "Русский");
  expect(await screen.findByText(/elsevier-with-titles alpha ru/)).toBeInTheDocument();
  expect(localStorage.getItem("amemo.remember.refs-order")).toBe("alpha");
  expect(localStorage.getItem("amemo.remember.refs-language")).toBe("ru");

  // a style that sorts itself has no order; GOST prints in the language of each card
  await choose(user, "Стиль", "APA 7");
  await screen.findByText(/apa alpha ru/);
  expect(screen.queryByRole("radio", { name: "По алфавиту" })).toBeNull();
  await choose(user, "Стиль", /ГОСТ|GOST/);
  await waitFor(() => expect(screen.queryByRole("button", { name: /Язык$/ })).toBeNull());
});

test("П8.13: the mark is shown in the window, never in the copied text", async () => {
  serve();
  const user = userEvent.setup();
  const write = vi.fn(async (_items: ClipboardItem[]) => {});
  const blobs: Record<string, { parts: string[] }> = {};
  class Item {
    constructor(parts: Record<string, { parts: string[] }>) {
      Object.assign(blobs, parts);
    }
  }
  class Parts {
    constructor(public parts: string[]) {}
  }
  vi.stubGlobal("ClipboardItem", Item);
  Object.defineProperty(navigator, "clipboard", { value: { write, writeText: vi.fn() }, configurable: true });
  await renderWithApp(<ReferenceWindow source={{ tag: "узлы" }} onClose={() => {}} />);
  expect(await screen.findByText("Неполная: нет года")).toBeInTheDocument();
  vi.stubGlobal("Blob", Parts); // after the answers: the mock service makes real ones
  await user.click(screen.getByRole("button", { name: "Скопировать" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  vi.unstubAllGlobals();
  const plain = blobs["text/plain"]?.parts.join("") ?? "";
  const html = blobs["text/html"]?.parts.join("") ?? "";
  expect(plain).toBe("[1] elsevier-with-titles cited en\n[2] B");
  expect(plain + html).not.toMatch(/Incomplete|Неполная/);
});
