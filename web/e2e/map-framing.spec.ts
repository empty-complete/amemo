import { expect, type Page, test } from "@playwright/test";
import { MOCK_APP, stillProfile } from "./russian-profile";

type Vector = {
  x: number;
  y: number;
  z: number;
  clone(): Vector;
  project(camera: Camera): Vector;
};
type Camera = { position: Vector; quaternion: { x: number; y: number; z: number; w: number } };
type Node = { id: string; __threeObj: { position: Vector } };
type Graph = { graphData(): { nodes: Node[]; links: object[] } };
type Point = { x: number; y: number; z: number };
type Scene = {
  isScene: boolean;
  children: Graph[];
  onAfterRender: (renderer: unknown, scene: Scene, camera: Camera) => void;
};
declare global {
  interface Window {
    framingProbe: {
      graph: Graph;
      camera: Camera;
      firstPositions: Map<string, Point>;
      firstVisible: number;
      leastVisible: number;
      frames: number;
      maxDrift: number;
    };
  }
}

test.use({ storageState: stillProfile(MOCK_APP), reducedMotion: "no-preference" });

async function openHome(page: Page, selectFirst = false) {
  // Observe real painted frames without changing the engine or any node coordinates.
  await page.addInitScript(() => {
    const inspector = new EventTarget();
    Object.assign(window, { __THREE_DEVTOOLS__: inspector });
    inspector.addEventListener("observe", (event) => {
      const scene = (event as CustomEvent<Scene>).detail;
      if (!scene.isScene) return;
      scene.onAfterRender = (_renderer, _scene, camera) => {
        const graph = scene.children.find((child) => typeof child.graphData === "function");
        if (!graph) return;
        const { nodes } = graph.graphData();
        if (!nodes.length) return;
        const visible = nodes.filter((node) => {
          const { x, y, z } = node.__threeObj.position.clone().project(camera);
          return Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 1;
        }).length;
        if (!window.framingProbe) {
          window.framingProbe = {
            graph,
            camera,
            firstPositions: new Map(nodes.map((n) => [n.id, n.__threeObj.position.clone()])),
            firstVisible: visible,
            leastVisible: visible,
            frames: 0,
            maxDrift: 0,
          };
        }
        const probe = window.framingProbe;
        probe.frames++;
        probe.leastVisible = Math.min(probe.leastVisible, visible);
        for (const n of nodes) {
          const start = probe.firstPositions.get(n.id);
          if (!start) throw new Error(`Unexpected node ${n.id}`);
          const { x, y, z } = n.__threeObj.position;
          probe.maxDrift = Math.max(probe.maxDrift, Math.hypot(x - start.x, y - start.y, z - start.z));
        }
      };
    });
  });
  await page.goto("./?view=map");
  if (selectFirst) {
    await expect(page.locator(".memory-map__canvas canvas")).toBeVisible();
    await page.getByRole("application").press("ArrowRight");
    await expect(page.getByRole("region", { name: "Selected record" })).toBeVisible();
  }
  await page.getByRole("button", { name: "3D", exact: true }).press("Enter");
  await page.waitForFunction(() => window.framingProbe?.graph.graphData().nodes.length === 31);
}

async function coverage(page: Page) {
  return page.evaluate(() => {
    const { graph, camera } = window.framingProbe;
    const { nodes, links } = graph.graphData();
    const inside = nodes.filter((node) => {
      const { x, y, z } = node.__threeObj.position.clone().project(camera);
      return Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 1;
    });
    return { members: nodes.length, links: links.length, visible: inside.length };
  });
}
const fullFrame = { members: 31, links: 35, visible: 31 };

async function observeFrames(page: Page, ms: number) {
  const start = await page.evaluate(() => ({ frame: window.framingProbe.frames, at: performance.now() }));
  await page.waitForFunction(
    ({ start, ms }) => window.framingProbe.frames >= start.frame + 5 && performance.now() - start.at >= ms,
    { start, ms },
  );
}

function pose(page: Page) {
  return page.evaluate(() => {
    const { position: p, quaternion: q } = window.framingProbe.camera;
    return [p.x, p.y, p.z, q.x, q.y, q.z, q.w] as const;
  });
}

