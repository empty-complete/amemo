import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { changeLocale } from "../../app/i18n";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { LinksWidget } from "../record/Widgets";

const A = "atm:0193b000-0000-7000-8000-00000000aa01";
const B = "atm:0193b000-0000-7000-8000-00000000bb02";
const C = "atm:0193b000-0000-7000-8000-00000000cc03";
const LINK = "0193b000-0000-7000-8000-0000000011aa";

const links = [
  {
    id: LINK,
    rel: "answers",
    direction: "in",
    other: { ref: B, label: "Два слова на закладке" },
    note: null,
    confidence: null,
    agent: "model:amemo-link-review",
    created_at: "2026-12-04T03:35:00+00:00",
    review_class: "accepted",
  },
  {
    id: "0193b000-0000-7000-8000-0000000022bb",
    rel: "see_also",
    direction: "out",
    other: { ref: C, label: "Старая машинная связь" },
    note: null,
    confidence: null,
    agent: "model:extractor",
    created_at: "2026-11-01T10:00:00+00:00",
    review_class: "unknown",
  },
];

const proposal = {
  proposal_id: "0193b000-0000-7000-8000-0000000033cc",
  rel: "answers",
  src: { ref: B, revision: 2, quote: "по ним нашёл нужный абзац", start: 30, end: 55 },
  dst: { ref: A, revision: 1, quote: "Как найти вечером место", start: 0, end: 23 },
  reason: "наблюдение отвечает на вопрос",
  rules_version: "2026-12-04",
  origin: "linker",
  parent_id: null,
  state: "published",
  pending_reason: null,
  link_id: LINK,
  proposer_model: "claude-opus-5-5",
  proposer_model_source: "observed",
  created_at: "2026-12-04T03:30:00+00:00",
  decided_at: "2026-12-04T03:35:00+00:00",
  reviews: [
    {
      verdict: "accept",
      reason: "результат закрывает вопрос",
      outcome: "applied",
      void_reason: null,
      reviewer_model: "claude-sonnet-5-5",
      reviewer_model_source: "observed",
      counter_id: null,
      link_id: LINK,
      created_at: "2026-12-04T03:33:00+00:00",
      finalized_at: "2026-12-04T03:35:00+00:00",
    },
  ],
};

/** Служба в памяти: связи записи, история, убранные; withdraw и restore меняют их, как настоящая. */
function serve(
  opts: { owner?: boolean; staleWithdraw?: boolean; reviewClass?: "accepted" | "reviewed" } = {},
) {
  let current = links.map((l, i) =>
    i === 0 && opts.reviewClass ? { ...l, review_class: opts.reviewClass } : l,
  );
  const vetoes: object[] = [];
  const calls: string[] = [];
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: opts.owner ?? true })),
    http.get("/api/v1/records/:ref/links", () => HttpResponse.json(current)),
    http.get("/api/v1/link-proposals", ({ request }) => {
      expect(new URL(request.url).searchParams.get("atom")).toBe(A);
      return HttpResponse.json({ items: [proposal], total: 1 });
    }),
    http.get("/api/v1/link-vetoes", () => HttpResponse.json({ items: vetoes, total: vetoes.length })),
    http.post("/api/v1/links/:id/withdraw", async ({ params, request }) => {
      const body = (await request.json()) as { reason: string };
      calls.push(`withdraw ${params.id} ${body.reason}`);
      if (opts.staleWithdraw) {
        current = current.filter((l) => l.id !== params.id);
        return HttpResponse.json(
          { type: "about:blank", title: "Not Found", status: 404, code: "not_found", detail: "no link" },
          { status: 404, headers: { "content-type": "application/problem+json" } },
        );
      }
      current = current.filter((l) => l.id !== params.id);
      vetoes.push({
        veto_id: "0193b000-0000-7000-8000-0000000044dd",
        rel: "answers",
        src: B,
        dst: A,
        owner: "person:anna",
        reason: body.reason,
        created_at: "2026-12-04T04:00:00+00:00",
        lifted_at: null,
        lifted_by: null,
      });
      return HttpResponse.json({
        veto_id: "0193b000-0000-7000-8000-0000000044dd",
        retired_link_id: params.id,
        withdrawn: 1,
      });
    }),
    http.post("/api/v1/link-vetoes/:id/restore", ({ params }) => {
      calls.push(`restore ${params.id}`);
      vetoes.length = 0;
      return HttpResponse.json({ veto_id: params.id, restored: true });
    }),
  );
  return { calls };
}

