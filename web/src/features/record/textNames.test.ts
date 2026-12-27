import { renderMarkdown } from "./markdown";

const names = { "XR-7": "atm:wheel", "xr‑7": "atm:wheel", "Blue XR-7": "atm:blue" };
const resolve = (to: string) => `/atom/${to}`;

test("первое целое имя в абзаце, пункте и ячейке, длинное раньше короткого", async () => {
  const text = `**Blue** XR-7, xr‑7 и XR-7.

**XR-7** XR-7

- XR-7 XR-7
- XR-7

| XR-7 | XR-7 |
| --- | --- |
| XR-7 XR-7 | Blue XR-7 |`;
  const frag = await renderMarkdown(text, resolve, true, names);
  const links = [...frag.querySelectorAll<HTMLAnchorElement>("a.wiki")];
  const wheel = ["XR-7", "atm:wheel"];
  const blue = ["Blue XR-7", "atm:blue"];
  expect(links.map((a) => [a.textContent, a.dataset.wiki])).toEqual([
    blue,
    ["xr‑7", "atm:wheel"],
    wheel,
    wheel,
    wheel,
    wheel,
    wheel,
    wheel,
    blue,
  ]);
  expect(frag.querySelector("a strong")?.textContent).toBe("Blue");
  expect(frag.textContent).toBe((await renderMarkdown(text)).textContent);
});

test("за краем жирного слова тоже видны соседи, закрытые места не получают ссылок", async () => {
  const text = `## XR-7

XR-70 АXR-7 XR-7–5 XR-7−8 XR-7…9 **XR-7**/2 **XR-7**.2 **XR-7**, 2 **XR-7** и 2 **XR-7** and 2

\`XR-7\` $XR-7$ [XR-7](https://example.org) [[atm:other|XR-7]] ![XR-7](image.png)

~~~
XR-7
~~~

> [!note] XR-7
> XR-7`;
  const frag = await renderMarkdown(text, resolve, true, names);
  expect(frag.querySelectorAll("a")).toHaveLength(3);
  expect(frag.querySelector(".callout p a")?.getAttribute("href")).toBe("/atom/atm:wheel");
  expect(frag.querySelector('a[data-wiki="atm:other"]')?.textContent).toBe("XR-7");
});

test("ответ службы не вставляет разметку и не ведёт за пределы приложения", async () => {
  const text = "XR-7 XR-8 XR.9 XR09";
  const forms = { "XR-7": "javascript:alert(1)", "XR-8": "atm:bad", "XR.9": "atm:good" };
  const path = (to: string) => (to === "atm:bad" ? "javascript:alert(1)" : resolve(to));
  const frag = await renderMarkdown(text, path, true, forms);
  expect(frag.querySelectorAll("a")).toHaveLength(1);
  expect(frag.querySelector("a")?.textContent).toBe("XR.9");
});
