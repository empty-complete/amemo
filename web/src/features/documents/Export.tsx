// Paths start off for every export. CSL-JSON has no field for them.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { keep, recall } from "../../ui/remember";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { Fault, Group, Row, Switch } from "../settings/Row";
import { remark } from "../write/submitQueue";
import "./i18n/load";

type ExportSource = { refs: string[] } | { all: true };
const PROGRAMS = { latex: "bibtex", zotero: "csl", ris: "ris", pandoc: "csl" } as const;
type Program = keyof typeof PROGRAMS;
const NAMES = Object.keys(PROGRAMS) as Program[];

function download(text: string, name: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Export({
  source,
  count,
  left = 0,
  onClose,
}: {
  source: ExportSource;
  count: number;
  left?: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [program, setProgram] = useState<Program>(() => recall("export-program", NAMES, "latex"));
  const [paths, setPaths] = useState(false);
  const format = PROGRAMS[program];
  const withPaths = paths && format !== "csl";
  const save = useMutation({
    mutationFn: async () => {
      const body = { source, format, paths: withPaths };
      return data(await api.POST("/references/export", { body }));
    },
    onSuccess: (got) => {
      const name = `documents.${format === "bibtex" ? "bib" : format === "ris" ? "ris" : "json"}`;
      download(got.text, name, got.mime);
      const omitted = (got.missing?.length ?? 0) + (got.left?.length ?? 0);
      const lost = left + Math.max(omitted, count - got.count);
      const message = [t("docs.page.saved", { name })];
      if (lost) message.push(t("docs.page.left_out", { count: lost }));
      if (got.no_path) message.push(t("docs.page.no_paths", { count: got.no_path }));
      remark(message.join(" · "));
      onClose();
    },
  });
  return (
    <Window
      className="modal docs-transfer"
      title={t("docs.export.title")}
      busy={save.isPending}
      onOpenChange={(open) => !open && onClose()}
    >
      <Group dense>
        <Row
          label={t("docs.page.what")}
          value={t("all" in source ? "docs.page.every" : "docs.page.some", { count })}
        />
        <Row label={t("docs.page.for")}>
          <Select
            label={t("docs.page.for")}
            value={program}
            disabled={save.isPending}
            onChange={(v) => {
              setProgram(v as Program);
              keep("export-program", v);
            }}
          >
            {NAMES.map((name) => (
              <option key={name} value={name}>
                {t(`docs.export.${name}`)}
              </option>
            ))}
          </Select>
        </Row>
        <Row label={t("docs.page.paths")} info={t("docs.page.paths_info")}>
          <Switch
            label={t("docs.page.paths")}
            disabled={save.isPending || format === "csl"}
            checked={withPaths}
            onChange={setPaths}
          />
        </Row>
      </Group>
      {save.error && <Fault role="alert">{errorText(save.error, t("region.offline"))}</Fault>}
      <WindowFoot>
        <Button size="sm" isPending={save.isPending} onPress={() => save.mutate()}>
          {t("docs.page.save")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