afterEach(async () => {
  await changeLocale("ru");
});

test("история связи раскрывается по желанию: статус, цитаты обеих версий, основание, кто предложил и кто проверил", async () => {
  const user = userEvent.setup();
  serve({ owner: false });
  await renderWithApp(<LinksWidget recordRef={A} />);
  const why = await screen.findByRole("button", { name: "Почему есть связь с «Два слова на закладке»" });
  expect(why).toHaveAttribute("aria-expanded", "false");
  await user.click(why);
  expect(why).toHaveAttribute("aria-expanded", "true");
  const panel = screen.getByRole("region", { name: "История связи с «Два слова на закладке»" });
  expect(within(panel).getByText(/Установлена: проверена другой моделью/)).toBeInTheDocument();
  expect(await within(panel).findByText("Как найти вечером место")).toBeInTheDocument();
  expect(within(panel).getByText("по ним нашёл нужный абзац")).toBeInTheDocument();
  expect(within(panel).getByText("Эта запись · версия 1")).toBeInTheDocument();
  expect(within(panel).getByText("Другая запись · версия 2")).toBeInTheDocument();
  expect(within(panel).getByText("наблюдение отвечает на вопрос")).toBeInTheDocument();
  expect(within(panel).getByText("claude-opus-5-5")).toBeInTheDocument();
  expect(within(panel).getByText("claude-sonnet-5-5")).toBeInTheDocument();
  expect(within(panel).getByText("принял")).toBeInTheDocument();
  // читатель не владелец: кнопки «Убрать связь» нет
  expect(within(panel).queryByRole("button", { name: "Убрать связь" })).toBeNull();
});

test("машинная связь без проверки показана как неизвестная, а не установленная", async () => {
  const user = userEvent.setup();
  serve();
  await renderWithApp(<LinksWidget recordRef={A} />);
  await user.click(
    await screen.findByRole("button", { name: "Почему есть связь с «Старая машинная связь»" }),
  );
  const panel = screen.getByRole("region", { name: "История связи с «Старая машинная связь»" });
  expect(within(panel).getByText(/Статус неизвестен/)).toBeInTheDocument();
  expect(
    await within(panel).findByText("Для этой связи нет доступной истории проверки."),
  ).toBeInTheDocument();
});

test("a link that was not made says why, and not that the owner removed it", async () => {
  const user = userEvent.setup();
  serve();
  const closed = (id: string, pending_reason: string) => ({
    ...proposal,
    proposal_id: id,
    state: "withdrawn",
    pending_reason,
    link_id: null,
    reviews: [],
  });
  const items = [
    closed("cloud", "cloud_record"),
    closed("owner", "owner_withdrawn"),
    { ...closed("other", "external_link"), state: "pending" },
  ];
  server.use(http.get("/api/v1/link-proposals", () => HttpResponse.json({ items, total: items.length })));
  await renderWithApp(<LinksWidget recordRef={A} />);
  await user.click(
    await screen.findByRole("button", { name: "Почему есть связь с «Два слова на закладке»" }),
  );
  const cloud = (await screen.findByText("Не установлена")).closest("li");
  expect(cloud).toHaveTextContent("Запись облачного кристалла: Каталист её не меняет.");
  expect(screen.getByText("Убрана владельцем").closest("li")).toHaveTextContent("вы её убрали");
  expect(screen.getByText("Ожидает").closest("li")).toHaveTextContent("уже есть связь другого приложения");
});

