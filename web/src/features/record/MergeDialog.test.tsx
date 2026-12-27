// «Объединить записи»: человек правит весь текст, у отклонения — оба под их названиями, и на его языке.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { MergeDialog } from "./MergeDialog";

const OLDER = "atm:019a0000-0000-7000-8000-000000000001";
const NEWER = "atm:019a0000-0000-7000-8000-000000000002";

const record = (kind: string) =>
  http.get("/api/v1/records/:ref", ({ params }) =>
    HttpResponse.json({
      ref: String(params.ref),
      target: "atom",
      revision: 1,
      payload: { kind, label: { ru: "Анкер" } },
      status: "draft",
      review_state: "none",
      recorded_at: "2026-12-20T10:00:00Z",
      agent: "person:ann",
      sources: [],
      open_items: [],
    }),
  );

/** Открывает окно с предложенным текстом; ответ — тексты, которые ушли с «Объединить». */
async function open(kind: string, texts: Record<string, unknown>) {
  const sent: Record<string, unknown>[] = [];
  server.use(
    record(kind),
    http.get("/api/v1/merges/preview", () =>
      HttpResponse.json({
        survivor: OLDER,
        retired: NEWER,
        revision: 1,
        body: { kind, label: { ru: "Анкер" }, ...texts },
        same: ["label"],
        differs: ["body"],
      }),
    ),
    http.post("/api/v1/merges", async ({ request }) => {
      sent.push(((await request.json()) as { text: Record<string, unknown> }).text);
      return HttpResponse.json(
        { id: "m", changeset_id: "c", survivor: OLDER, retired: NEWER, revision: 2, moved: [], auto: false },
        { status: 201 },
      );
    }),
  );
  await renderWithApp(
    <MergeDialog
      current={{ ref: OLDER, label: "Анкер" }}
      kind={kind}
      other={{ ref: NEWER, label: "Анкер" }}
      onClose={() => {}}
    />,
  );
  return sent;
}

test("both texts of a deviation are edited under their names", async () => {
  const user = userEvent.setup();
  const sent = await open("deviation", {
    body: { ru: "М10 не держит." },
    description: { ru: "Поставили М12." },
  });
  const decided = await screen.findByLabelText("Решили");
  await waitFor(() => expect(decided).toHaveValue("Поставили М12."));
  expect(screen.getByLabelText("Не прошло")).toHaveValue("М10 не держит.");
  await user.clear(decided);
  await user.type(decided, "Поставили М14.");
  await user.click(screen.getByRole("button", { name: "Объединить" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ body: { ru: "М10 не держит." }, description: { ru: "Поставили М14." } });
});

test("a text in the other language is shown and is not lost", async () => {
  const sent = await open("project", { body: { en: "The anchor slips." } });
  const text = await screen.findByLabelText("Текст");
  await waitFor(() => expect(text).toHaveValue("The anchor slips."));
  await userEvent.click(screen.getByRole("button", { name: "Объединить" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ body: { en: "The anchor slips." } });
});

test("the older record stands first; the one that goes says what becomes of it, for either choice", async () => {
  const user = userEvent.setup();
  server.use(
    record("project"),
    http.get("/api/v1/merges/preview", ({ request }) => {
      const survivor = new URL(request.url).searchParams.get("survivor");
      const values = { [OLDER]: "Фасад", [NEWER]: "Кровля" };
      const retired = survivor === OLDER ? NEWER : OLDER;
      return HttpResponse.json({
        survivor,
        retired,
        revision: 1,
        body: { kind: "project", label: { ru: "Анкер" } },
        same: ["label"],
        differs: ["url"],
        conflicts: [{ field: "url", survivor: values[survivor as string], retired: values[retired] }],
      });
    }),
  );
  await renderWithApp(
    <MergeDialog
      current={{ ref: NEWER, label: "Анкер" }}
      kind="project"
      other={{ ref: OLDER, label: "Анкер" }}
      onClose={() => {}}
    />,
  );
  const which = await screen.findByRole("radiogroup", { name: "Какая запись останется?" });
  const [first, second] = within(which).getAllByRole("radio");
  expect(first).toBeChecked();
  expect(first).toHaveAttribute("value", OLDER);
  expect(which).toHaveTextContent("станет ссылкой на первую");
  await user.click(await screen.findByRole("radio", { name: /Кровля/ }));
  await user.type(screen.getByLabelText("Название"), " М10");
  await user.click(second as HTMLElement);
  expect(within(which).getAllByRole("radio")[0]).toBe(first);
  expect(which).toHaveTextContent("станет ссылкой на вторую");
  expect(which).not.toHaveTextContent("станет ссылкой на первую");
  // what was typed and what was chosen stand: only the side of the value is another
  expect(await screen.findByRole("radio", { name: /^Кровля\s*у остающейся$/ })).toBeChecked();
  expect(screen.getByLabelText("Название")).toHaveValue("Анкер М10");
  expect(screen.queryByLabelText(/Другие названия/)).toBeNull();
});

test("the step of picking has nothing to press but the records", async () => {
  await renderWithApp(
    <MergeDialog current={{ ref: OLDER, label: "Анкер" }} kind="project" onClose={() => {}} />,
  );
  expect(await screen.findByRole("dialog", { name: "Объединить с…" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Объединить" })).toBeNull();
});
