// «Опубликовать в кристалл…» (spec 2026-12-14-amemo-crystal-sync-design, «Связи между кристаллами и публикация»):
// choose the team crystal → the service's answer about what the record refers to → only this record, the whole chain,
// or by hand → a confirmation that names how many records go and that this cannot be taken back, only copied.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { Checkbox, Dialog, Heading, Modal, ModalOverlay, Radio, RadioGroup } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi, teamQ } from "../../api/queries/team";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Outgoing } from "./Outgoing";
import { PublishDocuments } from "./PublishDocuments";
import { PublishFiles } from "./PublishFiles";
import { PublishThere, thereOf } from "./PublishThere";
import { publishTargets, useCrystalList } from "./state";
import "./i18n/load";
import "./team-dialogs.css";

type Mode = "only" | "chain" | "hand";

export function PublishDialog({
  refs,
  label,
  held,
  onClose,
  onDone,
}: {
  refs: string[];
  /** The record's title, for the heading. */
  label: string;
  /** The cloud crystals that hold a version of the record already (net-2): not offered. */
  held?: readonly string[];
  onClose: () => void;
  onDone?: (status: string) => void;
}) {
  return <Publish refs={refs} label={label} held={held} onClose={onClose} onDone={onDone} />;
}

function Publish({
  refs,
  label,
  held,
  onClose,
  onDone,
}: {
  refs: string[];
  label: string;
  held?: readonly string[];
  onClose: () => void;
  onDone?: (status: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const targets = publishTargets(useCrystalList(), held);
  const [picked, setInto] = useState("");
  // the list of crystals may still be loading: the first team crystal until the person picks one
  const into = picked || targets[0]?.id || "";
  const [mode, setMode] = useState<Mode | null>(null);
  const [hand, setHand] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // the mark (net-2): ticked; unticked, the records leave without same
  const [mark, setMark] = useState(true);
  // the ticks «Отправить файл» (lit-31): a document goes only with its own tick, off; the preview and the click
  // carry the same map, so the digest is the one of what was shown
  const [send, setSend] = useState<Record<string, boolean>>({});
  const files = Object.keys(send).length ? send : undefined;
  const crystal = targets.find((c) => c.id === into);
  const seen = useQuery({
    ...teamQ.publishPreview(into, refs, files),
    enabled: !!into,
    placeholderData: (prev) => prev,
  });
  const chosen = useMemo(() => [...refs, ...hand], [refs, hand]);
  // by hand: ask the service again what the chosen set still refers to
  const check = useQuery({
    ...teamQ.publishPreview(into, chosen, files),
    enabled: !!into && mode === "hand" && hand.size > 0,
  });
  const p = seen.data;
  // net-2: records whose version is there already go by «Отправить версию», the others are published
  const there = thereOf(p, seen.error);
  const going = refs.filter((r) => !there.some((x) => x.ref === r));
  const chain = p?.chain ?? [];
  const person = chain.some((r) => r.person);
  const effective: Mode | null = mode ?? (p ? (p.missing.length ? null : "only") : null);
  const missing = mode === "hand" ? (hand.size ? (check.data?.missing ?? []) : (p?.missing ?? [])) : [];
  const count =
    effective === "only" ? going.length : effective === "chain" ? going.length + chain.length : chosen.length;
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
        ? (p?.outgoing ?? []).filter((o) => !o.document)
        : (p?.outgoing ?? []).filter((o) => refs.includes(o.record));
  // cited cards leave as copies: the same choice of preview as the digest
  const documents =
    effective === "hand" && hand.size
      ? (check.data?.documents ?? [])
      : effective === "chain"
        ? (p?.documents ?? [])
        : (p?.documents ?? []).filter((d) => !d.chain);
  // links whose other end stays where it is: they stay at home for good, the window names them
  const homeLinks =
    effective === "hand" && hand.size
      ? (check.data?.home_links ?? [])
      : effective === "chain"
        ? (p?.home_links ?? [])
        : (p?.home_links ?? []).filter((l) => !l.chain);
  const refused = outgoing.some((o) => o.refused.length > 0);
  const ready =
    going.length > 0 &&
    !!crystal &&
    !!p &&
    !!effective &&
    !!digest &&
    !seen.isFetching &&
    !refused &&
    !(effective === "chain" && person) &&
    !(
      effective === "hand" &&
      (missing.length > 0 ||
        check.isFetching ||
        [...hand].some((r) => chain.find((c) => c.ref === r)?.person))
    );

  const marked = [...new Set((p?.records ?? []).flatMap((r) => r.same ?? []))];
  // a record carries a mark whenever the field is there, also with no crystal name: the box is shown then too
  const marking = (p?.records ?? []).some((r) => r.same !== undefined);

  const publish = async () => {
    if (!crystal || !effective || !digest) return;
    setBusy(true);
    setFailure("");
    try {
      const done = await remoteApi.publish(
        crystal.id,
        (effective === "hand" ? chosen : refs).filter((r) => !there.some((x) => x.ref === r)),
        effective === "chain",
        digest,
        mark,
        files,
      );
      refreshTeam(qc);
      onDone?.(t("team.publish.done", { count: done.published.length + (done.documents?.length ?? 0) }));
      onClose();
    } catch (e) {
      if ((e as { code?: string } | null)?.code === "version_moved") {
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
              <Select
                look="pill"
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
              </Select>
            </div>
          )}
          {seen.isPending ? (
            <p className="teamdlg__note" id={`${ids}-text`}>
              {t("team.publish.loading")}
            </p>
          ) : seen.isError && there.length ? (
            <PublishThere items={there} onLeave={onClose} />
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
              <Outgoing items={outgoing.filter((o) => !o.document)} />
              {homeLinks.length > 0 && (
                <>
                  <p className="teamdlg__note">{t("team.publish.home_links", { count: homeLinks.length })}</p>
                  <ul
                    className="teampub__chain"
                    aria-label={t("team.publish.home_links", { count: homeLinks.length })}
                  >
                    {homeLinks.map((l) => (
                      <li key={`${l.ref} ${l.target}`}>{l.label || l.target}</li>
                    ))}
                  </ul>
                </>
              )}
              <PublishFiles
                shown={!!p.server_files}
                items={
                  effective === "hand" && hand.size
                    ? (check.data?.outgoing ?? [])
                    : effective === "chain"
                      ? (p.outgoing ?? [])
                      : (p.outgoing ?? []).filter(
                          (o) =>
                            refs.includes(o.record) ||
                            (o.document && documents.some((d) => d.ref === o.record)),
                        )
                }
                busy={seen.isFetching || check.isFetching}
                onChange={(digests, on) =>
                  setSend((was) => ({ ...was, ...Object.fromEntries(digests.map((d) => [d, on])) }))
                }
              />
              <PublishDocuments
                documents={documents}
                already={(effective === "hand" && hand.size ? check.data : p)?.already_there?.length ?? 0}
                server={p.server_cards}
                items={(effective === "hand" && hand.size
                  ? (check.data?.outgoing ?? [])
                  : (p.outgoing ?? [])
                ).filter((o) => o.document)}
              />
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
          {p && <PublishThere items={there} onLeave={onClose} />}
          {p?.mark && marking && (
            <Checkbox className="teampub__pick" isSelected={mark} onChange={setMark}>
              <span className="teampub__box" aria-hidden="true">
                {mark && <Icon name="check" size={12} />}
              </span>
              <span>{t("team.publish.mark", { crystal: marked.join(", ") })}</span>
            </Checkbox>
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
