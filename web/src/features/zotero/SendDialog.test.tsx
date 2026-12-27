// «Отправить в Zotero» opened again (spec 9.6, step 4): the files of an earlier sending that did not go have «Передать
// файлы» while Zotero remembers the permission, also when nothing is left to create.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { SendDialog } from "./SendDialog";

const CARD = "0193b7c2-5e1a-7d40-9f2e-0000000000c1";
const preview = (remember: boolean) =>
  http.post("*/api/v1/zotero/send/preview", () =>
    HttpResponse.json({
      create: 0,
      there: 3,
      files: 0,
      bytes: 0,
      linkable: 0,
      group: false,
      waiting: 2,
      remember,
    }),
  );

test("окно снова: «Передать файлы» досылает ждущие файлы; снятое разрешение убирает кнопку", async () => {
  const sent: unknown[] = [];
  server.use(
    preview(true),
    http.post("*/api/v1/zotero/send/files", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ not_sent: 2, not_linked: 0, remember: false });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<SendDialog records={[CARD]} onClose={() => {}} />);
  expect(await screen.findByText("Файлы не переданы: 2.")).toBeInTheDocument();
  // nothing new to send: no button that says 0
  expect(screen.queryByRole("button", { name: /Отправить/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Передать файлы" }));
  await waitFor(() => expect(sent).toEqual([{ records: [CARD], library: "user", files: "stored" }]));
  expect(await screen.findByRole("status")).toHaveTextContent("Файлы не переданы: 2.");
  expect(screen.queryByRole("button", { name: "Передать файлы" })).toBeNull();
  expect(screen.getByRole("button", { name: "Без файлов" })).toBeInTheDocument();
});

test("разрешение не запомнено: ждущим файлам остаются «Ссылками» и «Без файлов»", async () => {
  server.use(preview(false));
  await renderWithApp(<SendDialog records={[CARD]} onClose={() => {}} />);
  expect(await screen.findByRole("button", { name: "Без файлов" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Ссылками" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Передать файлы" })).toBeNull();
});

test.each([
  ["Передать файлы", "stored", "Файлы переданы: 5."],
  ["Ссылками", "linked", "Ссылки добавлены: 5."],
  ["Без файлов", "none", "Без файлов: 5."],
])("«%s»: все ждущие файлы ушли, и окно говорит сколько", async (button, files, line) => {
  const sent: unknown[] = [];
  server.use(
    preview(true),
    http.post("*/api/v1/zotero/send/files", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ files: 5, not_sent: 0, not_linked: 0, remember: true });
    }),
  );
  await renderWithApp(<SendDialog onClose={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: button }));
  expect(await screen.findByText(line)).toBeInTheDocument();
  expect(sent).toEqual([{ library: "user", files }]);
  expect(screen.queryByText(/^Файлы не/)).toBeNull();
});

test("«Отправить 28» sends with the files as chosen in the rows; the choice waits for the press", async () => {
  localStorage.clear();
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/zotero/send/preview", () =>
      HttpResponse.json({ create: 28, there: 12, files: 28, bytes: 1024, linkable: 3, group: false }),
    ),
    http.post("*/api/v1/zotero/send", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ created: 28, there: 12, not_sent: 0, not_linked: 0, remember: false });
    }),
  );
  await renderWithApp(<SendDialog onClose={() => {}} />);
  const send = await screen.findByRole("button", { name: "Отправить 28" });
  expect(screen.getAllByRole("radio")).toHaveLength(3);
  await userEvent.click(screen.getByRole("radio", { name: "Без файлов" }));
  expect(sent).toEqual([]);
  await userEvent.click(send);
  expect(await screen.findByText("Создано: 28.")).toBeInTheDocument();
  expect(sent).toEqual([{ library: "user", files: "none" }]);
});
