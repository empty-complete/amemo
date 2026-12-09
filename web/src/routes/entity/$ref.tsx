import { createFileRoute, redirect } from "@tanstack/react-router";
import { atomRef } from "../../features/record/ref";

/** Прежний адрес объекта: объект — атом своего вида, ent: — тот же адрес (objects-as-atoms, разд. 2.4). */
export const Route = createFileRoute("/entity/$ref")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/atom/$ref", params: { ref: atomRef(params.ref) }, replace: true });
  },
});
