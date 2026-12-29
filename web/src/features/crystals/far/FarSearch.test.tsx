import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../../app/i18n";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { FarSearch } from "./FarSearch";

const crystal = { id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b", name: "Кухня" };

test("only a click sends the words and an empty answer leaves the other actions", async () => {
  const asked: unknown[] = [];
  server.use(
    http.get("*/api/v1/search/far", () => HttpResponse.json({ crystals: [{ ...crystal, topics: [] }] })),
    http.post("*/api/v1/search/far", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ q: "ножи", groups: [{ crystal, state: "fresh", items: [] }] });
    }),
  );
  await renderWithApp(
    <FarSearch q="ножи">
      <button type="button">Новая запись</button>
    </FarSearch>,
  );
  const button = await screen.findByRole("button", { name: "Искать в чужих кристаллах" });
  expect(asked).toEqual([]);
  await userEvent.click(button);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("В чужих кристаллах ничего нет"));
  expect(asked).toEqual([{ q: "ножи", crystals: [crystal.id] }]);
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.queryByRole("button", { name: "Искать в чужих кристаллах" })).toBeNull();
  expect(screen.getByRole("button", { name: "Новая запись" })).toBeInTheDocument();
});

test("offline crystals have no count and a result opens the far record from a search row", async () => {
  const away = { id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5c", name: "Ветер" };
  const wire = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5d";
  server.use(
    http.get("*/api/v1/search/far", () =>
      HttpResponse.json({ crystals: [crystal, away].map((c) => ({ ...c, topics: [] })) }),
    ),
    http.post("*/api/v1/search/far", () =>
      HttpResponse.json({
        q: "ножи",
        groups: [
          { crystal, state: "fresh", items: [{ wire, label: "Керамика", snippet: "Острые ножи" }] },
          { crystal: away, state: "no_connection", items: [] },
        ],
      }),
    ),
  );
  await renderWithApp(<FarSearch q="ножи" />);
  await userEvent.click(await screen.findByRole("button", { name: "Искать в чужих кристаллах" }));
  expect(await screen.findByRole("heading", { name: "Кристалл «Ветер» · нет связи" })).toBeVisible();
  expect(screen.getByRole("region", { name: "Ветер" })).not.toHaveTextContent("0");
  const link = screen.getByRole("link", { name: /Керамика/ });
  expect(link).toHaveAttribute("href", `/far/${crystal.id}/${wire}`);
  expect(link.querySelector(".rowgrid__snippet b")).toHaveTextContent("ножи");
});

test("far results name known kinds in the current language and hide unknown codes", async () => {
  const items = [
    { wire: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5d", label: "Керамика", kind: "knife_type" },
    { wire: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5e", label: "Сталь", kind: "unknown_kind" },
  ];
  server.use(
    http.get("*/api/v1/search/far", () => HttpResponse.json({ crystals: [{ ...crystal, topics: [] }] })),
    http.post("*/api/v1/search/far", () =>
      HttpResponse.json({ q: "ножи", groups: [{ crystal, state: "fresh", items }] }),
    ),
    http.get("*/api/v1/vocab/kind", () =>
      HttpResponse.json([{ code: "knife_type", label: { ru: "Тип ножа", en: "Knife type" } }]),
    ),
  );
  await renderWithApp(<FarSearch q="ножи" />);
  await userEvent.click(await screen.findByRole("button", { name: "Искать в чужих кристаллах" }));
  expect(await screen.findByText("Тип ножа")).toBeVisible();
  expect(screen.queryByText("unknown_kind")).toBeNull();
  try {
    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(screen.getByText("Knife type")).toBeVisible();
    expect(screen.queryByText("unknown_kind")).toBeNull();
  } finally {
    await act(async () => {
      await i18n.changeLanguage("ru");
    });
  }
});
