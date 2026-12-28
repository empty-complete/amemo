import { HttpResponse, http } from "msw";
import type { ApiError } from "../../api/errors";
import { server } from "../../mocks/node";
import { addAll } from "./addBytes";

test("a refused file is named and the files after it are still sent", async () => {
  const sent: string[] = [];
  server.use(
    http.post("/api/v1/documents/add", ({ request }) => {
      const name = new URL(request.url).searchParams.get("name") ?? "";
      sent.push(name);
      if (name === "скан.pdf")
        return HttpResponse.json(
          { type: "about:blank", title: "too large", status: 413, code: "document_too_large" },
          { status: 413, headers: { "Content-Type": "application/problem+json" } },
        );
      return HttpResponse.json({
        added: [
          {
            id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b",
            version: name === "а.pdf" ? 1 : 2,
            name,
            created: true,
            changing: false,
            pages: null,
            state: "no_place",
            ...(name === "а.pdf" ? { cut: true } : {}),
          },
        ],
        refused: [],
      });
    }),
  );
  const files = ["а.pdf", "скан.pdf", "б.pdf"].map((n) => new File(["%PDF-1.4"], n));
  const got = await addAll(files, "drop");
  expect(sent).toEqual(["а.pdf", "скан.pdf", "б.pdf"]);
  expect(got.added).toBe(2);
  expect(got.created).toEqual(["0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b"]);
  expect(got.cut).toBe(true); // one of them was not looked for everywhere
  expect(got.refused.map((r) => r.name)).toEqual(["скан.pdf"]);
  const [refused] = got.refused;
  expect((refused?.error as ApiError | undefined)?.code).toBe("document_too_large");
});
