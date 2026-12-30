import { ADDED } from "../../mocks/versions";
import {
  forgetSaved,
  joinKey,
  type Kept,
  keepChoices,
  keptChoices,
  type Picked,
  settleChoices,
  typedAt,
} from "./kept";

const KEY = joinKey("atm:1", "");
const HEADS = { mine: "m1", other: "o1" };
const lies = () => JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Kept | null;

afterEach(() => window.localStorage.clear());

test("a choice lies in the browser with the two versions it was made for, apart for each person", () => {
  const own: Picked = { take: "text", text: "Трос заменён.", mine: "Трос цел.", other: "Троса нет." };
  keepChoices(KEY, HEADS, { "body.ru.2~a1": own });
  expect(lies()).toMatchObject({ heads: HEADS, choices: { "body.ru.2~a1": own } });
  expect(joinKey("atm:1", "Анна")).not.toBe(KEY);
  // one of the two texts has changed since: the place is asked again, and «Свой текст» has what was typed
  const now = { ...ADDED, id: "body.ru.2~b2", mine: "Трос цел.", other: "Трос снят." };
  const choices = lies()?.choices ?? {};
  expect(keptChoices(choices, [now])).toEqual({});
  expect(typedAt(choices, now)).toBe("Трос заменён.");
  keepChoices(KEY, HEADS, {});
  expect(lies()).toBeNull();
});

test("what a written joining used waits for its «Отменить» in this window alone, the rest stays", () => {
  const used: Picked = { take: "mine", mine: "А", other: "Б" };
  const rest: Picked = { take: "other", mine: "В", other: "Г" };
  keepChoices(KEY, HEADS, { "x~1": used, "y~1": rest });
  settleChoices(KEY, { "x~2": used })(true);
  expect(lies()?.choices).toEqual({ "y~1": rest });
  expect(lies()?.saved).toEqual({ "x~2": used });
  // «Черновики» does not offer to go on with what is written
  expect(lies()?.over).toBe(true);
  forgetSaved();
  expect(lies()?.choices).toEqual({ "y~1": rest });
  expect(lies()?.saved).toBeUndefined();
});

test("a joining that is taken back is begun and not finished again, after another window too", () => {
  const own: Picked = { take: "text", text: "Трос «ё» заменён.", mine: "Трос цел.", other: "Троса нет." };
  keepChoices(KEY, HEADS, { "x~1": own }, { title: "Мачта", way: "draft" });
  const settle = settleChoices(KEY, { "x~2": own });
  settle(true);
  forgetSaved(); // another window has opened
  expect(lies()).toBeNull();
  settle(false);
  expect(lies()).toMatchObject({ heads: HEADS, title: "Мачта", way: "draft", choices: { "x~2": own } });
  expect(lies()).not.toHaveProperty("over");
  forgetSaved();
  expect(lies()?.choices).toEqual({ "x~2": own });
  // «Вернуть»: it is written once more
  settle(true);
  expect(lies()).toMatchObject({ over: true, choices: {} });
});
