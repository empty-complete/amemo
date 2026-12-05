import { apiFetch } from "../../api/auth";
import { uploadObject } from "./uploadObject";

vi.mock("../../api/auth", () => ({ apiFetch: vi.fn() }));

test("an older service deduplicating old bytes resolves the matching version", async () => {
  const blob = new File(["abc"], "renamed.txt", { type: "text/plain" });
  // jsdom's File has no arrayBuffer method; the browser reads the selected bytes here.
  Object.defineProperty(blob, "arrayBuffer", { value: async () => new TextEncoder().encode("abc").buffer });
  const old = { n: 1, digest: "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" };
  const now = { n: 2, digest: "sha256:other" };
  vi.mocked(apiFetch).mockResolvedValue(Response.json({ id: "object", versions: [old, now] }));
  await expect(uploadObject(blob)).resolves.toMatchObject({ uploaded_version: 1 });
});
