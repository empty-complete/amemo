import { formatValue } from "../../ui/format";
import { typedValue, withCondition, wordsOfCondition } from "./valueText";

const speed = { property: "speed", amount: 6.5, unit: "m/s" };

test.each([
  ["7,2 м/с", { amount: 7.2, unit: "m/s" }],
  ["7,2", { amount: 7.2, unit: "m/s" }],
  ["1 860 м", { amount: 1860, unit: "m" }],
  ["−3 °C", { amount: -3, unit: "Cel" }],
  ["0…100 %", { lower_bound: 0, upper_bound: 100, unit: "%" }],
  ["до 0,5 м/с", { upper_bound: 0.5, unit: "m/s" }],
])("«%s» is typed as it is read", (text, value) => {
  const typed = typedValue(text, speed, "ru");
  expect(typed).toEqual({ property: "speed", ...value });
  expect(typedValue(formatValue(typed, "ru"), typed, "ru")).toBe(typed); // read again, it is not a change
});

test("words stay words: nothing typed becomes another word", () => {
  const most = { property: "speed", value_text: "не более 0,5", unit: "m/s" };
  expect(typedValue("не более 0,6 м/с", most, "ru")).toEqual({ ...most, value_text: "не более 0,6" });
  expect(typedValue("класс А", speed, "ru")).toEqual({ property: "speed", value_text: "класс А" });
  expect(typedValue(" ", speed, "ru")).toEqual({ property: "speed" });
  expect(typedValue("1,870 m", speed, "en")).toEqual({ property: "speed", amount: 1870, unit: "m" });
});

test("the condition of a value is typed where it is words, and stays beside another number", () => {
  const value = { ...speed, qualifiers: [{ property: "place", value_text: "на последних 15 метрах" }] };
  expect(wordsOfCondition(value)?.value_text).toBe("на последних 15 метрах");
  expect(withCondition(value, "у станции")).toMatchObject({
    amount: 6.5,
    qualifiers: [{ property: "place", value_text: "у станции" }],
  });
  expect(typedValue("7 м/с", value, "ru")).toMatchObject({ amount: 7, qualifiers: value.qualifiers });
  expect(wordsOfCondition(speed)).toBeNull();
});
