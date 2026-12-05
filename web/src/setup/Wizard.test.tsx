import { act, render, screen } from "@testing-library/react";
import { setupI18n } from "./i18n";
import { mockBridge } from "./mock";
import { Wizard } from "./Wizard";

vi.mock("./Carousel", () => ({ Carousel: () => null }));

test("the plugin step shows the reconciliation error, keeps the zip available and recovers on the next poll", async () => {
  const bridge = mockBridge(new URLSearchParams());
  const path = "C:\\Downloads\\amemo-plugin.zip";
  vi.spyOn(bridge, "plugin")
    .mockResolvedValueOnce({ path, error: "amemo install: expected a boolean synced field" })
    .mockResolvedValue({ path, synced: false });
  await setupI18n("en");
  const defaults = await bridge.defaults();
  window.history.replaceState(null, "", "?step=plugin");
  vi.useFakeTimers();
  try {
    await act(async () => {
      render(<Wizard bridge={bridge} defaults={defaults} />);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("expected a boolean synced field");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText(path, { exact: false })).toBeVisible();
    expect(screen.getByRole("button", { name: "Show the file" })).toBeEnabled();
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "waiting");
  } finally {
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  }
});
