import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { FamilyRows } from "./FamilyRows";
import ru from "./i18n/ru.json";

const V = ru.versions;
const ME = "atm:0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
const KIN = "atm:0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5c";
const member = (over: object = {}) => ({
  record: KIN,
  crystal: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5d",
  crystal_name: "Кухня",
  same: false,
  folded: false,
  apart: false,
  found: "id" as const,
  ...over,
});

function recordCalls() {
  const calls: { path: string; body: unknown }[] = [];
  server.use(
    http.post("/api/v1/records/:ref/versions/one", async ({ request }) => {
      calls.push({ path: "one", body: await request.json() });
      return HttpResponse.json({ record: ME, with: KIN, answer: "one" });
    }),
    http.post("/api/v1/records/:ref/versions/different", async ({ request }) => {
      calls.push({ path: "different", body: await request.json() });
      return HttpResponse.json({ record: ME, with: KIN, answer: "different" });
    }),
  );
  return calls;
}

test("different texts, not folded: «Одна запись» and «Разные записи» send the other row", async () => {
  const calls = recordCalls();
  await renderWithApp(<FamilyRows recordRef={ME} family={[member()]} />);
  expect(screen.getByText("Кухня")).toBeInTheDocument();
  expect(screen.getByText(V.family.differs)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: V.act.one }));
  await waitFor(() => expect(calls).toEqual([{ path: "one", body: { with: KIN } }]));
  await userEvent.click(screen.getByRole("button", { name: V.act.different }));
  await waitFor(() => expect(calls[1]).toEqual({ path: "different", body: { with: KIN } }));
});

test("the same text, folded: no buttons; apart: only «Отменить»", async () => {
  const calls = recordCalls();
  const { unmount } = await renderWithApp(
    <FamilyRows recordRef={ME} family={[member({ same: true, folded: true })]} />,
  );
  expect(screen.getByText(V.family.same)).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
  unmount();
  await renderWithApp(<FamilyRows recordRef={ME} family={[member({ apart: true })]} />);
  await userEvent.click(screen.getByRole("button", { name: V.act.undo }));
  await waitFor(() => expect(calls).toEqual([{ path: "different", body: { with: KIN, undo: true } }]));
});

test("folded by «Одна запись»: only «Разные записи» is left, and it takes the click back", async () => {
  const calls = recordCalls();
  await renderWithApp(<FamilyRows recordRef={ME} family={[member({ folded: true, found: "person" })]} />);
  expect(screen.queryByRole("button", { name: V.act.one })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: V.act.different }));
  await waitFor(() => expect(calls).toEqual([{ path: "different", body: { with: KIN } }]));
});
