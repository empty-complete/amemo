// Which windows webview-probe.mjs takes for the program's own and which it shuts, from the list of
// webview-hands.cs. A file of its own, so that tests/webview-windows.test.ts asks it without Windows.

export interface TopWindow {
  hwnd: number;
  pid: number;
  title: string;
}

/** The main window. tao keeps one more in the same process, the helper of its event loop: Windows calls it
 *  visible, but nobody sees it and it has no title. */
export function mainWindow<W extends TopWindow>(windows: W[], pid: number | undefined): W | undefined {
  return windows.find((w) => w.pid === pid && w.title !== "");
}

/** What must go before the next question: new windows of other programs. Never one of the asked program:
 *  WM_CLOSE destroys that helper (tao 0.38), and then nothing sent to the main thread arrives. */
export function strangers<W extends TopWindow>(
  windows: W[],
  known: ReadonlySet<number>,
  pid: number | undefined,
): W[] {
  return windows.filter((w) => w.pid !== pid && !known.has(w.hwnd));
}
