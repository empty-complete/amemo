// «Опубликовать в кристалл…» (spec 2026-12-14-amemo-crystal-sync-design, «Связи между кристаллами и публикация»):
// choose the cloud crystal → the service's answer about what the record refers to → with the linked records or by
// hand → a last step that says who will see it and that it cannot be taken back, and lists what leaves. The number on
// the button is the number of what leaves: records and copies of cards. Nothing is chosen beforehand, and a button
// that does not work says why beside it.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi, teamQ } from "../../api/queries/team";
import { Check } from "../../ui/Check";
import { Icon } from "../../ui/icons";
import { Radios } from "../../ui/Radios";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { Fault, Row } from "../settings/Row";
import { landOwnSaves } from "../write/afterOwnSaves";
import { firstNames } from "./names";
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
  into,
  onClose,
  onDone,
}: {
  refs: string[];
  /** The record's title, for the heading. */
  label: string;
  /** The cloud crystals that hold a version of the record already (net-2): not offered. */
  held?: readonly string[];
  /** The crystal chosen before the window opened; another one can be chosen in it. */
  into?: string;
  onClose: () => void;
  onDone?: (status: string) => void;
}) {
  return <Publish refs={refs} label={label} held={held} first={into} onClose={onClose} onDone={onDone} />;
}

