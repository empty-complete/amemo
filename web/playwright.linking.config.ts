import { readFileSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { russianProfile } from "./e2e/russian-profile";

// Фоновое связывание и история связи против настоящей изолированной службы. Службу, одноразовую базу и данные
// поднимает внешний запуск и пишет их адреса в файл AMEMO_LINKING_INFO (owner_url, token_url, ссылки записей):
// здесь только браузер. Ни настоящего расписания ОС, ни агентов, ни пользовательского хранилища.
const infoPath = process.env.AMEMO_LINKING_INFO;
const info = infoPath
  ? JSON.parse(readFileSync(infoPath, "utf8"))
  : { owner_url: "http://127.0.0.1:9", token_url: "" };

export default defineConfig({
  testDir: "e2e/linking",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  timeout: 60_000,
  use: {
    baseURL: `${info.owner_url}/ui/`,
    trace: "retain-on-failure",
    locale: "ru-RU",
    storageState: russianProfile(info.owner_url, info.token_url),
  },
  // узкий — первым: он только читает; широкий потом снимает и возвращает связь
  projects: [
    {
      name: "narrow",
      use: { ...devices["Desktop Chrome"], viewport: { width: 375, height: 740 }, hasTouch: true },
    },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
  ],
});
