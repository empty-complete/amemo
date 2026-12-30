import type { Page } from "@playwright/test";

export const repeated = "The wind changed after midnight";
export const passage = "Wind measurements at the northern tower";
export const fileName = (year: number) =>
  `Observations_from_the_northern_tower_daily_wind_measurements_and_field_notes_${year}.pdf`;

// A grey paper form with a trace, drawn only as pixels. No font or invisible text on the scan.
function raster() {
  const pixels = Buffer.alloc(144 * 200, 247);
  for (let y = 16; y < 184; y++) {
    for (let x = 12; x < 133; x++) {
      const line = Math.round(99 + 23 * Math.sin(x / 8) - x / 5);
      if (x % 24 === 12 || y % 12 === 4) pixels[y * 144 + x] = 196;
      if (Math.abs(y - line) <= 1) pixels[y * 144 + x] = 46;
    }
  }
  return `${pixels.toString("hex")}>`;
}

/** ASCII objects and offsets. Pages 1, 120 and 1000 have two columns, page 3 is a scan. */
export function pickerPdf(pages: number) {
  const kids = Array.from({ length: pages }, (_, i) => `${5 + i * 2} 0 R`).join(" ");
  const image = raster();
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Kids[${kids}]/Count ${pages}>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    "<</Type/XObject/Subtype/Image/Width 144/Height 200/ColorSpace/DeviceGray/BitsPerComponent 8" +
      `/Filter/ASCIIHexDecode/Length ${image.length}>>\nstream\n${image}\nendstream`,
  ];
  for (let n = 1; n <= pages; n++) {
    const scan = n === 3;
    const wide = n === 1 || n === 120 || n === 1000;
    const [w, h] = wide ? ([1500, 1600] as const) : ([360, 500] as const);
    const text = (x: number, y: number, words: string) => `BT /F1 10 Tf ${x} ${h - y} Td (${words}) Tj ET\n`;
    const body = scan
      ? "q 360 0 0 500 0 0 cm /Scan Do Q"
      : text(40, 40, `Observation sheet ${n}`) +
        text(40, 70, wide ? repeated : n === 2 ? passage : "Air temperature at the tower") +
        (wide ? text(1240, 70, repeated) : "") +
        text(40, 100, "The instruments were checked before the survey.");
    const resources = scan ? "/XObject<</Scan 4 0 R>>" : "/Font<</F1 3 0 R>>";
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Resources<<${resources}>>` +
        `/Contents ${objects.length + 2} 0 R>>`,
      `<</Length ${body.length}>>\nstream\n${body}\nendstream`,
    );
  }
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = String(pdf.length).padStart(10, "0");
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${offset} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}`;
  pdf += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

/** A previous canvas and its mark may still exist between a resize and the observer callback. */
export async function pickerReady(page: Page, n: number, quote = "", zoom = 1) {
  await page.waitForFunction(
    ({ n, quote, zoom }) => {
      const modal = document.querySelector(".pick-pdf");
      const doc = modal?.querySelector('.pdf__doc[aria-busy="false"]');
      const sheet = doc?.querySelector(`[data-page="${n}"][aria-busy="false"]`);
      const canvas = sheet?.querySelector("canvas");
      const layer = sheet?.querySelector(".textLayer");
      const field = modal?.querySelector<HTMLTextAreaElement>(".pick__quote textarea");
      const go = modal?.querySelector<HTMLInputElement>(".pdf__goto");
      if (!doc || !canvas || !layer || field?.value !== quote || go?.value !== String(n)) return false;
      const target = ((doc.clientWidth - 16) * zoom) / 0.75;
      const ink = canvas.getBoundingClientRect();
      const text = layer.getBoundingClientRect();
      return (
        document.fonts.status === "loaded" &&
        Math.abs(Number.parseFloat(canvas.style.width) - target) < 0.05 &&
        ink.width > 0 &&
        Math.abs(ink.width - text.width) < 1.5 &&
        Math.abs(ink.height - text.height) < 1.5 &&
        Math.abs(ink.left - text.left) < 1.5 &&
        Math.abs(ink.top - text.top) < 1.5 &&
        (!quote || layer.querySelector("mark.q")?.textContent === quote)
      );
    },
    { n, quote, zoom },
    { timeout: 15_000 },
  );
}
