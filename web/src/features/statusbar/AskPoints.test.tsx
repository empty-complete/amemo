// The points of net-14 (№ 2 «Вас приняли», № 3 «Заявки») and № 1 «Ваш id сделан на …» of net-6: one at a time, in
// their order; a click leads to the place and the seen point does not come back.
import { act, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { keyMock } from "../../mocks/keys";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { AcceptedPoint, AsksPoint } from "./AskPoints";
import { MadeOnPoint } from "./NewId";
import { clearPoints, currentPoint } from "./points";

beforeEach(() => {
  clearPoints();
  window.localStorage.clear();
});

test("«Ваш id сделан на …» first, then «Вас приняли», then «Заявки»; a seen point does not come back", async () => {
  keyMock.asks = [{ kind: "made_on", crystal: "c", name: "Рабочий" }];
  connectTeam({
    role: "admin",
    team: { pass_on: false, joined: null, name: null, asks: 2 },
  });
  server.use(
    http.get("/api/v1/asks", () =>
      HttpResponse.json({
        asks: [
          {
            id: "0193b7c2-0000-7000-8000-00000000f002",
            url: "https://team.example.org",
            crystal: null,
            name: "Кухня",
            link: "https://team.example.org/about#abc",
            state: "yes",
            role: "reader",
            created_at: "2026-12-26T10:00:00Z",
            checked_at: "2026-12-26T10:05:00Z",
          },
        ],
      }),
    ),
  );
  const view = await renderWithApp(
    <>
      <MadeOnPoint />
      <AcceptedPoint />
      <AsksPoint />
    </>,
  );
  await waitFor(() => expect(currentPoint()?.label).toBe("Ваш id сделан на «Рабочий». Это вы?"));
  act(() => {
    keyMock.asks = [];
    clearPoints(); // answered in the Profile: the query says no more
  });
  view.unmount();
  await renderWithApp(
    <>
      <AcceptedPoint />
      <AsksPoint />
    </>,
  );
  await waitFor(() => expect(currentPoint()?.label).toBe("Вас приняли: Кухня"));
  act(() => currentPoint()?.onPress());
  await waitFor(() => expect(currentPoint()?.label).toBe("Заявки: 2"));
  act(() => currentPoint()?.onPress());
  expect(currentPoint()).toBeNull();
  clearPoints();
  await renderWithApp(
    <>
      <AcceptedPoint />
      <AsksPoint />
    </>,
  );
  await new Promise((r) => setTimeout(r, 50));
  expect(currentPoint()).toBeNull();
});

test("«Заявки» points again for a new request after one of the seen ones was answered", async () => {
  window.localStorage.setItem("amemo.team.asks_seen", JSON.stringify({ [TEAM]: 2 }));
  connectTeam({ role: "admin", team: { pass_on: false, joined: null, name: null, asks: 1 } });
  const view = await renderWithApp(<AsksPoint />);
  await waitFor(() =>
    expect(JSON.parse(window.localStorage.getItem("amemo.team.asks_seen") ?? "{}")).toEqual({ [TEAM]: 1 }),
  );
  expect(currentPoint()).toBeNull();
  view.unmount();
  connectTeam({ role: "admin", team: { pass_on: false, joined: null, name: null, asks: 2 } });
  await renderWithApp(<AsksPoint />);
  await waitFor(() => expect(currentPoint()?.label).toBe("Заявки: 2"));
});

test("«Вас приняли» points again when a seen request went back to waiting and was accepted again", async () => {
  const id = "0193b7c2-0000-7000-8000-00000000f002";
  let state = "waiting";
  window.localStorage.setItem("amemo.asks.accepted_seen", JSON.stringify([id]));
  server.use(
    http.get("/api/v1/asks", () =>
      HttpResponse.json({
        asks: [
          {
            id,
            url: "https://team.example.org",
            crystal: null,
            name: "Кухня",
            link: null,
            state,
            role: state === "yes" ? "reader" : null,
            created_at: "2026-12-26T10:00:00Z",
            checked_at: "2026-12-26T10:05:00Z",
          },
        ],
      }),
    ),
  );
  const view = await renderWithApp(<AcceptedPoint />);
  await waitFor(() => expect(window.localStorage.getItem("amemo.asks.accepted_seen")).toBe("[]"));
  view.unmount();
  state = "yes";
  await renderWithApp(<AcceptedPoint />);
  await waitFor(() => expect(currentPoint()?.label).toBe("Вас приняли: Кухня"));
});
