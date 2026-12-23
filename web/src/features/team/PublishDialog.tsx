// «Опубликовать в кристалл…» (spec 2026-12-14-amemo-crystal-sync-design, «Связи между кристаллами и публикация»):
// choose the team crystal → the service's answer about what the record refers to → only this record, the whole chain,
// or by hand → a confirmation that names how many records go and that this cannot be taken back, only copied.
// The same dialog sends my version of a record to its cloud crystal (spec «Версии одной записи», «Что уходит на
// сервер»): what changes for others, what else leaves or is named, and exactly the previewed text goes (its digest).
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { Checkbox, Dialog, Heading, Modal, ModalOverlay, Radio, RadioGroup } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi, teamQ } from "../../api/queries/team";
import { refreshVersions, versionsApi, versionsQ } from "../../api/queries/versions";
import { Icon } from "../../ui/icons";
import { PillSelect } from "../../ui/PillSelect";
import { RegionState } from "../../ui/RegionState";
import { DiffFields } from "../review/DiffFields";
import { fromServiceChanges } from "../review/diff";
import { codeOf, versionError } from "../versions/words";
import { Outgoing } from "./Outgoing";
import { publishTargets, useCrystalList } from "./state";
import "../versions/i18n/load";
import "./i18n/load";
import "./team-dialogs.css";

type Mode = "only" | "chain" | "hand";

/** «Отправить мою версию»: my record, the cloud crystal it goes to, and my current revision as shown. */
export interface VersionToSend {
  recordRef: string;
  crystal: { id: string; name: string };
  head: string;
}

export function PublishDialog({
  refs,
  label,
  onClose,
  onDone,
  version,
}: {
  refs: string[];
  /** The record's title, for the heading. */
  label: string;
  onClose: () => void;
  onDone?: (status: string) => void;
  /** Send my version of this record instead of publishing a personal one. */
  version?: VersionToSend;
}) {
  if (version) return <SendVersionDialog version={version} label={label} onClose={onClose} onDone={onDone} />;
  return <Publish refs={refs} label={label} onClose={onClose} onDone={onDone} />;
}

