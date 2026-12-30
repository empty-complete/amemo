import { render } from "@testing-library/react";
import { AuthorMark, ProviderMark, providerOfAgent } from "./ProviderMark";

test("a known provider gets its own file from assets/providers, an unknown one the agent mark", () => {
  const { container: known } = render(<ProviderMark id="claude" />);
  const art = known.querySelector(".provmark__art svg");
  expect(art).not.toBeNull();
  expect(art?.getAttribute("aria-hidden")).toBe("true");
  const { container: other } = render(<ProviderMark id="local" size={20} />);
  expect(other.querySelector(".provmark__art")).toBeNull();
  expect(other.querySelector(".provmark[data-size='20'] svg")).not.toBeNull();
});

test("a single-colour brand mark has its dark-theme variant or follows the text colour", () => {
  const { container } = render(<ProviderMark id="openai" />);
  expect(container.querySelector(".provmark__art--light svg")).not.toBeNull();
  expect(container.querySelector(".provmark__art--dark svg")).not.toBeNull();
  const { container: oc } = render(<ProviderMark id="opencode" size={20} />);
  expect(oc.querySelector("svg path")?.getAttribute("fill")).toBe("currentColor");
});

test("the provider of a model author comes from the agent name; otherwise no mark", () => {
  expect(providerOfAgent("model:claude-code")).toBe("claude");
  expect(providerOfAgent("model:codex")).toBe("openai");
  expect(providerOfAgent("model:codex-api")).toBe("openai");
  expect(providerOfAgent("model:opencode")).toBe("opencode");
  expect(providerOfAgent("model:claude-code.anna")).toBe("claude");
  expect(providerOfAgent("model:keeper")).toBeNull();
  expect(providerOfAgent("model:local")).toBeNull();
  expect(providerOfAgent("person:ann")).toBeNull();
  const { container } = render(<AuthorMark agent="model:claude-code" />);
  expect(container.querySelector(".provmark[data-provider='claude'][data-size='20']")).not.toBeNull();
  const { container: keeper } = render(<AuthorMark agent="model:keeper" />);
  const mark = keeper.querySelector(".provmark[data-provider='catalyst']");
  expect(mark?.getAttribute("data-tip")).toBe("Каталист");
  const { container: none } = render(<AuthorMark agent="person:ann" />);
  expect(none.innerHTML).toBe("");
});
