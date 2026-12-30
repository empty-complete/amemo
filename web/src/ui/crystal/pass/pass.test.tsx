import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { MaintenanceProgress } from "../../../api/queries";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { CrystalEnv } from "../effects";
import { CatalystPass } from "./CatalystPass";
import { MAX_QUEUE, newChips, truncate } from "./feed";

const run = {
  id: "0193b7c2-5e1a-7d40-9f2e-0000000000a1",
  role: "linker" as const,
  started_at: "2026-12-15T09:00:00Z",
};
const snap = (over: Partial<MaintenanceProgress> = {}): MaintenanceProgress => ({
  running: true,
  run,
  phase: "reading",
  total: 120,
  seen: 34,
  recent: [
    { ref: "atm:1", label: "Первая" },
    { ref: "atm:2", label: "Вторая" },
    { ref: "atm:3", label: "Третья" },
  ],
  events: [{ id: "link:9", ref: "atm:2", label: "Вторая", outcome: "linked", at: "2026-12-15T09:01:00Z" }],
  proposed: { links: 1, groups: 0, other: 0, verdicts: 0 },
  last: null,
  ...over,
});

test("первый снимок не проигрывается целиком: две последние записи и последнее предложение", () => {
  const seen = new Set<string>();
  const chips = newChips(seen, snap(), true);
  expect(chips.map((c) => [c.label, c.outcome])).toEqual([
    ["Вторая", "read"],
    ["Третья", "read"],
    ["Вторая", "linked"],
  ]);
  // тот же снимок ещё раз — ничего нового: поток идёт только по настоящим событиям
  expect(newChips(seen, snap(), false)).toEqual([]);
  const next = snap({ recent: [...snap().recent, { ref: "atm:4", label: "Четвёртая" }] });
  expect(newChips(seen, next, false).map((c) => c.label)).toEqual(["Четвёртая"]);
});

test("обхода нет — плашек нет; очередь не длиннее шести; длинное название обрезано до 28 знаков", () => {
  expect(newChips(new Set(), snap({ running: false, run: null }), false)).toEqual([]);
  const many = snap({
    recent: Array.from({ length: 12 }, (_, i) => ({ ref: `atm:${i}`, label: `Запись ${i}` })),
  });
  expect(newChips(new Set(), many, false)).toHaveLength(MAX_QUEUE);
  const long = "Погрешность влажности В-2 при обмерзании чувствительного элемента";
  expect([...truncate(long)]).toHaveLength(28);
  expect(truncate(long).endsWith("…")).toBe(true);
  expect(truncate("Точка росы")).toBe("Точка росы");
});

test("строка хода: что делает и сколько сделано", async () => {
  await renderWithApp(<CatalystPass data={snap()} />);
  expect(await screen.findByText("Ищет связи · 34 из 120")).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Каталист: думает" })).toBeInTheDocument();
});

test("стадия проверки: сравнивает записи с источниками и сколько из порции", async () => {
  const verifier = { ...run, role: "verifier" as const };
  await renderWithApp(
    <CatalystPass data={snap({ run: verifier, phase: "verifying", total: 25, seen: 7 })} />,
  );
  expect(await screen.findByText("Сравнивает записи с источниками · 7 из 25")).toBeInTheDocument();
});

test("«выключены» — только строка хода, без кристалла и плашек", async () => {
  await renderWithApp(
    <CrystalEnv.Provider value={{ motion: "off" }}>
      <CatalystPass data={snap()} />
    </CrystalEnv.Provider>,
  );
  expect(await screen.findByText("Ищет связи · 34 из 120")).toBeInTheDocument();
  expect(screen.queryByRole("img")).toBeNull();
});

test("«спокойные» — строка и свечение, плашки не летают даже в неподвижном кадре", async () => {
  const { container } = await renderWithApp(
    <CrystalEnv.Provider value={{ motion: "calm", still: 0.6 }}>
      <CatalystPass data={snap()} />
    </CrystalEnv.Provider>,
  );
  expect(await screen.findByRole("img")).toBeInTheDocument();
  expect(container.querySelectorAll(".crpass__chip")).toHaveLength(0);
});

test("неподвижный кадр для снимков: до трёх плашек с настоящими названиями", async () => {
  const { container } = await renderWithApp(
    <CrystalEnv.Provider value={{ still: 0.6 }}>
      <CatalystPass data={snap()} />
    </CrystalEnv.Provider>,
  );
  await screen.findByText("Ищет связи · 34 из 120");
  const chips = [...container.querySelectorAll(".crpass__chip")].map((c) => c.textContent);
  expect(chips).toEqual(["Вторая", "Третья", "Вторая"]);
});

test("остановленный обход — не сбой: строка говорит, что он успел", async () => {
  const over = snap({
    running: false,
    run: null,
    events: [],
    last: {
      result: "partial",
      reasons: ["stopped"],
      finished_at: "2026-12-15T09:05:00Z",
      proposed: { links: 1, groups: 0, other: 0, verdicts: 0 },
    },
  });
  await renderWithApp(
    <CrystalEnv.Provider value={{ still: 0.6 }}>
      <CatalystPass data={over} />
    </CrystalEnv.Provider>,
  );
  expect(await screen.findByText("Предложено: 1 связь")).toBeInTheDocument();
});

test("ход берётся из службы; пока обхода нет и итога этого сеанса нет — ничего не видно", async () => {
  server.use(
    http.get("/api/v1/maintenance/progress", () =>
      HttpResponse.json(snap({ running: false, run: null, recent: [], events: [] })),
    ),
  );
  const { container } = await renderWithApp(<CatalystPass />);
  await new Promise((r) => setTimeout(r, 200));
  expect(container.querySelector(".crpass")).toBeNull();
});
