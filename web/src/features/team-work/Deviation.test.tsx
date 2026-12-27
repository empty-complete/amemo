// Отклонение (спецификация 2026-12-14-amemo-team-screens-design, раздел 2): неполная форма не запоминается, пакет
// полной формы, страница отклонения тремя частями, черновик модели, заменённая запись с цепочкой, вопрос.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { server } from "../../mocks/node";
import { teamWorkMock } from "../../mocks/teamWork";
import { renderWithApp } from "../../test/render";
import { rememberCrystal } from "../crystals/choice";
import { Properties } from "../record/Properties";
import { flushAll, UNDO_MS } from "../write/submitQueue";
import { DeviationForm, deviationBatch, firstSentence, missing } from "./DeviationForm";
import { deviationStartFrom } from "./handoff";
import { RecordParts, ReplacementChain, SupersededBar } from "./RecordParts";

type View = components["schemas"]["RecordView"];

const view = (over: Omit<Partial<View>, "payload"> & { payload: Record<string, unknown> }): View =>
  ({
    ref: "atm:x1",
    target: "atom",
    revision: 1,
    status: "verified",
    review_state: "accepted",
    recorded_at: "2026-12-14T09:00:00Z",
    agent: "person:anna",
    sources: [],
    open_items: [],
    about: [{ ref: "atm:node", label: "Узел крепления фасада" }],
    ...over,
  }) as unknown as View;

const link = (rel: string, direction: "in" | "out", ref: string, label: string, kind?: string) => ({
  id: `${rel}-${ref}`,
  rel,
  direction,
  other: { ref, label, ...(kind ? { kind } : {}) },
  agent: "person:boris",
  created_at: "2026-12-14T10:00:00Z",
});

test("форма: пока нет частей, «Запомнить» недоступна и под ней одна фраза, чего не хватает", async () => {
  const user = userEvent.setup();
  await renderWithApp(<DeviationForm />, "/new");
  const save = await screen.findByRole("button", { name: "Запомнить" });
  expect(save).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByText("Укажите, что было.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Вписать текстом" }));
  await user.type(screen.getByLabelText("Было"), "Анкер М10 по проекту");
  expect(screen.getByText("Напишите, что не прошло.")).toBeInTheDocument();
  await user.type(screen.getByLabelText("Не прошло"), "М10 не держит газобетон.");
  expect(screen.getByText("Напишите, что решили.")).toBeInTheDocument();
  await user.type(screen.getByLabelText("Решили"), "Поставили М12 с химической капсулой. Проверили.");
  expect(save).not.toHaveAttribute("aria-disabled");
  expect(screen.getByLabelText("Название")).toHaveValue("Поставили М12 с химической капсулой");
});

test("пакет отклонения: вид, три части, «к чему относится» и связь supersedes к «было»", () => {
  const batch = deviationBatch(
    {
      was: { ref: "atm:o1", label: "Анкер М10" },
      wasText: "",
      failed: "М10 не держит газобетон.",
      decided: "Поставили М12.",
      about: { ref: "atm:node", label: "Узел" },
      label: "",
    },
    "ru",
  );
  expect(batch.proposals).toHaveLength(1);
  expect(batch.proposals[0]?.payload).toMatchObject({
    ref: "@x",
    kind: "deviation",
    label: { ru: "Поставили М12" },
    body: { ru: "М10 не держит газобетон." },
    description: { ru: "Поставили М12." },
    about: ["atm:node"],
    basis: "author",
  });
  expect(batch.links).toEqual([{ rel: "supersedes", src: "@x", dst: "atm:o1" }]);
});

test("«было» текстом — заметка в том же пакете, которую отклонение заменяет", () => {
  const input = {
    was: null,
    wasText: "Анкер М10",
    failed: "Не держит.",
    decided: "М12.",
    about: null,
    label: "",
  };
  expect(missing(input)).toBeNull();
  const batch = deviationBatch(input, "ru");
  expect(batch.proposals.map((p) => p.payload.kind)).toEqual(["note", "deviation"]);
  expect(batch.proposals[1]?.payload.about).toEqual(["@was"]);
  expect(batch.links).toEqual([{ rel: "supersedes", src: "@x", dst: "@was" }]);
});

test("название — первая фраза, длинная обрезается по слову", () => {
  expect(firstSentence("Поставили М12. Проверили.")).toBe("Поставили М12");
  expect(firstSentence("слово ".repeat(30)).length).toBeLessThanOrEqual(81);
});

