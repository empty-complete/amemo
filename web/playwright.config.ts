import { defineConfig, devices } from "@playwright/test";
import { MOCK_APP, russianProfile, stillProfile } from "./e2e/russian-profile";

const mockAppExclusions = [
  "**/service/**",
  "**/linking/**",
  "**/setup.spec.ts",
  "**/csp.spec.ts",
  "**/effects.spec.ts",
];

// the mock application (MOCK_APP), built (npm run build:mock) and served by vite preview with the service's CSP: a
// page loads a few files instead of every module of the development server, so a test spends its time on the test
const SETUP_APP = "http://127.0.0.1:5175";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["html", { open: "never" }], ["github"]] : "list",
  use: {
    baseURL: `${MOCK_APP}/ui/`,
    trace: "retain-on-failure",
    locale: "ru-RU",
    storageState: russianProfile(MOCK_APP),
  },
  webServer: [
    {
      // сборка с моками под CSP службы — все проекты, кроме «setup»
      command: "npm run build:mock && npx vite preview --outDir dist-mock --port 5174 --strictPort",
      url: `${MOCK_APP}/ui/`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      // мастер первого запуска приложения для Windows (setup.html) с заглушкой моста — проект «setup»
      command: "npm run dev:setup",
      url: `${SETUP_APP}/setup.html`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
  projects: [
    {
      name: "desktop",
      testIgnore: mockAppExclusions,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    { name: "phone", testIgnore: mockAppExclusions, use: { ...devices["Pixel 7"] } },
    {
      name: "setup",
      testMatch: /setup\.spec/,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: `${SETUP_APP}/`,
        storageState: stillProfile(SETUP_APP),
        viewport: { width: 1200, height: 800 },
      },
    },
    // motion effects in the built app, with WebGL2 (SwiftShader in headless Chromium) and with it turned off
    {
      name: "effects-webgl",
      testMatch: /effects\.spec/,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: `${MOCK_APP}/ui/`,
        launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
      },
    },
    {
      name: "effects-no-webgl",
      testMatch: /effects\.spec/,
      use: {
        ...devices["Desktop Chrome"],
        baseURL: `${MOCK_APP}/ui/`,
        launchOptions: { args: ["--disable-webgl", "--disable-webgl2"] },
      },
    },
    {
      name: "csp",
      testMatch: /csp\.spec/,
      use: { ...devices["Desktop Chrome"], baseURL: `${MOCK_APP}/ui/` },
    },
  ],
});
