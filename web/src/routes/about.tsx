import { createFileRoute } from "@tanstack/react-router";
import { AboutLinkPage } from "../features/crystals/about/LinkPage";

/** The page of a crystal behind an administrator's link: https://<address>/about#<code> → /ui/about (no shell). */
export const Route = createFileRoute("/about")({ component: AboutLinkPage });
