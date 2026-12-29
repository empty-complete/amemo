import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { auth } from "../../api/auth";
import ru from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { Leave } from "./Leave";
import { settingsWindow, useSettingsWindow } from "./store";

const OWN = "01938a4c-0000-7000-8000-000000000011";
const TOKEN = {
  person: "01938a4c-0000-7000-8000-000000000002",
  device: "Браузер · abc123",
  created_at: "2026-12-20T10:00:00Z",
  last_used_at: null,
  revoked_at: null,
};

afterEach(() => act(() => auth.clear()));

test("«Выйти» на сервере спрашивает, закрывает токен этого браузера и только потом забывает его (rights-6)", async () => {
  const deleted: string[] = [];
  server.use(
    http.get("/api/v1/team/tokens", () =>
      HttpResponse.json({
        tokens: [
          { ...TOKEN, id: "01938a4c-0000-7000-8000-000000000012", device: "Ноутбук", current: false },
          { ...TOKEN, id: OWN, current: true },
        ],
        device_invitations: [],
      }),
    ),
    http.delete("/api/v1/team/tokens/:id", ({ params }) => {
      deleted.push(String(params.id));
      return HttpResponse.json({ ...TOKEN, id: String(params.id), revoked_at: "2026-12-26T10:00:00Z" });
    }),
  );
  act(() => auth.set("amt_browser", true));
  sessionStorage.setItem("amemo.tabs", "{}"); // путь по страницам в этой вкладке браузера
  render(<Leave onServer />);
  await userEvent.click(screen.getByRole("button", { name: ru.signin.leave }));
  expect(await screen.findByRole("dialog", { name: "Выйти?" })).toBeVisible();
  expect(screen.getByText(ru.signin.leave_note)).toBeInTheDocument();
  expect(auth.token()).toBe("amt_browser");
  expect(sessionStorage.getItem("amemo.tabs")).not.toBeNull();
  const buttons = screen.getAllByRole("button", { name: ru.signin.leave });
  await userEvent.click(buttons[buttons.length - 1] as HTMLElement);
  await waitFor(() => expect(auth.token()).toBeNull());
  expect(deleted).toEqual([OWN]);
  expect(sessionStorage.getItem("amemo.tabs")).toBeNull();
});

test("«Выйти» на своей службе — без вопроса, как раньше", async () => {
  act(() => auth.set("amt_local", true));
  act(() => settingsWindow.open("profile"));
  const place = renderHook(() => useSettingsWindow());
  render(<Leave onServer={false} />);
  await userEvent.click(screen.getByRole("button", { name: ru.signin.leave }));
  expect(auth.token()).toBeNull();
  // the sign-in that follows stands in the place of the settings, not under them
  expect(place.result.current).toBeNull();
  expect(screen.queryByText(ru.signin.leave_note)).toBeNull();
});
