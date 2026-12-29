// A talk with Catalyst as the service keeps it (0089): the themes of its exchanges, their times over two days, a
// job between them and a question without an answer of every kind, one of them in work. Times count from now.
import type { components } from "../api/schema";

type Schemas = components["schemas"];
type Turn = Schemas["ChatTurn"];
type Question = Schemas["ChatQuestion"];

export interface Talk {
  thread: Schemas["ChatThread"];
  turns: Turn[];
  unanswered: Question[];
  jobs: Schemas["DialogueHistory"]["items"];
}

const id = (n: number) => `01a30000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const source = (n: string, label: string, snippet: string) => ({
  ref: `atm:0193b7c2-5e1a-7d40-9f2e-0000000000${n}`,
  revision: 1,
  label,
  snippet,
});
const DAY = 24 * 60;

export function sampleTalk(now = Date.now()): Talk {
  const thread = id(1);
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const turn = (n: number, minutes: number, theme: string | null, more: Partial<Turn>): Turn => ({
    id: id(n),
    thread,
    task: "ask",
    theme,
    question: "",
    answer: "",
    created_at: ago(minutes),
    answered_at: ago(minutes - 0.2),
    sources: [],
    followups: [],
    ...more,
  });
  const open = (n: number, minutes: number, state: Question["state"], more: Partial<Question>): Question => ({
    id: id(n),
    thread,
    question: "",
    task: "ask",
    client: "claude-code",
    created_at: ago(minutes),
    state,
    stage: null,
    reason: null,
    ...more,
  });
  return {
    thread: {
      id: thread,
      title: "Что у меня есть о датчиках?",
      created_at: ago(DAY + 120),
      updated_at: ago(0.2),
    },
    turns: [
      // an older exchange: it has neither a theme nor the time of its answer
      turn(2, DAY + 120, null, {
        question: "Что у меня есть о датчиках?",
        answer: "Три датчика станции: температура, влажность и давление [1] [2] [3].",
        answered_at: null,
        sources: [
          source("02", "Датчик температуры Т-1", ""),
          source("03", "Датчик влажности В-2", ""),
          source("04", "Датчик давления Д-3", ""),
        ],
      }),
      turn(3, DAY + 110, "Погрешности датчиков", {
        question: "Какая погрешность у Т-1?",
        answer: "±0,3 °C, а нужно не хуже ±0,5 °C. Запас есть [1] [2].",
        sources: [
          source("0a", "Погрешность температуры Т-1: ±0,3 °C", ""),
          source("13", "Погрешность температуры не хуже ±0,5 °C", ""),
        ],
      }),
      turn(4, DAY + 105, "Погрешности датчиков", {
        question: "А у влажности?",
        answer: "±2 %, но только в середине шкалы [1].",
        sources: [
          source("0b", "Погрешность влажности В-2: ±2 %", "Погрешность нормируется только в середине шкалы."),
        ],
        followups: ["Что бывает у краёв шкалы?"],
      }),
      turn(7, 95, "Обмерзание В-2", {
        question: "Почему утром влажность 100 %?",
        answer: "Датчик обмерзает: после заморозка показания стоят у 100 % час или два [1].",
        sources: [
          source("16", "В-2 завышает влажность при обмерзании", "После оттаивания всё возвращается."),
        ],
      }),
      turn(8, 90, "Обмерзание В-2", {
        question: "Нужен ли обогрев зимой?",
        answer: "Это открытый вопрос: решения в записях нет [1].",
        sources: [source("18", "Нужен ли обогрев В-2 зимой?", "")],
        followups: ["Что решить про обогрев?", "Какие записи с этим связаны?"],
      }),
      turn(9, 40, "Мачта", {
        question: "Почему мачта два метра?",
        answer: "Датчики должны стоять не ниже 2 м [1], поэтому так и решили [2].",
        sources: [source("0d", "Высота датчиков: не ниже 2 м", ""), source("15", "Ставим мачту на 2 м", "")],
        followups: ["Когда проверить крепление?"],
      }),
    ],
    unanswered: [
      open(5, DAY + 95, "interrupted", { question: "Собери сводку за ноябрь" }),
      open(6, DAY + 90, "failed", { question: "Какие записи без источника?", reason: "usage_limit" }),
      open(10, 35, "stopped", { question: "Перескажи все записи о мачте" }),
      open(11, 0.2, "working", {
        question: "Как связаны обмерзание и погрешность влажности?",
        stage: "searching",
      }),
    ],
    jobs: [
      {
        message: "Сравни паспорт 2019 года и руководство по диапазону Т-1",
        created_at: ago(DAY + 100),
        answered_at: ago(DAY + 98),
        followups: [],
        followups_pending: false,
        job: {
          id: id(20),
          intent: "compare",
          state: "completed",
          version: 3,
          proposal: null,
          steps: [
            {
              step: "answer",
              role: "dialectician",
              attempt_id: id(21),
              attempt: 1,
              state: "completed",
              reason: null,
              connection: { id: "local", client: "claude-code", model: "claude-opus-5-5", effort: null },
              observed_model: null,
              usage: { calls: 1, cost: null, tokens: 5200 },
              result: {
                findings: [
                  {
                    kind: "comparison",
                    claim: "Паспорт даёт −30…+50 °C, руководство −40…+60 °C.",
                    status: "needs_context",
                    confirmed: false,
                    alternative: "Это датчики разных выпусков.",
                    limitations: "Два источника.",
                    action: "compare_revisions",
                    evidence: [],
                    unverified: false,
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  };
}
