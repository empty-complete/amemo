import { waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import session0 from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DefaultNames } from "./DefaultNames";

const session = (agent: string, local = true) =>
  http.get("/api/v1/session", () => HttpResponse.json({ ...session0, agent, local }));

afterEach(() => localStorage.removeItem("amemo.locale"));

test("the person's own app asks for the default names of its language, again after a change", async () => {
  localStorage.setItem("amemo.locale", "ru");
  const asked: unknown[] = [];
  server.use(
    session("person:anna"),
    http.post("/api/v1/crystals/defaults", async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json({ renamed: [] });
    }),
  );
  const shown = await renderWithApp(<DefaultNames />);
  await waitFor(() => expect(asked).toEqual([{ lang: "ru" }]));
  await i18n.changeLanguage("en");
  await waitFor(() => expect(asked).toEqual([{ lang: "ru" }, { lang: "en" }]));
  shown.unmount();
  await i18n.changeLanguage("ru");
});

test("a fresh browser without a chosen language asks for nothing", async () => {
  const asked: unknown[] = [];
  server.use(
    session("person:anna"),
    http.post("/api/v1/crystals/defaults", () => {
      asked.push(1);
      return HttpResponse.json({ renamed: [] });
    }),
  );
  await renderWithApp(<DefaultNames />);
  await new Promise((r) => setTimeout(r, 50));
  expect(asked).toEqual([]);
});

test("a team server asks for nothing", async () => {
  localStorage.setItem("amemo.locale", "ru");
  const asked: unknown[] = [];
  server.use(
    session("person:anna", false),
    http.post("/api/v1/crystals/defaults", () => {
      asked.push(1);
      return HttpResponse.json({ renamed: [] });
    }),
  );
  await renderWithApp(<DefaultNames />);
  await new Promise((r) => setTimeout(r, 50));
  expect(asked).toEqual([]);
});
