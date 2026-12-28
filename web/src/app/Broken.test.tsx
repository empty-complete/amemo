import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { Broken } from "./Broken";
import { i18n } from "./i18n";

test("a page that breaks says so in the frame of the window", async () => {
  const quiet = [vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
  for (const spy of quiet) spy.mockImplementation(() => {});
  const root = createRootRoute({
    component: () => (
      <>
        <nav>Записи</nav>
        <Outlet />
      </>
    ),
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => {
      throw new Error("no items");
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory(),
    defaultErrorComponent: Broken,
  });
  render(<RouterProvider router={router} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(i18n.t("region.broken"));
  expect(screen.getByRole("button", { name: i18n.t("region.retry") })).toBeInTheDocument();
  expect(screen.getByText("Записи")).toBeInTheDocument();
  for (const spy of quiet) spy.mockRestore();
});
