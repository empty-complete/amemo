import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HttpHandler, matchRequestUrl } from "msw";
import { expect, test } from "vitest";
import { chatHandlers } from "./handlers-chat";
import { server } from "./node";
import { prepareShow } from "./show";

test("every API call in features and api has a route in the walkthrough", () => {
  const { talk, scene } = prepareShow("sample");
  server.use(...chatHandlers(talk, scene));
  const routes = server.listHandlers().flatMap((handler) => {
    if (!(handler instanceof HttpHandler)) return [];
    const { method, path } = handler.info;
    if (typeof path !== "string") return [];
    const group = path.split("/api/v1/")[1]?.split("/")[0];
    return [{ method, path, group }];
  });
  const calls = new Set<string>();
  for (const dir of ["api", "features"]) {
    const root = resolve(process.cwd(), "src", dir);
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(file) || file.endsWith(".d.ts") || file.includes(".test.")) continue;
      const text = readFileSync(resolve(root, file), "utf8");
      const request = /api\s*\.\s*(GET|POST|PUT|PATCH|DELETE)\(\s*"([^"]+)"/g;
      for (const [, method, path] of text.matchAll(request)) calls.add(`${method} ${path}`);
    }
  }
  expect(calls.size).toBeGreaterThan(300);
  const missing = [...calls].filter((call) => {
    const [verb, path] = call.split(" ");
    const url = new URL(`/api/v1${path?.replace(/\{[^}]+\}/g, "example")}`, location.origin);
    const group = path?.split("/")[1];
    return !routes.some(
      (r) => r.method === verb && r.group === group && matchRequestUrl(url, r.path, location.origin).matches,
    );
  });
  expect(missing).toEqual([]);
  sessionStorage.clear();
});

test("the browser receives a service refusal for desktop actions", async () => {
  prepareShow("sample");
  const file = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";
  const url = `${location.origin}/api/v1/documents/${file}/reveal`;
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ version: 2 }) });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "edition_not_in_documents" });
  sessionStorage.clear();
});
