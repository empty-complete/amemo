import type { Resolve } from "./markdownRenderer";

export type { Resolve } from "./markdownRenderer";

export async function renderMarkdown(src: string, resolve?: Resolve, breaks?: boolean) {
  return (await import("./markdownRenderer")).renderMarkdown(src, resolve, breaks);
}

export async function renderMath(latex: string, display: boolean) {
  return (await import("./markdownRenderer")).renderMath(latex, display);
}
