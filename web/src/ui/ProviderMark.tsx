// The mark of an AI provider or agent (Figma ProviderMark): a 32 px tile in the settings rows, 20 px beside a model
// name. The drawing is the provider's own file web/src/assets/providers/<id>.svg (README there); a provider without
// a file gets the neutral agent mark. A <id>.dark.svg replaces it in the dark theme.
import { Icon } from "./icons";
import "./ui.css";

const files = import.meta.glob<string>("../assets/providers/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});
const marks = new Map<string, string>(
  Object.entries(files).map(([path, svg]) => [
    path
      .split("/")
      .pop()
      ?.replace(/\.svg$/, "") ?? path,
    svg,
  ]),
);

export function ProviderMark({ id, size = 32 }: { id: string; size?: 32 | 20 }) {
  const light = marks.get(id);
  const dark = marks.get(`${id}.dark`);
  return (
    <span className="provmark" data-size={size} aria-hidden="true">
      {light ? (
        <>
          <span
            className={dark ? "provmark__art provmark__art--light" : "provmark__art"}
            // own files of this repository (web/src/assets/providers), not user content
            // biome-ignore lint/security/noDangerouslySetInnerHtml: inline so currentColor follows the theme
            dangerouslySetInnerHTML={{ __html: light }}
          />
          {dark && (
            <span
              className="provmark__art provmark__art--dark"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: the dark variant of the same own file
              dangerouslySetInnerHTML={{ __html: dark }}
            />
          )}
        </>
      ) : (
        <Icon name="agent" size={size === 20 ? 10 : 16} />
      )}
    </span>
  );
}