test("владелец убирает связь с причиной и возвращает её; всё с клавиатуры", async () => {
  const user = userEvent.setup();
  const { calls } = serve();
  await renderWithApp(<LinksWidget recordRef={A} />);
  const why = await screen.findByRole("button", { name: "Почему есть связь с «Два слова на закладке»" });
  why.focus();
  await user.keyboard("{Enter}");
  const remove = await screen.findByRole("button", { name: "Убрать связь" });
  remove.focus();
  await user.keyboard("{Enter}");
  const reason = screen.getByRole("textbox", { name: "Почему убрать?" });
  expect(screen.getByRole("button", { name: "Убрать" })).toBeDisabled();
  await user.type(reason, "разные случаи");
  await user.click(screen.getByRole("button", { name: "Убрать" }));
  // связь ушла из списка, убранная — в отдельном блоке с кнопкой «Вернуть»
  const withdrawn = await screen.findByRole("region", { name: "1 связь убрана владельцем" });
  expect(within(withdrawn).getByText(/разные случаи/)).toBeInTheDocument();
  expect(within(withdrawn).getByRole("link", { name: "Другая запись" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("Два слова на закладке")).toBeNull());
  await user.click(within(withdrawn).getByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: /убрана владельцем/ })).toBeNull());
  expect(calls).toEqual([`withdraw ${LINK} разные случаи`, "restore 0193b000-0000-7000-8000-0000000044dd"]);
});

test("устаревшая страница: 404 при снятии объясняется, списки обновляются", async () => {
  const user = userEvent.setup();
  serve({ staleWithdraw: true });
  await renderWithApp(<LinksWidget recordRef={A} />);
  await user.click(
    await screen.findByRole("button", { name: "Почему есть связь с «Два слова на закладке»" }),
  );
  await user.click(await screen.findByRole("button", { name: "Убрать связь" }));
  await user.type(screen.getByRole("textbox", { name: "Почему убрать?" }), "дубль");
  await user.click(screen.getByRole("button", { name: "Убрать" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Связь изменилась. Проверьте списки");
  await waitFor(() => expect(screen.queryByText("Два слова на закладке")).toBeNull());
});

test("a link the cloud server has offers no removal", async () => {
  const user = userEvent.setup();
  serve();
  server.use(
    http.get("/api/v1/records/:ref/links", () =>
      HttpResponse.json(links.map((l) => ({ ...l, cloud: l.id === LINK }))),
    ),
  );
  await renderWithApp(<LinksWidget recordRef={A} />);
  await user.click(
    await screen.findByRole("button", { name: "Почему есть связь с «Старая машинная связь»" }),
  );
  expect(await screen.findByRole("button", { name: "Убрать связь" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Почему есть связь с «Два слова на закладке»" }));
  await screen.findByRole("region", { name: "История связи с «Два слова на закладке»" });
  expect(screen.getAllByRole("button", { name: "Убрать связь" })).toHaveLength(1);
});

test("a link that reached the cloud server meanwhile: the refusal says so, not «try again»", async () => {
  const user = userEvent.setup();
  serve();
  server.use(
    http.post("/api/v1/links/:id/withdraw", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Conflict", status: 409, code: "cloud_link", detail: "on the server" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<LinksWidget recordRef={A} />);
  await user.click(
    await screen.findByRole("button", { name: "Почему есть связь с «Два слова на закладке»" }),
  );
  await user.click(await screen.findByRole("button", { name: "Убрать связь" }));
  await user.type(screen.getByRole("textbox", { name: "Почему убрать?" }), "дубль");
  await user.click(screen.getByRole("button", { name: "Убрать" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Связь уже на сервере. Здесь её не убрать.");
  expect(screen.queryByText(/Связь изменилась/)).toBeNull();
});

test("по-английски", async () => {
  await changeLocale("en");
  const user = userEvent.setup();
  serve({ owner: false });
  await renderWithApp(<LinksWidget recordRef={A} />);
  await user.click(await screen.findByRole("button", { name: "Why this link to “Два слова на закладке”" }));
  expect(await screen.findByText(/Established: checked by another model/)).toBeInTheDocument();
  expect(screen.getByText("This note · version 1")).toBeInTheDocument();
  expect(screen.getByText("accepted")).toBeInTheDocument();
});

test("связь, которую Каталист проверил той же моделью, так и названа", async () => {
  const user = userEvent.setup();
  serve({ owner: false, reviewClass: "reviewed" });
  await renderWithApp(<LinksWidget recordRef={A} />);
  await user.click(
    await screen.findByRole("button", { name: "Почему есть связь с «Два слова на закладке»" }),
  );
  expect(
    await screen.findByText("Установлена: Каталист проверил оба текста. Другая модель не проверяла."),
  ).toBeInTheDocument();
});
