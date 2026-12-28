import { createFileRoute, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { tabs } from "../app/tabs/store";
import { crystalParam } from "../features/crystals/choice";
import { CaptureHome } from "../features/home/CaptureHome";
import { showsMap } from "../features/home/entry";
import { HomeMap } from "../features/home/HomeMap";
import { RecordList } from "../features/records/RecordList";
import { list } from "../features/search/params";
import { useCorePlugin } from "../features/settings/store";

const FAMILIES = ["source", "work", "object"] as const;

export const Route = createFileRoute("/")({
  validateSearch: z.object({
    view: z.literal("map").optional().catch(undefined),
    f: z
      .string()
      .optional()
      .catch(undefined)
      .transform(
        (v) =>
          v
            ?.split(",")
            .filter((x) => (FAMILIES as readonly string[]).includes(x))
            .join(",") || undefined,
      ),
    center: z.string().optional().catch(undefined),
    project: z.string().optional().catch(undefined),
    tag: list.optional(),
    kind: z.string().optional().catch(undefined),
    folder: z.string().optional().catch(undefined),
    author: z.enum(["mine", "agents", "keeper", "ai"]).optional().catch(undefined),
    crystal: crystalParam,
    // named group to highlight on the map (features/home/moleculeHighlight.ts); members keep their places
    molecule: z.string().uuid().optional().catch(undefined),
    // exactly these records on the map, at depth 0 (a revision finding's graph)
    atoms: list
      .optional()
      .catch(undefined)
      .transform((v) => v?.filter((ref) => /^atm:[0-9a-f-]{36}$/.test(ref)).slice(0, 64)),
  }),
  component: function Home() {
    const s = Route.useSearch();
    // on the way to another page this one is still drawn: it stays the same map, with what was chosen on it
    const here = useLocation({ select: (at) => (at.pathname === "/" ? tabs.slot(at.state) : null) });
    const [step, setStep] = useState(here);
    if (here !== null && here !== step) setStep(here);
    const { t } = useTranslation();
    // Existing links can open a scoped or centred map without an explicit view parameter.
    const model = useCorePlugin("map.home");
    const map = showsMap(s);
    const [name, mark] = !map
      ? (["nav.capture", "note"] as const)
      : model
        ? (["map.name", "mapNodes"] as const)
        : (["folders.all", "stack"] as const);
    usePageName(t(name), mark);
    if (!map) return <CaptureHome />;
    if (!model) return <RecordList folder={null} title={t("folders.all")} />;
    return (
      <HomeMap
        key={step}
        families={s.f}
        center={s.center}
        project={s.project}
        scope={{ tag: s.tag, kind: s.kind, folder: s.folder }}
        exact={s.atoms?.length ? s.atoms : undefined}
      />
    );
  },
});
