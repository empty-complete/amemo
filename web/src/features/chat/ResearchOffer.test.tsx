import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { draft, draftKey, type Source, updateDraft } from "./context";
import { DialogueComposer } from "./DialogueComposer";
import { ResearchFinding, ResearchOffer } from "./ResearchOffer";

const policy = { enabled: true, allowed: [], denied: [], generation: 0 };
const QUESTION = "Что результат MLP говорит о восприятии?";
const OFFER = "0193b7c2-0000-7000-8000-0000000000c3";
const THREAD = "0193b7c2-0000-7000-8000-0000000000c1";
const JOB = "0193b7c2-0000-7000-8000-0000000000c2";

/** The service: it keeps every request in the order it came. */
function service(dynamic: boolean | null = false) {
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  server.use(
    http.get("*/api/v1/catalyst/research/browser", () => HttpResponse.json({ ...policy, dynamic })),
    http.post("*/api/v1/catalyst/research/offers", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      asked.push({ path: "offers", body });
      return HttpResponse.json({
        id: OFFER,
        fingerprint: "f1",
        status: "offered",
        topic: body.topic,
        words: body.words,
        url: body.url,
        dynamic: body.dynamic,
        cost: body.cost,
        action: body.action,
        sources: [],
        documents: [],
      });
    }),
    http.post("*/api/v1/catalyst/research/decisions", async ({ request }) => {
      asked.push({ path: "decisions", body: (await request.json()) as Record<string, unknown> });
      return HttpResponse.json({ id: JOB, thread: THREAD, state: "queued", version: 1 });
    }),
  );
  return asked;
}

const started = vi.fn();
beforeEach(() => started.mockReset());

function Asked({ first }: { first: string }) {
  const [topic, setTopic] = useState(first);
  return <ResearchOffer topic={topic} onTopic={setTopic} thread={null} onStart={started} />;
}
async function card(first: string) {
  renderWithApp(<Asked first={first} />);
  const user = userEvent.setup();
  return { user, form: within(await screen.findByRole("region", { name: "Искать в сети" })) };
}

test("слова, которые уйдут, видны до нажатия; одно нажатие ищет, и предел назван в кнопке", async () => {
  const asked = service();
  const { user, form } = await card(QUESTION);
  // the words follow the question until the person writes their own
  const words = form.getByLabelText("Слова, которые уйдут в Europe PMC");
  expect(words).toHaveValue(QUESTION);
  // in several rows, as long as they are: nothing of them is scrolled out of sight
  expect(words.tagName).toBe("TEXTAREA");
  await user.clear(words);
  await user.type(words, "MLP perception");
  await user.click(form.getByRole("button", { name: "Дополнительно" }));
  fireEvent.change(form.getByLabelText("Предел расходов, $"), { target: { value: "0.75" } });
  expect(asked).toEqual([]);
  await user.click(form.getByRole("button", { name: /^Найти, до 0,75\s\$$/ }));
  await waitFor(() => expect(started).toHaveBeenCalledWith(THREAD, QUESTION));
  expect(asked.map((a) => a.path)).toEqual(["offers", "decisions"]);
  expect(asked[0]?.body).toMatchObject({ topic: QUESTION, words: "MLP perception", cost: 75 });
  expect(asked[1]?.body).toMatchObject({ id: OFFER, fingerprint: "f1", decision: "once" });
});

test("без вопроса отказ стоит под полем вопроса, и ничего не уходит", async () => {
  const asked = service();
  const { user, form } = await card("");
  await user.click(form.getByRole("button", { name: "Найти" }));
  expect(form.getByRole("alert")).toHaveTextContent("Напишите, что искать");
  expect(form.getByLabelText("Вопрос")).toBeInvalid();
  expect(asked).toEqual([]);
});

test("стрелка поля делает то же, что «Найти», а кристалл и роль с вопросом не уходят", async () => {
  const asked = service();
  const atom = crypto.randomUUID();
  const crystal = crypto.randomUUID();
  const place = { number: 1, field: "body", language: "ru", start: 0, end: 4 } as const;
  const source: Source = { atom, crystal, ...place, quote: "Медь" };
  const key = draftKey("research-owner", null);
  updateDraft(key, {
    text: "/research Свойства меди",
    scoped: true,
    entries: [
      { kind: "source", source, title: "Медь", wholeAtom: true },
      { kind: "mention", type: "crystal", id: crystal, label: "Материалы" },
    ],
  });
  await renderWithApp(
    <DialogueComposer
      owner="research-owner"
      thread={null}
      onThread={started}
      threadsKey={[]}
      legacyReady={false}
    />,
  );
  const user = userEvent.setup();
  const question = await screen.findByLabelText("Вопрос");
  await user.type(question, " зимой");
  // one question in two places: the card writes it back into the field
  expect(draft(key).text).toBe("/research Свойства меди зимой");
  expect(screen.queryByText("Материалы")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Отправить сообщение" }));
  await waitFor(() => expect(started).toHaveBeenCalledWith(THREAD));
  expect(asked[0]?.body).toMatchObject({
    topic: "Свойства меди зимой",
    words: "Свойства меди зимой",
    context: { scope: { atoms: [atom], crystals: [crystal] }, sources: [source], mentions: [] },
  });
  expect(draft(draftKey("research-owner", THREAD)).text).toBe("");
});

test.each([
  ["недоступны: одна строка", false],
  ["доступны: флажок", true],
  ["ещё проверяются: ни того, ни другого", null],
])("динамические страницы %s", async (_, dynamic) => {
  service(dynamic);
  const { user, form } = await card(QUESTION);
  await user.click(form.getByRole("button", { name: "Дополнительно" }));
  const url = form.getByLabelText("Адрес страницы");
  await user.type(url, "https://example.org/page");
  if (dynamic === false) await form.findByText(/Динамические страницы на этом устройстве недоступны/);
  if (dynamic) await form.findByRole("checkbox", { name: "Исполнить встроенные скрипты в изоляции" });
  expect(url).toHaveValue("https://example.org/page");
  expect(form.queryAllByRole("checkbox")).toHaveLength(dynamic ? 1 : 0);
  expect(form.queryAllByText(/Динамические страницы/)).toHaveLength(dynamic === false ? 1 : 0);
});

test("под выводом поиск открывается тихой кнопкой со словами вывода, «Отмена» его закрывает", async () => {
  service();
  const finding = { job: JOB, index: 0 };
  renderWithApp(<ResearchFinding claim={QUESTION} thread={THREAD} finding={finding} onStart={started} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Искать в сети" }));
  expect(screen.getByLabelText("Вопрос")).toHaveValue(QUESTION);
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  expect(screen.queryByRole("region", { name: "Искать в сети" })).toBeNull();
});
