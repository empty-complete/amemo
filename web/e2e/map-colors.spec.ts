import { expect, type Page, test } from "@playwright/test";
import { MOCK_APP, stillProfile } from "./russian-profile";

type GraphMesh = {
  __graphObjType?: "link" | "node";
  __data: { id: string; family: string; source: { id: string }; target: { id: string } };
  material: { color: { getHexString(): string }; opacity: number };
};
type Scene = { isScene: boolean; traverse(visitor: (mesh: GraphMesh) => void): void };
declare global {
  interface Window {
    __THREE_DEVTOOLS__: EventTarget;
    mapScene?: Scene;
  }
}

const atom = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

test.use({ storageState: stillProfile(MOCK_APP), colorScheme: "dark", reducedMotion: "reduce" });

test.beforeEach(async ({ page }) => {
  // Capture the real scene via the Three.js inspector hook.
  await page.addInitScript(() => {
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", (event) => {
      const scene = (event as CustomEvent<Scene>).detail;
      if (scene.isScene) window.mapScene = scene;
    });
  });
});

async function openMap(page: Page, query = "") {
  await page.goto(`./?center=${atom}${query}`);
  await page.getByRole("button", { name: "3D", exact: true }).press("Enter");
  await expect(page.locator("canvas[data-engine]")).toBeVisible();
}

function materials(page: Page) {
  return page.evaluate(() => {
    const nodes: { id: string; family: string; color: string }[] = [];
    const links: { ends: string[]; color: string; opacity: number }[] = [];
    window.mapScene?.traverse((mesh) => {
      if (mesh.__graphObjType === "node") {
        nodes.push({
          id: mesh.__data.id,
          family: mesh.__data.family,
          color: mesh.material.color.getHexString(),
        });
      } else if (mesh.__graphObjType === "link") {
        const { source, target } = mesh.__data;
        links.push({
          ends: [source.id, target.id],
          color: mesh.material.color.getHexString(),
          opacity: mesh.material.opacity,
        });
      }
    });
    const css = getComputedStyle(document.querySelector(".memory-map") as Element);
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Missing CSS color probe");
    const hex = (name: string) => {
      ctx.fillStyle = css.getPropertyValue(name).trim();
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]
        .map((c) => c.toString(16).padStart(2, "0"))
        .join("");
    };
    return {
      links,
      nodes,
      memoryMap: [hex("--map-bg"), hex("--map-bg-2")],
      muted: hex("--map-muted"),
      ink: hex("--map-ink"),
      family: Object.fromEntries(["source", "work", "object"].map((f) => [f, hex(`--fam-${f}`)])),
    };
  });
}

// Single fully covered pixel, source-over compositing against each end of the map gradient.
function contrast(color: string, opacity: number, background: string) {
  const channels = (hex: string) => [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const luminance = (rgb: number[]) =>
    rgb.reduce(
      (sum, c, i) =>
        sum + ([0.2126, 0.7152, 0.0722][i] ?? 0) * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4),
      0,
    );
  const bg = channels(background);
  const fg = channels(color);
  const composited = bg.map((c, i) => c * (1 - opacity) + (fg[i] ?? 0) * opacity);
  const a = luminance(composited);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("legacy links leave all 3D nodes and links in their live theme colours", async ({ page, isMobile }) => {
  await openMap(page, "&f=object");
  for (const theme of ["dark", "light"] as const) {
    if (theme === "light") {
      if (isMobile) await page.emulateMedia({ colorScheme: theme });
      else {
        await page.getByRole("button", { name: "Menu", exact: true }).click();
        await page.getByRole("menuitemcheckbox", { name: "Dark theme" }).click();
      }
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(async () => {
      const { links, nodes, muted, family, memoryMap } = await materials(page);
      expect(links.length).toBeGreaterThan(0);
      expect(new Set(links.map((link) => link.color))).toEqual(new Set([muted]));
      for (const { color, opacity } of links) {
        for (const bg of memoryMap) {
          const ratio = contrast(color, opacity, bg);
          expect(ratio).toBeGreaterThan(1.8);
          expect(ratio).toBeLessThan(4);
        }
      }
      expect(nodes.some((n) => n.family !== "object")).toBe(true);
      for (const node of nodes) expect(node.color).toBe(family[node.family]);
    }).toPass({ timeout: 5000 });
  }
});

test("3D selection highlights incident links", async ({ page }) => {
  await openMap(page);
  await page.getByRole("application").press("ArrowRight");
  await expect(page.getByRole("region", { name: "Selected record" })).toBeVisible();
  await expect
    .poll(async () => {
      const { links, ink, muted } = await materials(page);
      const incident = links.filter((link) => link.ends.includes(atom));
      const other = links.filter((link) => !link.ends.includes(atom));
      return (
        incident.length > 0 &&
        other.length > 0 &&
        incident.every((link) => link.color === ink) &&
        other.every((link) => link.color === muted)
      );
    })
    .toBe(true);
});
