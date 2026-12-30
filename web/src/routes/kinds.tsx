import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { settingsWindow } from "../features/settings/store";

/** The kinds have no page of their own: an old address opens them in the settings, over the first page. */
export const Route = createFileRoute("/kinds")({
  validateSearch: z.object({ view: z.literal("templates").optional().catch(undefined) }),
  beforeLoad: ({ preload }) => {
    if (!preload) settingsWindow.open("kinds");
    throw redirect({ to: "/", replace: true });
  },
});
