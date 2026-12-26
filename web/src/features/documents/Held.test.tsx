import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import ru from "./i18n/ru.json";
import { Top } from "./top/Held";

test("«Указать папку» says how many it found and asks for a narrower folder when the search stopped", async () => {
  server.use(
    http.get("/api/v1/documents/held", () => HttpResponse.json({ count: 2, size: 2048 })),
    http.post("/api/v1/documents/find", () => HttpResponse.json({ bound: 0, cut: true })),
  );
  await renderWithApp(<Top noCard={0} />);
  await userEvent.click(await screen.findByRole("button", { name: ru.docs.held.do.pick }));
  await userEvent.type(screen.getByLabelText(ru.docs.path), "/home/me");
  const [, send] = screen.getAllByRole("button", { name: ru.docs.held.do.pick });
  await userEvent.click(send as HTMLElement);
  expect(await screen.findByText(`Найдено 0 из 2 · ${ru.docs.held.narrower}`)).toBeInTheDocument();
});
