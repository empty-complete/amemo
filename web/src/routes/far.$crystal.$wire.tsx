import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const FarRecord = lazy(() =>
  import("../features/crystals/far/FarRecord").then((m) => ({
    default: m.FarRecord,
  })),
);

/** Запись кристалла «кратко» (net-9): с сервера по нажатию, страница сохраняется. */
export const Route = createFileRoute("/far/$crystal/$wire")({
  component: function FarRecordRoute() {
    const { crystal, wire } = Route.useParams();
    return (
      <Suspense fallback={null}>
        <FarRecord crystal={crystal} wire={wire} />
      </Suspense>
    );
  },
});
