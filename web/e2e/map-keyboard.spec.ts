import { expect, type Page, test } from "@playwright/test";
import { arrowNeighbour } from "../src/features/map/model";
import { clip, LABEL_DEFAULT } from "../src/features/map/prefs";
import graph from "../src/mocks/fixtures/graph-a3.json" with { type: "json" };

type Point = { x: number; y: number };
type Vector = Point & { clone(): Vector; project(camera: unknown): Vector };
type Mesh = {
  __graphObjType?: string;
  __data: { id: string };
  position: Vector;
  getWorldPosition(out: Vector): Vector;
};
type Scene = {
  isScene?: boolean;
  onAfterRender(renderer: unknown, scene: Scene, camera: unknown): void;
  traverse(visit: (mesh: Mesh) => void): void;
};
type Probe = Window & {
  __THREE_DEVTOOLS__: EventTarget;
  mapProjection?: () => [string, Point][];
};

const arrows = ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"];
const center = graph.ref;
const neighbours = new Set(
  graph.edges.flatMap(({ src, dst }) => (src === center ? [dst] : dst === center ? [src] : [])),
);

test.use({ reducedMotion: "reduce" });

async function observeProjection(page: Page) {
  await page.addInitScript(() => {
    // Read the displayed mesh centers from the actual Three.js camera on demand.
    const probe = window as Probe;
    probe.__THREE_DEVTOOLS__ = new EventTarget();
    probe.__THREE_DEVTOOLS__.addEventListener("observe", (event) => {
      const scene = (event as CustomEvent<Scene>).detail;
      if (!scene.isScene) return;
      let camera: unknown;
      scene.onAfterRender = (_renderer, _scene, eye) => {
        camera = eye;
      };
      probe.mapProjection = () => {
        const points: [string, Point][] = [];
        if (!camera) return points;
        const canvas = document.querySelector("canvas[data-engine]") as HTMLCanvasElement;
        const bounds = canvas.getBoundingClientRect();
        scene.traverse((mesh) => {
          if (mesh.__graphObjType !== "node") return;
          const p = mesh.getWorldPosition(mesh.position.clone()).project(camera);
          points.push([mesh.__data.id, { x: (p.x * bounds.width) / 2, y: (-p.y * bounds.height) / 2 }]);
        });
        return points;
      };
    });
  });
}

async function positions(page: Page) {
  return new Map(await page.evaluate(() => (window as Probe).mapProjection?.()));
}

async function selected(page: Page) {
  const href = await page.locator(".mapcard__acts a").first().getAttribute("href");
  return decodeURIComponent(href ?? "")
    .split("/")
    .pop();
}

test("3D arrows follow projected neighbours after orbit and Enter opens the selected record", async ({
  page,
}, testInfo) => {
  await observeProjection(page);
  await page.goto(`./?center=${center}`);
  const memoryMap = page.getByRole("application");
  await memoryMap.getByRole("button", { name: "3D", exact: true }).press("Enter");
  await expect.poll(async () => (await positions(page)).size).toBe(graph.nodes.length);
  await memoryMap.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => selected(page)).toBe(center);
  const surface = page.locator("canvas[data-engine]");
  const canvas = await surface.boundingBox();
  if (!canvas) throw new Error("Missing WebGL canvas");
  // The selected card covers the center on phones. Start the orbit in the exposed left margin.
  const x = canvas.x + canvas.width * 0.04;
  const y = canvas.y + canvas.height * 0.43;
  expect(await surface.evaluate((el, p) => document.elementFromPoint(p.x, p.y) === el, { x, y })).toBe(true);
  const before = await positions(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + canvas.width * 0.29, y - canvas.height * 0.12, { steps: 8 });
  await page.mouse.up();
  let screen = before;
  await expect
    .poll(async () => {
      screen = await positions(page);
      return [...neighbours].some((id) => {
        const a = before.get(id);
        const b = screen.get(id);
        return a && b && Math.hypot(a.x - b.x, a.y - b.y) > 5;
      });
    })
    .toBe(true);
  const move = arrows
    .map((key) => ({ key, id: arrowNeighbour(center, neighbours, screen, key) }))
    .find(({ id }) => id?.startsWith("atm:"));
  if (!move?.id) throw new Error("No projected atom neighbour");
  await memoryMap.focus();
  await page.keyboard.press(move.key);
  await expect.poll(() => selected(page)).toBe(move.id);
  await expect(memoryMap).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => decodeURIComponent(new URL(page.url()).pathname)).toBe(`/ui/atom/${move.id}`);
  await expect(
    page.getByRole("heading", { level: 1, name: graph.nodes.find((n) => n.ref === move.id)?.label }),
  ).toBeVisible();
  await testInfo.attach("keyboard-transition", {
    body: JSON.stringify({
      from: center,
      key: move.key,
      to: move.id,
      before: [...before],
      screen: [...screen],
      opened: page.url(),
    }),
    contentType: "application/json",
  });
});

test("2D arrows follow graph edges and paint the new selection on the next frame", async ({ page }) => {
  await page.goto(`./?center=${center}`);
  const memoryMap = page.getByRole("application");
  const canvas = memoryMap.locator("canvas").first();
  await expect(canvas).toBeVisible();
  await memoryMap.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => selected(page)).toBe(center);
  await canvas.evaluate((el) => {
    const ctx = (el as HTMLCanvasElement).getContext("2d");
    const card = document.querySelector(".home__card");
    if (!ctx || !card) throw new Error("Missing map or selection");
    const fill = ctx.fillText.bind(ctx);
    ctx.fillText = (...args) => {
      // The card is keyed by record. Only the first label after the selection changes counts.
      if (!card.isConnected) el.dataset.firstLabel ??= args[0];
      fill(...args);
    };
  });
  let destination = center;
  for (const key of arrows) {
    await page.keyboard.press(key);
    destination = (await selected(page)) ?? "";
    if (destination !== center) break;
  }
  expect(neighbours.has(destination)).toBe(true);
  const next = graph.nodes.find((n) => n.ref === destination);
  if (!next) throw new Error("Missing neighbour");
  await expect(canvas).toHaveAttribute("data-first-label", clip(next.label, LABEL_DEFAULT));
  await expect(memoryMap).toBeFocused();
});

for (const mode of ["2D", "3D"]) {
  test(`${mode} isolate stays selected on all arrows and Escape keeps focus on the map`, async ({
    page,
    hasTouch,
  }) => {
    const isolate = "atm:0193b7c2-5e1a-7d40-9f2e-000000000014";
    await page.goto("./?kind=term");
    const memoryMap = page.getByRole("application");
    if (mode === "3D") await memoryMap.getByRole("button", { name: "3D", exact: true }).press("Enter");
    await expect(memoryMap.locator(mode === "3D" ? "canvas[data-engine]" : "canvas").first()).toBeVisible();
    await memoryMap.focus();
    for (const key of ["ArrowDown", ...arrows]) {
      await page.keyboard.press(key);
      await expect.poll(() => selected(page)).toBe(isolate);
    }
    await page.keyboard.press("Escape");
    await expect(page.locator(".mapcard")).toHaveCount(0);
    await expect(memoryMap).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => selected(page)).toBe(isolate);
    const canvas = memoryMap.locator("canvas").first();
    const background = { position: { x: 16, y: 80 } };
    if (hasTouch) await canvas.tap(background);
    else await canvas.click(background);
    await expect(page.locator(".mapcard")).toHaveCount(0);
  });
}
