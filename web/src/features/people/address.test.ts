import { expect, test } from "vitest";
import { addressOf } from "./address";

test("a press on a card opens a site over https or a letter", () => {
  expect(addressOf("example.org")).toBe("https://example.org/");
  expect(addressOf(" https://example.org/anna?q=1 ")).toBe("https://example.org/anna?q=1");
  expect(addressOf("t.me/anna")).toBe("https://t.me/anna");
  expect(addressOf("anna@example.org")).toBe("mailto:anna@example.org");
  expect(addressOf("mailto:anna@example.org")).toBe("mailto:anna@example.org");
});

test("everything else that a stranger may write stays text", () => {
  for (const text of [
    "",
    null,
    undefined,
    "@anna",
    "Анна Петрова",
    "http://example.org",
    "javascript:alert(1)",
    "JAVASCRIPT://example.org/%0aalert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "https://bank.example@other.example/",
    "bank.example@other.example/login",
    "https://127.0.0.1:8767/",
    "192.168.0.1/admin",
    "https://localhost/",
    "mailto:anna@example.org?bcc=all@example.org",
    "https://",
  ])
    expect(addressOf(text), String(text)).toBeNull();
});