test("untouched 3D Home paints the full layout at rest from its first frame", async ({ page }) => {
  await openHome(page);
  await observeFrames(page, 600);
  const seen = await page.evaluate(() => {
    const { firstPositions, firstVisible, leastVisible, maxDrift } = window.framingProbe;
    const points = [...firstPositions.values()];
    return {
      firstVisible,
      leastVisible,
      maxDrift,
      distinct: new Set(points.map((p) => [p.x, p.y, p.z].join(","))).size,
      depth: Math.max(...points.map((p) => p.z)) - Math.min(...points.map((p) => p.z)),
    };
  });
  expect(seen.firstVisible).toBe(fullFrame.members);
  expect(seen.leastVisible).toBe(fullFrame.members);
  expect(seen.distinct).toBe(fullFrame.members);
  expect(seen.depth).toBeGreaterThan(0);
  expect(seen.maxDrift).toBeLessThan(0.0001);
  expect(await coverage(page)).toEqual(fullFrame);
});

for (const input of ["wheel", "pointer", "keyboard"] as const) {
  test(`early ${input} navigation retains the 3D camera until explicit Fit`, async ({ page }) => {
    await openHome(page);
    const initial = await pose(page);
    const canvas = page.locator("canvas[data-engine]");
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error("Missing canvas");
    const x = bounds.x + bounds.width * 0.8;
    const y = bounds.y + bounds.height * 0.7;
    await page.mouse.move(x, y);
    if (input === "wheel") await page.mouse.wheel(0, -1200);
    else if (input === "pointer") {
      await page.mouse.down();
      await page.mouse.move(x - 80, y - 40, { steps: 4 });
      await page.mouse.up();
    } else {
      await page.getByRole("application").press("ArrowRight");
      await expect(page.getByRole("region", { name: "Selected record" })).toBeVisible();
    }
    await expect
      .poll(async () => {
        const eye = await pose(page);
        return Math.hypot(eye[0] - initial[0], eye[1] - initial[1], eye[2] - initial[2]);
      })
      .toBeGreaterThan(1);
    // Keyboard selection intentionally eases to the selected node over 800 ms.
    await observeFrames(page, input === "keyboard" ? 900 : 250);
    const moved = await pose(page);
    await observeFrames(page, 600);
    const later = await pose(page);
    for (const [i, value] of moved.entries()) expect(later[i]).toBeCloseTo(value, 3);
    expect(await page.evaluate(() => window.framingProbe.maxDrift)).toBeLessThan(0.0001);

    // An orbit can leave every record visible. Zoom in to give Fit a real cropped view to restore.
    await page.mouse.move(x, y);
    for (let step = 0; step < 4 && (await coverage(page)).visible === fullFrame.members; step++) {
      await page.mouse.wheel(0, -900);
      await observeFrames(page, 0);
    }
    expect((await coverage(page)).visible).toBeLessThan(fullFrame.members);
    await page.getByRole("button", { name: "Fit", exact: true }).press("Space");
    await expect.poll(() => coverage(page)).toEqual(fullFrame);
  });
}

test("switching a selected Home record to reduced-motion 3D focuses that record", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openHome(page, true);
  const card = page.getByRole("region", { name: "Selected record" });
  const href = await card.getByRole("link", { name: "Open", exact: true }).getAttribute("href");
  const id = decodeURIComponent(href?.split("/").at(-1) ?? "");
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const { graph, camera } = window.framingProbe;
        const node = graph.graphData().nodes.find((n) => n.id === id);
        if (!node) throw new Error("Missing selected record");
        const { x, y } = node.__threeObj.position.clone().project(camera);
        return Math.hypot(x, y);
      }, id),
    )
    .toBeLessThan(0.001);
});

test("the first reduced-motion Home frame includes the full loaded graph", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openHome(page);
  expect(await page.evaluate(() => window.framingProbe.firstVisible)).toBe(fullFrame.members);
  expect(await coverage(page)).toEqual(fullFrame);
});
