// «Помощники»: whom Catalyst gives work to, a row for each, and the sites they may read. A press on a row opens the
// helper; what he does and whether he works is changed there.
import { Button } from "@heroui/react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { ChipField } from "../../ui/ChipField";
import { Leaving } from "../../ui/Leaving";
import { More } from "../../ui/More";
import { useMaintenance } from "../maintenance/api";
import { PageHead } from "../settings/PageHead";
import type { PageProps } from "../settings/places";
import { GrayRows, Group, Item, Row } from "../settings/Row";
import { Confirm } from "../team/Confirm";
import { saveFile } from "../write/drafts";
import { remark, say } from "../write/submitQueue";
import { useDeed } from "./deed";
import { comeIntoView, Failed, Toggle } from "./parts";
import { siteOf, siteText } from "./sites";
import { useSites, useTeam } from "./state";
import { Lines, Typed } from "./Typed";
import { helperLine, helperName, helpersOf, modelled, newHelper, OWN_TASK, switched, works } from "./team";
import { bare } from "./words";

export function Helpers({ go }: Pick<PageProps, "go">) {
  const { t } = useTranslation();
  const { query, change } = useTeam();
  const { data: status } = useMaintenance();
  const [making, setMaking] = useState(false);
  /** The text of the chosen file, until the question is answered. */
  const [taken, setTaken] = useState<string>();
  /** The helper made a moment ago. */
  const [made, setMade] = useState<string>();
  const list = useRef<HTMLUListElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const team = query.data;
  useEffect(() => {
    const row = made && team && list.current?.querySelector<HTMLElement>(`[data-to="keeper/team/${made}"]`);
    if (!row) return;
    comeIntoView(row);
    setMade(undefined);
  }, [made, team]);
  if (!team && query.error) return <Failed error={query.error} again={query.refetch} />;
  const name = t("keeper.team.file");
  return (
    <>
      <PageHead lead={t("keeper.team.lead")}>
        {team && (
          <More
            label={t("keeper.team.more")}
            deeds={[
              { id: "new", label: t("keeper.team.add"), run: () => setMaking(true) },
              {
                id: "save",
                label: t("keeper.team.to_file"),
                run: () => {
                  saveFile(name, team.file, "application/json");
                  remark(t("keeper.team.in_file", { file: name }));
                },
              },
              { id: "take", label: t("keeper.team.from_file"), run: () => file.current?.click() },
            ]}
          />
        )}
      </PageHead>
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label={t("keeper.team.from_file")}
        onChange={async (e) => {
          const { files } = e.target;
          const chosen = files?.[0];
          if (!chosen) return;
          const text = await chosen.text();
          // the same file may be chosen once more
          if (file.current) file.current.value = "";
          setTaken(text);
        }}
      />
      <Group>
        {team ? (
          <ul ref={list} className="setlist" aria-label={t("settings.keeper.team")}>
            {helpersOf(team.roles).map((r) => (
              <Item
                key={r.id}
                name={helperName(t, r)}
                note={works(r, status?.catalyst_verifies ?? true) ? undefined : t("keeper.team.off")}
                state={helperLine(t, r)}
                menu={switched(r) || modelled(r.id) ? undefined : false}
                to={`keeper/team/${r.id}`}
                onOpen={() => go(`team/${r.id}`)}
              />
            ))}
          </ul>
        ) : (
          <GrayRows />
        )}
      </Group>
      <Sites />
      <Leaving>
        {making ? (
          <NewHelper
            create={async (helper) => {
              await change.mutateAsync({ action: "role", data: { role: helper } });
              remark(t("keeper.team.created", { name: helper.name }));
              setMade(helper.id);
            }}
            busy={change.isPending}
            onClose={() => setMaking(false)}
          />
        ) : taken !== undefined && team ? (
          <Confirm
            calm
            title={t("keeper.team.replace_ask")}
            text={t("keeper.team.replace_text")}
            action={t("keeper.team.replace")}
            onClose={() => setTaken(undefined)}
            run={async () => {
              const before = team.file;
              const put = (text: string) => change.mutateAsync({ action: "file", data: { file: text } });
              await put(taken);
              say("catalyst", t("keeper.team.replaced"), t("keeper.undo"), () => put(before));
            }}
          />
        ) : null}
      </Leaving>
    </>
  );
}

/** «Сайты»: may he read them at all, and which. */
function Sites() {
  const { t } = useTranslation();
  const { query, save } = useSites();
  const { faultOf, run } = useDeed();
  // while a change is on its way its new value stands
  const s = query.data && { ...query.data, ...(save.isPending ? save.variables : undefined) };
  const lost = !query.data && query.error ? bare(errorText(query.error, t("region.offline"))) : undefined;
  const field = (which: "allowed" | "denied", label: string, info?: string) =>
    s && (
      <Row label={label} info={info} fault={faultOf(which)}>
        <ChipField
          label={label}
          groups={[{ id: which, options: s[which].map((site) => ({ id: site, text: siteText(site) })) }]}
          value={s[which]}
          allLabel={t("keeper.team.address")}
          free={siteOf}
          none={t("keeper.team.whole")}
          onChange={(sites) => {
            const part = which === "allowed" ? { allowed: sites } : { denied: sites };
            void run(which, () => save.mutateAsync(part));
          }}
        />
      </Row>
    );
  return (
    <Group title={t("keeper.team.sites")}>
      <Toggle
        label={t("keeper.team.read")}
        on={s?.enabled}
        fault={faultOf("enabled") ?? lost}
        set={(enabled) => void run("enabled", () => save.mutateAsync({ enabled }))}
      />
      {s?.enabled && (
        <>
          {field("allowed", t("keeper.team.only"), t("keeper.team.only_info"))}
          {field("denied", t("keeper.team.except"))}
        </>
      )}
    </Group>
  );
}

function NewHelper({
  create,
  busy,
  onClose,
}: {
  create: (helper: ReturnType<typeof newHelper>) => Promise<void>;
  busy: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState("");
  const [task, setTask] = useState("");
  const [wrong, setWrong] = useState("");
  const send = async () => {
    setWrong("");
    try {
      await create(newHelper(name.trim(), task.trim()));
      onClose();
    } catch (e) {
      setWrong(errorText(e, t("region.offline")));
      document.getElementById(id)?.focus();
    }
  };
  return (
    <Typed
      title={t("keeper.team.new")}
      lost={!!(name || task) && t("keeper.typed")}
      busy={busy}
      onClose={onClose}
      foot={(close) => (
        <>
          <Button size="sm" variant="outline" isDisabled={busy} onPress={close}>
            {t("keeper.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            isDisabled={!name.trim() || !task.trim()}
            isPending={busy}
            onPress={() => void send()}
          >
            {t("keeper.team.create")}
          </Button>
        </>
      )}
    >
      <Row label={t("keeper.team.name")}>
        <input
          className="fld"
          aria-label={t("keeper.team.name")}
          placeholder={t("keeper.team.name_hint")}
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Row>
      <Lines
        id={id}
        label={t("keeper.team.task")}
        value={task}
        max={OWN_TASK}
        placeholder={t("keeper.team.task_hint")}
        invalid={!!wrong}
        onChange={setTask}
      />
      {wrong && (
        <span className="fielderr" role="alert">
          {wrong}
        </span>
      )}
    </Typed>
  );
}
