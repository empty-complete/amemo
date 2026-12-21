import { QueryClient } from "@tanstack/react-query";
import { refreshCrystals } from "./crystals";
import { refreshTeam } from "./team";

// a migration, Sync now, connect and publish bring records with tags: the tag pool is read again too
test.each([
  ["refreshCrystals", refreshCrystals],
  ["refreshTeam", refreshTeam],
])("%s refreshes the tag pool", (_, refresh) => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, "invalidateQueries");
  refresh(qc);
  expect(spy).toHaveBeenCalledWith({ queryKey: ["tags"] });
});
