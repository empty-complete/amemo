import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import main from "../../../i18n/ru.json";
import { server } from "../../../mocks/node";
import team from "../../team/i18n/ru.json";
import { OWN_SERVICE } from "../../team/LinkCard";
import { AboutLinkPage } from "./LinkPage";

test("a stranger opens the link: the code goes to /about/look and the page shows the crystal", async () => {
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/about/look", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({
        crystal: { id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b", name: "Кухня" },
        about: "Ножи и рецепты",
        topics: ["ножи"],
        records: 410,
      });
    }),
  );
  window.history.replaceState(null, "", "/ui/about#secret-code-1");
  render(<AboutLinkPage />);
  expect(await screen.findByRole("heading", { name: "Кухня" })).toBeInTheDocument();
  expect(screen.getByText("Ножи и рецепты")).toBeInTheDocument();
  expect(screen.getByText("ножи").matches(".about__topics > li > span")).toBe(true);
  expect(screen.getByText("Записей: 410")).toBeInTheDocument();
  expect(asked).toEqual([{ link: "secret-code-1" }]);
  // «Открыть в amemo» stands under it all and carries the whole link to the own amemo
  const link = `${window.location.origin}/about#secret-code-1`;
  const open = screen.getByRole("link", { name: "Открыть в amemo" });
  expect(open).toHaveAttribute("href", `${OWN_SERVICE}/ui/#open=${encodeURIComponent(link)}`);
  const after = screen.getByText("Записей: 410").compareDocumentPosition(open);
  expect(after & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(window.location.hash).toBe("");
});

test("a closed link says that it does not work and leads to amemo", async () => {
  server.use(
    http.post("/api/v1/about/look", () =>
      HttpResponse.json(
        { type: "about:blank", title: "no such page", status: 404, code: "not_found" },
        { status: 404, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  window.history.replaceState(null, "", "/ui/about#closed-code-1");
  render(<AboutLinkPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent(main.join.invalid + main.join.invalid_text);
  expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([`${OWN_SERVICE}/ui/`]);
});

test("«Попросить доступ»: the code stays in this browser, only its hash goes; the same link shows the answer and «Войти»", async () => {
  const sent: Record<string, string>[] = [];
  let state = "waiting";
  server.use(
    http.post("/api/v1/about/look", () =>
      HttpResponse.json({
        crystal: { id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b", name: "Кухня" },
        about: null,
        topics: [],
        records: 10,
        features: ["about", "ask"],
      }),
    ),
    http.post("/api/v1/asks", async ({ request }) => {
      sent.push((await request.json()) as Record<string, string>);
      return HttpResponse.json({ state: "waiting" }, { status: 201 });
    }),
    http.post("/api/v1/asks/look", () =>
      HttpResponse.json({ state, ...(state === "yes" ? { role: "reader" } : {}) }),
    ),
  );
  window.localStorage.clear();
  window.history.replaceState(null, "", "/ui/about#secret-code-2");
  const first = render(<AboutLinkPage />);
  const ask = await screen.findByRole("button", { name: "Попросить доступ" });
  expect(ask).toHaveClass("button--primary");
  const open = screen.getByRole("link", { name: main.join.open_app });
  expect(open).toHaveClass("button--outline");
  expect(open.nextElementSibling).toBe(ask);
  await userEvent.click(ask);
  await userEvent.type(screen.getByLabelText(team.team.ask.name), "Вера");
  await userEvent.click(screen.getByRole("button", { name: team.team.ask.do }));
  expect(await screen.findByText("Ждёт ответа")).toBeInTheDocument();
  // not the main button while the request waits, and still a button with a border, not a link
  expect(screen.getByRole("link", { name: main.join.open_app })).toHaveClass("button--outline");
  expect(sent).toHaveLength(1);
  expect(sent[0]?.link).toBe("secret-code-2");
  expect(sent[0]?.code_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(JSON.stringify(sent[0])).not.toContain(
    Object.values(JSON.parse(localStorage["amemo.asks.here"]))[0],
  );
  first.unmount();
  state = "yes"; // the tab was closed; the administrator accepted
  window.history.replaceState(null, "", "/ui/about#secret-code-2");
  const accepted = render(<AboutLinkPage />);
  expect(await screen.findByText("Вас приняли")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Войти" }).getAttribute("href")).toMatch(/^\/join#/);
  expect(sent).toHaveLength(1);
  accepted.unmount();
  state = "no";
  window.history.replaceState(null, "", "/ui/about#secret-code-2");
  render(<AboutLinkPage />);
  expect(await screen.findByText("Отказ")).toBeVisible();
  expect(screen.getByRole("button", { name: team.team.ask.drop })).toBeVisible();
});

test("«Попросить доступ» without network: the form keeps the text, and the next press sends the same hash", async () => {
  const sent: Record<string, string>[] = [];
  let down = true;
  server.use(
    http.post("/api/v1/about/look", () =>
      HttpResponse.json({
        crystal: { id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b", name: "Кухня" },
        about: null,
        topics: [],
        records: 10,
        features: ["about", "ask"],
      }),
    ),
    http.post("/api/v1/asks", async ({ request }) => {
      sent.push((await request.json()) as Record<string, string>);
      return down ? HttpResponse.error() : HttpResponse.json({ state: "waiting" }, { status: 201 });
    }),
  );
  window.localStorage.clear();
  window.history.replaceState(null, "", "/ui/about#secret-code-3");
  render(<AboutLinkPage />);
  await userEvent.click(await screen.findByRole("button", { name: team.team.ask.here }));
  await userEvent.type(screen.getByLabelText(team.team.ask.name), "Вера");
  await userEvent.click(screen.getByRole("button", { name: team.team.ask.do }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByText("Ждёт ответа")).not.toBeInTheDocument();
  expect(screen.getByLabelText(team.team.ask.name)).toHaveValue("Вера");
  down = false;
  await userEvent.click(screen.getByRole("button", { name: team.team.ask.do }));
  expect(await screen.findByText("Ждёт ответа")).toBeInTheDocument();
  expect(sent).toHaveLength(2);
  expect(sent[1]?.code_hash).toBe(sent[0]?.code_hash);
});
