// Cloud file actions and the member's copy (lit-31, П10.14).
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { CloudFile } from "./CloudFile";
import ru from "./i18n/ru.json";

type ObjectView = components["schemas"]["ObjectView"];
type Cloud = NonNullable<ObjectView["cloud"]>;

const DIGEST = `sha256:${"a".repeat(64)}`;
const CRYSTAL = "0190a000-0000-7000-8000-000000000001";

const view = (cloud: Partial<Cloud>, state = "in_cloud") =>
  ({
    id: "0190a000-0000-7000-8000-000000000009",
    kind: "file",
    versions: [{ n: 1, digest: DIGEST, size: 10, recorded_at: "2026-12-21T10:00:00Z", cited_by: 1, state }],
    cited_by: [],
    logical_paths: [],
    cloud: {
      crystal: "Лаборатория",
      crystal_id: CRYSTAL,
      remote: "lab",
      stored: true,
      mine: false,
      sender: "Анна",
      may_take_back: false,
      cached: false,
      taken: 0,
      ...cloud,
    },
  }) as unknown as ObjectView;

test("a member sees who sent the file and may not take it back", async () => {
  await renderWithApp(<CloudFile o={view({})} owner />);
  expect(screen.getByText("От: Анна")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: ru.docs_cloud.do.take_back })).toBeNull();
});

test("the sender takes the file back only after the line about copies", async () => {
  const taken: string[] = [];
  server.use(
    http.delete("/api/v1/crystals/:id/files/:digest", ({ params }) => {
      taken.push(String(params.digest));
      return HttpResponse.json({ digest: params.digest, taken: true });
    }),
  );
  await renderWithApp(<CloudFile o={view({ mine: true, sender: null, may_take_back: true })} owner />);
  expect(screen.getByRole("button", { name: ru.docs.file.do.open })).toHaveClass("button--outline");
  const start = screen.getByRole("button", { name: ru.docs_cloud.do.take_back });
  expect(start).toHaveClass("button--outline");
  await userEvent.click(start);
  expect(screen.getByText(ru.docs_cloud.copies)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Отмена" })).toHaveClass("button--outline");
  expect(screen.getByRole("button", { name: ru.docs_cloud.do.take_back })).toHaveClass("button--outline");
  expect(taken).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: ru.docs_cloud.do.take_back }));
  await vi.waitFor(() => expect(taken).toEqual([DIGEST]));
});

test("a member who keeps a copy decides: «Оставить» keeps it", async () => {
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/objects/:id/taken", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ removed: 0 });
    }),
  );
  await renderWithApp(<CloudFile o={view({ stored: false, taken: 1 }, "copy")} owner />);
  expect(screen.getByText("Файл убран из облака")).toBeInTheDocument();
  const keep = screen.getByRole("button", { name: ru.docs_cloud.do.keep });
  const remove = screen.getByRole("button", { name: "Удалить у себя" });
  expect(keep).toHaveClass("button--outline");
  expect(remove).toHaveClass("button--outline");
  expect(keep.compareDocumentPosition(remove)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await userEvent.click(keep);
  await vi.waitFor(() => expect(asked).toEqual([{ remove: false }]));
  expect(screen.queryByText(ru.docs_cloud.kept)).toBeNull();
});

test("Delete here leaves a line when the file is protected and no copy was removed", async () => {
  server.use(http.post("/api/v1/objects/:id/taken", () => HttpResponse.json({ removed: 0 })));
  await renderWithApp(<CloudFile o={view({ stored: false, taken: 1 }, "copy")} owner />);
  await userEvent.click(screen.getByRole("button", { name: ru.docs_cloud.do.remove }));
  expect(await screen.findByText("Файл остался: он ваш")).toBeVisible();
  expect(screen.queryByRole("button", { name: ru.docs_cloud.do.remove })).toBeNull();
});
