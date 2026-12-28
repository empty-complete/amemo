import type { Plugin } from "./plugin";
import { createRegistry } from "./registry";

const plugin: Plugin = {
  id: "test",
  commands: [{ id: "test.say", title: { ru: "Сказать", en: "Say" }, run: () => {} }],
  dataSources: [{ id: "test.data", kind: "records", search: async () => ({ items: [] }) }],
};

test("плагин регистрирует команды и источники данных", () => {
  const r = createRegistry();
  r.register(plugin);
  expect(r.commands.get("test.say")).toBeDefined();
  expect(r.dataSources.get("test.data")?.kind).toBe("records");
});

test("повторная регистрация того же плагина — ошибка", () => {
  const r = createRegistry();
  r.register(plugin);
  expect(() => r.register(plugin)).toThrow(/test/);
});

test("чужой источник с занятым id не регистрирует плагин наполовину", () => {
  const r = createRegistry();
  r.register(plugin);
  const clash: Plugin = {
    id: "other",
    commands: [{ id: "other.x", title: { ru: "x", en: "x" }, run: () => {} }],
    dataSources: plugin.dataSources,
  };
  expect(() => r.register(clash)).toThrow(/test.data/);
  expect(r.commands.has("other.x")).toBe(false);
  expect(r.plugins.has("other")).toBe(false);
});
