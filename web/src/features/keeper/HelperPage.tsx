// One helper: whether he works, by which model, and what he is told to do, in the words of the person.
import { Button } from "@heroui/react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { modelTitle } from "../../ui/format";
import { Leaving } from "../../ui/Leaving";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { useConnections } from "../chat/api";
import { PageHead } from "../settings/PageHead";
import type { PageProps } from "../settings/places";
import { Gray, Group, Row } from "../settings/Row";
import { Confirm } from "../team/Confirm";
import { remark, say } from "../write/submitQueue";
import { useProviders, WAYS } from "./api";
import { useDeed } from "./deed";
import { Failed, Toggle } from "./parts";
import { type Connection, useSpending } from "./spending";
import { type Helper, type LocalPatch, useTeam } from "./state";
import { Lines } from "./Typed";
import {
  choiceKey,
  chosenOf,
  definitionOf,
  firstTask,
  helperLine,
  helperName,
  helpersOf,
  modelled,
  OWN_TASK,
  switched,
  TASK,
} from "./team";
import { bare } from "./words";
import "./catalyst.css";

/** What one types is kept a moment after the last key. */
const PAUSE = 1000;

export function HelperPage({ id, go, back }: { id: string } & Pick<PageProps, "go" | "back">) {
  const { t } = useTranslation();
  const { query } = useTeam();
  /** While it is deleted its page stands. */
  const [kept, setKept] = useState<Helper>();
  if (!query.data)
    return query.error ? (
      <Failed error={query.error} again={query.refetch} />
    ) : (
      <Group>
        <Row label={t("keeper.team.works")}>
          <Gray of="switch" />
        </Row>
        {modelled(id) && (
          <Row label={t("keeper.model")}>
            <Gray of="line" />
          </Row>
        )}
      </Group>
    );
  const helper = helpersOf(query.data.roles).find((r) => r.id === id) ?? kept;
  if (!helper)
    return (
      <RegionState
        state="empty"
        text={t("keeper.team.unknown")}
        action={{ label: t("keeper.team.all"), onPress: () => go("team") }}
      />
    );
  return <One helper={helper} leaves={() => setKept(helper)} back={back} />;
}

/** What the person has changed of a helper that came with amemo. */
type Own = { task: string | null; alias: string | null; model?: Connection };

function One({ helper, leaves, back }: { helper: Helper; leaves: () => void; back: () => void }) {
  const { t } = useTranslation();
  const { query, change } = useTeam();
  const { query: spending, assign } = useSpending();
  const { faultOf, run } = useDeed();
  const [asks, setAsks] = useState(false);
  const { id, builtin } = helper;
  const name = helperName(t, helper);
  const first = firstTask(t, helper);
  const local = (patch: LocalPatch) => change.mutateAsync({ action: "local", data: { id, patch } });
  // while a change is on its way its new value stands
  const sent: LocalPatch =
    change.isPending && change.variables.action === "local" ? change.variables.data.patch : {};
  const given = modelled(id) ? spending.data?.roles[id] : undefined;
  const changed = builtin && (helper.task !== null || !!helper.alias || !!given);
  // the service takes no model that is gone, and the words of the task are worth more than it
  const bound = query.data?.choices.some((c) => choiceKey(c) === helper.connection_id);
  const connection_id = bound ? helper.connection_id : null;

  const task = (text: string) =>
    builtin
      ? change.mutateAsync({ action: "task", data: { id, task: text === first ? null : text } })
      : change.mutateAsync({
          action: "role",
          data: {
            role: definitionOf(helper, text),
            edit: true,
            local: { connection_id, read_selected: helper.read_selected },
          },
        });
  const turn = async (from: Own, to: Own) => {
    if (from.task !== to.task) await change.mutateAsync({ action: "task", data: { id, task: to.task } });
    if (from.alias !== to.alias) await local({ alias: to.alias });
    if (from.model !== to.model) await assign(id, to.model);
  };
  const reset = () =>
    run("reset", async () => {
      const mine: Own = { task: helper.task, alias: helper.alias, model: given };
      const plain: Own = { task: null, alias: null };
      await turn(mine, plain);
      say("catalyst", t("keeper.team.was"), t("keeper.stop"), () => turn(plain, mine));
    });
  const remove = async () => {
    leaves();
    const { alias, pinned, archived, read_selected } = helper;
    await change.mutateAsync({ action: "remove", data: { id } });
    back();
    say("catalyst", t("keeper.team.deleted"), t("keeper.undo"), () =>
      change.mutateAsync({
        action: "role",
        data: {
          role: definitionOf(helper),
          local: { alias, pinned, archived, read_selected, connection_id },
        },
      }),
    );
  };
  return (
    <>
      <PageHead lead={helperLine(t, helper)} />
      <Group>
        {switched(helper) && (
          <Toggle
            label={t("keeper.team.works")}
            on={!(sent.archived ?? helper.archived)}
            fault={faultOf("works")}
            set={(on) => void run("works", () => local({ archived: !on }))}
          />
        )}
        {modelled(id) && <Model helper={helper} given={given} />}
        <Task saved={helper.task ?? first} first={first} max={builtin ? TASK : OWN_TASK} save={task} />
      </Group>
      {(changed || !builtin) && (
        <div className="catalyst__end">
          <Button
            size="sm"
            variant="outline"
            className={builtin ? undefined : "catalyst__bad"}
            onPress={() => (builtin ? void reset() : setAsks(true))}
          >
            {t(builtin ? "keeper.team.reset" : "keeper.delete")}
          </Button>
          {faultOf("reset") && (
            <span className="fielderr" role="alert">
              {faultOf("reset")}
            </span>
          )}
        </div>
      )}
      <Leaving>
        {asks && (
          <Confirm
            title={t("keeper.team.delete_ask", { name })}
            text={t("keeper.team.delete_text")}
            action={t("keeper.delete")}
            onClose={() => setAsks(false)}
            run={remove}
          />
        )}
      </Leaving>
    </>
  );
}

