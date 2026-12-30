/// <reference types="vitest/config" />

import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { msw } from "msw/vite";
import { defineConfig } from "vite";
import { ourLocales } from "./vite.locales";

/** CSP, с которой служба отдаёт /ui (amemo/service/ui.py). Та же — у `vite preview`, чтобы нарушения ловились
 * до службы. В `vite dev` её нет: горячая замена модулей вставляет встроенные скрипты. Рамку страницы со скриптами
 * (frame-src) служба разрешает только на своём адресе: здесь её нет. */
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; " +
  "form-action 'self'";

export default defineConfig({
  base: "/ui/",
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    msw({ mode: "worker-only" }),
    ourLocales,
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // слова Каталиста лежат у службы (amemo/agents/glossary.json), их сверяет i18n/strings.test.ts: вне web/ разрешён
    // только этот файл
    fs: {
      allow: [
        fileURLToPath(new URL(".", import.meta.url)),
        fileURLToPath(new URL("../amemo/agents/glossary.json", import.meta.url)),
      ],
    },
    // служба amemo serve по умолчанию — 127.0.0.1:8767; другой адрес — AMEMO_URL
    proxy: { "/api": { target: process.env.AMEMO_URL ?? "http://127.0.0.1:8767", changeOrigin: true } },
  },
  preview: {
    host: "127.0.0.1",
    headers: { "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff" },
    proxy: { "/api": { target: process.env.AMEMO_URL ?? "http://127.0.0.1:8767", changeOrigin: true } },
  },
  build: {
    outDir: "python/amemo_web/dist",
    emptyOutDir: true,
    manifest: true,
    rollupOptions: {
      output: {
        // CodeMirror делят исходник и редактор тела — один ленивый кусок с понятным именем для бюджета;
        // docx-preview с jszip — свой ленивый кусок: грузится, только когда открыт источник DOCX
        manualChunks: (id) =>
          /node_modules\/(@codemirror|@lezer|crelt|style-mod|w3c-keyname)\//.test(id)
            ? "codemirror"
            : /node_modules\/(docx-preview|jszip|pako|lie|immediate|setimmediate)\//.test(id)
              ? "docx"
              : /node_modules\/yaml\//.test(id)
                ? "yaml"
                : // Markdown и очистка HTML нужны только лениво: телу записи и ответам Каталиста — один кусок
                  /node_modules\/(markdown-it|linkify-it|mdurl|uc\.micro|entities|punycode\.js|dompurify)\//.test(
                      id,
                    )
                  ? "markdown"
                  : // the words of «Новое» come with the page that speaks them; the name is for the budget
                    /features\/news\/i18n\/(ru|en)\.json$/.test(id)
                    ? "news-texts"
                    : // so do the words of Catalyst: his pages, his message and the first set-up speak them
                      /features\/keeper\/i18n\/(ru|en)\.json$/.test(id)
                      ? "keeper-texts"
                      : undefined,
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    css: false,
  },
});
