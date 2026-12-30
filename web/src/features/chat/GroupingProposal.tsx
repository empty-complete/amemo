// A group of records Catalyst proposes: what is in it and one press. Then it says so itself, and gives the way back.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import type { ChatSlot, Turn } from "./api";
import { Acts, Card } from "./Card";
import { chatError } from "./chatError";

type Props = {
  turn: Turn;
  group: NonNullable<Turn["grouping"]>;
  slot: ChatSlot;
  profile: string;
  onApplied: (turn: Turn) => void;
};

/** What became of the group since: it can also be taken apart on the page of a record. */
function Made({ id, first, fresh }: { id: string; first?: string; fresh: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const group = useQuery(q.molecule(id));
  const change = useMutation({
    mutationFn: async (back: boolean) => {
      const now = group.data;
      if (!now) return;
      const params = { path: { id } };
      const body = {
        version: now.version,
        reason: t(back ? "chat.group.again" : "chat.group.undone"),
        client_key: crypto.randomUUID(),
      };
      data(
        back
          ? await api.POST("/molecules/{id}/restore", { params, body })
          : await api.POST("/molecules/{id}/dissolve", { params, body }),
      );
    },
    onSettled: async () => {
      await group.refetch();
      for (const key of ["derived", "changes"]) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
  const gone = group.data?.state === "dissolved";
  return (
    <>
      <div className={fresh ? "tnote__foot shows" : "tnote__foot"}>
        <span className="tnote__ok" role="status">
          {gone ? (
            t("chat.group.gone")
          ) : (
            <>
              <Link to="/" search={{ molecule: id, center: first }}>
                {t("chat.group.created")}
              </Link>
              <Icon name="tick" />
            </>
          )}
        </span>
        {group.data?.can_edit && (
          <IconButton
            className="tic"
            icon="undo"
            label={t(gone ? "chat.group.back" : "chat.group.undo")}
            placement="top"
            isDisabled={change.isPending}
            onPress={() => change.mutate(gone)}
          />
        )}
      </div>
      {change.error && <p role="alert">{chatError(change.error)}</p>}
    </>
  );
}

export function GroupingProposal({ turn, group, slot, profile, onApplied }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const apply = useMutation({
    mutationFn: async () =>
      data(
        await api.POST("/chat/conversations/{slot}/turns/{turn_id}/apply", {
          params: { path: { slot, turn_id: turn.id } },
          body: { profile, proposal_id: group.id, confirm: true },
        }),
      ),
    onSuccess: (updated) => {
      onApplied(updated);
      void qc.invalidateQueries({ queryKey: ["derived"] });
      void qc.invalidateQueries({ queryKey: ["changes"] });
    },
  });
  return (
    <Card title={group.name} label={t("chat.group.proposal")} className="chat-group">
      <p>{group.rationale}</p>
      <ul>
        {group.members.map((member) => (
          <li key={member.ref}>
            <Link to="/atom/$ref" params={{ ref: member.ref }}>
              <Icon name="file" />
              <span>{turn.sources.find((s) => s.ref === member.ref)?.label ?? member.ref}</span>
            </Link>
          </li>
        ))}
      </ul>
      {apply.error && <p role="alert">{chatError(apply.error)}</p>}
      {group.molecule_id ? (
        <Made id={group.molecule_id} first={group.members[0]?.ref} fresh={apply.isSuccess} />
      ) : (
        <Acts>
          <Button size="sm" isDisabled={apply.isPending} onPress={() => apply.mutate()}>
            {t("chat.group.create")}
          </Button>
        </Acts>
      )}
    </Card>
  );
}
