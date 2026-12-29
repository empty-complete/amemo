// A page with scripts of a record: a row that waits for a press, and a frame with nothing of ours in it.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { RecordText } from "../record/RecordText";
import { runBlock as block, SAG } from "./runSample";

let asked: unknown[] = [];
beforeEach(() => {
  asked = [];
  server.use(
    http.post("/api/v1/run", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ src: `http://127.0.0.1:3000/run/${asked.length}` });
    }),
  );
});

const show = (text: string, runs: boolean | "away" = true, was?: string) =>
  renderWithApp(
    <>
      <input aria-label="Поле" />
      <RecordText
        payload={{ kind: "note", body: { ru: text } }}
        base={was === undefined ? undefined : { kind: "note", body: { ru: was } }}
        pictures={runs === "away" ? { id: "away/0193" } : { id: "atm:0193", own: true, runs }}
      />
    </>,
  );
const button = (name: string) => screen.findByRole("button", { name });
const frame = () => document.querySelector("iframe");
const opened = () => screen.findByLabelText<HTMLIFrameElement>("Прогиб каната");

test("one press opens the page of the row, the next one takes it away, and each opens a new one", async () => {
  await show(`Провис при 120 кН – 3,4 м.\n\n${block(SAG)}`);
  await userEvent.click(await button("Запустить"));
  const page = await opened();
  expect(asked).toEqual([{ html: `${SAG}\n`, theme: "light" }]);
  // letter for letter: one word more in sandbox and the page has our address, our storage or our window
  expect(Object.fromEntries([...page.attributes].map((x) => [x.name, x.value]))).toEqual({
    class: "run__frame",
    "aria-label": "Прогиб каната",
    sandbox: "allow-scripts",
    allow: "focus-without-user-activation 'none'; clipboard-read 'none'; clipboard-write 'none'",
    referrerpolicy: "no-referrer",
    src: "http://127.0.0.1:3000/run/1",
  });
  await userEvent.click(await button("Остановить"));
  await waitFor(() => expect(frame()).toBeNull());
  await userEvent.click(await button("Запустить"));
  expect(await opened()).toHaveAttribute("src", "http://127.0.0.1:3000/run/2");
});

test("nothing opens by itself, and a page without a title is «HTML»", async () => {
  await show(block("<b>1</b>"));
  expect(await screen.findByText("HTML")).toBeVisible();
  expect(await button("Запустить")).toBeVisible();
  expect(document.querySelector(".prose pre")).toBeNull();
  expect(frame()).toBeNull();
  expect(asked).toEqual([]);
});

test("where the page cannot run, its name stands above the closed code", async () => {
  await show(block(SAG), false);
  expect(await screen.findByText("Прогиб каната")).toBeVisible();
  expect(screen.getByText("Откроется в amemo на компьютере")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Запустить" })).toBeNull();
  const code = document.querySelector(".prose pre");
  expect(code).not.toBeVisible();
  const more = await button("Показать код");
  expect(more).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(more);
  expect(code).toBeVisible();
  expect(code?.textContent).toBe(`${SAG}\n`);
  await userEvent.click(await button("Свернуть"));
  expect(code).not.toBeVisible();
  expect(asked).toEqual([]);
  expect(frame()).toBeNull();
});

test.each<[string, string, boolean | "away", string | undefined]>([
  ["in another crystal", block(SAG), "away", undefined],
  ["compared with another version", block(SAG), true, block(SAG.replace("1 + 1", "1 + 2"))],
  ["over 200 KB", block(SAG + "я".repeat(100 * 1024)), true, undefined],
])("it stays code %s", async (_, text, runs, was) => {
  await show(text, runs, was);
  await waitFor(() => expect(document.querySelector(".prose pre")).toHaveTextContent("Прогиб каната"));
  expect(screen.queryByRole("button")).toBeNull();
});

test("without a title the first lines stay in sight and a press shows them all", async () => {
  await show(block(Array.from({ length: 9 }, (_, i) => `<p>Опора ${i + 1}</p>`).join("\n")), false);
  const more = await button("Показать код");
  const code = document.querySelector(".prose pre");
  expect(code).toHaveAttribute("data-closed", "true");
  expect(code).toHaveTextContent("Опора 9");
  await userEvent.click(more);
  expect(code).toHaveAttribute("data-closed", "false");
  await userEvent.click(await button("Свернуть"));
  expect(code).toHaveAttribute("data-closed", "true");
});

/** The page takes the keys, as `window.focus()` of its script would. */
const take = (page: HTMLIFrameElement) => {
  page.tabIndex = -1; // a frame of jsdom takes no focus otherwise
  act(() => page.focus());
  fireEvent.blur(window);
};

test("a page that takes the keys while one types gives them back; the third time it stops", async () => {
  await show(block(SAG));
  await userEvent.click(await button("Запустить"));
  const page = await opened();
  const field = screen.getByLabelText("Поле");
  await userEvent.type(field, "ветер");
  for (let time = 1; time < 3; time++) {
    take(page);
    await waitFor(() => expect(field).toHaveFocus());
  }
  expect(frame()).toBe(page);
  take(page);
  await waitFor(() => expect(frame()).toBeNull());
  expect(await button("Запустить")).toBeVisible();
  expect(field).toHaveFocus();
});

test("the keys stay in a page to which Tab led, and in one opened by a finger", async () => {
  await show(block(SAG));
  // the page looks who has the keys in a task of its own: after this one it has looked
  const looked = () => act(() => new Promise<void>((done) => setTimeout(done)));
  await userEvent.click(await button("Запустить"));
  const page = await opened();
  fireEvent.keyDown(await button("Остановить"), { key: "Tab" });
  take(page);
  await looked();
  expect(page).toHaveFocus();

  await userEvent.click(await button("Остановить"));
  await waitFor(() => expect(frame()).toBeNull());
  await userEvent.pointer({ target: await button("Запустить"), keys: "[TouchA]" });
  const touched = await opened();
  take(touched);
  await looked();
  expect(touched).toHaveFocus();
});
