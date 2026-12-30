import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

/** Local stand-ins for the E2E service. A test must never charge the machine's installed model accounts. */
export function testAgentPath(state: string) {
  const bin = join(state, "agent-clients");
  mkdirSync(bin, { recursive: true });
  const driver = resolve(process.cwd(), "..", "tests", "fake_agents", "_drive.py");
  const script = `const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "login" && args[1] === "status") { console.log("Logged in using ChatGPT"); process.exit(0); }
if (args[0] === "debug" && args[1] === "models") {
  console.log(JSON.stringify({ models: [{ slug: "gpt-5.5-codex", display_name: "GPT-5.5 Codex", visibility: "list" }] }));
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "e2e@example.com" }));
  process.exit(0);
}
if (process.env.AMEMO_RUN_CREDENTIAL) {
  const client = args.includes("--mcp-config") ? "claude" : "codex";
  const run = require("node:child_process").spawnSync(process.env.AMEMO_PYTHON || "python", [${JSON.stringify(driver)}, client, ...args], {
    stdio: "inherit", env: { ...process.env, AMEMO_FAKE_SCRIPT: args.some((a) => a.includes("amemo-link-review")) ? '["accept_all"]' : '["changes"]' }
  });
  process.exit(run.status ?? 1);
}
const input = fs.readFileSync(0, "utf8");
const { question, history, search_results, statistics, connected_pairs } = JSON.parse(input.slice(input.indexOf("\\n") + 1));
if (statistics) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1400);
const answer = statistics ? "Снимок готов."
  : connected_pairs ? JSON.stringify({
      answer: "Предложение о группировке",
      grouping: connected_pairs.length ? {
        name: "Подготовка инструмента", rationale: "Место хранения и проверка инструмента", members: connected_pairs[0]
      } : null
    })
  : search_results ? "Нашёл: " + search_results[0].label + " [1]"
  : question === "Обсудим дальше?" ? "Предыдущий ответ: " + history.at(-1).assistant
  : question === "Второй агент?" ? "Отдельный разговор: " + history.length
  : /^Сколько/.test(question) ? JSON.stringify({ action: "statistics" })
  : /сгруппировать/.test(question) ? JSON.stringify({ action: "organize" })
  : /^Зафиксируй/.test(question) ? JSON.stringify({
      note: {
        how: "folded", title: "Место камертона", links: [1],
        text: "Камертон лежит в зелёной коробке, его берут перед уроком."
      }, answer: "Записать?"
    })
  : JSON.stringify({ search: "камертон" });
if (args.includes("--output-last-message")) fs.writeFileSync(args[args.indexOf("--output-last-message") + 1], answer);
else if (args.includes("--tools") && args[args.indexOf("--tools") + 1] === "") console.log(JSON.stringify({ result: answer }));
else process.exit(2);\n`;
  for (const name of ["codex", "claude"]) {
    if (process.platform === "win32") {
      const file = join(bin, `${name}.cjs`);
      writeFileSync(file, script);
      writeFileSync(join(bin, `${name}.cmd`), `@"${process.execPath}" "${file}" %*\r\n`);
    } else {
      writeFileSync(join(bin, name), `#!${process.execPath}\n${script}`);
      chmodSync(join(bin, name), 0o700);
    }
  }
  return bin + delimiter + (process.env.PATH ?? "");
}
