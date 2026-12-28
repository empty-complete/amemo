import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { newId } from "../../mocks/db";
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

test("tags and partial rows stay available across a failed page, counts wait for Retry", async () => {
  const user = userEvent.setup();
  const pages: string[] = [];
  server.use(
    http.get("/api/v1/tags", () => HttpResponse.json([{ tag: "лес", count: 40 }])),
    http.get("/api/v1/records", ({ request }) => {
      const q = new URL(request.url).searchParams;
      if (q.getAll("status").includes("deprecated")) return HttpResponse.json({ items: [], total: 0 });
      const cursor = q.get("cursor");
      pages.push(cursor ?? "first");
      if (!cursor) return HttpResponse.json({ items: [row("vera")], total: 2, next_cursor: "more" });
      if (pages.length === 2) return problem(503, "unavailable");
      return HttpResponse.json({ items: [{ ...row("lev"), tags: ["лес", "поле"] }], total: 2 });
    }),
  );
  await renderWithApp(<RecordFilters value={{}} onChange={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Фильтры" }));
  const tags = await screen.findByRole("option", { name: "Тег" });
  expect(pages).toEqual([]);
  await user.click(tags);
  const retry = await screen.findByRole("button", { name: "Повторить" });
  expect(await screen.findByRole("option", { name: "лес" })).toHaveTextContent(/^лес$/);
  expect(screen.getByRole("option", { name: "поле" })).toHaveTextContent(/^поле$/);
  await user.click(retry);
  await waitFor(() => expect(screen.getByRole("option", { name: "поле" })).toHaveTextContent("2"));
  expect(screen.getByRole("option", { name: "лес" })).toHaveTextContent("1");
  expect(pages).toEqual(["first", "more", "more"]);
});

test("writer names use the visible row or one lookup, and closing stops the next page", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  const aborted = vi.fn();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get("/api/v1/records", async ({ request }) => {
      const q = new URL(request.url).searchParams;
      if (q.has("author")) {
        calls.push(`${q.get("author")} ${q.get("limit")}`);
        const person = { uid: newId("obj"), name: "Лев" };
        return HttpResponse.json({ items: [{ ...row("lev"), person }] });
      }
      calls.push(q.get("cursor") ?? "first");
      if (!q.has("cursor")) return HttpResponse.json({ items: [row("anya")], next_cursor: "next" });
      if (q.get("cursor") === "last") return HttpResponse.json({ items: [] });
      request.signal.addEventListener("abort", aborted);
      await gate;
      return HttpResponse.json({ items: [row("lev")], next_cursor: "last" });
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
    expect(await screen.findByRole("option", { name: "anya" })).toHaveTextContent(/^anya$/);
    await waitFor(() => expect(calls).toContain("next"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(aborted).toHaveBeenCalled());
  } finally {
    release();
  }
  await client.invalidateQueries({ queryKey: ["records"] });
  expect(calls).toEqual(["person:lev 1", "first", "next"]);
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
  server.use(http.get("/api/v1/records", () => HttpResponse.json({ items: rows })));
  const value = { writers: ["model:claude-code", "model:codex", "model:keeper", "person:vera"] };
  await renderWithApp(<RecordFilters value={value} rows={rows} onChange={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Автор: Claude Code, Codex, Каталист, Вера" }));
  await waitFor(() => expect(screen.getByRole("option", { name: "Каталист ✓" })).toHaveTextContent("4"));
  expect(screen.getByRole("option", { name: "Claude Code ✓" })).toHaveTextContent("2");
  expect(screen.getByRole("option", { name: "Codex ✓" })).toBeVisible();
  expect(screen.getByRole("option", { name: "Вера ✓" })).toBeVisible();
  expect(screen.getAllByRole("option")).toHaveLength(4);
});
