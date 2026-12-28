// The version strip of a record: one sentence (the crystal's name always after the word «кристалл», a person in
// the nominative), at most two buttons and the cross «Оставить мою». Rights and the state come from the service
// (RecordView.versions); a click writes only what it names, and every write has its undo.

import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { refreshVersions, versionsApi } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { AUTHOR_SLOT, WithAuthor } from "../../ui/Author";
import { IconButton } from "../../ui/IconButton";
import { Icon, type IconName } from "../../ui/icons";
import { recordPath } from "../records/RecordLinks";
import { landOwnSaves } from "../write/afterOwnSaves";
import { Exposure, needsExposure } from "./Exposure";
import { SendVersion } from "./SendVersion";
import type { Done } from "./VersionBar";
import { Who } from "./Who";
import { shortDate, versionError } from "./words";
import "./i18n/load";
import "./versions.css";

type View = components["schemas"]["RecordView"];

const ICON: Record<string, IconName> = {
  newer: "fork",
  mine_newer: "upload",
  apart_clean: "merge",
  apart_same: "merge",
  retired: "archive",
  unknown: "fork",
  suggested_mine: "clock",
  suggested_other: "fork",
};

export function VersionStrip({
  view,
  onVersions,
  onDone,
}: {
  view: View;
  onVersions: (at?: string, step?: "merge", base?: "taken") => void;
  onDone: (done: Done) => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [asking, setAsking] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [sending, setSending] = useState(false);
  const v = view.versions;
  const o = v?.other;
  if (!v || !o) return null;
  const crystal = o.crystal.name;
  const who = AUTHOR_SLOT;
  const when = shortDate(o.at, i18n.language);
  // why the cloud record is out of use there; a replaced one names the record that took its place
  const into = o.state === "retired" ? o.into : undefined;
  const line = o.state === "retired" && o.status ? `retired_${into ? "into" : o.status}` : o.state;
  // on the cloud record's page the other side is mine: the sentence names the crystal of this page
  const text = o.mine
    ? t("versions.strip.mine", { crystal: view.crystal?.name ?? crystal })
    : o.state === "apart_same"
      ? t("versions.strip.apart_same", { who, count: o.places })
      : t(`versions.strip.${line}`, { crystal, who, when, into: AUTHOR_SLOT });
  const offline = o.connection === "offline";

  const undoBy = (by: { changeset?: string; answer?: string }) => async (): Promise<string> => {
    try {
      const r = await versionsApi.undo(by);
      return r.skipped ? t("versions.done.undone_skipped", { count: r.skipped }) : t("versions.done.undone");
    } catch (e) {
      return versionError(e, t);
    } finally {
      refreshVersions(qc, view.ref);
    }
  };

  const act = async (run: () => Promise<components["schemas"]["VersionActionResult"]>, done: string) => {
    setBusy(true);
    setFailure("");
    try {
      const r = await run();
      const undo = r.changeset_id ? { changeset: r.changeset_id } : r.answer ? { answer: r.answer } : null;
      onDone({
        text: done,
        undo: undo ? { label: t("versions.act.undo"), run: undoBy(undo) } : undefined,
      });
      refreshVersions(qc, view.ref);
      // the strip goes away: the title takes the focus
      document.getElementById("rec-title")?.focus();
    } catch (e) {
      setFailure(versionError(e, t));
      refreshVersions(qc, view.ref);
    } finally {
      setBusy(false);
    }
  };
  const reject = async () => {
    setBusy(true);
    setFailure("");
    try {
      await versionsApi.reject(view.ref);
      onDone({ text: t("versions.done.reject") });
      document.getElementById("rec-title")?.focus();
    } catch (e) {
      setFailure(versionError(e, t));
    } finally {
      setBusy(false);
      setRejecting(false);
      refreshVersions(qc, view.ref);
    }
  };
  const update = () =>
    act(async () => {
      // my save that still waits goes first: the cloud text is then not taken over it, the strip is read again
      await landOwnSaves(view.ref);
      return versionsApi.take(view.ref, o.head, view.revision_id ?? "");
    }, t("versions.done.take"));

  return (
    <section
      className="recsync vstrip"
      data-state={o.mine ? "mine" : o.state}
      aria-label={t("versions.title")}
    >
      <div className="vstrip__top">
        <p className="recsync__line vstrip__text">
          <Icon name={o.mine ? "fork" : (ICON[o.state] ?? "fork")} />
          <span>
            <WithAuthor
              text={text}
              author={into ? <Link {...recordPath(into.ref)}>«{into.label}»</Link> : <Who who={o.who} />}
            />
          </span>
        </p>
        {v.can.keep && !o.mine && (
          <IconButton
            icon="cross"
            label={t("versions.strip.keep")}
            className="vstrip__keep"
            isDisabled={busy}
            onPress={() => void act(() => versionsApi.keep(view.ref, o.head), t("versions.done.keep"))}
          />
        )}
      </div>
      {!!o.parts && <p className="recsync__line vstrip__note">{t("versions.strip.split")}</p>}
      {asking ? (
        <Exposure
          exposes={v.exposes}
          crystal={crystal}
          busy={busy}
          onCancel={() => setAsking(false)}
          onOk={() => {
            setAsking(false);
            void update();
          }}
        />
      ) : rejecting ? (
        <div className="recsync__acts">
          <span role="alert">{t("versions.strip.reject_ask")}</span>
          <Button size="sm" variant="secondary" isPending={busy} onPress={() => void reject()}>
            {t("versions.strip.reject_yes")}
          </Button>
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => setRejecting(false)}>
            {t("versions.cancel")}
          </Button>
        </div>
      ) : (
        <div className="recsync__acts">
          {o.mine && (
            <Link className="pillbtn" {...recordPath(o.ref)}>
              {t("versions.strip.open_mine")}
            </Link>
          )}
          {v.can.update && !o.mine && (
            <Button
              size="sm"
              variant="secondary"
              isPending={busy}
              onPress={() => (needsExposure(v.exposes) ? setAsking(true) : void update())}
            >
              {t("versions.strip.update")}
            </Button>
          )}
          {v.can.merge && !o.mine && (
            <Button
              size="sm"
              variant="secondary"
              isDisabled={busy}
              onPress={() => onVersions(o.head, "merge")}
            >
              {t("versions.strip.merge")}
            </Button>
          )}
          {o.state === "retired" && v.can.keep && !o.mine && (
            <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => setRejecting(true)}>
              {t("versions.strip.reject")}
            </Button>
          )}
          {o.state === "mine_newer" && v.can.send && (
            <Button
              size="sm"
              variant="secondary"
              isDisabled={busy || offline}
              onPress={() => setSending(true)}
            >
              <Icon name="upload" />
              {t("versions.strip.send")}
            </Button>
          )}
          {o.state === "suggested_mine" ? (
            <Button size="sm" variant="ghost" onPress={() => onVersions()}>
              {t("versions.strip.open")}
            </Button>
          ) : (
            v.can.compare && (
              <Button
                size="sm"
                variant="ghost"
                onPress={() => onVersions(o.mine ? (view.revision_id ?? undefined) : (o.suggested ?? o.head))}
              >
                {t("versions.strip.compare")}
              </Button>
            )
          )}
        </div>
      )}
      {offline && o.state === "mine_newer" && (
        <p className="recsync__line vstrip__note">{t("versions.send.blocked.offline")}</p>
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      {sending && (
        <SendVersion
          recordRef={view.ref}
          crystal={o.crystal}
          head={view.revision_id ?? ""}
          onClose={() => setSending(false)}
          onMerge={() => onVersions(o.head, "merge", "taken")}
          onDone={(text) => {
            onDone({ text });
            refreshVersions(qc, view.ref);
          }}
        />
      )}
    </section>
  );
}
