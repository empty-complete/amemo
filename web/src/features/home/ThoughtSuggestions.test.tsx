import { useRouterState } from "@tanstack/react-router";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { CaptureHome } from "./CaptureHome";
import { ThoughtSuggestions } from "./ThoughtSuggestions";

const endpoint = "/api/v1/thought-suggestions";
const row = (title: string) => ({
  ref: "atm:0193b7c2-5e1a-7d40-9f2e-000000000001",
  title,
  recorded_at: "2026-11-03T10:00:00Z",
  crystal: { id: "0193b000-0000-7000-8000-000000000001", name: "Основной" },
});

function Composer() {
  const [text, setText] = useState("");
  return (
    <>
      <textarea aria-label="Thought" value={text} onChange={(e) => setText(e.target.value)} />
      <ThoughtSuggestions text={text} scope="session" />
    </>
  );
}

const three = ["Ясень", "Дуб", "Клён"].map((title, i) => ({
  ...row(title),
  ref: row("").ref.slice(0, -1) + (i + 1),
}));

test.each(["", `?crystal=${MAIN_CRYSTAL}`])("all records opens the same recent list for %j", async (s) => {
  const user = userEvent.setup();
  server.use(
    http.post(endpoint, () => HttpResponse.json(three)),
    http.get("/api/v1/records", ({ request }) => {
      const crystal = new URL(request.url).searchParams.get("crystal");
      return HttpResponse.json({ total: crystal === (s ? MAIN_CRYSTAL : null) ? 4 : 3, items: [] });
    }),
  );
  const { router } = await renderWithApp(<Composer />, `/${s}`);
  const all = await screen.findByRole("link", { name: "Все записи" });
  expect(screen.getAllByRole("link").at(-1)).toBe(all);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "orchard" } });
  await screen.findByRole("link", { name: /Ясень/ });
  expect(screen.queryByRole("link", { name: "Все записи" })).toBeNull();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
  await user.click(await screen.findByRole("link", { name: "Все записи" }));
  await waitFor(() => expect(router.state.location.href).toBe(`/records${s}`));
});

test("three recent records are all there is", async () => {
  server.use(
    http.get("/api/v1/records/:ref", ({ params }) => {
      const view = db.views["atm:0193b7c2-5e1a-7d40-9f2e-00000000000b"];
      if (!view) throw new Error("Missing record fixture");
      return HttpResponse.json({ ...view, ref: params.ref, payload: { ...view.payload, kind: "person" } });
    }),
    http.post(endpoint, () => HttpResponse.json(three)),
    http.get("/api/v1/records", () => HttpResponse.json({ total: 3, items: [] })),
  );
  const { client } = await renderWithApp(<Composer />);
  await screen.findByRole("link", { name: /Ясень/ });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const people = () => document.querySelectorAll(".thought-suggestions li [data-mark=user]");
  await waitFor(() => expect(people()).toHaveLength(3));
  expect(screen.queryByRole("link", { name: "Все записи" })).toBeNull();
});

test("only punctuation and spaces may differ in a repeated first line", async () => {
  const rows = three.map((r) => ({ ...r, title: "Ветер в 8 00" }));
  const lines = ["Ветер в 8:00.", "Ветер в 8:01.", "Вечер в 8:00."];
  server.use(
    http.post(endpoint, () => HttpResponse.json(rows)),
    http.get("/api/v1/records/:ref", ({ params }) => {
      const view = db.views["atm:0193b7c2-5e1a-7d40-9f2e-00000000000b"];
      if (!view) throw new Error("Missing record fixture");
      const body = lines[rows.findIndex((r) => r.ref === params.ref)];
      return HttpResponse.json({
        ...view,
        ref: params.ref,
        payload: { ...view.payload, kind: "person", body },
      });
    }),
  );
  await renderWithApp(<Composer />);
  const people = () => document.querySelectorAll(".thought-suggestions li [data-mark=user]");
  await waitFor(() => expect(people()).toHaveLength(3));
  expect(screen.queryByText("Ветер в 8:00.")).toBeNull();
  expect(screen.getByText("Ветер в 8:01.")).toBeVisible();
  expect(screen.getByText("Вечер в 8:00.")).toBeVisible();
});