test("страница отклонения: «Было», «Не прошло», «Решили», «К чему относится» подписанными частями", async () => {
  server.use(
    http.get("/api/v1/records/:ref/links", () =>
      HttpResponse.json([link("supersedes", "out", "atm:o1", "Анкер М10", "decision")]),
    ),
  );
  const v = view({
    payload: {
      kind: "deviation",
      label: { ru: "М10 заменили на М12" },
      body: { ru: "М10 не держит газобетон." },
      description: { ru: "Поставили М12." },
    },
  });
  await renderWithApp(<RecordParts view={v} />, "/");
  const was = await screen.findByRole("region", { name: "Было" });
  expect(await within(was).findByRole("link", { name: "Анкер М10" })).toBeInTheDocument();
  expect(
    await within(screen.getByRole("region", { name: "Не прошло" })).findByText("М10 не держит газобетон."),
  ).toBeVisible();
  expect(
    await within(screen.getByRole("region", { name: "Решили" })).findByText("Поставили М12."),
  ).toBeVisible();
  expect(screen.getByRole("region", { name: "К чему относится" })).toHaveTextContent("Узел крепления фасада");
  expect(screen.queryByText(/станет заменённой/)).not.toBeInTheDocument();
});

test("черновик модели: одна фраза, что исходная запись заменится после проверки человеком", async () => {
  server.use(http.get("/api/v1/records/:ref/links", () => HttpResponse.json([])));
  const v = view({
    status: "needs_review",
    agent: "model:claude-code",
    payload: { kind: "deviation", label: { ru: "М10 → М12" }, body: { ru: "a" }, description: { ru: "b" } },
  });
  await renderWithApp(<RecordParts view={v} />, "/");
  expect(
    await screen.findByText("Исходная запись заменится, когда человек проверит отклонение."),
  ).toBeInTheDocument();
});

test("заменённая запись: полоса «Заменено отклонением» и цепочка замен одним запросом", async () => {
  server.use(
    http.get("/api/v1/records/:ref/links", ({ params }) =>
      HttpResponse.json(
        params.ref === "atm:o1"
          ? [link("supersedes", "in", "atm:x1", "М10 заменили на М12", "deviation")]
          : [],
      ),
    ),
  );
  teamWorkMock.state.chains.set("atm:o1", {
    before: [],
    after: [
      {
        ref: "atm:x1",
        label: "М10 заменили на М12",
        kind: "deviation",
        agent: "person:boris",
        at: "2026-12-14T10:00:00Z",
      },
      {
        ref: "atm:x2",
        label: "М12 заменили на М16",
        kind: "deviation",
        agent: "person:vera",
        at: "2026-12-15T10:00:00Z",
      },
    ],
  });
  const v = view({
    ref: "atm:o1",
    status: "superseded",
    payload: { kind: "decision", label: { ru: "Анкер М10" } },
  });
  await renderWithApp(
    <>
      <SupersededBar view={v} />
      <ReplacementChain view={v} />
    </>,
    "/",
  );
  const bar = await screen.findByRole("note");
  expect(bar).toHaveTextContent("Заменено отклонением:");
  const chain = await screen.findByRole("region", { name: "Цепочка замен" });
  const items = within(chain).getAllByRole("listitem");
  expect(items.map((x) => x.textContent)).toEqual([
    expect.stringContaining("Анкер М10"),
    expect.stringContaining("М10 заменили на М12"),
    expect.stringContaining("М12 заменили на М16"),
  ]);
  expect(items[2]).toHaveTextContent("vera");
  expect(teamWorkMock.state.chainGets).toBe(1);
});

