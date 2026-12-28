import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../styles/app.css";
import "./setup.css";
import { Hints } from "../app/shell/Hint";
import { watchMove } from "../ui/motion/effects";
import { bridge } from "./bridge";
import { setupI18n } from "./i18n";
import { Start } from "./Start";
import { UpdateGate } from "./UpdateGate";
import { Wizard } from "./Wizard";

/** Мастер первого запуска приложения amemo для Windows (setup.html); когда мастер пройден — экран запуска. */
async function boot() {
  const b = await bridge();
  const defaults = await b.defaults();
  await setupI18n(defaults.lang);
  if (b.inApp) document.documentElement.dataset.app = "tauri";
  watchMove();
  const root = document.getElementById("root");
  if (root)
    createRoot(root).render(
      <StrictMode>
        {defaults.mode === "start" ? (
          <Start bridge={b} defaults={defaults} />
        ) : (
          <UpdateGate bridge={b} defaults={defaults}>
            <Wizard bridge={b} defaults={defaults} />
          </UpdateGate>
        )}
        <Hints />
      </StrictMode>,
    );
}
void boot();
