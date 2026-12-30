import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";
import { stillProfile } from "./e2e/russian-profile";

const state = join(tmpdir(), `amemo-map-benchmark-${process.pid}`);
// the first launch opens by itself on a fresh service; the measured pages must not have it on top
mkdirSync(state, { recursive: true });
writeFileSync(join(state, "pass-card.json"), '{"card": 999}\n');
writeFileSync(join(state, "connections-wizard.json"), '{"wizard": 999}\n');
export default defineConfig({
  testDir: "bench",
  workers: 1,
  timeout: 180_000,
  use: {
    baseURL: "http://127.0.0.1:8778/ui/",
    viewport: { width: 1440, height: 900 },
    locale: "en-US",
    storageState: stillProfile("http://127.0.0.1:8778"),
  },
  webServer: {
    command: `"${process.env.AMEMO_PYTHON}" -m amemo.service --port 8778`,
    env: {
      AMEMO_STATE: state,
      AMEMO_DATA: join(state, "objects"),
      AMEMO_AGENT: "person:benchmark",
      AMEMO_BACKEND: "none",
      AMEMO_QUERY_LOG: "off",
    },
    url: "http://127.0.0.1:8778/health",
    timeout: 120_000,
  },
});
