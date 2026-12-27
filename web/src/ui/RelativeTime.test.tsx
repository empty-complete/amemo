import { render, screen } from "@testing-library/react";
import { RelativeTime } from "./RelativeTime";

test("неделя сказана коротко, чтобы войти в столбец списка, а вчерашний день — словом", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  render(
    <>
      <RelativeTime at="2026-12-19T12:00:00Z" now={now} />
      <RelativeTime at="2026-12-26T12:00:00Z" now={now} />
    </>,
  );
  expect(screen.getByText("1 нед. назад")).toBeInTheDocument();
  expect(screen.getByText("вчера")).toBeInTheDocument();
});
