// A link, code or key is sent once. Copying the address does not count as copying the key.
import { Button } from "@heroui/react";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import type { TeamInvitationMade } from "../../api/queries/team";
import type { TeamAgentToken, TeamInvitesApi } from "../../api/queries/teamInvites";
import { formatDate } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Window, WindowFoot } from "../../ui/Window";
import { Fault, Group, Row } from "../settings/Row";
import { limitError } from "./Invites";
import { roleName, teamError } from "./words";
import "../settings/i18n/load";

function Issued({
  title,
  label,
  secret,
  info,
  lost,
  address,
  children,
  onClose,
}: {
  title: string;
  label: string;
  secret: string;
  info: string;
  lost: string;
  address?: string;
  children?: ReactNode;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [discard, ask] = useState(false);
  const [message, say] = useState("");
  const [failure, fail] = useState("");
  const close = () => (copied || discard ? onClose() : ask(true));
  const copy = async (key: boolean) => {
    try {
      await navigator.clipboard.writeText(key ? secret : (address ?? ""));
      if (key) setCopied(true);
      fail("");
      say(t(key ? "team.section.copied" : "team.section.address_copied"));
    } catch {
      say("");
      fail(t("record.copy_failed"));
    }
  };
  return (
    <Window title={title} onOpenChange={(open) => !open && (discard ? ask(false) : close())}>
      {discard ? (
        <p>{lost}</p>
      ) : (
        <Group>
          {address && (
            <Row label={t("team.section.mcp")} value={address}>
              <IconButton
                icon="copy"
                label={t("team.section.copy_address")}
                onPress={() => void copy(false)}
              />
            </Row>
          )}
          <Row
            long
            tone="warning"
            label={label}
            info={info}
            value={<code className="teammade__value">{secret}</code>}
          >
            <IconButton icon="copy" label={t("team.section.copy")} onPress={() => void copy(true)} />
          </Row>
          {children}
          {message && <span role="status">{message}</span>}
          {failure && <Fault role="alert">{failure}</Fault>}
        </Group>
      )}
      <WindowFoot>
        {discard && (
          <Button size="sm" variant="outline" onPress={() => ask(false)}>
            {t("nav.back")}
          </Button>
        )}
        <Button size="sm" variant={discard ? "danger" : "primary"} onPress={close}>
          {t(discard ? "window.close" : "team.section.finish")}
        </Button>
      </WindowFoot>
    </Window>
  );
}

export function LinkWindow({
  title,
  made,
  note,
  onClose,
}: {
  title: string;
  made: TeamInvitationMade;
  note?: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const role = made.readmit ?? made.role;
  return (
    <Issued
      title={title}
      label={t(made.link ? "team.section.made" : "team.section.made_code")}
      secret={made.link ?? made.code}
      info={t(made.link ? "team.section.once" : "team.section.made_code_note")}
      lost={t(made.link ? "team.section.lost_link" : "team.section.lost_code")}
      onClose={onClose}
    >
      {role && <Row label={t("team.section.admits")} value={roleName(t, role)} />}
      <Row
        label={t("team.section.valid")}
        info={note}
        value={formatDate(made.expires_at, i18n.language, true)}
      />
    </Issued>
  );
}

export function AgentWindow({
  api,
  address,
  crystal,
  onMade,
  onClose,
}: {
  api: TeamInvitesApi;
  address: string;
  crystal?: string;
  onMade: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [made, setMade] = useState<TeamAgentToken | null>(null);
  const [failure, setFailure] = useState("");
  const [discard, ask] = useState(false);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const title = t("team.section.agent_access");
  const close = () => (name ? ask(true) : onClose());
  const make = async () => {
    if (!name.trim() || running.current) return;
    running.current = true;
    setBusy(true);
    setFailure("");
    try {
      setMade(await api.agentToken(name.trim()));
      onMade();
    } catch (e) {
      setFailure(
        limitError(e, t, "team.section.ai_too_many") || teamError(e, t) || errorText(e, t("region.offline")),
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  if (made)
    return (
      <Issued
        title={title}
        label={t("team.section.access_key")}
        secret={made.token}
        info={t("team.section.token_once")}
        lost={t("team.section.lost_key")}
        address={address}
        onClose={onClose}
      />
    );
  if (discard)
    return (
      <Window title={t("storage.lose_text")} onOpenChange={() => ask(false)}>
        <WindowFoot>
          <Button size="sm" variant="ghost" onPress={() => ask(false)}>
            {t("nav.back")}
          </Button>
          <Button size="sm" variant="danger" onPress={onClose}>
            {t("window.close")}
          </Button>
        </WindowFoot>
      </Window>
    );
  return (
    <Window title={title} busy={busy} onOpenChange={(open) => !open && close()}>
      <Group>
        <Row label={t("team.section.agent_name")}>
          <input
            className="fld"
            aria-label={t("team.section.agent_name")}
            value={name}
            maxLength={60}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
        </Row>
        {crystal && <Row label={t("storage.crystal")} value={crystal} />}
      </Group>
      {failure && <Fault role="alert">{failure}</Fault>}
      <WindowFoot>
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={close}>
          {t("team.cancel")}
        </Button>
        <Button size="sm" isDisabled={!name.trim()} isPending={busy} onPress={() => void make()}>
          {t("team.section.create_key")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
