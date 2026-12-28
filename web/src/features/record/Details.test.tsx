// «Сведения» beside a record: the kind and the folder change at once and can be taken back, a refusal says what lacks.
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import views from "../../mocks/fixtures/records-b.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { waitingSave } from "../../test/waitingSave";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { RecordPage } from "./RecordPage";

type KindState = components["schemas"]["KindState"];

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const SENSOR = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const AT = "2026-12-04T10:00:00+00:00";

let state: KindState;
let puts: unknown[];
let unpinned: number;

beforeEach(() => {
  state = {
    ref: A3,
    kind: "fact",
    revision: 1,
    status: "accepted",
    pin: null,
    history: [],
    proposals: [],
    can_change: true,
  };
  puts = [];
  unpinned = 0;
  const pinned = (kind: string) => ({ kind, revision: 1, agent: "person:ann", reason: null, pinned_at: AT });
  server.use(
    http.get("/api/v1/records/:ref/kind", () => HttpResponse.json(state)),
    http.put("/api/v1/records/:ref/kind", async ({ request }) => {
      const body = (await request.json()) as { kind: string; revision: number };
      puts.push(body);
      if (body.kind === "parameter")
        return HttpResponse.json(
          {
            type: "about:blank",
            title: "template_unmet",
            status: 409,
            code: "template_unmet",
            detail: "atm:1 does not satisfy the template of parameter",
            issues: [
              {
                level: 1,
                severity: "violation",
                code: "unit_required",
                ref: A3,
                message: "unit is required",
              },
            ],
          },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        );
      const event = { action: "set" as const, before: state.kind, after: body.kind, revision: 1 };
      const at = `2026-12-04T10:0${puts.length}:00+00:00`;
      const history = [{ ...event, agent: "person:ann", at }, ...state.history];
      state = { ...state, kind: body.kind, pin: pinned(body.kind), history };
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/records/:ref/kind/pin", () => {
      state = { ...state, pin: pinned(state.kind) };
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/records/:ref/kind/unpin", () => {
      unpinned += 1;
      state = { ...state, pin: null };
      return HttpResponse.json(state);
    }),
  );
});

afterEach(async () => {
  cleanup();
  await act(async () => {});
  resetQueue();
});

/** The page of the record with its «Сведения» open beside it. */
async function details(user: ReturnType<typeof userEvent.setup>) {
  await renderWithApp(
    <>
      <RecordPage recordRef={A3} />
      <UndoToasts />
    </>,
    `/atom/${A3}`,
  );
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Сведения" }));
  return within(await screen.findByRole("complementary", { name: "Сведения" }));
}

test("вид меняют сразу и поверх нынешней версии; «Отменить» возвращает прежний, «Вернуть» — новый", async () => {
  const user = userEvent.setup();
  const beside = await details(user);
  await user.click(await beside.findByRole("button", { name: "Факт" }));
  await user.click(await screen.findByRole("menuitem", { name: "Вопрос" }));
  expect(await beside.findByRole("button", { name: "Вопрос" })).toBeInTheDocument();
  expect(screen.getByText("Изменено")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await beside.findByRole("button", { name: "Факт" })).toBeInTheDocument();
  // it was not pinned before, and is not now
  await user.click(await screen.findByRole("button", { name: "Вернуть" }));
  expect(unpinned).toBe(1);
  const now = await beside.findByRole("button", { name: "Вопрос" });
  const over = (kind: string) => ({ kind, revision: 1 });
  expect(puts).toEqual([over("question"), over("fact"), over("question")]);
  // its history is a step of the same menu
  await user.click(now);
  await user.click(await screen.findByRole("menuitem", { name: "История вида" }));
  const steps = within(await screen.findByRole("dialog", { name: "История вида" })).getAllByRole("listitem");
  expect(steps).toHaveLength(3);
  expect(steps[0]).toHaveTextContent("Факт → Вопрос");
});

test("новый вид ждёт моей правки текста и ложится поверх версии, которую она дала", async () => {
  const user = userEvent.setup();
  const beside = await details(user);
  const kind = await beside.findByRole("button", { name: "Факт" });
  const sent = waitingSave(A3);
  const saved = () => HttpResponse.json({ ...views[A3], revision: 1 + sent.length });
  server.use(http.get("/api/v1/records/:ref", saved));
  await user.click(kind);
  await user.click(await screen.findByRole("menuitem", { name: "Вопрос" }));
  await waitFor(() => expect(puts).toEqual([{ kind: "question", revision: 2 }]));
  expect(sent).toHaveLength(1);
});

