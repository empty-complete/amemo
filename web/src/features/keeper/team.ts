// «Помощники»: whom Catalyst gives work to, in the words of the page. The ten that come with amemo have a name and a
// line in both languages; a person's own ones are called as the person called them.
import type { TFunction } from "i18next";
import type { Helper, Team } from "./state";

/** The order of the page: the ones who work each day first. */
const TEN = [
  "linker",
  "verifier",
  "reviewer",
  "librarian",
  "archivist",
  "analyst",
  "dialectician",
  "researcher",
  "profiler",
  "ontologist",
];
/** The longest task the service keeps: of a helper that came with amemo, of an own one. */
export const TASK = 600;
export const OWN_TASK = 2000;

/** The ten in their order, then the own ones. Catalyst himself and the helpers of one job are not in the list. */
export function helpersOf(roles: readonly Helper[]): Helper[] {
  const ten = TEN.flatMap((id) => roles.filter((r) => r.builtin && r.id === id));
  return [...ten, ...roles.filter((r) => !r.builtin && !r.temporary)];
}

export const helperName = (t: TFunction, r: Helper) =>
  r.alias || (r.builtin ? t(`search.writerRole.${r.id}`) : r.name);
export const helperLine = (t: TFunction, r: Helper) =>
  r.builtin ? t(`keeper.helper.${r.id}.line`) : r.purpose;
/** The task as it came with amemo. */
export const firstTask = (t: TFunction, r: Helper) =>
  r.builtin ? t(`keeper.helper.${r.id}.task`) : r.instruction;

/** The one who compares is switched on «Работа в фоне», and nothing is taken over without the one who checks. */
export const switched = (r: Helper) => r.id !== "verifier" && r.id !== "reviewer";
export const works = (r: Helper, compares: boolean) =>
  r.id === "verifier" ? compares : r.id === "reviewer" || !r.archived;

/** The three of the background work use the model of Catalyst: one of their own would change nothing there. */
export const modelled = (id: string) => id !== "linker" && id !== "verifier" && id !== "reviewer";

/** What a helper is for, by the first sentence of its task. */
const purposeOf = (task: string) =>
  task
    .trim()
    .split(/[.!?\n]/)[0]
    ?.trim() || task.trim();

/** A new helper: the person writes a name and a task, the rest is the same for each. The id is only for the program. */
export function newHelper(name: string, task: string) {
  return {
    id: `own${Date.now().toString(36)}`,
    name,
    purpose: purposeOf(task),
    instruction: task,
    input: "A question and selected evidence",
    output: "A finding with evidence and limitations",
    example_input: "Compare two public labels.",
    example_output: "The labels agree on the date.",
    tools: [],
    sources: ["selection", "draft", "document"],
    model: "inherit",
    effort: "inherit",
  };
}

type Choice = Team["choices"][number];
/** How an own helper names its connection (choice_key of the service). */
export const choiceKey = (c: Choice) => [c.id, c.client, c.model ?? "", c.effort ?? ""].join("|");
/** These follow the model of Catalyst, so what was chosen is known by the program alone. */
const SIGNED = ["claude-code", "codex"];
/** The connection a helper that came with amemo was given, as it stands in the list now. */
export const chosenOf = (choices: readonly Choice[], given?: Choice) =>
  given &&
  (choices.find((c) => choiceKey(c) === choiceKey(given)) ??
    (SIGNED.includes(given.client) ? choices.find((c) => c.client === given.client) : undefined));

/** The part of an own helper that the service takes back (TeamDefinition), with another task when there is one. */
export function definitionOf(r: Helper, task = r.instruction) {
  const { id, name, input, output, example_input, example_output, tools, sources, model, effort } = r;
  return {
    id,
    name,
    purpose: task === r.instruction ? r.purpose : purposeOf(task),
    instruction: task,
    input,
    output,
    example_input,
    example_output,
    tools,
    sources,
    model,
    effort,
  };
}