test("вопрос: «Открыт» или «Закрыт решением»", async () => {
  server.use(
    http.get("/api/v1/records/:ref/links", ({ params }) =>
      HttpResponse.json(
        params.ref === "atm:q2" ? [link("answers", "in", "atm:d2", "Шаг — 600 мм", "decision")] : [],
      ),
    ),
  );
  const open = view({ ref: "atm:q1", payload: { kind: "question", label: { ru: "Чем крепить?" } } });
  const { unmount } = await renderWithApp(<RecordParts view={open} />, "/");
  expect(await screen.findByText("Открыт")).toBeInTheDocument();
  unmount();
  const closed = view({ ref: "atm:q2", payload: { kind: "question", label: { ru: "Какой шаг?" } } });
  await renderWithApp(<RecordParts view={closed} />, "/");
  expect(await screen.findByText("Закрыт решением:")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Шаг — 600 мм" })).toBeInTheDocument();
});

test("отклонение пишется в кристалл «было», а не в выбранный переключателем", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const TEAM = "0193b7c2-0000-7000-8000-0000000000d1";
  const sent: { crystal?: string; links?: unknown[] }[] = [];
  server.use(
    http.get("/api/v1/records/:ref", ({ params }) =>
      params.ref === "atm:team-was"
        ? HttpResponse.json(
            view({
              ref: "atm:team-was",
              crystal: { id: TEAM, name: "Объект А" },
              payload: { kind: "decision", label: { ru: "Анкер М10" } },
            }),
          )
        : undefined,
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.json()) as { crystal?: string });
      return HttpResponse.json({ changeset_id: "c", complete: true, records: [], queued: [], report: {} });
    }),
  );
  await renderWithApp(<DeviationForm was="atm:team-was" />, "/new");
  await screen.findByText("Анкер М10");
  await user.type(screen.getByLabelText("Не прошло"), "Не держит.");
  await user.type(screen.getByLabelText("Решили"), "Поставили М12.");
  await user.click(screen.getByRole("button", { name: "Запомнить" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.crystal).toBe(TEAM);
  vi.useRealTimers();
});

test("из общей формы: «было» — только related, «о чём» — «к чему относится», текст — «не прошло»", () => {
  expect(
    deviationStartFrom({
      about: "atm:node",
      draft: { label: "Кронштейн не встал", body: "Отверстия не совпали с закладной." },
    }),
  ).toEqual({ was: undefined, about: "atm:node", failed: "Отверстия не совпали с закладной." });
  expect(
    deviationStartFrom({ related: "atm:old", about: "atm:node", draft: { label: "Заголовок", body: "" } }),
  ).toEqual({ was: "atm:old", about: "atm:node", failed: "Заголовок" });
});

test("без разрешённой заметки «было» нельзя вписать текстом", async () => {
  teamWorkMock.state.kinds.set(MAIN_CRYSTAL, { allowed: ["decision", "deviation"] });
  await renderWithApp(<DeviationForm />, "/new");
  await screen.findByRole("button", { name: "Запомнить" });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Вписать текстом" })).not.toBeInTheDocument(),
  );
});

test("части решения и отклонения — Markdown: список и ссылки не теряются", async () => {
  server.use(http.get("/api/v1/records/:ref/links", () => HttpResponse.json([])));
  const v = view({
    payload: {
      kind: "decision",
      label: { ru: "Крепление фасада" },
      body: { ru: "Решили:\n\n- анкер М12\n- шаг 600 мм\n\nСм. [[Узел К-1]]." },
    },
  });
  await renderWithApp(<RecordParts view={v} />, "/");
  const part = await screen.findByRole("region", { name: "Решение" });
  expect(await within(part).findAllByRole("listitem")).toHaveLength(2);
  expect(within(part).getByRole("link", { name: "Узел К-1" })).toBeInTheDocument();
  expect(part).not.toHaveTextContent("- анкер");
});

test("страница решения: «Решение» и «Действует с» подписанными частями; без них — ничего", async () => {
  server.use(http.get("/api/v1/records/:ref/links", () => HttpResponse.json([])));
  const v = view({
    payload: {
      kind: "decision",
      label: { ru: "Анкер М12" },
      body: { ru: "Ставим анкер М12 с шагом 600 мм." },
      valid_from: "2026-12-01",
    },
  });
  const { unmount } = await renderWithApp(<RecordParts view={v} />, "/");
  expect(
    await within(await screen.findByRole("region", { name: "Решение" })).findByText(
      "Ставим анкер М12 с шагом 600 мм.",
    ),
  ).toBeVisible();
  const since = screen.getByRole("region", { name: "Действует с" });
  expect(within(since).getByText(/2026|декабр/)).toHaveAttribute("datetime", "2026-12-01");
  unmount();
  const empty = view({ payload: { kind: "decision", label: { ru: "Пустое решение" } } });
  const { container } = await renderWithApp(<RecordParts view={empty} />, "/");
  expect(container.querySelector(".tw-parts")).toBeNull();
});

