import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { settingsWindow } from "../features/settings/store";

export const Route = createFileRoute("/bundles")({
  validateSearch: z.object({ tab: z.enum(["export", "import"]).optional().catch(undefined) }),
  beforeLoad: ({ preload, search }) => {
    if (!preload) settingsWindow.open(search.tab === "import" ? "storage/import" : "storage/export");
    throw redirect({ to: "/", replace: true });
  },
});
