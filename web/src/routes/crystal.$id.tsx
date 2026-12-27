import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const About = lazy(() => import("../features/crystals/about/About").then((m) => ({ default: m.About })));

/** Страница «О кристалле» (net-8): одна у каждого облачного кристалла. */
export const Route = createFileRoute("/crystal/$id")({
  component: function CrystalAbout() {
    const { id } = Route.useParams();
    return (
      <Suspense fallback={null}>
        <About key={id} crystal={id} />
      </Suspense>
    );
  },
});