test("the start date of a decision: a row in the review queue, a part on the record page, never twice", async () => {
  server.use(http.get("/api/v1/records/:ref/links", () => HttpResponse.json([])));
  const since = view({ payload: { kind: "decision", label: { ru: "Анкер М12" }, valid_from: "2026-12-01" } });
  // the review queue renders Properties without RecordParts: the date stays in the «Действует» row
  const review = await renderWithApp(<Properties view={since} kindLabel="Решение" />, "/");
  expect(await screen.findByText("Действует")).toBeInTheDocument();
  review.unmount();
  // the record page: the part «Действует с» and no row
  const page = await renderWithApp(
    <>
      <Properties view={since} kindLabel="Решение" partsShown />
      <RecordParts view={since} />
    </>,
    "/",
  );
  expect(await screen.findByRole("region", { name: "Действует с" })).toBeInTheDocument();
  expect(screen.queryByText("Действует")).toBeNull();
  page.unmount();
  // with an end date the row shows the range and the part is not shown
  const range = view({
    payload: {
      kind: "decision",
      label: { ru: "Анкер М12" },
      valid_from: "2026-12-01",
      valid_to: "2027-03-01",
    },
  });
  await renderWithApp(
    <>
      <Properties view={range} kindLabel="Решение" partsShown />
      <RecordParts view={range} />
    </>,
    "/",
  );
  expect(await screen.findByText("Действует")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Действует с" })).toBeNull();
});

test("выделенное в «Не прошло» и «Решили» называет своё поле записи", async () => {
  server.use(http.get("/api/v1/records/:ref/links", () => HttpResponse.json([])));
  const v = view({
    payload: {
      kind: "deviation",
      body: { ru: "Сорвана резьба" },
      description: { ru: "Заменили анкер" },
    },
  });
  const capture = vi.fn();
  await renderWithApp(<RecordParts view={v} onSelection={capture} />, "/");
  const selection = document.getSelection();
  if (!selection) throw new Error("Missing document selection");
  const select = async (text: string) => {
    const paragraph = await screen.findByText(text, { selector: ".prose p" });
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent(document, new Event("selectionchange"));
  };
  try {
    const body = "Сорвана резьба";
    await select(body);
    expect(capture).toHaveBeenLastCalledWith({ start: 0, end: body.length, quote: body }, "", "body");
    const decided = "Заменили анкер";
    await select(decided);
    expect(capture).toHaveBeenLastCalledWith(
      { start: 0, end: decided.length, quote: decided },
      "",
      "description",
    );
  } finally {
    selection.removeAllRanges();
  }
});

test("два быстрых «Запомнить» ставят в очередь один пакет", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  let sent = 0;
  server.use(
    http.post("/api/v1/submit", () => {
      sent++;
      return HttpResponse.json({ changeset_id: "c", complete: true, records: [], queued: [], report: {} });
    }),
  );
  await renderWithApp(<DeviationForm />, "/new");
  await user.click(await screen.findByRole("button", { name: "Вписать текстом" }));
  await user.type(screen.getByLabelText("Было"), "Анкер М10");
  await user.type(screen.getByLabelText("Не прошло"), "Не держит.");
  await user.type(screen.getByLabelText("Решили"), "Поставили М12.");
  const form = screen.getByRole("form");
  fireEvent.submit(form);
  fireEvent.submit(form);
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
  await waitFor(() => expect(sent).toBeGreaterThan(0));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(sent).toBe(1);
  vi.useRealTimers();
});

