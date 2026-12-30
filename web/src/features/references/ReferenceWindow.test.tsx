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
      const latin = body.latin ? " latin" : "";
      const text = `[1] ${String(body.style)} ${String(body.order)} ${String(body.language)}${latin}`;
      return HttpResponse.json({
        style: body.style,
        sorts: body.style === "apa",
        cyrillic: true,
        latex: "\\begin{thebibliography}{9}\n\\bibitem{a} A\n\\end{thebibliography}\n",
        missing: [],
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

test("«Список» в «Ещё» «Документов»: список всех карточек, ни одна строка не выбрана", async () => {
  const sent = serve();
  await renderWithApp(<ReferenceWindow source={{ all: true }} onClose={() => {}} />);
  expect(await screen.findByText(/elsevier-with-titles cited en/)).toBeInTheDocument();
  expect(sent[0]).toMatchObject({ all: true, remember: false });
  expect(sent[0]).not.toHaveProperty("refs");
});

test("the documents window ignores remembered options it does not show", async () => {
  const sent = serve();
  localStorage.setItem("amemo.remember.refs-order", "alpha");
  localStorage.setItem("amemo.remember.refs-language", "ru");
  localStorage.setItem("amemo.remember.refs-latin", "yes");
  await renderWithApp(<ReferenceWindow source={{ all: true }} documents={10} onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  expect(dialog.querySelector(".setgroup__rows")).toHaveAttribute("data-dense");
  await waitFor(() => expect(sent[0]).toMatchObject({ order: "cited", language: "en", latin: false }));
  expect(localStorage.getItem("amemo.remember.refs-order")).toBe("alpha");
});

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
  await user.click(screen.getByRole("checkbox", { name: "Латиницей" }));
  expect(await screen.findByText(/elsevier-with-titles alpha ru latin/)).toBeInTheDocument();
  expect(localStorage.getItem("amemo.remember.refs-latin")).toBe("yes");

  // a style that sorts itself has no order; GOST prints in the language of each card
  await choose(user, "Стиль", "APA 7");
  await screen.findByText(/apa alpha ru/);
  expect(screen.queryByRole("radio", { name: "По алфавиту" })).toBeNull();
  await choose(user, "Стиль", /ГОСТ|GOST/);
  await waitFor(() => expect(screen.queryByRole("button", { name: /Язык$/ })).toBeNull());
  expect(screen.queryByRole("checkbox", { name: "Латиницей" })).toBeNull();
});

test("a cited file whose work is not in the list is named above it", async () => {
  const left = ["proc.pdf", "a.pdf", "b.pdf", "c.pdf", "d.pdf", "e.pdf", "f.pdf"];
  serve();
  server.use(
    http.post("*/api/v1/references/list", () =>
      HttpResponse.json({
        style: "elsevier-with-titles",
        sorts: false,
        cyrillic: false,
        latex: "",
        missing: [],
        left,
        order: "cited",
        language: "en",
        lines: [],
        text: "",
        html: "",
      }),
    ),
  );
  await renderWithApp(<ReferenceWindow source={{ refs: ["atm:n"] }} onClose={() => {}} />);
  expect(await screen.findByText("Не в списке: proc.pdf, a.pdf, b.pdf, c.pdf, d.pdf +2")).toBeInTheDocument();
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
  expect(await screen.findByText("Нет года")).toBeInTheDocument();
  vi.stubGlobal("Blob", Parts); // after the answers: the mock service makes real ones
  await user.click(screen.getByRole("button", { name: "Скопировать" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  vi.unstubAllGlobals();
  const plain = blobs["text/plain"]?.parts.join("") ?? "";
  const html = blobs["text/html"]?.parts.join("") ?? "";
  expect(plain).toBe("[1] elsevier-with-titles cited en\n[2] B");
  expect(plain + html).not.toMatch(/No year|Нет года|Добавить/);
});

test("one button copies, the rest is in ⋯; a card without a year leads to its field", async () => {
  serve();
  const user = userEvent.setup();
  const close = vi.fn();
  const { router } = await renderWithApp(<ReferenceWindow source={{ refs: ["atm:n"] }} onClose={close} />);
  await screen.findByText("Нет года");
  // the foot: ⋯ and the one filled button
  expect(screen.queryByRole("button", { name: /LaTeX|Сохранить/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Ещё" }));
  expect(screen.getAllByRole("menuitem").map((x) => x.textContent)).toEqual([
    "Для LaTeX",
    "Сохранить файл",
    "Вставить текст статьи",
  ]);
  await user.click(screen.getByRole("menuitem", { name: "Вставить текст статьи" }));
  const text = await screen.findByRole("textbox", { name: "Вставить текст статьи" });
  await waitFor(() => expect(text).toHaveFocus());
  // the card with a year has nothing to add
  await user.click(screen.getByRole("link", { name: "Добавить" }));
  expect(close).toHaveBeenCalledOnce();
  await waitFor(() => expect(router.state.location.search).toEqual({ field: "issued" }));
  expect(decodeURIComponent(router.state.location.pathname)).toBe("/atom/atm:a");
});

test("П8.28: a long list shows its count and «Стоп» stops the job", async () => {
  const job = (state: string) => ({
    id: "0190f5d3-1111-7000-8000-000000000001",
    kind: "list",
    state,
    total: 5000,
    done: 1200,
    failed: 0,
    started_at: "2026-12-26T10:00:00+00:00",
    stopped_at: state === "stopped" ? "2026-12-26T10:00:05+00:00" : null,
    finished_at: null,
  });
  let state = "running";
  const stopped: string[] = [];
  server.use(
    http.get("*/api/v1/references/styles", () =>
      HttpResponse.json({ styles: STYLES, last: "elsevier-with-titles" }),
    ),
    http.post("*/api/v1/references/list", () => {
      state = "running";
      return HttpResponse.json({ job: job("running"), missing: [] }, { status: 202 });
    }),
    http.get("*/api/v1/references/list/:id", () => HttpResponse.json({ job: job(state) })),
    http.post("*/api/v1/documents/jobs/:id/stop", ({ params }) => {
      stopped.push(String(params.id));
      state = "stopped";
      return HttpResponse.json(job("stopped"));
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ReferenceWindow source={{ folder: "Статья" }} onClose={() => {}} />);
  expect(await screen.findByText(/^Готово 1\s200 из 5\s000$/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Стоп" }));
  await waitFor(() => expect(stopped).toEqual(["0190f5d3-1111-7000-8000-000000000001"]));
  // lists-6: a stopped job is not shown as running; «Продолжить» asks for the list again (a new job)
  expect(await screen.findByRole("button", { name: "Продолжить" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Стоп" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Продолжить" }));
  expect(await screen.findByRole("button", { name: "Стоп" })).toBeInTheDocument();
  // another option while it prints: the running job is stopped before the list is asked again
  stopped.length = 0;
  await user.click(screen.getByRole("radio", { name: "По алфавиту" }));
  await waitFor(() => expect(stopped).toEqual(["0190f5d3-1111-7000-8000-000000000001"]));
});
