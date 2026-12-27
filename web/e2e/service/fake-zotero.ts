// The fake local Zotero of the tests on Zotero's own port, for the tests of one file or one describe block. The end is
// awaited: the next file starts its own one on the same port.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { test } from "@playwright/test";

const python = process.env.AMEMO_PYTHON ?? "python";

export function fakeZotero(args: string[] = []) {
  let fake: ChildProcess | null = null;
  test.beforeAll(async () => {
    fake = spawn(python, [join(process.cwd(), "..", "tests", "fake_zotero.py"), "--port", "23119", ...args], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      fake?.stdout?.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("fake Zotero on")) resolve();
      });
      fake?.on("exit", (code) => reject(new Error(`the fake Zotero stopped: ${code}`)));
    });
  });
  test.afterAll(async () => {
    const running = fake;
    if (!running || running.exitCode !== null) return;
    const gone = new Promise((resolve) => running.on("exit", resolve));
    running.kill("SIGINT");
    await gone;
  });
}
