import { expect, test } from "@playwright/test";

// A protocol host for the real /mcp. The iframe can only send messages to its parent.
test("an embedded MCP explorer shows actual reads and opens notes through its host", async ({
  page,
}, info) => {
  const headers: Record<string, string> = { Accept: "application/json, text/event-stream" };
  let id = 0;
  async function rpc(method: string, params = {}) {
    const response = await page.request.post("/mcp", {
      headers,
      data: { jsonrpc: "2.0", id: ++id, method, params },
    });
    expect(response.status(), await response.text()).toBe(200);
    if (method === "initialize") {
      const session = response.headers()["mcp-session-id"];
      if (!session) throw new Error("Missing session ID from MCP initialize");
      headers["Mcp-Session-Id"] = session;
    }
    return (await response.json()).result;
  }
  const call = (name: string, args: object) => rpc("tools/call", { name, arguments: args });
  await rpc("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {
      extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
    },
    clientInfo: { name: "amemo-explorer-test", version: "1" },
  });
  await page.request.post("/mcp", { headers, data: { jsonrpc: "2.0", method: "notifications/initialized" } });
  const tools = (await rpc("tools/list")).tools;
  const uri = tools.find((t: { name: string }) => t.name === "amemo_explore")._meta.ui.resourceUri;
  const resource = (await rpc("resources/read", { uri })).contents[0];
  const found = (await call("amemo_browse", { query: "иней" })).structuredContent;
  const frost = found.hits.find((n: { label: string }) => n.label.startsWith("Иней на корпусе"));
  expect(frost).toBeDefined();
  const original = (await call("amemo_browse", { ref: frost.ref })).structuredContent;
  const neighbor = original.neighbors.find((n: { rel: string }) => n.rel === "contradicts");
  expect(neighbor).toBeDefined();
  const result = await call("amemo_explore", {});
  const forwarded: string[] = [];
  await page.exposeBinding(
    "view",
    async ({ frame }, args: { panel: string; ref?: string; query?: string }) => {
      expect(frame).toBe(page.mainFrame());
      expect(args.panel).toBe(result._meta["amemo/explorer"].panel);
      forwarded.push(args.ref || args.query || "activity");
      return call("amemo_explorer_view", args);
    },
  );
  await page.setContent(
    '<iframe title="Atom explorer" style="border:0;width:min(100%,680px)" sandbox="allow-scripts"></iframe>',
  );
  await page.evaluate(
    ({ html, result }) => {
      const frame = document.querySelector("iframe");
      if (!frame) throw new Error("Missing explorer iframe");
      window.addEventListener("message", async ({ source, data }) => {
        if (source !== frame.contentWindow || !data || data.jsonrpc !== "2.0") return;
        const post = (body: object) => frame.contentWindow?.postMessage({ jsonrpc: "2.0", ...body }, "*");
        if (data.method === "ui/initialize") {
          post({
            id: data.id,
            result: {
              protocolVersion: data.params.protocolVersion,
              hostCapabilities: { serverTools: {} },
              hostInfo: { name: "test", version: "1" },
              hostContext: { locale: "ru", theme: "light" },
            },
          });
        } else if (data.method === "ui/notifications/initialized") {
          post({ method: "ui/notifications/tool-input", params: { arguments: {} } });
          post({ method: "ui/notifications/tool-result", params: result });
        } else if (data.method === "ui/notifications/size-changed") {
          frame.style.height = `${data.params.height}px`;
        } else if (data.method === "tools/call" && data.params.name === "amemo_explorer_view") {
          const host = window as unknown as { view: (args: object) => Promise<object> };
          post({ id: data.id, result: await host.view(data.params.arguments) });
        }
      });
      frame.srcdoc = html;
    },
    { html: resource.text, result },
  );
  const widget = page.frameLocator("iframe");
  await expect(widget.locator("#assistant li button")).toHaveText([frost.label]);
  // The host sends no further tool-result notifications. A completed model read updates the mounted panel.
  await call("amemo_get", { refs: [neighbor.ref] });
  await expect(widget.locator("#assistant li button")).toHaveText([frost.label, neighbor.label]);
  await expect(widget.locator("#label")).toHaveText(neighbor.label);
  await widget.locator("#neighbors").getByRole("button", { name: frost.label, exact: true }).click();
  await expect(widget.locator("#label")).toHaveText(frost.label);
  await expect(widget.locator("#reader li button")).toHaveText([frost.label]);
  await widget.locator("main").screenshot({ path: info.outputPath("atom-explorer-ru.png") });
  await widget.getByRole("searchbox").fill("диапазон влажности");
  await widget.getByRole("button", { name: "Найти", exact: true }).click();
  await widget.locator("#matches").getByRole("button", { name: neighbor.label, exact: true }).click();
  await expect(widget.locator("#reader li button")).toHaveText([frost.label, neighbor.label]);
  await call("amemo_browse", { ref: frost.ref });
  await expect(widget.locator("#assistant li button")).toHaveText([frost.label, neighbor.label, frost.label]);
  await expect(widget.locator("#label")).toHaveText(neighbor.label);
  expect(forwarded.filter((s) => s !== "activity")).toEqual([
    neighbor.ref,
    frost.ref,
    "диапазон влажности",
    neighbor.ref,
  ]);
});
