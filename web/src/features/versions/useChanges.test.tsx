// A step through the history shows what it changed (FINAL 6.5): the first change comes to a third of the page when it is
// out of sight, and a page that shows it already does not move.
import { render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { useChanges } from "./useChanges";

/** The page is so high, and the mark stands so far from the beginning of the text. */
const HIGH = 700;
function Page({ step, y, covered = false }: { step: string; y?: number; covered?: boolean }) {
  const [column, setColumn] = useState<HTMLElement | null>(null);
  useChanges(column, { step, marks: true, covered });
  return (
    <div className="rec__page" style={{ overflowY: "auto" }}>
      <div ref={setColumn}>
        {y && <ins data-y={y}>слово</ins>}
      </div>
    </div>
  );
}
const page = () => document.querySelector(".rec__page") as HTMLElement;
/** The frame in which it would have moved is over. */
const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const top = this.dataset.y ? Number(this.dataset.y) - page().scrollTop : 0;
    return { top, bottom: this.dataset.y ? top + 20 : HIGH } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

test("every step brings its first change into view, and one in sight moves nothing", async () => {
  const { rerender } = render(<Page step="v3 v2" y={1200} />);
  await waitFor(() => expect(page().scrollTop).toBe(1200 - HIGH * 0.3));
  rerender(<Page step="v2 v1" y={1300} />);
  await frames();
  expect(page().scrollTop).toBe(1200 - HIGH * 0.3);
  rerender(<Page step="v1 v0" y={400} />);
  await waitFor(() => expect(page().scrollTop).toBe(400 - HIGH * 0.3));
});

test("marks that come after the text are brought into view all the same", async () => {
  const { rerender } = render(<Page step="v3 v2" />);
  await frames();
  expect(page().scrollTop).toBe(0);
  rerender(<Page step="v3 v2" y={1200} />);
  await waitFor(() => expect(page().scrollTop).toBe(1200 - HIGH * 0.3));
});

test("the rows of a phone lie over the text: it moves when they are shut", async () => {
  const { rerender } = render(<Page step="v3 v2" y={1200} covered />);
  await frames();
  expect(page().scrollTop).toBe(0);
  rerender(<Page step="v3 v2" y={1200} />);
  await waitFor(() => expect(page().scrollTop).toBe(1200 - HIGH * 0.3));
});
