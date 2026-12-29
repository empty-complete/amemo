// «Отправить мою версию» (spec «Версии одной записи», «Что уходит на сервер»): who will see it, what changes for them,
// what else leaves or is named, and exactly the previewed text goes: the click carries the digest of what was shown.
// When it cannot leave, the window is only the reason and one button that helps, or closes.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { refreshVersions, type VersionChange, versionsApi, versionsQ } from "../../api/queries/versions";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { textOf } from "../../ui/textOf";
import { Window, WindowFoot } from "../../ui/Window";
import { DiffFields } from "../review/DiffFields";
import { fromServiceChanges, repeatsTitle } from "../review/diff";
import { OutgoingFile } from "../team/Outgoing";
import { versionError } from "./words";
import "./i18n/load";
import "./versions.css";

/** All the personal records the text names: the list carries at most 50; mentions_total (newer services) counts all. */
const mentionsTotal = (p: { mentions: unknown[]; mentions_total?: number | null }) =>
  Math.max(p.mentions_total ?? 0, p.mentions.length);

/** What will change there, the title said once: not again by a short text, nor by the first paragraph on both sides. */
function onceTitled(changes: VersionChange[], title: string): VersionChange[] {
  return changes.flatMap((c) => {
    if (repeatsTitle(c, changes)) return [];
    if (c.field !== "body" || !c.from || !c.to) return [c];
    const named = changes.find((x) => x.field === "label" && x.slot === c.slot);
    const from = textOf({ label: named?.from ?? title, body: c.from });
    const to = textOf({ label: named?.to ?? title, body: c.to });
    if (from === c.from || to === c.to) return [c];
    return from === to ? [] : [{ ...c, from, to }];
  });
}

export function SendVersion({
  recordRef,
  label = "",
  crystal,
  head,
  onClose,
  onDone,
  onMerge,
}: {
  recordRef: string;
  label?: string;
  crystal: { id: string; name: string };
  head: string;
  onClose: () => void;
  onDone?: (status: string) => void;
  /** Places both sides changed are open: sending waits for the merge, which this opens. */
  onMerge?: () => void;
}) {
  const version = { recordRef, crystal, head };
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const seen = useQuery(versionsQ.sendPreview(version.recordRef, version.crystal.id));
  const p = seen.data;
  // New tags have a line of their own. Keep the removed ones and the additions already in the crystal.
  const tags = new Set(p?.new_tags);
  const renamed = !!p?.changes.some((c) => c.field === "label" && c.to === label);
  const changes = fromServiceChanges(onceTitled(p?.changes ?? [], label))
    .map((c) => (c.field === "tags" ? { ...c, added: c.added?.filter((x) => !tags.has(x)) } : c))
    .filter((c) => c.field !== "tags" || c.added?.length || c.removed?.length);
  const changed = changes.length > 0 || !!p?.new_tags.length;
  const send = async () => {
    if (!p) return;
    setBusy(true);
    setFailure("");
    try {
      // the click carries the digest of what was shown: another text is refused and nothing leaves
      await versionsApi.send(version.recordRef, version.crystal.id, p.digest, version.head);
      refreshVersions(qc, version.recordRef);
      onDone?.(t("versions.done.sent"));
      onClose();
    } catch (e) {
      setFailure(versionError(e, t));
      setBusy(false);
      // the record may have a new revision: read it again, so the next click carries the new head
      refreshVersions(qc, version.recordRef);
      void seen.refetch();
    }
  };
  // the one button beside a reason: the merge, another try, or nothing to do here
  const merge = p?.blocked === "places_open" && onMerge;
  const way = merge ? "versions.send.merge" : p?.blocked === "offline" ? "region.retry" : "window.close";
  const go = () => {
    if (p?.blocked === "offline") void seen.refetch();
    else {
      onClose();
      if (merge) merge();
    }
  };
  if (p?.blocked)
    return (
      <Window
        title={t("versions.send.title")}
        describedBy={`${ids}-text`}
        onOpenChange={(open) => !open && onClose()}
      >
        <p id={`${ids}-text`} role="status">
          {t(`versions.send.blocked.${p.blocked}`)}
        </p>
        <WindowFoot>
          <Button size="sm" isPending={seen.isFetching} onPress={go}>
            {t(way)}
          </Button>
        </WindowFoot>
      </Window>
    );
  return (
    <Window
      title={t("versions.send.title")}
      describedBy={`${ids}-text`}
      busy={busy}
      onOpenChange={(open) => !open && onClose()}
    >
      {label && !renamed && <p className="vsend__record">{label}</p>}
      {seen.isPending ? (
        <RegionState state="loading" />
      ) : seen.isError || !p ? (
        <RegionState state="error" message={versionError(seen.error, t)} retry={() => seen.refetch()} />
      ) : (
        <div className="vsend">
          <p id={`${ids}-text`} className="modal__lead">
            <Icon name="warn" />
            <span>{t("versions.send.seen_by", { crystal: p.crystal.name })}</span>
          </p>
          {p.parent_proven === false && (
            <p className="crymerge__warn">
              <Icon name="warn" />
              <span>{t("versions.send.unproven")}</span>
            </p>
          )}
          {changed ? (
            <h3 className="vsend__h">{t("versions.send.changes")}</h3>
          ) : (
            <p className="vsend__note">{t("versions.send.no_changes")}</p>
          )}
          {changes.length > 0 && <DiffFields changes={changes} plainBody />}
          {p.new_tags.length > 0 && (
            <p className="vsend__note">
              {t("versions.send.new_tags", { tags: p.new_tags.map((x) => `#${x}`).join(", ") })}
            </p>
          )}
          {p.files.length > 0 && (
            <div className="vsend__files">
              <span className="vsend__note">{t("versions.send.files_title")}</span>
              <ul>
                {p.files.map((f) => (
                  <li key={f.object}>
                    <OutgoingFile f={f} className="vsend__url" />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {mentionsTotal(p) > 0 && (
            <p className="crymerge__warn">
              <Icon name="warn" />
              <span>
                {t("versions.send.mentions", { names: p.mentions.map((m) => m.label).join(", ") })}
                {mentionsTotal(p) > p.mentions.length &&
                  ` ${t("versions.send.mentions_more", { count: mentionsTotal(p) - p.mentions.length })}`}
              </span>
            </p>
          )}
          {/* with files the list «Уйдут файлы:» above already says what leaves */}
          {!p.files.length && <p className="vsend__note">{t("versions.send.only_text")}</p>}
        </div>
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <WindowFoot>
        <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
          {t("versions.cancel")}
        </Button>
        {p && (
          <Button size="sm" isPending={busy} onPress={() => void send()}>
            <Icon name="upload" />
            {t("versions.send.do")}
          </Button>
        )}
      </WindowFoot>
    </Window>
  );
}
