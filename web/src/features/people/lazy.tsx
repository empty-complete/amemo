// Lazy entry points of the Pass Card (PassCard.tsx): it loads with the first screen that shows a card, not with the
// app. Until it is here its place stands empty, so nothing on the page jumps.
import { lazy, Suspense } from "react";
import type { PassCardProps } from "./PassCard";

const load = () => import("./PassCard");
const Card = lazy(() => load().then((m) => ({ default: m.PassCard })));
const Face = lazy(() => load().then((m) => ({ default: m.PassFace })));

export const CardPlace = () => (
  <div style={{ width: "var(--pass-w, 300px)", height: "var(--pass-h, 476px)" }} />
);

export function PassCard(props: PassCardProps) {
  return (
    <Suspense fallback={<CardPlace />}>
      <Card {...props} />
    </Suspense>
  );
}

export function PassFace({ id }: { id?: string | null }) {
  return (
    <Suspense fallback={<span style={{ width: 32, height: 32, flex: "none" }} />}>
      <Face id={id} />
    </Suspense>
  );
}
