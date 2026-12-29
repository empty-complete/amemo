// «Память»: may Catalyst remember, what he has remembered, the rules he follows and what was agreed on.
import { Button } from "@heroui/react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { dayText } from "../../ui/format";
import { Leaving } from "../../ui/Leaving";
import { More } from "../../ui/More";
import { RegionState } from "../../ui/RegionState";
import { useMaintenance, useMaintenanceActions } from "../maintenance/api";
import { CATALYST, useRights } from "../rights/rights";
import { PageHead } from "../settings/PageHead";
import type { PageProps } from "../settings/places";
import { Fault, GrayRows, Group, None, PageRow, Row } from "../settings/Row";
import { Confirm } from "../team/Confirm";
import { remark, say } from "../write/submitQueue";
import { useNotices } from "./api";
import { useDeed } from "./deed";
import { type Kept, type Sheet, useMemory } from "./kept";
import { noticeText } from "./notices";
import { ProfileConsent } from "./ProfileConsent";
import { Failed, Toggle } from "./parts";
import { useProfileConsent } from "./profile";
import { Lines, Typed } from "./Typed";
import "../rights/i18n/load";
import "../settings/i18n/load";

/** So many sentences need no search. */
const FEW = 8;
/** The longest text the service keeps. */
const LONG = 1000;

export function Memory({ go }: Pick<PageProps, "go">) {
  const { t } = useTranslation();
  const status = useMaintenance();
  const { change } = useMaintenanceActions();
  const consent = useProfileConsent();
  const memory = useMemory();
  const { query: notices } = useNotices();
  const { rights } = useRights(CATALYST);
  const { faultOf, run } = useDeed();
  const { lists } = memory;
  const error =
    (!status.data && status.error) || (!lists && memory.error) || (!consent.data && consent.error);
  if (error)
    return (
      <Failed
        error={error}
        again={() => {
          memory.again();
          void status.refetch();
          void consent.refetch();
        }}
      />
    );
  // his notes go into one crystal: closed to him, there is no place for them
  const closed = rights?.crystals.some((c) => c.memory && c.effective !== "service");
  const writes = change.isPending ? change.variables.keeper_writes : status.data?.keeper_writes;
  const agreed = notices.data?.agreed.length ?? 0;
  const many = (list?: Kept[]) => list && (list.length || t("keeper.nothing"));
  return (
    <Group>
      <Toggle
        label={t("keeper.memory.writes")}
        on={writes}
        fault={faultOf("writes")}
        set={(on) => void run("writes", () => change.mutateAsync({ keeper_writes: on }))}
      />
      {writes && closed && (
        <Row label={<Fault>{t("rights.nowhere")}</Fault>}>
          <Button size="sm" variant="outline" onPress={() => go("crystals")}>
            {t("storage.open")}
          </Button>
        </Row>
      )}
      <ProfileConsent />
      <PageRow
        label={t("settings.keeper.notes")}
        value={many(lists?.notes)}
        to="keeper/memory/notes"
        onOpen={() => go("memory/notes")}
      />
      <PageRow
        label={t("settings.keeper.rules")}
        value={many(lists?.rules)}
        to="keeper/memory/rules"
        onOpen={() => go("memory/rules")}
      />
      {agreed > 0 && (
        <PageRow
          label={t("settings.keeper.agreed")}
          value={agreed}
          to="keeper/memory/agreed"
          onOpen={() => go("memory/agreed")}
        />
      )}
    </Group>
  );
}

