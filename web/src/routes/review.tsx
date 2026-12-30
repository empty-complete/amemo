import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

export const reviewSearch = z.object({
  q: z.string().optional().catch(undefined),
  reason: z.string().optional().catch(undefined),
  state: z.enum(["open", "done"]).optional().catch(undefined),
  group: z.enum(["source", "time", "reason"]).optional().catch(undefined),
  object: z.string().optional().catch(undefined),
  about: z.string().optional().catch(undefined),
  who: z.enum(["model"]).optional().catch(undefined),
  crystal: z.string().optional().catch(undefined),
  folder: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/review")({
  validateSearch: reviewSearch,
  beforeLoad: () => {
    throw redirect({ to: "/news", replace: true });
  },
});
