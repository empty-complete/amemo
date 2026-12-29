import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { crystalParam } from "../features/crystals/choice";
import { settingsWindow } from "../features/settings/store";

export const Route = createFileRoute("/base")({
  validateSearch: z.object({ crystal: crystalParam }),
  beforeLoad: ({ preload, search }) => {
    if (!preload) settingsWindow.open("storage/service");
    throw redirect({ to: "/", search: { crystal: search.crystal }, replace: true });
  },
});
