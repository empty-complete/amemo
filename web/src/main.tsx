import "./app/migrate-storage";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/app.css";
import "./app/registry-instance";
import { App } from "./app/App";
import { setupI18n } from "./app/i18n";
import { watchScrolling } from "./app/scrollbars";
import { Hints } from "./app/shell/Hint";
import { zoom } from "./app/zoom";
import { watchMove } from "./ui/motion/effects";

async function boot() {
  // моки — только в dev:mock и build:mock; в обычной сборке VITE_MOCK нет, и ветка вырезается целиком
  if (import.meta.env.VITE_MOCK === "1") {
    const { worker } = await import("./mocks/browser");
    await worker.start({
      serviceWorker: { url: `${import.meta.env.BASE_URL}mockServiceWorker.js` },
      onUnhandledFrame: "bypass",
      quiet: true,
    });
  }
  await setupI18n();
  watchScrolling();
  watchMove();
  zoom.start();
  const root = document.getElementById("root");
  if (root)
    createRoot(root).render(
      <StrictMode>
        <App />
        <Hints />
      </StrictMode>,
    );
}
void boot();
