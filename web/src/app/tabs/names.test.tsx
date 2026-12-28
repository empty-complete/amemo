// What a tab is called: the name its page tells, and the mark known by the address alone.
import { ApiError } from "../../api/errors";
import { renderWithApp } from "../../test/render";
import { markAt, recordMark, usePageName } from "./names";
import { tabs } from "./store";

function Page({ name, asked }: { name?: string; asked?: unknown }) {
  usePageName(name, "text", asked);
  return null;
}

test("a thing that is gone, or closed to this person, is «Не найдено»; a broken line changes no name", async () => {
  const tell = vi.spyOn(tabs, "tell");
  onTestFinished(() => tell.mockRestore());
  const told = () => tell.mock.lastCall?.slice(1);
  const lost = await renderWithApp(<Page asked={new ApiError(404, "")} />);
  expect(told()).toEqual(["Не найдено", "fault"]);
  expect(document.title).toBe("Не найдено · amemo");
  lost.unmount();
  expect(document.title).toBe("amemo");
  await renderWithApp(<Page name="Мачта" asked={new ApiError(503, "")} />);
  expect(told()).toEqual(["Мачта", "text"]);
});

test.each([
  ["/ui/", "note"],
  ["/ui/?view=map", "mapNodes"],
  ["/ui/records", "stack"],
  ["/ui/records?crystal=c1&folder=Архив", "folder"],
  ["/ui/records?crystal=c1", "crystal"],
  ["/ui/records?tag=ветер", "tag"],
  ["/ui/atom/atm:1", "text"],
  ["/ui/news", "bell"],
])("the mark of a page that was never open: %s", (href, mark) => {
  expect(markAt(href)).toBe(mark);
});

test("a record is marked by what it speaks of", () => {
  expect(recordMark("person", "object")).toBe("user");
  expect(recordMark("parameter", "work")).toBe("ruler");
  expect(recordMark("project", "object")).toBe("thing");
  expect(recordMark("standard", "source")).toBe("file");
  expect(recordMark("fact", "work")).toBe("text");
});