function SendVersionDialog({
  version,
  label,
  onClose,
  onDone,
}: {
  version: VersionToSend;
  label: string;
  onClose: () => void;
  onDone?: (status: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const seen = useQuery(versionsQ.sendPreview(version.recordRef, version.crystal.id));
  const p = seen.data;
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
      void seen.refetch();
    }
  };
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && onClose()}
      isDismissable
      className="modal-overlay"
    >
      <Modal className="modal teamdlg teamdlg--wide">
        <Dialog className="modal__in" aria-describedby={`${ids}-text`}>
          <Heading slot="title">{t("versions.send.title")}</Heading>
          {label && <p className="teamdlg__muted teamdlg__record">{label}</p>}
          {seen.isPending ? (
            <RegionState state="loading" />
          ) : seen.isError || !p ? (
            <RegionState state="error" message={versionError(seen.error, t)} retry={() => seen.refetch()} />
          ) : (
            <div id={`${ids}-text`} className="vsend">
              <h3 className="vsend__h">{t("versions.send.changes")}</h3>
              {p.changes.length ? (
                <DiffFields changes={fromServiceChanges(p.changes)} />
              ) : (
                <p className="teamdlg__muted">{t("versions.send.no_changes")}</p>
              )}
              {p.new_tags.length > 0 && (
                <p className="teamdlg__note">
                  {t("versions.send.new_tags", { tags: p.new_tags.map((x) => `#${x}`).join(", ") })}
                </p>
              )}
              {p.files.length > 0 && (
                <p className="teamdlg__note">{t("versions.send.files", { files: p.files.join(", ") })}</p>
              )}
              {p.mentions.length > 0 && (
                <p className="crymerge__warn">
                  <Icon name="warn" />
                  <span>
                    {t("versions.send.mentions", { names: p.mentions.map((m) => m.label).join(", ") })}
                  </span>
                </p>
              )}
              {p.blocked ? (
                <p className="crymerge__warn" role="status">
                  <Icon name="lock" />
                  <span>{t(`versions.send.blocked.${p.blocked}`)}</span>
                </p>
              ) : (
                <>
                  <p className="teamdlg__note">
                    {t("versions.send.only_text")} {t("versions.send.waits")}
                  </p>
                  <p className="crymerge__warn">
                    <Icon name="warn" />
                    <span>{t("versions.send.seen_by", { crystal: p.crystal.name })}</span>
                  </p>
                </>
              )}
            </div>
          )}
          {failure && (
            <p className="crymerge__error" role="alert">
              {failure}
            </p>
          )}
          <div className="crymerge__actions">
            <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
              {t("team.cancel")}
            </Button>
            <Button size="sm" isPending={busy} isDisabled={!p || !!p.blocked} onPress={() => void send()}>
              <Icon name="upload" />
              {t("versions.send.do")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

function Publish({
  refs,
  label,
  onClose,
  onDone,
}: {
  refs: string[];
  label: string;
  onClose: () => void;
  onDone?: (status: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const targets = publishTargets(useCrystalList());
  const [picked, setInto] = useState("");
  // the list of crystals may still be loading: the first team crystal until the person picks one
  const into = picked || targets[0]?.id || "";
  const [mode, setMode] = useState<Mode | null>(null);
  const [hand, setHand] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const crystal = targets.find((c) => c.id === into);
  const seen = useQuery({ ...teamQ.publishPreview(into, refs), enabled: !!into });
  const chosen = useMemo(() => [...refs, ...hand], [refs, hand]);
  // by hand: ask the service again what the chosen set still refers to
  const check = useQuery({
    ...teamQ.publishPreview(into, chosen),
    enabled: !!into && mode === "hand" && hand.size > 0,
  });
  const p = seen.data;
  const chain = p?.chain ?? [];
  const person = chain.some((r) => r.person);
  const effective: Mode | null = mode ?? (p ? (p.missing.length ? null : "only") : null);
  const missing = mode === "hand" ? (hand.size ? (check.data?.missing ?? []) : (p?.missing ?? [])) : [];
  const count =
    effective === "only" ? refs.length : effective === "chain" ? refs.length + chain.length : chosen.length;
  // the click carries the digest of the preview that was shown: a text changed since then is refused
  const digest =
    effective === "hand"
      ? hand.size
        ? check.data?.digest
        : p?.digest
      : effective === "chain"
        ? p?.digest_with_links
        : p?.digest;
  // exactly what leaves, as the preview of the records that will go built it
  const outgoing =
    effective === "hand"
      ? hand.size
        ? (check.data?.outgoing ?? [])
        : (p?.outgoing ?? []).filter((o) => refs.includes(o.record))
      : effective === "chain"
        ? (p?.outgoing ?? [])
        : (p?.outgoing ?? []).filter((o) => refs.includes(o.record));
  const refused = outgoing.some((o) => o.refused.length > 0);
  const ready =
    !!crystal &&
    !!p &&
    !!effective &&
    !!digest &&
    !refused &&
    !(effective === "chain" && person) &&
    !(
      effective === "hand" &&
      (missing.length > 0 ||
        check.isFetching ||
        [...hand].some((r) => chain.find((c) => c.ref === r)?.person))
    );

  const publish = async () => {
    if (!crystal || !effective || !digest) return;
    setBusy(true);
    setFailure("");
    try {
      const done = await remoteApi.publish(
        crystal.id,
        effective === "hand" ? chosen : refs,
        effective === "chain",
        digest,
      );
      refreshTeam(qc);
      onDone?.(t("team.publish.done", { count: done.published.length }));
      onClose();
    } catch (e) {
      if (codeOf(e) === "version_moved") {
        // a text changed since the preview: nothing left; read what would leave now and show it again
        setFailure(t("team.publish.out.moved"));
        void seen.refetch();
        if (effective === "hand" && hand.size) void check.refetch();
      } else setFailure(errorText(e, t("region.offline")));
      setBusy(false);
    }
  };

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && onClose()}
      isDismissable
      className="modal-overlay"
    >
      <Modal className="modal teamdlg teamdlg--wide">
        <Dialog className="modal__in" aria-describedby={`${ids}-text`}>
          <Heading slot="title">{t("team.publish.title")}</Heading>
          <p className="teamdlg__muted teamdlg__record">{label}</p>
          {targets.length > 1 && (
            <div className="crymerge__target">
              <span>{t("team.publish.crystal")}</span>
              <PillSelect
                label={t("team.publish.crystal")}
                value={into}
                onChange={(v) => {
                  setInto(v);
                  setMode(null);
                  setHand(new Set());
                  setConfirming(false);
                }}
              >
                {targets.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </PillSelect>
            </div>
          )}
          {seen.isPending ? (
            <p className="teamdlg__note" id={`${ids}-text`}>
              {t("team.publish.loading")}
            </p>
          ) : seen.isError || !p ? (
            <RegionState
              state="error"
              message={errorText(seen.error, t("region.offline"))}
              retry={() => seen.refetch()}
            />
          ) : confirming ? (
            <div id={`${ids}-text`} className="teamdlg__confirm">
              <p>{t("team.publish.confirm", { count, crystal: crystal?.name ?? "" })}</p>
              <p className="crymerge__warn">
                <Icon name="warn" />
                <span>{t("team.publish.final")}</span>
              </p>
              <Outgoing items={outgoing} />
            </div>
          ) : p.missing.length === 0 ? (
            <p id={`${ids}-text`} className="teamdlg__muted">
              {t("team.publish.none")}
            </p>
          ) : (
            <>
              <p id={`${ids}-text`} className="teamdlg__muted">
                {t("team.publish.refers", { count: p.missing.length })}
              </p>
              <RadioGroup
                aria-label={t("team.publish.title")}
                className="crymove__list"
                value={mode ?? ""}
                onChange={(v) => setMode(v as Mode)}
              >
                <Radio value="only" className="crymove__opt" isDisabled>
                  {({ isSelected }) => (
                    <>
                      <span className="crymove__name">{t("team.publish.only")}</span>
                      {isSelected && <Icon name="check" />}
                    </>
                  )}
                </Radio>
                <p className="teamdlg__note teamdlg__inset">{t("team.publish.only_off")}</p>
                <Radio value="chain" className="crymove__opt" isDisabled={person}>
                  {({ isSelected }) => (
                    <>
                      <span className="crymove__name">
                        {t("team.publish.chain")} ({refs.length + chain.length})
                      </span>
                      {isSelected && <Icon name="check" />}
                    </>
                  )}
                </Radio>
                <Radio value="hand" className="crymove__opt">
                  {({ isSelected }) => (
                    <>
                      <span className="crymove__name">{t("team.publish.hand")}</span>
                      {isSelected && <Icon name="check" />}
                    </>
                  )}
                </Radio>
              </RadioGroup>
              <ul className="teampub__chain" aria-label={t("team.publish.chain")}>
                {chain.map((r) => (
                  <li key={r.ref}>
                    {mode === "hand" ? (
                      <Checkbox
                        className="teampub__pick"
                        isDisabled={r.person}
                        isSelected={hand.has(r.ref)}
                        onChange={(on) =>
                          setHand((x) => {
                            const next = new Set(x);
                            if (on) next.add(r.ref);
                            else next.delete(r.ref);
                            return next;
                          })
                        }
                      >
                        <span className="teampub__box" aria-hidden="true">
                          {hand.has(r.ref) && <Icon name="check" size={12} />}
                        </span>
                        <span>{r.label || r.ref}</span>
                      </Checkbox>
                    ) : (
                      <span>{r.label || r.ref}</span>
                    )}
                    {r.person && <span className="teampub__person">{t("team.publish.person")}</span>}
                  </li>
                ))}
              </ul>
              {person && (
                <p className="crymerge__warn">
                  <Icon name="warn" />
                  <span>{t("team.publish.person_block")}</span>
                </p>
              )}
              {mode === "hand" && missing.length > 0 && (
                <p className="crymerge__warn" role="status">
                  <Icon name="warn" />
                  <span>{t("team.publish.missing", { count: missing.length })}</span>
                </p>
              )}
            </>
          )}
          {/* a record that may not leave says why before anything is confirmed */}
          {!confirming && refused && <Outgoing items={outgoing.filter((o) => o.refused.length > 0)} />}
          {failure && (
            <p className="crymerge__error" role="alert">
              {failure}
            </p>
          )}
          <div className="crymerge__actions">
            <Button
              size="sm"
              variant="ghost"
              onPress={confirming ? () => setConfirming(false) : onClose}
              isDisabled={busy}
            >
              {t("team.cancel")}
            </Button>
            {confirming ? (
              <Button size="sm" isPending={busy} isDisabled={!ready} onPress={() => void publish()}>
                {t("team.publish.do")} ({count})
              </Button>
            ) : (
              <Button size="sm" isDisabled={!ready} onPress={() => setConfirming(true)}>
                {t("team.publish.do")}…
              </Button>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
