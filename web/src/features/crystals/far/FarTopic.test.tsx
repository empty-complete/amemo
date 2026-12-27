import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { FarTopic } from "./FarTopic";
import ru from "./i18n/ru.json";

const ID = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
const WIRE = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5c";

/** A topic of the page of the crystal: a press opens it, the next one closes it. */
function Topic() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen((v) => !v)}>
        ножи
      </button>
      {open && <FarTopic crystal={ID} tag="ножи" />}
    </>
  );
}

test("a topic opened again asks the server again, after «Нет связи» too (read-21 brief-1)", async () => {
  const user = userEvent.setup();
  let asked = 0;
  server.use(
    http.get(`*/api/v1/crystals/${ID}/far/records`, () => {
      asked += 1;
      return HttpResponse.json(
        asked === 1
          ? { items: [], state: "no_connection" }
          : { items: [{ wire: WIRE, label: "Нож из стекла" }], next_cursor: null, total: 1, state: "fresh" },
      );
    }),
  );
  const { client } = await renderWithApp(<Topic />);
  const topic = screen.getByRole("button", { name: "ножи" });
  await user.click(topic);
  expect(await screen.findByText(ru.far.no_link)).toBeInTheDocument();
  await user.click(topic);
  await waitFor(() => expect(client.getQueryData(["far-topic", ID, "ножи", null])).toBeUndefined());
  await user.click(topic);
  expect(await screen.findByRole("link", { name: "Нож из стекла" })).toBeInTheDocument();
  expect(asked).toBe(2);
});
