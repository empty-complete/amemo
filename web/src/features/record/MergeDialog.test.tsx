// «Объединить записи»: человек правит весь текст, у отклонения — оба под их названиями, и на его языке.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { MergeDialog } from "./MergeDialog";

const OLDER = "atm:019a0000-0000-7000-8000-000000000001";
const NEWER = "atm:019a0000-0000-7000-8000-000000000002";

/** Открывает окно с предложенным текстом; ответ — тексты, которые ушли с «Объединить». */
async function open(kind: string, texts: Record<string, unknown>) {
  const sent: Record<string, unknown>[] = [];
  server.use(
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
    ),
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
