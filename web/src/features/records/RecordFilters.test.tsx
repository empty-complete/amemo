import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { type RecordFilter, recordQuery } from "../../api/queries";
import { db, MAIN_CRYSTAL, newId } from "../../mocks/db";
import { problem } from "../../mocks/documents";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import type { Summary } from "./listRows";
import { RecordFilters } from "./RecordFilters";

const row = (name: string): Summary => ({
  ref: `atm:${name}`,
  target: "atom",
  label: name,
  status: "verified",
  kind_or_class: "note",
  tags: ["поле"],
  recorded_at: "2026-12-01T10:00:00Z",
  agent: `person:${name}`,
});

function Filters({ told }: { told: RecordFilter[] }) {
  const [value, setValue] = useState<RecordFilter>({ author: "mine,agents" });
  const change = (f: RecordFilter) => {
    told.push(f);
    setValue(f);
  };
  return <RecordFilters value={value} onChange={change} />;
}

test("the list sends each choice inside the library scope, from the local midnight", () => {
  const now = new Date();
  const query = recordQuery("Архив", {
    author: "library",
    writers: ["unknown", "model:keeper"],
    subjects: ["atm:a", "atm:b"],
    crystals: ["one", "two"],
    period: "today",
    words: "ряд",
  });
  expect(query).toMatchObject({
    folder: "Архив",
    author: "library",
    writer: ["unknown", "model:keeper", "model:amemo-catalyst"],
    subject: ["atm:a", "atm:b"],
    crystal: ["one", "two"],
    since: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
    words: "ряд",
  });
});

test("a crystal chip opens by its name alone", async () => {
  await renderWithApp(<RecordFilters value={{ crystal: MAIN_CRYSTAL }} onChange={vi.fn()} />);
  expect(await screen.findByRole("button", { name: "Основной" })).toHaveClass("record-filter__edit");
});

test("choosing a subject keeps the separate about constraint from the address", async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  const about = newId("atm");
  const subject = newId("atm");
  const items = [{ id: subject, name: "Озеро", n: 1 }];
  const rows = [{ ...row("a"), about: [{ ref: about, label: "Берег", kind: "note" }] }];
  server.use(
    http.get("/api/v1/records/counts", () => HttpResponse.json({ subject: { items, more: false } })),
  );
  await renderWithApp(<RecordFilters value={{ about }} rows={rows} onChange={change} />);
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  await user.click(await screen.findByRole("option", { name: "О чём" }));
  await user.click(await screen.findByRole("option", { name: "Озеро" }));
  expect(change).toHaveBeenCalledWith({ about, subjects: [subject] });
});

test("only an open menu asks for counts, and Retry needs no record pages", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  server.use(
    http.get("/api/v1/records", () => {
      calls.push("records");
      return HttpResponse.json({ items: [] });
    }),
    http.get("/api/v1/records/counts", ({ request }) => {
      calls.push(new URL(request.url).searchParams.get("by") ?? "");
      if (calls.length === 1) return problem(503, "unavailable");
      return HttpResponse.json({ tag: { items: [{ id: "поле", n: 261 }], more: false } });
    }),
  );
  await renderWithApp(<RecordFilters value={{ tag: ["поле"] }} onChange={() => {}} />);
  expect(calls).toEqual([]);
  await user.click(screen.getByRole("button", { name: "#поле" }));
  await user.click(await screen.findByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("option", { name: "поле ✓" })).toHaveTextContent("261");
  expect(calls).toEqual(["tag", "tag"]);
});

test("Find searches a cut menu, keeps local matches and restores a choice outside the cut", async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  const calls: (string | null)[] = [];
  const items = [{ id: "поле", n: 2 }];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get("/api/v1/records/counts", async ({ request }) => {
      const q = new URL(request.url).searchParams.get("q");
      calls.push(q);
      if (!q) return HttpResponse.json({ tag: { items, more: true } });
      await gate;
      return HttpResponse.json({ tag: { items: [{ id: "север", n: 1 }], more: false } });
    }),
  );
  await renderWithApp(<RecordFilters value={{ tag: ["юг"] }} onChange={change} />);
  await user.click(screen.getByRole("button", { name: "#юг" }));
  const find = await screen.findByRole("textbox", { name: "Найти" });
  expect(screen.getByRole("option", { name: "юг ✓" })).toBeVisible();
  try {
    await user.type(find, "поле");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.clear(find);
    await user.type(find, "СЕВ");
    expect(screen.queryByText("Не нашлось")).toBeNull();
    await waitFor(() => expect(calls).toContain("СЕВ"));
    expect(screen.queryByText("Не нашлось")).toBeNull();
  } finally {
    release();
  }
  await user.click(await screen.findByRole("option", { name: "север" }));
  expect(change).toHaveBeenCalledWith({ tag: ["юг", "север"] });
  await user.clear(find);
  expect(screen.getByRole("option", { name: "юг ✓" })).toBeVisible();
});

