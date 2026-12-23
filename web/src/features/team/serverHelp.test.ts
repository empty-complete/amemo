import { describe, expect, it } from "vitest";
import { SERVER_HELP, serverHelp } from "./ConnectDialog";

describe("serverHelp", () => {
  it("opens the guide of the release that runs here", () => {
    expect(serverHelp("0.1.0a19")).toBe(
      "https://github.com/empty-complete/amemo/blob/v0.1.0a19/docs/team-server.md",
    );
  });
  it("falls back to main when the version is unknown or not a release", () => {
    expect(serverHelp(undefined)).toBe(SERVER_HELP);
    expect(serverHelp("0.1.0a19+local")).toBe(SERVER_HELP);
  });
});