/** «Что запомнил» and «Ваши правила»: sentences with their day. The first ones are his, the second the person's. */
export function Sentences({ of }: { of: Sheet }) {
  const { t, i18n } = useTranslation();
  const { lists, error, again, save, drop } = useMemory();
  const [find, setFind] = useState("");
  const [typed, setTyped] = useState<{ kept?: Kept }>();
  const [gone, setGone] = useState<Kept>();
  if (!lists)
    return error ? (
      <Failed error={error} again={again} />
    ) : (
      <Group>
        <GrayRows />
      </Group>
    );
  const all = lists[of];
  const rules = of === "rules";
  const title = t(`settings.keeper.${of}`);
  const needle = all.length > FEW ? find.trim().toLowerCase() : "";
  const shown = all.filter((k) => k.text.toLowerCase().includes(needle));
  const add = () => setTyped({});
  const deeds = (kept: Kept) => [
    // a lesson is not a record: there is nothing to correct
    ...(kept.note ? [{ id: "fix", label: t("keeper.memory.correct"), run: () => setTyped({ kept }) }] : []),
    {
      id: "drop",
      label: t(rules ? "keeper.memory.remove" : "keeper.memory.forget"),
      run: () => setGone(kept),
    },
  ];
  return (
    <>
      {all.length === 0 ? (
        <RegionState
          state="empty"
          text={t(rules ? "keeper.memory.no_rules" : "keeper.memory.no_notes")}
          action={rules ? { label: t("keeper.memory.add"), onPress: add } : undefined}
        />
      ) : (
        <>
          {rules && (
            <PageHead>
              <Button size="sm" variant="secondary" onPress={add}>
                {t("keeper.memory.add")}
              </Button>
            </PageHead>
          )}
          <Group>
            {all.length > FEW && (
              <div className="setblock">
                <input
                  className="fld"
                  type="search"
                  aria-label={t("keeper.memory.find")}
                  placeholder={t("keeper.memory.find")}
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                />
              </div>
            )}
            {shown.length ? (
              <ul className="setlist" aria-label={title}>
                {shown.map((kept) => (
                  <li key={kept.id}>
                    <Row long label={kept.text} hint={dayText(kept.at, i18n.language)}>
                      <More
                        deeds={deeds(kept)}
                        label={t("keeper.memory.more", { text: kept.text.slice(0, 60) })}
                      />
                    </Row>
                  </li>
                ))}
              </ul>
            ) : (
              <None>{t("keeper.memory.found_none")}</None>
            )}
          </Group>
        </>
      )}
      <Leaving>
        {typed ? (
          <TextWindow of={of} kept={typed.kept} save={save} onClose={() => setTyped(undefined)} />
        ) : gone ? (
          <Confirm
            title={t(rules ? "keeper.memory.remove_ask" : "keeper.memory.forget_ask")}
            text={t(
              rules
                ? "keeper.memory.remove_text"
                : gone.note
                  ? "keeper.memory.forget_text"
                  : "keeper.memory.forget_lesson",
            )}
            action={t(rules ? "keeper.memory.remove" : "keeper.memory.forget")}
            onClose={() => setGone(undefined)}
            run={async () => {
              await drop.mutateAsync(gone);
              const done = rules ? "removed" : gone.note ? "forgotten" : "forgot";
              remark(t(`keeper.memory.${done}`));
            }}
          />
        ) : null}
      </Leaving>
    </>
  );
}

/** One window for every sentence: a new rule, another text of a rule or of a note. */
function TextWindow({
  of,
  kept,
  save,
  onClose,
}: {
  of: Sheet;
  kept?: Kept;
  save: ReturnType<typeof useMemory>["save"];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const was = kept?.text ?? "";
  const [text, setText] = useState(was);
  const [wrong, setWrong] = useState("");
  const send = async () => {
    setWrong("");
    try {
      await save.mutateAsync({ text: text.trim(), kept });
      remark(t("keeper.memory.saved"));
      onClose();
    } catch (e) {
      setWrong(errorText(e, t("region.offline")));
      document.getElementById(id)?.focus();
    }
  };
  const title = !kept ? "rule_new" : of === "rules" ? "rule_fix" : "note_fix";
  return (
    <Typed
      title={t(`keeper.memory.${title}`)}
      lost={text !== was && t("keeper.changed")}
      busy={save.isPending}
      onClose={onClose}
      foot={(close) => (
        <>
          <Button size="sm" variant="outline" isDisabled={save.isPending} onPress={close}>
            {t("keeper.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            isDisabled={!text.trim() || text === was}
            isPending={save.isPending}
            onPress={() => void send()}
          >
            {t("keeper.save")}
          </Button>
        </>
      )}
    >
      <Lines
        id={id}
        label={t("keeper.memory.text")}
        hidden
        value={text}
        max={LONG}
        placeholder={t("keeper.memory.text_hint")}
        invalid={!!wrong}
        onChange={setText}
      />
      {wrong && (
        <span className="fielderr" role="alert">
          {wrong}
        </span>
      )}
    </Typed>
  );
}

/** «Договорились»: what one answered «Да» to, in the words of that answer, and the way back. */
export function Agreed() {
  const { t, i18n } = useTranslation();
  const { query, answer } = useNotices();
  const { faultOf, run } = useDeed();
  if (!query.data)
    return query.error ? (
      <Failed error={query.error} again={query.refetch} />
    ) : (
      <Group>
        <GrayRows />
      </Group>
    );
  const { agreed } = query.data;
  if (!agreed.length) return <RegionState state="empty" text={t("keeper.memory.no_agreed")} />;
  const undo = (id: string) =>
    run(id, async () => {
      await answer.mutateAsync({ id, word: "undo" });
      say("catalyst", t("keeper.notice.again"), t("keeper.stop"), () => answer.mutate({ id, word: "yes" }));
    });
  return (
    <Group>
      {agreed.map((n) => (
        <Row
          key={n.id}
          label={noticeText(t, n).done}
          value={n.answered_at && dayText(n.answered_at, i18n.language)}
          fault={faultOf(n.id)}
        >
          <Button size="sm" variant="outline" onPress={() => void undo(n.id)}>
            {t("keeper.notice.back")}
          </Button>
        </Row>
      ))}
    </Group>
  );
}