/** «Модель»: the connections a helper can be given, by maker. One that no model works for has no such row. */
function Model({ helper, given }: { helper: Helper; given?: Connection }) {
  const { t } = useTranslation();
  const { owner } = useConnections();
  const { data: listed } = useProviders(owner);
  const { query: team, change } = useTeam();
  const { query: spending, assign } = useSpending();
  const { faultOf, run } = useDeed();
  const [sent, setSent] = useState<string>();
  const { id, builtin, connection_id } = helper;
  const waits = builtin && !spending.data;
  const lost = waits && spending.error ? bare(errorText(spending.error, t("region.offline"))) : undefined;
  const all = builtin ? spending.data?.choices[id] : team.data?.choices;
  const choices = (all ?? []).filter((c) => c.client !== "local");
  if (!waits && !choices.length && !connection_id) return null;

  const chosen = builtin ? chosenOf(choices, given) : undefined;
  const value = sent ?? (chosen ? choiceKey(chosen) : (!builtin && connection_id) || "");
  // an own helper keeps the connection it was given, also when that one is gone: then it does not work
  const gone = value !== "" && !choices.some((c) => choiceKey(c) === value);
  const words = (c: Connection) => {
    const title = modelTitle(c.model) || c.client;
    const twin = choices.some((o) => o !== c && o.client === c.client && o.model === c.model);
    if (!twin || !c.effort) return title;
    return `${title}, ${t(`keeper.effort_level.${c.effort}`, { defaultValue: c.effort })}`;
  };
  const makers = [...new Set(choices.map((c) => WAYS[c.client]?.of ?? c.client))];
  const set = async (key: string) => {
    const choice = choices.find((c) => choiceKey(c) === key);
    setSent(key);
    await run("model", () =>
      builtin
        ? assign(id, choice)
        : change.mutateAsync({ action: "local", data: { id, patch: { connection_id: key || null } } }),
    );
    setSent(undefined);
  };
  return (
    <Row
      label={t("keeper.model")}
      fault={faultOf("model") ?? lost ?? (gone && !waits ? t("keeper.team.model_gone") : undefined)}
    >
      {waits ? (
        <Gray of="line" />
      ) : (
        <Select label={t("keeper.model")} line value={value} onChange={(key) => void set(key)}>
          <option value="">{t("keeper.team.same")}</option>
          {gone && <option value={value}>{modelTitle(value.split("|")[2])}</option>}
          {makers.map((maker) => (
            <optgroup key={maker} label={listed?.providers.find((p) => p.id === maker)?.name ?? maker}>
              {choices
                .filter((c) => (WAYS[c.client]?.of ?? c.client) === maker)
                .map((c) => (
                  <option
                    key={choiceKey(c)}
                    value={choiceKey(c)}
                    data-note={WAYS[c.client]?.key ? t("keeper.by_key", { hint: "" }).trim() : undefined}
                  >
                    {words(c)}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
      )}
    </Row>
  );
}

/** «Задача»: saved as one types; left empty it is the first one again. */
function Task({
  saved,
  first,
  max,
  save,
}: {
  saved: string;
  first: string;
  max: number;
  save: (text: string) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { faultOf, run } = useDeed();
  const [text, setText] = useState(saved);
  const [known, setKnown] = useState(saved);
  const [typed, setTyped] = useState(false);
  /** The text the service did not take: it is not sent again and again. */
  const [refused, setRefused] = useState<string>();
  if (known !== saved) {
    setKnown(saved);
    // «Вернуть как было», another computer: the field follows, but never over words that are not saved yet
    if (!typed && text.trim() !== saved) setText(saved);
  }
  const send = async (words = text) => {
    const task = words.trim();
    if (!task || task === refused) return;
    setTyped(false);
    if (task === saved || (await run("task", () => save(task)))) return;
    setRefused(task);
    setTyped(true);
  };
  const sends = useRef(send);
  sends.current = send;
  const waits = typed && !!text.trim() && text.trim() !== refused;
  useEffect(() => {
    if (!waits || !text) return;
    const timer = setTimeout(() => void sends.current(), PAUSE);
    return () => clearTimeout(timer);
  }, [waits, text]);
  // the page is left before that moment
  const leaves = useRef(() => {});
  leaves.current = () => {
    if (!waits || text.trim() === saved) return;
    save(text.trim()).catch((e) => remark(bare(errorText(e, t("region.offline")))));
  };
  useEffect(() => () => leaves.current(), []);
  const fault = faultOf("task");
  return (
    <div className="setblock">
      <Lines
        id={id}
        label={t("keeper.team.task")}
        value={text}
        max={max}
        invalid={!!fault}
        onChange={(words) => {
          setText(words);
          setTyped(true);
        }}
        onBlur={() => {
          if (!text.trim()) setText(first);
          if (typed) void send(text.trim() ? text : first);
        }}
      />
      {fault && (
        <span className="fielderr" role="alert">
          {fault}
        </span>
      )}
    </div>
  );
}
