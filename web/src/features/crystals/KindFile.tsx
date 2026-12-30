// A file, a past version and Undo all go through the service's preview before anything changes.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { saveFile } from "../../api/auth";
import { errorText } from "../../api/errors";
import { ontology } from "../../api/queries/ontology";
import { FileButton } from "../../ui/FileButton";
import { Leaving } from "../../ui/Leaving";
import { Window, WindowFoot } from "../../ui/Window";
import { Fault, GrayRows, Group, None, Row } from "../settings/Row";
import { OntologyImpact, verdict } from "./OntologyImpact";
import { OntologyWizard } from "./OntologyWizard";
import "../settings/i18n/load";

type Source = { file: File } | { rollback: string };

export default function KindFile({ id }: { id: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const state = useQuery({ queryKey: ["ontology", id], queryFn: () => ontology.state(id) });
  const [ready, setReady] = useState(false);
  const [undo, setUndo] = useState("");
  const [note, say] = useState("");
  const download = useMutation({
    mutationFn: () => saveFile(`/api/v1/crystals/${id}/ontology/export`, t("storage.kind_file")),
    onSuccess: (saved) => {
      if (saved) {
        setUndo("");
        say(t("storage.saved_kinds", { name: t("storage.kind_file") }));
      }
    },
  });
  const plan = useMutation({
    mutationFn: async (source: Source) =>
      ontology.preview(id, "file" in source ? { upload: await ontology.upload(source.file) } : source),
  });
  const changed = (before: string, materialized?: boolean) => {
    setUndo(before);
    say(t(materialized === false ? "ontology.disk" : "storage.changed_kinds"));
  };
  const apply = useMutation({
    mutationFn: (preview: string) => ontology.apply(id, preview),
    onSuccess: async (result) => {
      const before = state.data?.generation === plan.data?.generation ? state.data?.digest : undefined;
      changed(before ?? "", result.materialized);
      plan.reset();
      for (const key of ["ontology", "crystals", "templates", "vocab", "crystal-kinds", "records", "record"])
        await client.invalidateQueries({ queryKey: [key] });
    },
  });
  const show = (source: Source) => {
    say("");
    download.reset();
    apply.reset();
    plan.mutate(source);
  };
  if (state.isPending) return <GrayRows count={2} />;
  if (state.isError)
    return (
      <Row label={t("storage.now_kinds")} fault={errorText(state.error, t("region.offline"))}>
        <Button size="sm" variant="outline" onPress={() => void state.refetch()}>
          {t("region.retry")}
        </Button>
      </Row>
    );
  const current = state.data;
  const previous = current.history?.filter((v) => v.digest !== current.digest);
  const busy = download.isPending || plan.isPending || apply.isPending;
  const proposal = plan.data;
  const token = proposal?.preview;
  const change = proposal && verdict(proposal);
  const cancel = () => {
    plan.reset();
    apply.reset();
  };
  return (
    <>
      <Group>
        <Row label={t("storage.now_kinds")} value={t("storage.kind_version", { n: current.generation })}>
          <Button size="sm" variant="outline" isDisabled={busy} onPress={() => download.mutate()}>
            {t("storage.kind_export")}
          </Button>
        </Row>
        <Row label={t("storage.take_file")}>
          <FileButton accept={[".zip"]} disabled={busy} onFiles={([file]) => file && show({ file })}>
            {t("storage.choose")}
          </FileButton>
        </Row>
        <Row label={t("storage.ready_kinds")}>
          <Button size="sm" variant="outline" isDisabled={busy} onPress={() => setReady(true)}>
            {t("storage.add")}
          </Button>
        </Row>
        {(plan.error || download.error) && (
          <Fault role="alert">{errorText(plan.error ?? download.error, t("region.offline"))}</Fault>
        )}
        {note && (
          <Row label={note} long>
            {undo && (
              <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => show({ rollback: undo })}>
                {t("storage.undo")}
              </Button>
            )}
          </Row>
        )}
      </Group>
      {!!previous?.length && (
        <Group title={t("storage.earlier")}>
          {previous.map((v) => (
            <Row key={v.generation} label={t("storage.kind_version", { n: v.generation })}>
              <Button
                size="sm"
                variant="outline"
                isDisabled={busy}
                onPress={() => show({ rollback: v.digest })}
              >
                {t("storage.undo")}
              </Button>
            </Row>
          ))}
        </Group>
      )}
      <Leaving>
        {ready ? (
          <OntologyWizard id={id} readyOnly onApplied={changed} close={() => setReady(false)} />
        ) : proposal ? (
          <Window
            title={t("storage.confirm_kinds")}
            busy={apply.isPending}
            onOpenChange={(v) => !v && cancel()}
          >
            {plan.variables && "file" in plan.variables && <None>{plan.variables.file.name}</None>}
            <OntologyImpact preview={proposal} />
            {apply.error && <Fault role="alert">{errorText(apply.error, t("region.offline"))}</Fault>}
            <WindowFoot>
              <Button size="sm" variant="ghost" isDisabled={apply.isPending} onPress={cancel}>
                {t("ontology.cancel")}
              </Button>
              {token && change !== "nothing" && change !== "blocked" && (
                <Button size="sm" isPending={apply.isPending} onPress={() => apply.mutate(token)}>
                  {t("storage.replace")}
                </Button>
              )}
            </WindowFoot>
          </Window>
        ) : null}
      </Leaving>
    </>
  );
}
