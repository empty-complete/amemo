// The link of a second computer (net-10), read in two places: «Подключить кристалл» and «Уже есть» of the first launch.

/** The link amemo-add:<base64url of JSON> → its name and crystals; anything else null. It is read here only to show
 * «Анна · кристаллов: 2»: the own service checks it again. */
export function readPair(text: string): { link: string; name: string; crystals: number } | null {
  const m = text.match(/amemo-add:([A-Za-z0-9_-]+)/);
  if (!m?.[1] || m[1].length > 9000) return null;
  try {
    const b = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const doc = JSON.parse(new TextDecoder().decode(bytes)) as {
      v?: unknown;
      name?: unknown;
      crystals?: unknown;
    };
    if (doc.v !== 1 || !Array.isArray(doc.crystals) || doc.crystals.length === 0) return null;
    return {
      link: `amemo-add:${m[1]}`,
      name: typeof doc.name === "string" ? doc.name : "",
      crystals: doc.crystals.length,
    };
  } catch {
    return null;
  }
}

/** What the rows of an answer leave to do. «Повторить» helps a crystal without a connection, and one that waits for
 * the first computer: its word comes through a crystal connected already. Where neither can come, only a new link. */
export function afterPair(rows: { state: string }[] | undefined) {
  const states = new Set(rows?.map((c) => c.state));
  const again = states.has("unreachable") || (states.has("waits") && states.has("connected"));
  return {
    again,
    stuck: !!rows && !again && !states.has("connected") && !states.has("other_id"),
    otherId: states.has("other_id"),
  };
}
