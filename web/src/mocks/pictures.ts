// Pictures of a text by their address (amemo/service/http_pictures.py). A press brings a picture here, save from a site
// with «gone» in its name: it does not answer. An http address is not asked at all.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";

type S = components["schemas"];
type Question = { ref?: string; urls: string[]; typed?: string[]; load?: boolean; broken?: string[] };

const fresh = () => ({
  /** addresses whose picture is here */
  here: new Set<string>(),
  /** how many times a copy that did not open was brought again: another one stands at another address */
  again: new Map<string, number>(),
  /** what the page asked, in turn */
  asked: [] as Question[],
});
export const picturesMock = {
  ...fresh(),
  reset() {
    Object.assign(picturesMock, fresh());
  },
};

/** A drawn plan, 320 × 180. */
const PLAN =
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0AgMAAACYih2CAAAADFBMVEXu7ejEzr54hHDWsnhvlTItAAAAeUlEQVR42u3aoQ2AQAxA0RoM02HYD810bAAORXIlnLiU93XzVFXTiFzzFn0DAoFAYFFwbbQAgcAsOLWmgEAgEAgEAoFAIBAIBAKBwPHA1NkZCLzBvXN/BO0hsDh4PnYAgUAgEAgEAoFA4LDg64DAkqB/bCAQCAR+Ai/WVZEclLQmzgAAAABJRU5ErkJggg==";

export const handlersPictures = [
  http.post("/api/v1/pictures", async ({ request }) => {
    const { ref, urls, typed = [], load = false, broken } = (await request.json()) as Question;
    picturesMock.asked.push({ ref, urls, typed, load, broken });
    const items = urls.map((url): S["Picture"] => {
      const asks = load || typed.includes(url);
      const answers = !/^(http:|https:\/\/[^/]*gone)/.test(url);
      if (asks && answers) picturesMock.here.add(url);
      const lost = asks || url.startsWith("http:");
      if (!picturesMock.here.has(url)) return { url, state: lost ? "failed" : "ask", src: null };
      if (load && broken?.includes(url)) picturesMock.again.set(url, (picturesMock.again.get(url) ?? 0) + 1);
      const src = `/api/v1/pictures/${encodeURIComponent(url)}?v=${picturesMock.again.get(url) ?? 0}`;
      return { url, state: "here", src };
    });
    return HttpResponse.json({ items });
  }),
  http.get("/api/v1/pictures/:id", () =>
    HttpResponse.arrayBuffer(Uint8Array.from(atob(PLAN), (sign) => sign.charCodeAt(0)).buffer, {
      headers: { "content-type": "image/png" },
    }),
  ),
];
