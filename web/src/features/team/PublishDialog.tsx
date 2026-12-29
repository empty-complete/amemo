// Publish the full chain the service previews. Only the press under the list sends its digest and file choices.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshTeam, remoteApi, teamQ } from "../../api/queries/team";
import { Check } from "../../ui/Check";
import { Sign } from "../../ui/InfoTip";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { Fault, Row } from "../settings/Row";
import { landOwnSaves } from "../write/afterOwnSaves";
import { Outgoing } from "./Outgoing";
import { PublishDocuments } from "./PublishDocuments";
import { PublishFiles } from "./PublishFiles";
import { PublishThere, thereOf, useVersions } from "./PublishThere";
import { publishTargets, useCrystalList } from "./state";
import "./i18n/load";
import "./team-dialogs.css";

export function PublishDialog({
  refs,
  label,
  held,
  into: first = "",
  onClose,
  onDone,
}: {
  refs: string[];
  /** The record's title while the list loads. */
  label: string;
  /** The cloud crystals that hold a version of the record already (net-2): not offered. */
  held?: readonly string[];
  /** The crystal chosen before the window opened; another one can be chosen in it. */
  into?: string;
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
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // the mark (net-2): ticked; unticked, the records leave without same
  const [mark, setMark] = useState(true);
  // The file ticks (lit-31): the preview and the click carry the same choices.
  const [send, setSend] = useState<Record<string, boolean>>({});
  const files = Object.keys(send).length ? send : undefined;
  const crystal = targets.find((c) => c.id === into);
  const seen = useQuery({
    ...teamQ.publishPreview(into, refs, files),
    enabled: !!into,
    placeholderData: (prev, query) => (query?.queryKey[1] === into ? prev : undefined),
  });
  const p = seen.isError ? undefined : seen.data;
  const there = thereOf(p, seen.error);
  // A chosen card can match the same work without having a paired version yet (lit-32).
  const cards = (p?.already_there ?? []).filter((c) => refs.includes(c.ref));
  const heldRefs = new Set([...there, ...cards].map((r) => r.ref));
  const going = refs.filter((r) => !heldRefs.has(r));
  const outgoing = p?.outgoing ?? [];
  const hasOutgoing = outgoing.length > 0 && going.length > 0;
  // the record is there and nothing else leaves: to send its version is all there is to do
  const version = hasOutgoing || there.length !== 1 ? undefined : there[0];
  const toVersions = useVersions(onClose);
  const ticks = !!p?.server_files;
  const homeLinks = p?.home_links ?? [];
  const chain = p?.chain ?? [];
  const records = [...(p?.records ?? []), ...chain];
  const person = chain.some((r) => r.person);
  const digest = p?.digest_with_links;
  const listed = new Set(outgoing.map((o) => o.record));
  const ready =
    hasOutgoing &&
    !!crystal &&
    !!digest &&
    !seen.isFetching &&
    !seen.isPlaceholderData &&
    !person &&
    !outgoing.some((o) => o.refused.length) &&
    going.every((ref) => listed.has(ref)) &&
    chain.every((r) => listed.has(r.ref));

  // A record can carry a mark even if the previous crystal has no name.
  const marked = [...new Set(records.flatMap((r) => r.same ?? []))];
  const marking = records.some((r) => r.same !== undefined);

  const publish = async () => {
    if (!ready || !crystal || !digest || busy) return;
    setBusy(true);
    setFailure("");
    try {
      // A pending edit changes the digest. The service then refuses the press and we show the new list.
      for (const ref of [...going, ...chain.map((r) => r.ref)]) await landOwnSaves(ref);
      const done = await remoteApi.publish(crystal.id, going, true, digest, mark, files);
      refreshTeam(qc);
      onDone?.(t("team.publish.done", { count: done.published.length + (done.documents?.length ?? 0) }));
      onClose();
    } catch (e) {
      if ((e as { code?: string } | null)?.code === "version_moved") {
        // a text changed since the preview: nothing left; read what would leave now and show it again
        setFailure(t("team.publish.out.moved"));
        void seen.refetch();
      } else setFailure(errorText(e, t("region.offline")));
      setBusy(false);
    }
  };

  return (
    <Window
      title={crystal ? t("team.publish.title", { crystal: crystal.name }) : t("team.publish.do")}
      describedBy={seen.isPending || hasOutgoing ? `${ids}-text` : undefined}
      busy={busy}
      onOpenChange={(open) => !open && onClose()}
    >
      {!outgoing.length && !heldRefs.size && <p className="teamdlg__muted teamdlg__record">{label}</p>}
      {targets.length > 1 && (
        <Row label={t("team.publish.crystal")}>
          <Select
            label={t("team.publish.crystal")}
            value={into}
            disabled={busy}
            onChange={(v) => {
              setInto(v);
              setSend({});
              setFailure("");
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
      ) : seen.isError || !p ? (
        !there.length && <PreviewError error={seen.error} retry={() => void seen.refetch()} />
      ) : hasOutgoing || homeLinks.length > 0 ? (
        <div className="teamdlg__confirm">
          {hasOutgoing && (
            <p id={`${ids}-text`} className="modal__lead">
              <Sign tone="warning" />
              <span>{t("team.publish.seen", { crystal: crystal?.name ?? "" })}</span>
            </p>
          )}
          {outgoing.length > 0 && (
            <div>
              <Outgoing items={outgoing.filter((o) => !o.document)} records={records} ticks={ticks} />
              <PublishDocuments
                documents={p.documents ?? []}
                server={p.server_cards}
                items={outgoing.filter((o) => o.document)}
                ticks={ticks}
              />
            </div>
          )}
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
            shown={ticks}
            items={outgoing}
            busy={busy || seen.isFetching}
            onChange={(digests, on) =>
              setSend((was) => ({ ...was, ...Object.fromEntries(digests.map((d) => [d, on])) }))
            }
          />
        </div>
      ) : null}
      <PublishThere items={there} cards={cards} alone={!!version} busy={busy} onVersions={toVersions} />
      {hasOutgoing && p?.mark && marking && (
        <Check checked={mark} disabled={busy} onChange={setMark}>
          {t("team.publish.mark", { crystal: marked.join(", ") })}
        </Check>
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <WindowFoot>
        {person && (
          <p className="teamdlg__why" role="status">
            {t("team.publish.person_block")}
          </p>
        )}
        <Button size="sm" variant="ghost" onPress={onClose} isDisabled={busy}>
          {t(p && !hasOutgoing && !version ? "window.close" : "team.cancel")}
        </Button>
        {version && (
          <Button size="sm" isDisabled={busy} onPress={() => toVersions(version.ref)}>
            {t("team.publish.send_version")}
          </Button>
        )}
        {hasOutgoing && (
          <Button size="sm" isPending={busy} isDisabled={!ready} onPress={() => void publish()}>
            {outgoing.length > 1 ? t("team.publish.count", { count: outgoing.length }) : t("team.publish.do")}
          </Button>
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
