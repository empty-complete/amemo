// The filter «Версии» belongs to one cloud crystal (the service answers 400 or not_cloud otherwise).
import { waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { RecordFilters } from "./RecordFilters";

const PERSONAL = "0193b000-0000-7000-8000-0000000000a1";
const CLOUD = "0193b000-0000-7000-8000-0000000000c1";

beforeEach(() => {
  server.use(
    http.get("/api/v1/crystals", () =>
      HttpResponse.json({
        crystals: [
          { id: PERSONAL, name: "Основной", remote: null },
          { id: CLOUD, name: "Лаборатория", remote: { role: "member", sync: true } },
        ],
      }),
    ),
  );
});

test("a personal crystal drops the versions filter", async () => {
  const onChange = vi.fn();
  await renderWithApp(
    <RecordFilters value={{ versions: "look" }} onChange={onChange} />,
    `/records?crystal=${PERSONAL}`,
  );
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ versions: undefined }));
});

test("a cloud crystal keeps the versions filter", async () => {
  const onChange = vi.fn();
  await renderWithApp(
    <RecordFilters value={{ versions: "look" }} onChange={onChange} />,
    `/records?crystal=${CLOUD}`,
  );
  await new Promise((r) => setTimeout(r, 300));
  expect(onChange).not.toHaveBeenCalledWith({ versions: undefined });
});
