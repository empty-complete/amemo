// The first promise of the versions of a record: no own text is lost, changed or sent without a click. The strip,
// the merge step, sending and the crystal summary against the mocks of the contract (mocks/versions.ts).
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LAB, R, VERSIONED, versionsMock } from "../../mocks/versions";
import { renderWithApp } from "../../test/render";
import { RecordPage } from "../record/RecordPage";
import { CrystalSummary } from "./CrystalSummary";
import ru from "./i18n/ru.json";
import { MergeStep } from "./MergeStep";
import { SendVersion } from "./SendVersion";
import { stripShown } from "./VersionBar";

const V = ru.versions;
const calls = (path: string) => versionsMock.calls.filter((c) => c.path === path);
/** Nothing that writes a text was asked of the service. */
const WRITES = ["take", "merge", "keep", "own", "send", "proposals", "different", "crystal"];
const writes = () => versionsMock.calls.filter((c) => WRITES.includes(c.path));

// --- the strip ---

test("no other version: no strip and nothing asked", async () => {
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: V.title })).toBeNull();
  expect(writes()).toEqual([]);
});

test("newer in the cloud: the strip says who and where, and nothing changes until a click", async () => {
  versionsMock.state = "newer";
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  expect(strip).toHaveTextContent("Лаборатория");
  expect(strip).toHaveTextContent("Анна");
  expect(within(strip).getByRole("button", { name: V.strip.update })).toBeInTheDocument();
  expect(writes()).toEqual([]);
});

test("«Обновить мою» takes the cloud head over my current revision and offers one undo", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  await user.click(within(strip).getByRole("button", { name: V.strip.update }));
  await waitFor(() => expect(calls("take")).toHaveLength(1));
  expect(calls("take")[0]?.body).toMatchObject({ revision: R.lab3 });
  const done = await screen.findByText(V.done.take);
  await user.click(within(done).getByRole("button", { name: V.act.undo }));
  await waitFor(() => expect(calls("undo")).toHaveLength(1));
  expect(calls("undo")[0]?.body).toMatchObject({ changeset: expect.any(String) });
});

test("«Оставить мою» only answers; my text is not sent and not changed", async () => {
  const user = userEvent.setup();
  versionsMock.state = "newer";
  await renderWithApp(<RecordPage recordRef={VERSIONED} view="human" />, `/atom/${VERSIONED}`);
  const strip = await screen.findByRole("region", { name: V.title });
  await user.click(within(strip).getByRole("button", { name: V.strip.keep }));
  await waitFor(() => expect(calls("keep")).toHaveLength(1));
  expect(writes().map((c) => c.path)).toEqual(["keep"]);
});

test("after «Оставить мою» there is no strip, only a dot on the versions icon", () => {
  const base = {
    total: 2,
    dot: true,
    can: { update: true, merge: false, keep: false, send: false, own: false, compare: true },
    send_off: null,
  };
  const other = { state: "newer", kept: true, mine: false } as never;
  expect(stripShown({ ...base, other } as never)).toBe(false);
  expect(stripShown({ ...base, other: { state: "newer", kept: false, mine: false } } as never)).toBe(true);
  // a reader never sees «mine newer»: there is nothing to do
  expect(
    stripShown({
      ...base,
      send_off: "reader",
      other: { state: "mine_newer", kept: false, mine: false },
    } as never),
  ).toBe(false);
});

// --- the merge step ---

const merge = (onDone = vi.fn()) => (
  <MergeStep
    aim={{ kind: "merge", recordRef: VERSIONED, other: R.lab3, otherName: "Лаборатория" }}
    crystal={LAB.name}
    onDone={onDone}
  />
);

test("merge: nothing is chosen for me and saving waits until every place is chosen", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 2;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  const save = await screen.findByRole("button", { name: V.merge.save });
  expect(screen.queryAllByRole("radio", { checked: true })).toHaveLength(0);
  expect(save).toBeDisabled();
  const groups = screen.getAllByRole("radiogroup");
  expect(groups).toHaveLength(2);
  await user.click(
    within(groups[0] as HTMLElement).getByRole("radio", { name: new RegExp(`^${V.merge.mine}`) }),
  );
  expect(save).toBeDisabled();
  await user.click(within(groups[1] as HTMLElement).getByRole("radio", { name: /^Лаборатория/ }));
  expect(save).toBeEnabled();
  expect(writes()).toEqual([]);
  await user.click(save);
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls("merge")[0]?.body).toMatchObject({
    with: R.lab3,
    heads: { mine: R.mine3, other: R.lab3 },
    digest: "sha256:mock",
    choices: [
      { id: "p1", take: "mine" },
      { id: "p2", take: "other" },
    ],
  });
});

