// The lines «Документы» of the crystal summary (lit-32, П10.16): one line and one click for many cards.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DocumentLines } from "./DocumentLines";

const run = (action: string, done: number) => ({
  action,
  state: "done",
  done,
  skipped: 0,
  total: done,
  changeset_id: null,
  pairing: null,
});

describe("DocumentLines", () => {
  it("sends three hundred changed cards with one click and says how many went", async () => {
    const sent: unknown[] = [];
    server.use(
      http.post("/api/v1/crystals/:id/versions", async ({ request }) => {
        const body = (await request.json()) as { action: string };
        sent.push(body);
        return HttpResponse.json(run(body.action, 300));
      }),
    );
    await renderWithApp(<DocumentLines crystal="c1" documents={{ changed: 300, newer: 12, look: 3 }} />);
    expect(screen.getByText("Документы изменены у вас: 300")).toBeInTheDocument();
    expect(screen.getByText("Документы новее в кристалле: 12")).toBeInTheDocument();
    expect(screen.getByText("Документы, нужно посмотреть: 3")).toBeInTheDocument();
    // the button of a line stands where every row of the settings has it
    const send = screen.getByRole("button", { name: "Отправить" });
    expect(send.closest(".settings__row > .settings__ctl")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Отправить" }));
    expect(sent).toEqual([{ action: "send_cards" }]);
    expect(await screen.findByText("Отправлено: 300.")).toBeInTheDocument();
  });

  it("names how many cards the server did not take", async () => {
    server.use(
      http.post("/api/v1/crystals/:id/versions", () =>
        HttpResponse.json({ ...run("send_cards", 199), skipped: 1, total: 200 }),
      ),
    );
    await renderWithApp(<DocumentLines crystal="c1" documents={{ changed: 200, newer: 0, look: 0 }} />);
    await userEvent.click(screen.getByRole("button", { name: "Отправить" }));
    expect(await screen.findByText("Отправлено: 199. Пропущено: 1.")).toBeInTheDocument();
  });

  it("updates the own cards by one click and shows nothing when all are the same", async () => {
    server.use(http.post("/api/v1/crystals/:id/versions", () => HttpResponse.json(run("update_cards", 12))));
    await renderWithApp(<DocumentLines crystal="c1" documents={{ changed: 0, newer: 12, look: 0 }} />);
    expect(screen.queryByRole("button", { name: "Отправить" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Обновить" }));
    expect(await screen.findByText("Обновлено: 12.")).toBeInTheDocument();
  });

  it("lists the cards to look at, each opening its versions", async () => {
    await renderWithApp(
      <DocumentLines
        crystal="c1"
        documents={{ changed: 0, newer: 0, look: 1, look_cards: [{ ref: "atm:k1", label: "Wind loads" }] }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Показать" }));
    expect(screen.getByRole("link", { name: "Wind loads" })).toHaveAttribute(
      "href",
      `/atom/${encodeURIComponent("atm:k1")}?view=versions`,
    );
  });

  it("shows nothing without differing cards", async () => {
    await renderWithApp(<DocumentLines crystal="c1" documents={{ changed: 0, newer: 0, look: 0 }} />);
    expect(document.querySelector(".settings__row")).toBeNull();
  });
});
