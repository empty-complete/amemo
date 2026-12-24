import { api, data } from "../../api/client";
import { mentionKind } from "../write/mentionKind";

const kinds = {
  $: "role",
  "&": "crystal",
  "@": "object",
  "#": "tag",
  "[[": "atom",
} as const;
export function mentionAt(text: string) {
  const hit = /(?:^|\s)(\[\[|[$&@#])([\p{L}\p{N}_. -]{0,80})$/u.exec(text);
  if (!hit) return null;
  const prefix = hit[1] as keyof typeof kinds;
  return {
    kind: kinds[prefix],
    prefix,
    q: hit[2] ?? "",
    start: text.length - (hit[2]?.length ?? 0) - prefix.length,
  };
}
export function findMentions(
  kind: string,
  q: string,
  offset: number,
  crystal?: string,
  tag?: string,
) {
  return api
    .GET("/catalyst/dialogue/mentions", {
      params: {
        query: { kind, q, offset, crystal, tag, object_kind: mentionKind() },
      },
    })
    .then(data);
}
