import { expect, test } from "vitest";
import { addressOf, hostEnd, looksAddress } from "./address";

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

test("whom an address leads to is kept apart from the path: only the path may be cut at its end", () => {
  const host = (said: string) => said.slice(0, hostEnd(said));
  expect(host("lab.example.org.login.example/page?q=1")).toBe("lab.example.org.login.example");
  expect(host("https://other.example\\.lab.example.org/a")).toBe("https://other.example");
  expect(["example.org?q", "example.org#a", "example.org:8443/a"].map(host)).toEqual([
    "example.org",
    "example.org",
    "example.org:8443",
  ]);
  expect(host("mailto:anna@example.org")).toBe("mailto:anna@example.org");
});

test("the field of the card takes http for an address too, and a nickname for none", () => {
  expect(["example.org", "http://example.org", "anna@example.org"].every(looksAddress)).toBe(true);
  expect(["@anna", "лаборатория", "javascript:alert(1)"].map(looksAddress)).toEqual([false, false, false]);
});
