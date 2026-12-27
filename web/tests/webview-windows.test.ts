// @vitest-environment node
import { mainWindow, strangers } from "../tools/webview-windows";

const AMEMO = 40;
const BROWSER = 50;
const helper = { hwnd: 1, pid: AMEMO, title: "" };
const main = { hwnd: 2, pid: AMEMO, title: "amemo" };
const taskbar = { hwnd: 3, pid: 4, title: "" };
const opened = { hwnd: 5, pid: BROWSER, title: "New tab" };

test("the look into WebView2 never shuts the helper window of the program's event loop", () => {
  const windows = [helper, taskbar, main, opened];
  expect(mainWindow(windows, AMEMO)).toBe(main);
  expect(mainWindow([helper], AMEMO)).toBeUndefined();
  // the helper stands in the list and is not known: the process alone keeps it
  expect(strangers(windows, new Set([taskbar.hwnd, main.hwnd]), AMEMO)).toEqual([opened]);
});
