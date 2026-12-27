import { QueryClient } from "@tanstack/react-query";
import { refreshCrystals } from "./crystals";
import { refreshTeam } from "./team";

// a migration, Sync now, connect and publish bring records with tags: the tag pool is read again too. A published
// record leaves its own folder and one brought home lies in it again: so are the folder tree and the history
test.each([
  ["refreshCrystals", refreshCrystals],
  ["refreshTeam", refreshTeam],
])("%s refreshes the tag pool, the folder tree and the history", (_, refresh) => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, "invalidateQueries");
  refresh(qc);
  for (const key of ["tags", "folders", "history"]) expect(spy).toHaveBeenCalledWith({ queryKey: [key] });
});
