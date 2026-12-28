// The place beside a record comes, and the text gives it room (FINAL 13).
import { act, render } from "@testing-library/react";
import { watchPlays } from "../../test/played";
import { Frame } from "./Frame";

const page = (of: string, beside = "") => (
  <Frame of={of} beside={beside && <aside className="beside">{beside}</aside>}>
    Текст
  </Frame>
);

/** A page whose column stands at 240 alone, and at 40 with a place beside it. */
function start(how?: "fade") {
  const played = watchPlays(how);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return { left: this.closest("[data-beside]") ? 40 : 240 } as DOMRect;
  });
  const { rerender } = render(page("a"));
  const go = async (next: React.JSX.Element) => {
    played.length = 0;
    await act(async () => rerender(next));
    return played.map((p) => [p.el.className, p.from, p.ms]);
  };
  return { played, go };
}

afterEach(() => vi.restoreAllMocks());

test("the text slides for the place that comes and back when it goes; another place moves nothing", async () => {
  const { played, go } = start();
  expect(played).toEqual([]);
  expect(await go(page("a", "Версии"))).toEqual([
    ["rec__row", { translate: "200px 0" }, 250],
    ["rec__col", { translate: "200px 0" }, 250],
    ["beside", { opacity: 0, translate: "14px 0" }, 250],
  ]);
  expect(await go(page("a", "Сведения"))).toEqual([]);
  expect(await go(page("a"))).toEqual([
    ["rec__row", { translate: "-200px 0" }, 250],
    ["rec__col", { translate: "-200px 0" }, 250],
  ]);
  // another record is another page
  expect(await go(page("b", "Версии"))).toEqual([]);
});

test("with less motion the place only fades in", async () => {
  const { go } = start("fade");
  expect(await go(page("a", "Версии"))).toEqual([["beside", { opacity: 0 }, 120]]);
});
