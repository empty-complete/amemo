// «Добавить компьютер» (net-10): no button without a cloud crystal; the link is shown with «Скопировать», a row per
// crystal, «нет связи» for the one without a connection; a saved key asks «Пароль» before the link.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../../mocks/db";
import { keyMock, SAMPLE_IDS, SAMPLE_PASSWORD } from "../../../mocks/keys";
import { server } from "../../../mocks/node";
import { connectTeam } from "../../../mocks/team";
import { holdLeaving } from "../../../test/leaving";
import { renderWithApp } from "../../../test/render";
import { AddComputer } from "./AddComputer";
import ru from "./i18n/ru.json";

const I = ru.identity;

test("no cloud crystal — no «Добавить компьютер»", async () => {
  await renderWithApp(<AddComputer keyState="open" />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("button", { name: I.add })).not.toBeInTheDocument();
});

test("«Добавить компьютер» shows the link, «Скопировать» and a row per crystal", async () => {
  let asked = 0;
  server.use(
    http.post("/api/v1/identity/computers/link", () => {
      asked += 1;
      return HttpResponse.json({
        link: "amemo-add:eyJ2IjoxfQ",
        expires_at: "2026-12-27T10:00:00Z",
        crystals: [
          { crystal: "c1", name: "Лаборатория", state: "ready" },
          { crystal: "c2", name: "Кухня", state: "unreachable" },
        ],
      });
    }),
  );
  connectTeam();
  await renderWithApp(<AddComputer keyState="locked" />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: I.add }));
  await user.type(await screen.findByLabelText(I.password), SAMPLE_PASSWORD);
  await user.click(screen.getByRole("button", { name: I.next }));
  expect(await screen.findByDisplayValue("amemo-add:eyJ2IjoxfQ")).toBeInTheDocument();
  expect(asked).toBe(1);
  expect(screen.getByRole("button", { name: "Внимание" })).toBeInTheDocument();
  expect(screen.getByText("Откроются «Лаборатория»")).toBeInTheDocument();
  expect(screen.getByText("Нет связи: Кухня")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: I.copy })).toBeEnabled();
  await user.keyboard("{Escape}");
  expect(await screen.findByText(I.lose_link)).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: I.copy })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: I.done }));
  expect(await screen.findByText(I.lose_link)).toBeInTheDocument();
});

test("the cross closes the computer window with its field and restores focus", async () => {
  connectTeam();
  const user = userEvent.setup();
  await renderWithApp(<AddComputer keyState="locked" />);
  const opener = await screen.findByRole("button", { name: I.add });
  await user.click(opener);
  const field = await screen.findByLabelText(I.password);
  const leave = holdLeaving();
  await user.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(field.closest(".modal-overlay")).toHaveAttribute("inert");
  expect(opener).toHaveFocus();
  await leave.done();
  expect(field).not.toBeInTheDocument();
});

test("a saved key: «Пароль» first, a wrong one is refused, the right one goes as the opener and shows the link", async () => {
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-24T05:02:11Z" });
  connectTeam();
  const user = userEvent.setup();
  await renderWithApp(<AddComputer keyState="locked" />);
  await user.click(await screen.findByRole("button", { name: I.add }));
  const field = await screen.findByLabelText(I.password);
  expect(screen.queryByRole("button", { name: I.copy })).not.toBeInTheDocument();
  expect(keyMock.sent).toEqual([]);
  await user.type(field, "не-тот-пароль-1");
  await user.click(screen.getByRole("button", { name: I.next }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Пароль не подходит");
  expect(screen.queryByDisplayValue(/^amemo-add:/)).not.toBeInTheDocument();
  await user.clear(field);
  await user.type(field, SAMPLE_PASSWORD);
  await user.click(screen.getByRole("button", { name: I.next }));
  expect(await screen.findByDisplayValue("amemo-add:eyJ2IjoxfQ")).toBeInTheDocument();
  expect(screen.queryByLabelText(I.password)).not.toBeInTheDocument();
  expect(keyMock.sent).toEqual([
    { path: "link", body: expect.objectContaining({ opener: { password: SAMPLE_PASSWORD } }) },
  ]);
});

test("a computer without the key gives no link: no button", async () => {
  connectTeam();
  await renderWithApp(<AddComputer keyState="absent" />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("button", { name: I.add })).not.toBeInTheDocument();
});