test("writer names use the visible row or one lookup, and closing cancels the count", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  const aborted = vi.fn();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get("/api/v1/records", ({ request }) => {
      const q = new URL(request.url).searchParams;
      calls.push(`${q.get("author")} ${q.get("limit")}`);
      const person = { uid: newId("obj"), name: "Лев" };
      return HttpResponse.json({ items: [{ ...row("lev"), person }] });
    }),
    http.get("/api/v1/records/counts", async ({ request }) => {
      calls.push(new URL(request.url).searchParams.get("by") ?? "");
      request.signal.addEventListener("abort", aborted);
      await gate;
      return HttpResponse.json({ author: { items: [], more: false } });
    }),
  );
  const value = { writers: ["person:vera", "person:lev"] };
  const { client } = await renderWithApp(
    <RecordFilters rows={[row("vera")]} value={value} onChange={() => {}} />,
  );
  const chip = await screen.findByRole("button", { name: "Автор: vera, Лев" });
  expect(calls).toEqual(["person:lev 1"]);
  await user.click(chip);
  try {
    await waitFor(() => expect(calls).toContain("author"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(aborted).toHaveBeenCalled());
  } finally {
    release();
  }
  await client.invalidateQueries({ queryKey: ["records"] });
  expect(calls).toEqual(["person:lev 1", "author"]);
});

test("writer choices name each client and group Catalyst's specialists and merges", async () => {
  const user = userEvent.setup();
  const person = { uid: newId("obj"), name: "Вера" };
  const rows = [
    { ...row("a"), credit: { writer: "model:claude-code", person } },
    { ...row("b"), credit: { writer: "model:codex" } },
    { ...row("c"), credit: { writer: "model:keeper", role: "editor" } },
    { ...row("d"), credit: { writer: "model:keeper", observed_model: "sample" } },
    { ...row("e"), credit: { writer: "model:amemo-catalyst" } },
    { ...row("f"), credit: { writer: "person:vera", person } },
    // of another member, as their server names them
    { ...row("g"), credit: { writer: "model:claude-code.lev" } },
    { ...row("h"), credit: { writer: "model:keeper.lev" } },
  ];
  const items = [
    { id: "model:keeper", n: 2 },
    { id: "model:amemo-catalyst", n: 1 },
    { id: "model:claude-code", n: 1 },
    { id: "model:codex", n: 1 },
    { id: "person:vera", name: "Вера", n: 1 },
    { id: "model:claude-code.lev", n: 1 },
    { id: "model:keeper.lev", n: 1 },
  ];
  server.use(http.get("/api/v1/records/counts", () => HttpResponse.json({ author: { items, more: false } })));
  const value = { writers: ["model:claude-code", "model:codex", "model:keeper", "person:vera"] };
  await renderWithApp(<RecordFilters value={value} rows={rows} onChange={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Автор: Claude Code, Codex, Каталист, Вера" }));
  await waitFor(() => expect(screen.getByRole("option", { name: "Каталист ✓" })).toHaveTextContent("4"));
  expect(screen.getByRole("option", { name: "Claude Code ✓" })).toHaveTextContent("2");
  expect(screen.getByRole("option", { name: "Codex ✓" })).toBeVisible();
  expect(screen.getByRole("option", { name: "Вера ✓" })).toBeVisible();
  expect(screen.getAllByRole("option")).toHaveLength(4);
});

test("two sign-ins to the same site keep their short ids on the author chip and in the menu", async () => {
  db.session.local = true;
  const user = userEvent.setup();
  const writers = ["model:cloud-claude.ai-00dd", "model:cloud-claude.ai-00ee"];
  const days = ["2026-01-03T10:00:00Z", "2026-01-05T10:00:00Z"];
  const grants = writers.map((agent, i) => ({
    id: newId("obj"),
    kind: "sign_in",
    client_name: "Claude",
    redirect_host: "claude.ai",
    known: true,
    name_unverified: false,
    agent,
    write: true,
    crystals: [],
    key_tail: null,
    outside: true,
    outdated: false,
    created_at: days[i],
    last_used_at: null,
  }));
  const items = writers.map((id) => ({ id, n: 1 }));
  server.use(
    http.get("/api/v1/cloud-access/grants", () => HttpResponse.json({ grants, restored: [] })),
    http.get("/api/v1/records/counts", () => HttpResponse.json({ author: { items, more: false } })),
  );
  await renderWithApp(<RecordFilters value={{ writers }} onChange={() => {}} />);
  const chip = await screen.findByRole("button", { name: "Автор: Claude Cloud · 00dd, Claude Cloud · 00ee" });
  expect([...chip.querySelectorAll(".muted")].map((el) => el.textContent)).toEqual(["00dd", "00ee"]);
  await user.click(chip);
  for (const id of ["00dd", "00ee"]) {
    const option = await screen.findByRole("option", { name: `Claude Cloud · ${id} ✓` });
    expect(option.querySelector(".muted")).toHaveTextContent(id);
  }
});

test("every author of the column has a chip, and its cross takes off that author alone", async () => {
  const user = userEvent.setup();
  const told: RecordFilter[] = [];
  await renderWithApp(<Filters told={told} />);
  await user.click(await screen.findByRole("button", { name: "Убрать фильтр «Я»" }));
  expect(told).toEqual([{ author: "agents" }]);
  expect(screen.queryByRole("button", { name: "Убрать фильтр «Я»" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Убрать фильтр «Агенты»" }));
  expect(told.at(-1)).toEqual({ author: undefined });
});
