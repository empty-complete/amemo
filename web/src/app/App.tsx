import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { useEffect } from "react";
import { I18nProvider } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../api/queries";
import { onRenewed } from "../api/renew";
import { routeTree } from "../routeTree.gen";
import { Broken } from "./Broken";
import { watchDesktopContextMenu } from "./desktopContextMenu";
import { i18n } from "./i18n";
import { NotFound } from "./NotFound";
import { byItself, networkModeAt } from "./refetch";
import { parseSearch, stringifySearch } from "./search-url";
import { openHistory, watchBack } from "./tabs/history";
import { watchPages } from "./tabs/memory";
import { watchLinks } from "./tabs/openBeside";
import { watchSystemTheme } from "./theme";

const networkMode = networkModeAt(location.hostname);
const reading = { retry: 1, staleTime: 30_000, refetchOnWindowFocus: byItself, refetchOnReconnect: byItself };
const queryClient = new QueryClient({
  defaultOptions: { queries: { ...reading, networkMode }, mutations: { networkMode } },
});
// подписи и фрагменты ответов — на языке интерфейса (Accept-Language): новый язык — ответы заново
i18n.on("languageChanged", () => queryClient.invalidateQueries());
// окно пережило перезапуск службы: кто вошёл и какая база, шапка и формы узнают сразу
onRenewed((session) => queryClient.setQueryData(q.session().queryKey, session));
export const router = createRouter({
  routeTree,
  basepath: "/ui",
  history: openHistory(),
  defaultPreload: "intent",
  defaultNotFoundComponent: NotFound,
  defaultErrorComponent: Broken,
  parseSearch,
  stringifySearch,
});
watchPages(router);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

export function App() {
  const { i18n } = useTranslation();
  useEffect(() => watchSystemTheme(), []);
  useEffect(watchDesktopContextMenu, []);
  useEffect(() => watchBack(router.history), []);
  useEffect(() => watchLinks(router.history), []);
  return (
    <I18nProvider locale={i18n.language}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nProvider>
  );
}
