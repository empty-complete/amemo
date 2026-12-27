import { apiFetch } from "../../api/auth";
import { uploadObject } from "./uploadObject";

vi.mock("../../api/auth", () => ({ apiFetch: vi.fn() }));

const ID = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
const sent = () =>
  vi.mocked(apiFetch).mock.calls.map(([url, init]) => [init?.method ?? "GET", new URL(url)] as const);

beforeEach(() => {
  vi.mocked(apiFetch).mockReset();
});

test("an older service deduplicating old bytes resolves the matching version", async () => {
  const blob = new File(["abc"], "renamed.txt", { type: "text/plain" });
  // jsdom's File has no arrayBuffer method; the browser reads the selected bytes here.
  Object.defineProperty(blob, "arrayBuffer", { value: async () => new TextEncoder().encode("abc").buffer });
  const old = { n: 1, digest: "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" };
  const now = { n: 2, digest: "sha256:other" };
  vi.mocked(apiFetch).mockResolvedValue(Response.json({ id: "object", versions: [old, now] }));
  await expect(uploadObject(blob)).resolves.toMatchObject({ uploaded_version: 1 });
});

test("П6.21: a document goes as bytes without a path, not into the documents folder", async () => {
  const versions = [
    { n: 1, digest: "sha256:a" },
    { n: 2, digest: "sha256:b" },
  ];
  vi.mocked(apiFetch)
    .mockResolvedValueOnce(Response.json({ added: [{ id: ID, version: 2 }], refused: [] }))
    .mockResolvedValueOnce(Response.json({ id: ID, versions }));
  const file = new File(["%PDF-1.4"], "Отчёт.PDF", { type: "application/pdf" });
  await expect(uploadObject(file)).resolves.toMatchObject({ id: ID, uploaded_version: 2, versions });
  const [add, view] = sent();
  expect([add?.[0], add?.[1].pathname]).toEqual(["POST", "/api/v1/documents/add"]);
  expect(Object.fromEntries(add?.[1].searchParams ?? [])).toEqual({ name: "Отчёт.PDF", source: "capture" });
  expect([view?.[0], view?.[1].pathname]).toEqual(["GET", `/api/v1/objects/${ID}`]);
  expect(sent()).toHaveLength(2);
});

test("a picture is uploaded as before, and so is a document on a cloud server", async () => {
  const one = { id: ID, versions: [{ n: 1, digest: "sha256:a" }], uploaded_version: 1 };
  vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(one));
  await uploadObject(new File(["png"], "схема.png", { type: "image/png" }));
  expect(sent().map(([, url]) => url.pathname)).toEqual(["/api/v1/objects"]);
  vi.mocked(apiFetch)
    .mockReset()
    .mockResolvedValueOnce(
      Response.json({ title: "No", status: 403, code: "person_required" }, { status: 403 }),
    )
    .mockResolvedValueOnce(Response.json(one));
  await expect(uploadObject(new File(["%PDF-1.4"], "a.pdf"))).resolves.toMatchObject({ uploaded_version: 1 });
  expect(sent().map(([, url]) => url.pathname)).toEqual(["/api/v1/documents/add", "/api/v1/objects"]);
});

test("a refused document is not copied another way", async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce(
    Response.json({ title: "Too large", status: 413, code: "document_too_large" }, { status: 413 }),
  );
  await expect(uploadObject(new File(["%PDF-1.4"], "a.pdf"))).rejects.toMatchObject({
    code: "document_too_large",
  });
  expect(sent()).toHaveLength(1);
});