function Publish({
  refs,
  label,
  held,
  first = "",
  onClose,
  onDone,
}: {
  refs: string[];
  label: string;
  held?: readonly string[];
  first?: string;
  onClose: () => void;
  onDone?: (status: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const targets = publishTargets(useCrystalList(), held);
  const [picked, setInto] = useState(first);
  // the list of crystals may still be loading: the first team crystal until the person picks one
  const into = picked || targets[0]?.id || "";
  const [mode, setMode] = useState<Mode | null>(null);
  const [hand, setHand] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // the mark (net-2): ticked; unticked, the records leave without same
  const [mark, setMark] = useState(true);
  // the ticks «Отправить» of the files (lit-31): a document goes only with its own tick, off; the preview and the click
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
  const linked = chain.map((r) => r.label || r.ref);
  const person = chain.some((r) => r.person);
  // nothing personal is chosen without a press: with personal references neither choice is taken at first. A record
  // about a person among them stops the publishing: a chosen record takes along everything it refers to
  const effective: Mode | null = mode ?? (p ? (p.missing.length ? null : "only") : null);
  const missing = mode === "hand" ? (hand.size ? (check.data?.missing ?? []) : (p?.missing ?? [])) : [];
  // the click carries the digest of the preview that was shown: a text changed since then is refused
  const digest =
    effective === "hand"
      ? hand.size
        ? check.data?.digest
        : p?.digest
      : effective === "chain"
        ? p?.digest_with_links
        : p?.digest;
  // cited cards leave as copies: the same choice of preview as the digest
  const documents =
    effective === "hand" && hand.size
      ? (check.data?.documents ?? [])
      : effective === "chain"
        ? (p?.documents ?? [])
        : (p?.documents ?? []).filter((d) => !d.chain);
  // exactly what leaves, records and copies of cards, as the preview of the records that will go built it
  const outgoing =
    effective === "hand" && hand.size
      ? (check.data?.outgoing ?? [])
      : effective === "chain"
        ? (p?.outgoing ?? [])
        : (p?.outgoing ?? []).filter(
            (o) => refs.includes(o.record) || (o.document && documents.some((d) => d.ref === o.record)),
          );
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
    !person &&
    !(effective === "hand" && (missing.length > 0 || check.isFetching));
  // the service did not answer about the chosen set: said with «Повторить», the button has nothing to send yet
  const unchecked = effective === "hand" && hand.size > 0 && check.isError && !seen.isError;
  // why the button does not work: beside it, not above
  let why = "";
  if (p && person) why = t("team.publish.person_block");
  else if (p && !effective) why = t("team.publish.choose");
  else if (missing.length && !check.isFetching) why = t("team.publish.missing", { count: missing.length });

  const marked = [...new Set((p?.records ?? []).flatMap((r) => r.same ?? []))];
  // a record carries a mark whenever the field is there, also with no crystal name: the box is shown then too
  const marking = (p?.records ?? []).some((r) => r.same !== undefined);

  const publish = async () => {
    if (!crystal || !effective || !digest) return;
    setBusy(true);
    setFailure("");
    const own = (effective === "hand" ? chosen : refs).filter((r) => !there.some((x) => x.ref === r));
    const along = effective === "chain" ? chain.map((r) => r.ref) : [];
    try {
      // one's own waiting text goes into the record while nobody else sees it: then the digest is another, and what
      // leaves is shown once more
      for (const ref of [...own, ...along]) await landOwnSaves(ref);
      const done = await remoteApi.publish(crystal.id, own, effective === "chain", digest, mark, files);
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
    <Window
      title={t("team.publish.title")}
      describedBy={`${ids}-text`}
      busy={busy}
      onOpenChange={(open) => !open && onClose()}
    >
      {/* the confirmation names each record that leaves: the title is not said twice */}
      {!(confirming && outgoing.length > 0) && <p className="teamdlg__muted teamdlg__record">{label}</p>}
      {targets.length > 1 && (
        <Row label={t("team.publish.crystal")}>
          <Select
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
        </Row>
      )}
      {seen.isPending ? (
        <p className="teamdlg__note" id={`${ids}-text`}>
          {t("team.publish.loading")}
        </p>
      ) : seen.isError && there.length ? (
        <PublishThere items={there} onLeave={onClose} />
      ) : seen.isError || !p ? (
        <PreviewError error={seen.error} retry={() => void seen.refetch()} />
      ) : confirming ? (
        <div className="teamdlg__confirm">
          <p id={`${ids}-text`} className="modal__lead">
            <Icon name="warn" />
            <span>{t("team.publish.seen", { crystal: crystal?.name ?? "" })}</span>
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
            items={outgoing}
            busy={seen.isFetching || check.isFetching}
            onChange={(digests, on) =>
              setSend((was) => ({ ...was, ...Object.fromEntries(digests.map((d) => [d, on])) }))
            }
          />
          <PublishDocuments
            documents={documents}
            already={(effective === "hand" && hand.size ? check.data : p)?.already_there?.length ?? 0}
            server={p.server_cards}
            items={outgoing.filter((o) => o.document)}
          />
        </div>
      ) : p.missing.length === 0 ? (
        <p id={`${ids}-text`} className="teamdlg__muted">
          {t("team.publish.none")}
        </p>
      ) : (
        <>
          {person ? (
            <ul className="teampub__chain">
              {chain
                .filter((r) => r.person)
                .map((r) => (
                  <li key={r.ref}>{r.label || r.ref}</li>
                ))}
            </ul>
          ) : (
            <Radios
              label={t("team.publish.title")}
              value={mode}
              onChange={setMode}
              options={[
                {
                  value: "chain",
                  label: t("team.publish.with", { count: chain.length }),
                  detail: firstNames(t, linked),
                },
                { value: "hand", label: t("team.publish.hand") },
              ]}
            />
          )}
          {mode === "hand" && (
            <ul className="teampub__chain" aria-label={t("team.publish.hand")}>
              {chain.map((r) => (
                <li key={r.ref}>
                  <Check
                    className="teampub__pick"
                    checked={hand.has(r.ref)}
                    onChange={(on) =>
                      setHand((x) => {
                        const next = new Set(x);
                        if (on) next.add(r.ref);
                        else next.delete(r.ref);
                        return next;
                      })
                    }
                  >
                    {r.label || r.ref}
                  </Check>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {p && <PublishThere items={there} onLeave={onClose} />}
      {p?.mark && marking && (
        <Check className="teampub__pick" checked={mark} onChange={setMark}>
          {t("team.publish.mark", { crystal: marked.join(", ") })}
        </Check>
      )}
      {/* a record that may not leave says why before anything is confirmed */}
      {!confirming && refused && <Outgoing items={outgoing.filter((o) => o.refused.length > 0)} />}
      {unchecked && (
        <PreviewError error={check.error} retry={() => void check.refetch()} />
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <WindowFoot>
        {why && !confirming && (
          <p id={`${ids}-text`} className="teamdlg__why" role="status">
            {why}
          </p>
        )}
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
            {t("team.publish.do")} ({outgoing.length})
          </Button>
        ) : (
          p && (
            <Button size="sm" isDisabled={!ready} onPress={() => setConfirming(true)}>
              {t("team.publish.do")}…
            </Button>
          )
        )}
      </WindowFoot>
    </Window>
  );
}


function PreviewError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="settings__row" role="alert">
      <span className="settings__label">
        <Fault>{errorText(error, t("region.offline"))}</Fault>
      </span>
      <span className="settings__ctl">
        <Button size="sm" variant="outline" onPress={retry}>
          {t("region.retry")}
        </Button>
      </span>
    </div>
  );
}
