import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { usePageName } from "../app/tabs/names";
import { useCrystal } from "../features/crystals/choice";

const About = lazy(() => import("../features/crystals/about/About").then((m) => ({ default: m.About })));

/** Страница «О кристалле» (net-8): одна у каждого облачного кристалла. */
export const Route = createFileRoute("/crystal/$id")({
  component: function CrystalAbout() {
    const { id } = Route.useParams();
    usePageName(useCrystal().crystals.find((c) => c.id === id)?.name, "crystal");
    return (
      <Suspense fallback={null}>
        <About key={id} crystal={id} />
      </Suspense>
    );
  },
});
