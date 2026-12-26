import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { About } from "./About";
import ru from "./i18n/ru.json";

const A = ru.about;
const ID = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
const page = (role: string) => ({
  crystal: { id: ID, name: "Кухня" },
  about: "Ножи и рецепты",
  chosen: ["ножи"],
  topics: [{ name: "ножи", tag: "ножи", n: 38 }],
  records: 412,
  owner: { uid: "u", name: "Анна" },
  neighbours: [],
  role,
  url: "https://team.example",
  kept: true,
  fetched_at: "2026-12-21T10:00:00Z",
});

test("a reader sees what it is about, topics, the number and the owner; no editing", async () => {
  server.use(http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("reader"))));
  await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByText("Ножи и рецепты")).toBeInTheDocument();
  expect(screen.getByText("Записей: 412")).toBeInTheDocument();
  expect(screen.getByText("Владелец: Анна")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "ножи · 38" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: A.edit })).toBeNull();
});

test("an administrator creates a link: it is shown once with «Скопировать»", async () => {
  const made: unknown[] = [];
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("admin"))),
    http.get(`/api/v1/crystals/${ID}/about/links`, () => HttpResponse.json([])),
    http.post(`/api/v1/crystals/${ID}/about/links`, async ({ request }) => {
      made.push(await request.json());
      return HttpResponse.json({ id: ID, code: "abc", label: "Вера" }, { status: 201 });
    }),
  );
  await renderWithApp(<About crystal={ID} />);
  await userEvent.type(await screen.findByLabelText(A.whom), "Вера");
  await userEvent.click(screen.getByRole("button", { name: A.make }));
  await waitFor(() => expect(made).toEqual([{ label: "Вера" }]));
  expect(await screen.findByText("https://team.example/about#abc")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: A.copy })).toBeInTheDocument();
});

test("«Закрыть» takes the link off the screen: the answer 204 has no body", async () => {
  let open = true;
  server.use(
    http.get(`/api/v1/crystals/${ID}/about`, () => HttpResponse.json(page("admin"))),
    http.get(`/api/v1/crystals/${ID}/about/links`, () =>
      HttpResponse.json(
        open ? [{ id: ID, label: "Вера", created_at: "2026-12-21T10:00:00Z", closed_at: null }] : [],
      ),
    ),
    http.delete(`/api/v1/crystals/${ID}/about/links/${ID}`, () => {
      open = false;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await renderWithApp(<About crystal={ID} />);
  expect(await screen.findByText("Вера")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: A.close }));
  await waitFor(() => expect(screen.queryByText("Вера")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
});