test("отказ говорит, чего записи не хватает для вида, и вид остаётся прежним", async () => {
  const user = userEvent.setup();
  const beside = await details(user);
  await user.click(await beside.findByRole("button", { name: "Факт" }));
  await user.click(await screen.findByRole("menuitem", { name: "Параметр" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Вид не изменён: у записи нет нужных ему полей. Укажите единицу; для безразмерной величины — 1",
  );
  expect(screen.queryByText("Изменено")).toBeNull();
  expect(beside.getByRole("button", { name: "Факт" })).toBeInTheDocument();
});

test("вид закрепляют и открепляют; кому менять нельзя, тот видит слово без кнопки", async () => {
  const user = userEvent.setup();
  const beside = await details(user);
  await user.click(await beside.findByRole("button", { name: "Факт" }));
  await user.click(await screen.findByRole("menuitem", { name: "Закрепить вид" }));
  await waitFor(() => expect(state.pin?.kind).toBe("fact"));
  await user.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(state.pin).toBeNull());
  cleanup();
  resetQueue();
  state = { ...state, can_change: false };
  const read = await details(user);
  expect(await read.findByText("Факт")).toBeInTheDocument();
  expect(read.queryByRole("button", { name: "Факт" })).toBeNull();
});

test("без связи запись остаётся на месте и причина видна в сообщении", async () => {
  server.use(http.patch("/api/v1/records/:ref/folder", () => problem(409, "offline", "", "needs_connection")));
  const user = userEvent.setup();
  const beside = await details(user);
  await user.click(await beside.findByRole("button", { name: "Области/Приборы" }));
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(await dialog.findByRole("row", { name: "Метеоплощадка" }));
  await user.click(dialog.getByRole("button", { name: "Перенести" }));
  expect(await screen.findByText("Запись не перенесена: нет связи")).toBeVisible();
  expect(beside.getByRole("button", { name: "Области/Приборы" })).toBeInTheDocument();
});

test("папку выбирают в дереве, прежняя возвращается одним нажатием", async () => {
  const user = userEvent.setup();
  const beside = await details(user);
  await user.click(await beside.findByRole("button", { name: "Области/Приборы" }));
  const first = within(await screen.findByRole("dialog"));
  await user.click(await first.findByRole("row", { name: "Метеоплощадка" }));
  await user.click(first.getByRole("button", { name: "Перенести" }));
  expect(await screen.findByText("Перенесено в «Метеоплощадка»")).toBeVisible();
  expect(await beside.findByRole("button", { name: "Проекты/Метеоплощадка" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  expect(await beside.findByRole("button", { name: "Области/Приборы" })).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Вернуть" }));
  await user.click(await beside.findByRole("button", { name: "Проекты/Метеоплощадка" }));
  const second = within(await screen.findByRole("dialog"));
  await user.click(await second.findByRole("row", { name: "Основной" }));
  await user.click(second.getByRole("button", { name: "Перенести" }));
  expect(await screen.findByText("Перенесено в «Основной»")).toBeVisible();
  expect(await beside.findByRole("button", { name: "Без папки" })).toBeInTheDocument();
});

test("связь, убранную раньше, возвращают отсюда: создаётся связь, потом снимается метка; отказ не теряет её", async () => {
  const user = userEvent.setup();
  const calls: unknown[] = [];
  const veto = { veto_id: "v-1", rel: "see_also", src: A3, dst: SENSOR, owner: "person:anna", reason: "" };
  let gone = [{ ...veto, created_at: AT, lifted_at: null, lifted_by: null }];
  let refuses = true;
  server.use(
    http.get("/api/v1/link-vetoes", () => HttpResponse.json({ items: gone, total: gone.length })),
    http.post("/api/v1/link-vetoes/:id/restore", ({ params }) => {
      calls.push(params.id);
      gone = [];
      return HttpResponse.json({ veto_id: String(params.id), restored: true });
    }),
    http.post("/api/v1/submit", async ({ request }) => {
      calls.push(((await request.json()) as { links: unknown }).links);
      if (refuses) return problem(503, "the service is ill");
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [],
        queued: [],
        report: {},
      });
    }),
  );
  const beside = await details(user);
  const list = within(await beside.findByRole("list", { name: "Убранные связи" }));
  expect(await list.findByRole("link", { name: "Датчик влажности В-2" })).toBeInTheDocument();
  const link = [{ rel: "see_also", src: A3, dst: SENSOR }];
  await user.click(list.getByRole("button", { name: "Вернуть" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(calls).toEqual([link]);
  expect(list.getByRole("link", { name: "Датчик влажности В-2" })).toBeInTheDocument();
  refuses = false;
  await user.click(list.getByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(beside.queryByText("Убранные связи")).toBeNull());
  expect(calls).toEqual([link, link, "v-1"]);
});

test.each([
  ["author", 0, null],
  ["assumed", 0, "Без источника"],
  ["assumed", 1, "допущение"],
  ["default", 0, "умолчание методики"],
] as const)("основание %s, источников %i: %s", async (basis, sources, said) => {
  const a3 = views[A3];
  const record = { ...a3, payload: { ...a3.payload, basis }, sources: a3.sources.slice(0, sources) };
  server.use(http.get("/api/v1/records/:ref", () => HttpResponse.json(record)));
  const beside = await details(userEvent.setup());
  await beside.findByText("Вид", { selector: "dt" });
  const row = beside.queryByText("Основание", { selector: "dt" });
  expect(row?.nextElementSibling?.textContent ?? null).toBe(said);
});