test("recent links become ranked results after a pause and stale answers cannot replace them", async () => {
  const sent: string[] = [];
  let release: () => void = () => {};
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.post(endpoint, async ({ request }) => {
      expect(new URL(request.url).search).toBe("");
      const { text } = (await request.json()) as { text: string };
      sent.push(text);
      if (text === "orchard") await delayed;
      return HttpResponse.json([row(text || "Недавняя запись")]);
    }),
  );
  await renderWithApp(<Composer />);
  const field = screen.getByRole("textbox");
  field.focus();
  const recent = await screen.findByRole("link", { name: /Недавняя запись/ });
  expect(recent).toHaveAttribute("href", `/atom/${encodeURIComponent(row("").ref)}`);
  fireEvent.change(field, { target: { value: "orch" } });
  fireEvent.change(field, { target: { value: "orchard" } });
  expect(screen.queryByRole("link")).toBeNull();
  await waitFor(() => expect(sent).toEqual(["", "orchard"]));
  fireEvent.change(field, { target: { value: "сад" } });
  await screen.findByRole("link", { name: /сад/ });
  release();
  expect(await screen.findByRole("heading", { name: "Похожие мысли" })).toBeVisible();
  expect(screen.queryByRole("link", { name: /orchard/ })).toBeNull();
  expect(field).toHaveFocus();
  fireEvent.change(field, { target: { value: "" } });
  expect(await screen.findByRole("link", { name: /Недавняя запись/ })).toBeVisible();
});

test("an empty base has no suggestions, even with text in the field", async () => {
  server.use(
    http.get("/api/v1/crystals", () =>
      HttpResponse.json({ crystals: db.crystals.map((c) => ({ ...c, atoms: 0 })) }),
    ),
    http.post(endpoint, () => HttpResponse.json([])),
  );
  const { client } = await renderWithApp(<Composer />);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByRole("region")).toBeNull();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Первые слова" } });
  expect(screen.queryByRole("region")).toBeNull();
});

test("a private draft stays in the recent view and never sends its text", async () => {
  const sent: string[] = [];
  server.use(
    http.post(endpoint, async ({ request }) => {
      sent.push(((await request.json()) as { text: string }).text);
      return HttpResponse.json([]);
    }),
  );
  await renderWithApp(<Composer />);
  const field = screen.getByRole("textbox");
  await screen.findByText("Здесь появятся ваши сохранённые записи.");
  expect(screen.queryByRole("link", { name: "Все записи" })).toBeNull();
  fireEvent.change(field, { target: { value: "public < PRİVATE > секрет" } });
  expect(screen.getByRole("heading", { name: "Недавние записи" })).toBeVisible();
  // Wait beyond the debounce, then exercise a real request and the empty-related state.
  await new Promise((resolve) => setTimeout(resolve, 400));
  fireEvent.change(field, { target: { value: "Моя мысль" } });
  await screen.findByText("Похожих мыслей пока нет.");
  expect(sent).toEqual(["", "Моя мысль"]);
});

test("a failed request can be retried", async () => {
  server.use(http.post(endpoint, () => HttpResponse.error()));
  await renderWithApp(<Composer />);
  await screen.findByText("Не удалось загрузить записи.");
  server.use(http.post(endpoint, () => HttpResponse.json([row("Second attempt")])));
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("link", { name: /Second attempt/ })).toBeVisible();
});

test("records with one title are told apart by their first line", async () => {
  const at = (id: string) => ({ ...row("Замер"), ref: `atm:0193b7c2-5e1a-7d40-9f2e-0000000000${id}` });
  server.use(http.post(endpoint, () => HttpResponse.json([at("0b"), at("14")])));
  await renderWithApp(<Composer />);
  expect(await screen.findByRole("link", { name: /Датчик влажности В-2 измеряет/ })).toBeVisible();
  expect(await screen.findByRole("link", { name: /Температура, до которой надо охладить/ })).toBeVisible();
});

function CaptureOrNote() {
  const home = useRouterState({ select: (state) => state.location.pathname === "/" });
  return home ? <CaptureHome /> : <h1>Opened note</h1>;
}

test.each(["", "a typed thought"])("keyboard Back restores suggestion context for %j", async (text) => {
  server.use(http.post(endpoint, () => HttpResponse.json([row("Existing note")])));
  const { router, client } = await renderWithApp(<CaptureOrNote />);
  if (text) {
    const field = await screen.findByRole("textbox");
    fireEvent.change(field, { target: { value: "temporary fragment" } });
    fireEvent.change(field, { target: { value: text } });
  }
  const link = await screen.findByRole("link", { name: /Existing note/ });
  link.focus();
  await userEvent.keyboard("{Enter}");
  await screen.findByRole("heading", { name: "Opened note" });
  // Both the intermediate keystrokes and the completed query disappear on leaving the composer.
  await waitFor(() => {
    const keys = client
      .getQueryCache()
      .findAll({ queryKey: ["thought-suggestions"] })
      .map((q) => q.queryKey.at(-1));
    expect(keys.filter(Boolean)).toEqual([]);
  });
  await act(() => router.history.back());
  const target = text
    ? await screen.findByRole("heading", { name: "Похожие мысли" })
    : await screen.findByRole("link", { name: /Existing note/ });
  await waitFor(() => expect(target).toHaveFocus());
  localStorage.clear();
  sessionStorage.clear();
});
