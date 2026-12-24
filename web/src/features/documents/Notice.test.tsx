import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { remembered } from "../../ui/remember";
import { DocsNotice } from "./Notice";

const settings = (earlier: boolean) => ({
  docs: { path: "/home/anna/Документы", exists: true, locked: false },
  search: {
    semantic: "used",
    reason: null,
    on: true,
    locked: false,
    state: "works",
    why: null,
    missing: null,
  },
  ocr: {
    mode: "auto",
    languages: ["rus"],
    choices: ["rus"],
    installed: ["rus"],
    working: ["rus"],
    locked: false,
  },
  config: "/home/anna/.config/amemo/amemo.toml",
  earlier_copies: earlier,
});

function serve({ earlier = true, role = null as "member" | null } = {}) {
  let asked = 0;
  server.use(
    http.get("*/api/v1/session", () =>
      HttpResponse.json({
        agent: "person:anna",
        base: "0193b7c2-0000-7000-8000-000000000001",
        amem_version: "1",
        semantic: "used",
        can_write: true,
        owner: true,
        local: true,
        role,
        off: [],
      }),
    ),
    http.get("*/api/v1/settings/documents", () => {
      asked++;
      return HttpResponse.json(settings(earlier));
    }),
  );
  return () => asked;
}

beforeEach(() => localStorage.clear());

test("once after the update: two lines, the cross closes them for good", async () => {
  const user = userEvent.setup();
  serve();
  const { unmount } = await renderWithApp(<DocsNotice />);
  const notice = await screen.findByRole("status");
  expect(notice).toHaveTextContent("amemo больше не копирует файлы. Прежние копии на месте.");
  await user.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(remembered("docs-notice")).toBe(true);
  unmount();
  const asked = serve();
  await renderWithApp(<DocsNotice />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(asked()).toBe(0);
});

test("a base without copies shows nothing and is not asked again", async () => {
  const asked = serve({ earlier: false });
  await renderWithApp(<DocsNotice />);
  await waitFor(() => expect(remembered("docs-notice")).toBe(true));
  expect(asked()).toBe(1);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("not on a team server page", async () => {
  const asked = serve({ role: "member" });
  await renderWithApp(<DocsNotice />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(asked()).toBe(0);
});
