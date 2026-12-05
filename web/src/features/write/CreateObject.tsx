import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { typedString, useText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";

export function CreateObject({
  initialName,
  allowedClasses,
  onCreated,
  onClose,
}: {
  initialName: string;
  allowedClasses: string[];
  onCreated: (ref: string, label: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { lang, text } = useText();
  const client = useQueryClient();
  const vocab = useQuery(q.vocab("entity_class"));
  const classes = vocab.data?.filter((item) => !allowedClasses.length || allowedClasses.includes(item.code));
  const [name, setName] = useState(initialName);
  const [kind, setKind] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const label = name.trim();
  const valid = !!label && classes?.some((item) => item.code === kind);

  async function create() {
    if (!valid || busy.current) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      // Entities have no author basis field. Refresh the browser cookie and check the actual principal.
      const session = await client.fetchQuery({ ...q.session(), staleTime: 0 });
      if (!session.can_write || !session.agent.startsWith("person:")) {
        setError(t("edit.object_no_access"));
        return;
      }
      const payload = { entity_class: kind, label: typedString(label, lang) };
      const result = data(
        await api.POST("/submit", { body: { proposals: [{ target: "entity", payload: payload as never }] } }),
      );
      const ref = (result.records[0] as { ref?: string } | undefined)?.ref;
      if (!ref?.startsWith("ent:")) {
        setError(t("edit.object_unconfirmed"));
        return;
      }
      for (const key of ["pick", "records", "search", "graph", "changes", "base", "folders"]) {
        void client.invalidateQueries({ queryKey: [key] });
      }
      onCreated(ref, label);
    } catch (e) {
      setError(errorText(e, t("edit.object_unconfirmed")));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <ModalOverlay
      isOpen
      isDismissable={!saving}
      isKeyboardDismissDisabled={saving}
      onOpenChange={(open) => {
        if (!open && !busy.current) onClose();
      }}
      className="modal-overlay"
    >
      <Modal className="modal">
        <Dialog className="modal__in">
          <Heading slot="title">{t("edit.create_object")}</Heading>
          <p>{t("edit.object_help")}</p>
          <label className="object-field">
            {t("edit.object_name")}
            <input className="fld" value={name} onChange={(e) => setName(e.target.value)} disabled={saving} />
          </label>
          {vocab.isError ? (
            <RegionState
              state="error"
              message={errorText(vocab.error, t("region.offline"))}
              retry={() => vocab.refetch()}
            />
          ) : (
            <label className="object-field">
              {t("edit.object_class")}
              <select
                className="fld"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
                disabled={saving || !classes?.length}
              >
                <option value="">{t("edit.object_choose_class")}</option>
                {classes?.map((item) => (
                  <option key={item.code} value={item.code}>
                    {text(item.label) || item.code}
                  </option>
                ))}
              </select>
            </label>
          )}
          {error && (
            <p className="fielderr" role="alert">
              {error}
            </p>
          )}
          <div className="editor__foot">
            <Button className="pillbtn" isDisabled={!valid} isPending={saving} onPress={create}>
              {t("edit.object_attach")}
            </Button>
            <Button variant="ghost" isDisabled={saving} onPress={onClose}>
              {t("folders.cancel")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
