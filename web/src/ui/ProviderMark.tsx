// Значок провайдера ИИ или агента (Figma ProviderMark): плитка 32 px в строках настроек, 20 px рядом с именем модели
// (выбор агента, автор записи). Рисунок — собственный файл провайдера web/src/assets/providers/<id>.svg (там README и
// NOTICE.md); провайдер без файла получает нейтральный знак агента того же размера, что рисунок провайдера (20 и
// 12 px). <id>.dark.svg заменяет его в тёмной теме.
import { agentName, isKeeper, programOf } from "./format";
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

export function ProviderMark({
  id,
  size = 32,
  className,
}: {
  id: string;
  size?: 32 | 20;
  className?: string;
}) {
  const light = marks.get(id);
  const dark = marks.get(`${id}.dark`);
  return (
    <span
      className={className ? `provmark ${className}` : "provmark"}
      data-size={size}
      data-provider={light ? id : undefined}
      aria-hidden="true"
    >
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
        // тот же кадр, что у antigravity.svg: знак агента заполняет плитку, как рисунки провайдеров
        <Icon name="agent" size={size === 20 ? 12 : 20} viewBox="2 1.8 12 12" strokeWidth={1.2} />
      )}
    </span>
  );
}

/** Провайдер модели-автора по имени агента (model:claude-code → claude); не определить — null, и значка нет. */
export function providerOfAgent(agent: string | null | undefined): string | null {
  if (!agent?.startsWith("model:")) return null;
  const name = programOf(agent).slice("model:".length).toLowerCase();
  if (name.startsWith("claude")) return "claude";
  // один провайдер на компанию: Codex по входу и по ключу API — это OpenAI
  if (/^(codex|openai|chatgpt|gpt-|o[0-9])/.test(name)) return "openai";
  if (name.startsWith("opencode")) return "opencode";
  if (name.startsWith("antigravity") || name === "agy") return "antigravity";
  return null;
}

/** Значок перед именем автора: у Каталиста — его кристалл, у модели — знак провайдера, если он известен; у
 * человека и неизвестной модели — ничего. Подпись — имя (agentName), для подсказки. */
export function AuthorMark({ agent, lang = "ru" }: { agent: string | null | undefined; lang?: string }) {
  if (isKeeper(agent))
    return (
      <span
        className="provmark provmark--inline provmark--catalyst"
        data-size="20"
        data-provider="catalyst"
        data-tip={agentName(agent, lang)}
        aria-hidden="true"
      >
        <Icon name="crystal" size={14} />
      </span>
    );
  const id = providerOfAgent(agent);
  return id ? <ProviderMark id={id} size={20} className="provmark--inline" /> : null;
}