test("отказ проверки: открытая форма показывает отказанный текст, а набранное в ней ждёт", async () => {
  const user = userEvent.setup();
  server.use(
    http.post("/api/v1/submit", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Rejected by the check",
          status: 422,
          code: "check_rejected",
          issues: [
            { code: "template", severity: "violation", message: "Нужна причина", ref: "@x", path: "body" },
          ],
        },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const { router } = await renderWithApp(<DeviationForm />, `/new?crystal=${MAIN_CRYSTAL}`);
  await user.click(await screen.findByRole("button", { name: "Вписать текстом" }));
  await user.type(screen.getByLabelText("Было"), "Анкер М10");
  await user.type(screen.getByLabelText("Не прошло"), "Не держит.");
  await user.type(screen.getByLabelText("Решили"), "Поставили М12.");
  fireEvent.submit(screen.getByRole("form"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  await act(() => router.navigate({ to: "/new" }));
  await user.type(await screen.findByLabelText("Не прошло"), "Болт коррозирует.");
  act(flushAll);
  expect(await screen.findByText("Нужна причина")).toBeVisible();
  // it comes back for the crystal it was written for
  await waitFor(() => expect(router.state.location.search).toMatchObject({ crystal: MAIN_CRYSTAL }));
  expect(screen.getByLabelText("Было")).toHaveValue("Анкер М10");
  expect(screen.getByLabelText("Не прошло")).toHaveValue("Не держит.");
  expect(screen.getByLabelText("Решили")).toHaveValue("Поставили М12.");
  // the refused text is left: the next form opens with what was typed meanwhile
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(await screen.findByLabelText("Не прошло")).toHaveValue("Болт коррозирует.");
  expect(screen.getByLabelText("Решили")).toHaveValue("");
});

test("доступность формы: поиск записи — combobox со стрелками, подпись остаётся на выбранной, «Запомнить» в Tab", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/v1/suggest", () =>
      HttpResponse.json([
        { ref: "atm:a1", target: "atom", kind_or_class: "decision", label: "Анкер М10" },
        { ref: "atm:a2", target: "atom", kind_or_class: "decision", label: "Анкер М12" },
      ]),
    ),
    http.get("/api/v1/records/:ref", ({ params }) =>
      HttpResponse.json(
        view({ ref: String(params.ref), payload: { kind: "decision", label: { ru: "Анкер" } } }),
      ),
    ),
  );
  await renderWithApp(<DeviationForm />, "/new");
  const was = await screen.findByRole("combobox", { name: "Было" });
  await user.type(was, "Анкер");
  expect(await screen.findByRole("listbox")).toBeInTheDocument();
  expect(was).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{ArrowDown}{Enter}");
  expect(screen.getByLabelText("Было")).toHaveTextContent("Анкер М12");
  const save = screen.getByRole("button", { name: "Запомнить" });
  save.focus();
  expect(save).toHaveFocus();
  expect(save).toHaveAccessibleDescription("Напишите, что не прошло.");
  // живая строка «чего не хватает» (output выбранной записи — тоже role=status, поэтому по тексту)
  expect(screen.getByText("Напишите, что не прошло.", { selector: "[aria-live]" })).toBeInTheDocument();
});

test("«было» не загрузилось — форма говорит об этом, а не молчит на «Запомнить»", async () => {
  server.use(
    http.get("/api/v1/records/:ref", ({ params }) =>
      params.ref === "atm:gone"
        ? HttpResponse.json(
            { type: "about:blank", title: "нет", status: 404 },
            { status: 404, headers: { "content-type": "application/problem+json" } },
          )
        : undefined,
    ),
  );
  await renderWithApp(<DeviationForm was="atm:gone" />, "/new");
  expect(await screen.findByText("«Было» не загрузилось. Выберите запись снова.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Запомнить" })).toHaveAttribute("aria-disabled", "true");
});

