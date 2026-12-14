import { render } from "@testing-library/react";
import { ProviderMark } from "./ProviderMark";

test("a known provider gets its own file from assets/providers, an unknown one the agent mark", () => {
  const { container: known } = render(<ProviderMark id="claude" />);
  const art = known.querySelector(".provmark__art svg");
  expect(art).not.toBeNull();
  expect(art?.getAttribute("aria-hidden")).toBe("true");
  const { container: other } = render(<ProviderMark id="local" size={20} />);
  expect(other.querySelector(".provmark__art")).toBeNull();
  expect(other.querySelector(".provmark[data-size='20'] svg")).not.toBeNull();
});
