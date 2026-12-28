import type { components } from "../../api/schema";

type LinkView = components["schemas"]["LinkView"];

/** «Ответить» on the page of a question: a live one in a crystal that takes new records and the kind «decision». */
export function mayAnswer(o: {
  person: boolean;
  live: boolean;
  create: string | null;
  allowed?: string[];
}): boolean {
  return o.person && o.live && o.create === null && (!o.allowed || o.allowed.includes("decision"));
}

/** The decision that closed a question: once there is one, nothing asks for an answer. */
export const answerOf = (links: readonly LinkView[] | undefined) =>
  links?.find(
    (l) => l.rel === "answers" && l.direction === "in" && (!l.other.kind || l.other.kind === "decision"),
  )?.other;
