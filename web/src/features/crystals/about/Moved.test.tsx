import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { SAMPLE_IDS } from "../../../mocks/keys";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import ru from "./i18n/ru.json";
import { MovedLook, MovedSign } from "./Moved";

const A = ru.about;
const ID = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
const me = (id: string | null) =>
  http.get("/api/v1/identity", () =>
    HttpResponse.json({
      uid: ID,
      name: "Анна",
      agent: "person:anna",
      id,
      key: { state: "open", saved: null },
    }),
  );

test("the owner signs a new address: copy the signed text offline and retry without showing it", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(
    me(SAMPLE_IDS.made),
    http.post(`/api/v1/crystals/${ID}/about/moved`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ statement: '{"signed":"s","sig":"g","public":"p"}', put: sent.length > 1 });
    }),
  );
  await renderWithApp(<MovedSign crystal={ID} owner={SAMPLE_IDS.made} />);
  await userEvent.click(await screen.findByRole("button", { name: A.new_address }));
  expect(screen.getByLabelText(A.address).closest(".settings__row")).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText(A.address), "https://new.example.org");
  await userEvent.click(screen.getByRole("button", { name: A.sign }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ url: "https://new.example.org" });
  expect(await screen.findByText(A.statement)).toBeInTheDocument();
  expect(screen.getByText(A.no_link)).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(screen.getByRole("button", { name: A.copy }));
  expect(await navigator.clipboard.readText()).toBe('{"signed":"s","sig":"g","public":"p"}');
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  const signed = await screen.findByRole("status");
  expect(within(signed).getByText("https://new.example.org")).toBeVisible();
  expect(signed).toHaveTextContent(`https://new.example.org ${A.done}`);
  expect(within(signed).getByText(A.done)).toHaveClass("sr-only");
  expect(signed.querySelector("svg")).toBeInTheDocument();
  expect(screen.queryByText(A.statement)).toBeNull();
  expect(screen.queryByRole("button", { name: A.copy })).toBeNull();
  expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  expect(sent[1]).toMatchObject({ url: "https://new.example.org" });
});

test("someone who is not the owner sees no form", async () => {
  server.use(me(SAMPLE_IDS.file));
  const { container } = await renderWithApp(<MovedSign crystal={ID} owner={SAMPLE_IDS.made} />);
  await waitFor(() => expect(container.querySelector(".moved")).toBeNull());
  expect(screen.queryByRole("button", { name: A.new_address })).toBeNull();
});

test("a member pastes the new address: a checked statement leads to «Перейти»", async () => {
  const found: string[] = [];
  server.use(
    http.post(`/api/v1/crystals/${ID}/moved`, () =>
      HttpResponse.json({
        moved: { url: "https://new.example.org", host: "new.example.org", n: 1, from: "pasted" },
      }),
    ),
  );
  await renderWithApp(<MovedLook crystal={ID} onFound={(url) => found.push(url)} />);
  await userEvent.click(await screen.findByRole("button", { name: A.new_address }));
  await userEvent.type(screen.getByLabelText(A.new_address), "https://new.example.org");
  await userEvent.click(screen.getByRole("button", { name: "Перейти" }));
  await waitFor(() => expect(found).toEqual(["https://new.example.org"]));
});

test("a member pastes the statement itself: it goes as a statement, not as an address", async () => {
  const statement = '{"signed":"s","sig":"g","public":"p"}';
  const sent: unknown[] = [];
  const found: string[] = [];
  server.use(
    http.post(`/api/v1/crystals/${ID}/moved`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({
        moved: { url: "https://new.example.org", host: "new.example.org", n: 1, from: "pasted" },
      });
    }),
  );
  await renderWithApp(<MovedLook crystal={ID} onFound={(url) => found.push(url)} />);
  await userEvent.click(await screen.findByRole("button", { name: A.new_address }));
  await userEvent.click(screen.getByLabelText(A.new_address));
  await userEvent.paste(statement);
  await userEvent.click(screen.getByRole("button", { name: "Перейти" }));
  await waitFor(() => expect(found).toEqual(["https://new.example.org"]));
  expect(sent).toEqual([{ statement }]);
});
