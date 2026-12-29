import { render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import views from "../../mocks/fixtures/records-b.json";
import { samples } from "../../mocks/needSamples";
import { needsMock } from "../../mocks/needs";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { fieldDiff } from "../review/diff";
import { type Need, recordOf, versionOf } from "./kinds";
import Question from "./Question";
import { lightQuestion } from "./record";

const view = views["atm:0193b7c2-5e1a-7d40-9f2e-00000000000b"];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("above its record an edit names the changed field once, beside the difference", async () => {
  needsMock.show("edit");
  const row = needsMock.rows[0] as Need;
  row.values = { fields: ["label"], value: null };
  const ref = recordOf(row);
  server.use(
    http.get("/api/v1/review/items/:id", ({ params }) =>
      HttpResponse.json({
        item: { id: params.id, ref, reason: "edit", state: "queued", created_at: view.recorded_at },
        record: { ...view, ref },
        current: { payload: { label: { ru: "Было" } } },
        proposed: { payload: { label: { ru: "Стало" } } },
      }),
    ),
  );
  await renderWithApp(<Question from="news" name={row.key} record={recordOf(row)} />);
  expect(await screen.findByRole("heading", { name: "Codex предлагает правку" })).toBeVisible();
  expect(await screen.findByText("Название", { selector: "dt" })).toBeVisible();
  expect(screen.getAllByText("Название")).toHaveLength(1);
});

test("a reply lights its passage in the second record and leaves the rest alone", async () => {
  vi.stubGlobal("Highlight", undefined);
  needsMock.show("answered");
  const row = needsMock.rows[0] as Need;
  const ref = row.refs[1]?.ref;
  row.values = { text: "Срок перенесли на пятницу." };
  await renderWithApp(
    <>
      <Question from="news" name={row.key} record={ref} />
      <div className="rec" data-of={ref}>
        <div className="rec__col">
          <h1 className="rec__title">Срок</h1>
          <div className="rec__text">
            <p>Другой абзац</p>
            <p>
              Срок <strong>перенесли</strong> на пятницу.
            </p>
          </div>
        </div>
      </div>
    </>,
  );
  await waitFor(() => expect(screen.getByText("перенесли").parentElement).toHaveClass("news-mark"));
  expect(screen.getByText("Другой абзац")).not.toHaveClass("news-mark");
  expect(screen.getByRole("heading")).not.toHaveClass("news-mark");
});

function page(row: Need) {
  const { container } = render(
    <>
      <div className="news-over" />
      <div className="rec" data-of={recordOf(row)}>
        <div className="rec__col">
          <h1 className="rec__title">Опора</h1>
          <p className="rec__value">
            <span>12 м</span>
          </p>
          <div className="rec__text">
            <p>Введение</p>
            <p>
              Высота <strong>опоры</strong> известна.
            </p>
          </div>
        </div>
      </div>
    </>,
  );
  return container.firstElementChild as HTMLElement;
}

test("a proposal briefly lights the old paragraph across text nodes without changing its markup", () => {
  vi.useFakeTimers();
  const highlights = new Map<string, Range[]>();
  vi.stubGlobal("CSS", { ...globalThis.CSS, highlights });
  vi.stubGlobal("Highlight", Array);
  const row = samples("edit")[0] as Need;
  row.values = { fields: ["body"], value: null };
  const above = page(row);
  const old = "Введение\n\nВысота опоры известна.";
  const changes = fieldDiff({ body: old }, { body: old.replace("известна", "уточнена") });
  const stop = lightQuestion(above, row, "ru", changes);
  expect(highlights.get("news")?.[0]?.toString()).toBe("Высота опоры известна.");
  vi.advanceTimersByTime(900);
  expect(highlights.size).toBe(0);
  expect(screen.getByText("опоры").tagName).toBe("STRONG");
  stop?.();
});

test("a known contradiction points at the record's value", () => {
  const row = samples("refuted")[0] as Need;
  const stop = lightQuestion(page(row), row, "ru", null);
  expect(screen.getByText("12 м")).toHaveClass("news-mark");
  stop?.();
  expect(screen.getByText("12 м")).not.toHaveClass("news-mark");
});

test.each(["versions", "declined"] as const)("%s waits for the requested comparison", async (kind) => {
  const row = samples(kind)[0] as Need;
  const above = page(row);
  const column = screen.getByRole("heading").parentElement as HTMLElement;
  column.dataset.shownVersion = "another";
  const mark = document.createElement("ins");
  screen.getByText("Введение").append(mark);
  const stop = lightQuestion(above, row, "ru", null);
  expect(mark).not.toHaveClass("news-mark");
  column.dataset.shownVersion = versionOf(row);
  await waitFor(() => expect(mark).toHaveClass("news-mark"));
  stop?.();
  expect(mark).not.toHaveClass("news-mark");
});