test("merge: a version that moved writes nothing and keeps the choices that still fit", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  const group = await screen.findByRole("radiogroup");
  await user.click(within(group).getByRole("radio", { name: new RegExp(`^${V.merge.mine}`) }));
  versionsMock.fail = "version_moved";
  await user.click(screen.getByRole("button", { name: V.merge.save }));
  expect(await screen.findByRole("alert")).toHaveTextContent(V.merge.moved);
  expect(onDone).not.toHaveBeenCalled();
  // the places were read again and my choice is still there
  await waitFor(() => expect(calls("merge/preview").length).toBeGreaterThan(1));
  expect(within(screen.getByRole("radiogroup")).getByRole("radio", { checked: true })).toBeInTheDocument();
});

test("merge: a failed save leaves the step open with the choices", async () => {
  const user = userEvent.setup();
  versionsMock.state = "apart_same";
  versionsMock.places = 1;
  const onDone = vi.fn();
  await renderWithApp(merge(onDone));
  const group = await screen.findByRole("radiogroup");
  await user.click(within(group).getByRole("radio", { name: /^Лаборатория/ }));
  versionsMock.fail = "template_check";
  await user.click(screen.getByRole("button", { name: V.merge.save }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(onDone).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: V.merge.save })).toBeEnabled();
});

// --- sending ---

test("sending shows what goes and sends the digest of what was shown, only on a click", async () => {
  const user = userEvent.setup();
  versionsMock.state = "mine_newer";
  const onDone = vi.fn();
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={onDone} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  expect(await within(dialog).findByText("Новые для сервера теги: #закалка")).toBeInTheDocument();
  expect(within(dialog).getByText("Уйдут файлы: паспорт-стекла.pdf")).toBeInTheDocument();
  expect(within(dialog).getByText(/Мой черновик/)).toBeInTheDocument();
  expect(calls("send")).toHaveLength(0);
  await user.click(within(dialog).getByRole("button", { name: V.send.do }));
  await waitFor(() => expect(calls("send")).toHaveLength(1));
  expect(calls("send")[0]?.body).toEqual({ crystal: LAB.id, digest: "sha256:3f1c", head: R.mine3 });
});

test("a reader cannot send: the reason, and the button is off", async () => {
  versionsMock.state = "mine_newer";
  versionsMock.role = "reader";
  await renderWithApp(
    <SendVersion recordRef={VERSIONED} crystal={LAB} head={R.mine3} onClose={() => {}} onDone={() => {}} />,
  );
  const dialog = await screen.findByRole("dialog", { name: V.send.title });
  expect(await within(dialog).findByText(V.send.blocked.reader)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: V.send.do })).toBeDisabled();
  expect(calls("send")).toHaveLength(0);
});

// --- the summary of a crystal ---

test("the summary lists only rows with records; «Обновить» carries the stamp of the numbers shown", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalSummary crystal={LAB} place="connect" />);
  const summary = await screen.findByRole("region", {
    name: V.summary.title.replace("{{crystal}}", LAB.name),
  });
  expect(within(summary).getByText(V.summary.newer)).toBeInTheDocument();
  expect(within(summary).getByText(V.summary.sets_only)).toBeInTheDocument();
  expect(within(summary).queryByText(V.summary.kept)).toBeNull();
  expect(writes()).toEqual([]);
  await user.click(within(summary).getByRole("button", { name: V.summary.update }));
  await waitFor(() => expect(calls("crystal")).toHaveLength(1));
  expect(calls("crystal")[0]?.body).toEqual({ action: "update", stamp: "stamp-1" });
});

test("in the crystal row the summary is one line with «Открыть»", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalSummary crystal={LAB} place="row" />);
  expect(await screen.findByText("Новее: 20. Нужно посмотреть: 5.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: V.summary.open }));
  expect(await screen.findByText(V.summary.newer)).toBeInTheDocument();
});