test("«было» из кристалла, где человек только читает, — форма говорит, что туда писать нельзя", async () => {
  const TEAM = "0193b7c2-0000-7000-8000-0000000000d2";
  db.crystals.push({
    id: TEAM,
    name: "Объект Б",
    main: false,
    created_at: "2026-12-14T09:00:00Z",
    remote: {
      name: "team-b",
      url: "https://team.example.org",
      role: "reader",
      sync: true,
      state: "in_sync",
      error: null,
      unsent: 0,
      rejected: 0,
      diverged: 0,
      parked: 0,
      parked_reasons: [],
      incomplete: [],
      lost: 0,
      synced_at: "2026-12-14T09:00:00Z",
    },
  });
  server.use(
    http.get("/api/v1/records/:ref", ({ params }) =>
      params.ref === "atm:ro"
        ? HttpResponse.json(
            view({
              ref: "atm:ro",
              crystal: { id: TEAM, name: "Объект Б" },
              payload: { kind: "decision", label: { ru: "Чужое решение" } },
            }),
          )
        : undefined,
    ),
  );
  await renderWithApp(<DeviationForm was="atm:ro" />, "/new");
  expect(
    await screen.findByText("В кристалл этой записи писать нельзя. Выберите другую."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Запомнить" })).toHaveAttribute("aria-disabled", "true");
});

test("«было» текстом в кристалле, где человек только читает, — форма говорит это до «Запомнить»", async () => {
  const TEAM = "0193b7c2-0000-7000-8000-0000000000d3";
  db.crystals.push({
    id: TEAM,
    name: "Объект В",
    main: false,
    created_at: "2026-12-14T09:00:00Z",
    remote: {
      name: "team-c",
      url: "https://team.example.org",
      role: "reader",
      sync: true,
      state: "in_sync",
      error: null,
      unsent: 0,
      rejected: 0,
      diverged: 0,
      parked: 0,
      parked_reasons: [],
      incomplete: [],
      lost: 0,
      synced_at: "2026-12-14T09:00:00Z",
    },
  });
  rememberCrystal(TEAM);
  try {
    const user = userEvent.setup();
    await renderWithApp(<DeviationForm />, "/new");
    await user.click(await screen.findByRole("button", { name: "Вписать текстом" }));
    await user.type(screen.getByLabelText("Было"), "Анкер М10");
    expect(
      await screen.findByText("В этот кристалл писать нельзя. Выберите другой или запись «Было»."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Запомнить" })).toHaveAttribute("aria-disabled", "true");
  } finally {
    rememberCrystal(null);
  }
});

const FILE_INPUT = {
  was: { ref: "obj:019a0000-0000-7000-8000-000000000009", label: "схема.pdf" },
  wasText: "",
  failed: "Чертёж не учёл грунт.",
  decided: "Бетонное основание.",
  about: { ref: "atm:node", label: "Мачта" },
  label: "",
};

test("«было» — файл: запись «документ» с одним названием и файлом-источником, supersedes к ней", () => {
  const batch = deviationBatch(FILE_INPUT, "ru", "019a0000-0000-7000-8000-0000000000aa", {
    version: 2,
    digest: "abc",
  });
  // a document is an object kind: no page or quote is asked of its source, and it is never superseded
  expect(batch.proposals.map((p) => p.payload.kind)).toEqual(["document", "deviation"]);
  expect(batch.proposals[0]?.payload).toEqual({
    ref: "@was",
    kind: "document",
    label: { ru: "схема.pdf" },
    sources: [{ object: FILE_INPUT.was.ref, object_version: 2, digest: "abc" }],
  });
  expect(batch.links).toEqual([{ rel: "supersedes", src: "@x", dst: "@was" }]);
  expect(batch.crystal).toBeUndefined();
});

test("«было» — файл, у которого уже есть запись «документ» в кристалле: она и есть «было», новой нет", () => {
  const batch = deviationBatch(FILE_INPUT, "ru", null, { version: 2, digest: "abc" }, "atm:doc1");
  expect(batch.proposals.map((p) => p.payload.kind)).toEqual(["deviation"]);
  expect(batch.links).toEqual([{ rel: "supersedes", src: "@x", dst: "atm:doc1" }]);
});

test("«было» — файл в кристалле, где человек только читает: форма говорит это до «Запомнить»", async () => {
  const TEAM = "0193b7c2-0000-7000-8000-0000000000d4";
  const OBJ = "019a0000-0000-7000-8000-00000000000a";
  db.crystals.push({
    id: TEAM,
    name: "Объект Г",
    main: false,
    created_at: "2026-12-14T09:00:00Z",
    remote: {
      name: "team-d",
      url: "https://team.example.org",
      role: "reader",
      sync: true,
      state: "in_sync",
      error: null,
      unsent: 0,
      rejected: 0,
      diverged: 0,
      parked: 0,
      parked_reasons: [],
      incomplete: [],
      lost: 0,
      synced_at: "2026-12-14T09:00:00Z",
    },
  });
  server.use(
    http.get(`/api/v1/objects/${OBJ}`, () =>
      HttpResponse.json({
        id: OBJ,
        kind: "file",
        original_name: "схема.pdf",
        media_type: "application/pdf",
        versions: [{ n: 1, digest: "abc", size: 10, recorded_at: "2026-12-14T09:00:00Z", cited_by: 0 }],
        cited_by: [],
      }),
    ),
  );
  rememberCrystal(TEAM);
  try {
    await renderWithApp(<DeviationForm was={`obj:${OBJ}`} />, "/new");
    expect(
      await screen.findByText("В этот кристалл писать нельзя. Выберите другой или запись «Было»."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Запомнить" })).toHaveAttribute("aria-disabled", "true");
  } finally {
    rememberCrystal(null);
  }
});

test("форма, открытая с файла: подставленное «Было» ещё не заполнение, «Не прошло» не красное", async () => {
  const OBJ = "019a0000-0000-7000-8000-00000000000b";
  server.use(
    http.get(`/api/v1/objects/${OBJ}`, () =>
      HttpResponse.json({
        id: OBJ,
        kind: "file",
        original_name: "схема.pdf",
        media_type: "application/pdf",
        versions: [{ n: 1, digest: "abc", size: 10, recorded_at: "2026-12-14T09:00:00Z", cited_by: 0 }],
        cited_by: [],
      }),
    ),
  );
  await renderWithApp(<DeviationForm was={`obj:${OBJ}`} />, "/new");
  expect(await screen.findByText("схема.pdf")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Не прошло" })).not.toHaveAttribute("aria-invalid");
});
