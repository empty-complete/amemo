import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";

/** Отрисовать компонент внутри роутера и клиента запросов (без повторов). История — в памяти; своя нужна тому, кто
 * проверяет вкладки (app/tabs). */
export async function renderWithApp(
  ui: ReactNode,
  path = "/",
  history: RouterHistory = createMemoryHistory({ initialEntries: [path] }),
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ component: () => <Outlet /> });
  const routes = [
    "/",
    "/bundles",
    "/search",
    "/atom/$ref",
    "/entity/$ref",
    "/object/$id",
    "/news",
    "/news/$key",
    "/documents",
    "/changes",
    "/review",
    "/review/$itemId",
    "/base",
    "/new",
    "/records",
    "/drafts",
  ].map((p) => createRoute({ getParentRoute: () => root, path: p, component: () => <>{ui}</> }));
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history,
  });
  await act(() => router.load());
  const result = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...result, router, client };
}
