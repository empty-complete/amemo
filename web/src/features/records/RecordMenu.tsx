// The menu of one record, in a list or among search results. The list also uses its actions for a selection.
import { Button, Dropdown, Label } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { openBeside } from "../../app/tabs/deeds";
import { markAt, recordMark } from "../../app/tabs/names";
import type { Deed } from "../../ui/ChoiceBar";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { useFamily } from "../../ui/useFamily";
import { useCrystal } from "../crystals/choice";
import { recordPath } from "../record/ref";
import { writeGate } from "../team/state";
import { failed, remark } from "../write/submitQueue";
import { putAway } from "./listActions";
import { away, type Summary } from "./listRows";

const RecordMenuWindows = lazy(() => import("./RecordMenuWindows"));

function RowMenu({ deeds, disabled }: { deeds: Deed[]; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <Dropdown>
      <Tip text={t("record.more")}>
        <Button isIconOnly isDisabled={disabled} size="sm" variant="ghost" aria-label={t("record.more")}>
          <Icon name="more" />
        </Button>
      </Tip>
      <Dropdown.Popover>
        <Dropdown.Menu onAction={(key) => deeds.find((d) => d.id === key)?.run()}>
          {deeds.map((d) => (
            <Dropdown.Item key={d.id} id={d.id} textValue={d.label}>
              <Label>{d.label}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

type Target = Pick<Summary, "ref" | "label" | "crystal" | "status" | "folder"> & { kind_or_class?: string };
export type WindowChoice = { mode: "tag" | "folder"; rows: Target[] };

export function useRecordMenu({
  scope,
  crystal,
  onlyAway = false,
  finish,
  restore,
  batch,
}: {
  scope: string;
  crystal?: string;
  onlyAway?: boolean;
  finish: (removed?: string) => void;
  restore?: () => void;
  batch?: (rows: Target[], own: boolean) => Deed[];
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const family = useFamily();
  const qc = useQueryClient();
  const { crystals, ready } = useCrystal();
  const { data: session } = useQuery(q.session());
  const person = !!session?.can_write && session.agent.startsWith("person:");
  const [dialog, open] = useState<WindowChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const current = useRef(scope);
  current.current = scope;
  const action = {
    qc,
    t,
    restore: () => {
      if (current.current === scope) restore?.();
    },
    finish: (removed?: string) => {
      if (current.current !== scope) return;
      open(null);
      finish(removed);
    },
  };
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  const readOnly = new Set(crystals.filter((c) => writeGate(c.remote).read).map((c) => c.id));
  const writable = (r: Target) => !readOnly.has(r.crystal?.id ?? crystal ?? "");
  const deeds = (records: Target[], single = false): Deed[] => {
    const refs = records.map((r) => r.ref);
    const own = ready && records.every((r) => crystals.some((c) => c.id === r.crystal?.id && !c.remote));
    const canEdit = person && ready && records.every(writable);
    const local = person && session?.local && !session.role && own;
    const out = records.length ? records.every(away) : onlyAway;
    const change = () =>
      void run(() =>
        putAway(refs, out, { ...action, finish: () => action.finish(single ? refs[0] : undefined) }),
      );
    if (out) {
      const label = t(single ? "recordList.bringOne" : "recordList.bring");
      return local ? [{ id: "back", label, run: change }] : [];
    }
    if (records.some(away)) return [];
    const result: Deed[] = [];
    if (canEdit && !session?.off?.includes("folders_move")) {
      result.push({
        id: "folder",
        label: t("select.move"),
        run: () => {
          const first = records[0];
          // A search hit has no folder. Ask only when the person wants to move it.
          if (single && first && !("folder" in first)) {
            void run(async () => {
              const view = await qc.fetchQuery({ ...q.record(first.ref), staleTime: 0 });
              if (current.current === scope)
                open({
                  mode: "folder",
                  rows: [{ ...first, folder: view.folder, crystal: view.crystal ?? first.crystal }],
                });
            });
          } else {
            const here = crystals.find((c) => c.id === crystal);
            const rows = records.map((r) => (r.crystal || !here ? r : { ...r, crystal: here }));
            open({ mode: "folder", rows });
          }
        },
      });
    }
    if (canEdit && !session?.off?.includes("write")) {
      result.push({
        id: "tag",
        label: t("recordList.tag"),
        run: () => open({ mode: "tag", rows: records }),
      });
    }
    if (!single && batch) result.push(...batch(records, own));
    if (local) {
      result.push({
        id: "put",
        label: t(single ? "recordList.putOne" : "recordList.put"),
        run: change,
      });
    }
    return result;
  };
  const forRow = (r: Target): Deed[] => {
    const path = () => router.buildLocation(recordPath(r.ref)).publicHref;
    const kind = r.kind_or_class;
    return [
      {
        id: "open",
        label: t("tabs.open_beside"),
        run: () => {
          const mark = kind ? recordMark(kind, family(kind)) : markAt(path());
          openBeside(path(), { name: r.label, mark });
        },
      },
      {
        id: "copy",
        label: t("record.copy_ref"),
        run: async () => {
          try {
            await navigator.clipboard.writeText(new URL(path(), location.href).href);
            remark(t("recordList.copied"));
          } catch {
            failed(t("record.copy_failed"));
          }
        },
      },
      ...deeds([r], true),
    ];
  };
  const windows = (
    <Suspense fallback={null}>
      <Leaving>
        {dialog && (
          <RecordMenuWindows
            dialog={dialog}
            busy={busy}
            action={action}
            run={run}
            close={() => open((now) => (now === dialog ? null : now))}
          />
        )}
      </Leaving>
    </Suspense>
  );
  const review = person && !session?.off?.includes("review");
  const menu = (r: Target, disabled?: boolean) => <RowMenu deeds={forRow(r)} disabled={disabled} />;
  return { menu, windows, dialog, busy, deeds, writable, review, person };
}
