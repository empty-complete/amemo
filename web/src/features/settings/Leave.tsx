// «Выйти». On a team server the browser holds the only copy of its token (the join page never shows it): a question
// first, then the server closes that token (GET /team/tokens marks it current), then this browser forgets it.
// Elsewhere — the service's own tokens file — it only forgets, as before.
import { Button } from "@heroui/react";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { apiFetch, auth } from "../../api/auth";

/** Close the token of this browser on the team server; true when it is closed or already gone. */
async function closeOwnToken(): Promise<boolean> {
  const listed = await apiFetch("/api/v1/team/tokens", { headers: { Accept: "application/json" } });
  if (listed.status === 401) return true; // already revoked
  if (!listed.ok) return false;
  const body = (await listed.json()) as { tokens?: { id: string; current?: boolean }[] };
  const own = body.tokens?.find((tk) => tk.current);
  if (!own) return true; // an older server does not mark it: forgetting is all that is left
  const gone = await apiFetch(`/api/v1/team/tokens/${own.id}`, { method: "DELETE" });
  return gone.ok || gone.status === 401;
}

export function Leave({ onServer }: { onServer: boolean }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const leave = async () => {
    setBusy(true);
    setFailed(false);
    try {
      if (await closeOwnToken()) auth.clear();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="settings__leave">
      <Button variant="outline" onPress={() => (onServer ? setAsking(true) : auth.clear())}>
        {t("signin.leave")}
      </Button>
      <ModalOverlay
        isOpen={asking}
        onOpenChange={(o) => !o && !busy && setAsking(false)}
        isDismissable
        className="modal-overlay"
      >
        <Modal className="modal">
          <Dialog className="modal__in">
            <Heading slot="title">{t("signin.leave")}</Heading>
            <p>{t("signin.leave_note")}</p>
            {failed && (
              <p className="fielderr" role="alert">
                {t("join.failed")}
              </p>
            )}
            <div className="crymerge__actions">
              <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => setAsking(false)}>
                {t("crystals.cancel")}
              </Button>
              <Button size="sm" variant="danger" isPending={busy} onPress={() => void leave()}>
                {t("signin.leave")}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </div>
  );
}
