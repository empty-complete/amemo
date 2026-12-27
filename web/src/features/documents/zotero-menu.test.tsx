// «Zotero» under «Ещё» of «Документы» (lit-34a): only with the switch on; the press opens the Zotero settings.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { settingsWindow, useSettingsWindow } from "../settings/store";
import OpenZotero from "./more/zotero";

const OFF = {
  enabled: false,
  picked: [],
  whole: false,
  notes: false,
  read_at: null,
  groups: [],
  job: null,
  zotero: null,
};

function Shown() {
  return <output>{useSettingsWindow() ?? "none"}</output>;
}

test("«Zotero» в «Ещё» только при включённом Zotero; нажатие открывает его настройки", async () => {
  const user = userEvent.setup();
  server.use(http.get("*/api/v1/zotero", () => HttpResponse.json({ ...OFF, enabled: true })));
  await renderWithApp(
    <>
      <OpenZotero />
      <Shown />
    </>,
  );
  await user.click(await screen.findByRole("button", { name: "Zotero" }));
  expect(screen.getByRole("status")).toHaveTextContent("zotero");
  settingsWindow.close();
});

test("Zotero выключен (как в образце): пункта нет", async () => {
  await renderWithApp(<OpenZotero />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("button", { name: "Zotero" })).toBeNull();
});
