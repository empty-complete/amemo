import { Button } from "@heroui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { Check } from "../../ui/Check";
import { Fold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { Select } from "../../ui/Select";
import { TeamComparison } from "./TeamComparison";
import type { EditorProps } from "./teamTypes";

const GITHUB = ["import", "package", "private", "public"];
const READ = ["import", "package"];
export function TeamHistory({ team, review }: EditorProps) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState("local");
  const [url, setUrl] = useState("");
  const [pin, setPin] = useState({ commit: "", path: "role.json", sha256: "" });
  const [picked, setPicked] = useState<string[]>([]);
  // Asked only when a GitHub mode is chosen; the service reads the HTTP status of gh api user.
  const gh = useQuery({
    queryKey: ["catalyst-team-github"],
    queryFn: async () => data(await api.GET("/catalyst/team/github")),
    enabled: GITHUB.includes(mode),
    staleTime: 30_000,
  });
  const compare = useMutation({
    mutationFn: async ([from, to]: string[]) =>
      data(await api.POST("/catalyst/team/compare", { body: { from: from!, to: to! } })),
  });
  const order = team.history.map((h) => h.commit);
  const pair = [...picked].sort((a, b) => order.indexOf(b) - order.indexOf(a));
  const cli = gh.data?.cli;
  return (
    <section className="team-form">
      <div className="team-field">
        <span>{t("teamBuilder.repository")}</span>
        <Select label={t("teamBuilder.repository")} value={mode} onChange={setMode}>
          {["local", "import", "private", "public", "package"].map((v) => (
            <option key={v} value={v}>
              {t(`teamBuilder.${v}`)}
            </option>
          ))}
        </Select>
      </div>
      {GITHUB.includes(mode) && cli && cli !== "ready" && (
        <p role="status">
          {t(
            cli === "unreachable"
              ? "teamBuilder.gh_unreachable"
              : `teamBuilder.gh_${cli}${READ.includes(mode) ? "_private" : ""}`,
          )}
        </p>
      )}
      {mode !== "local" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            review(
              mode === "package"
                ? { action: "package", data: { pin: { url, ...pin } } }
                : mode === "import"
                  ? { action: "import", data: { url } }
                  : {
                      action: "publish",
                      data: { url, visibility: mode === "public" ? "public" : "private" },
                    },
            );
          }}
        >
          <label>
            GitHub URL{" "}
            <input
              className="fld"
              required
              type="url"
              value={url}
              placeholder="https://github.com/owner/repository"
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          {mode === "package" &&
            (["commit", "path", "sha256"] as const).map((field) => (
              <label key={field}>
                {t(`teamBuilder.${field}`)}{" "}
                <input
                  className="fld"
                  required
                  value={pin[field]}
                  onChange={(e) => setPin({ ...pin, [field]: e.target.value })}
                />
              </label>
            ))}
          <div className="cat-finding__buttons">
            <Button size="sm" type="submit">
              {t("teamBuilder.remote_preview")}
            </Button>
          </div>
        </form>
      )}
      <Fold summary={t("teamBuilder.history")} level={4}>
        {/* one row per entry: what was done and when, a box for the comparison, one icon to restore it */}
        <ul className="team-history">
          {team.history.map((h) => {
            const reason = t(`teamBuilder.reason_${h.action ?? "other"}`, {
              defaultValue: t("teamBuilder.reason_other"),
            });
            const at =
              h.at != null
                ? new Date(h.at * 1000).toLocaleString(i18n.language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })
                : "";
            return (
              <li key={h.commit} className="team-history__row">
                <Check
                  label={[reason, at].filter(Boolean).join(", ")}
                  checked={picked.includes(h.commit)}
                  disabled={!picked.includes(h.commit) && picked.length === 2}
                  onChange={(on) => {
                    compare.reset();
                    setPicked(on ? [...picked, h.commit] : picked.filter((c) => c !== h.commit));
                  }}
                />
                <span className="team-history__reason">{reason}</span>
                {at && <time className="muted">{at}</time>}
                <IconButton
                  icon="history"
                  label={t("teamBuilder.restore_one", { reason })}
                  onPress={() => review({ action: "restore", data: { commit: h.commit } })}
                />
              </li>
            );
          })}
        </ul>
        <div className="cat-finding__buttons">
          {team.history.length > 1 && (
            <Button
              size="sm"
              variant="outline"
              isDisabled={picked.length !== 2 || compare.isPending}
              onPress={() => compare.mutate(pair)}
            >
              {picked.length === 2 ? t("teamBuilder.compare") : t("teamBuilder.compare_pick")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onPress={() => review({ action: "reset", data: {} })}>
            {t("teamBuilder.reset")}
          </Button>
        </div>
        {compare.error && <p role="alert">{errorText(compare.error, t("chat.offline"))}</p>}
        {compare.data && (
          <section aria-label={t("teamBuilder.compare")}>
            <TeamComparison changes={compare.data.changes} />
          </section>
        )}
      </Fold>
    </section>
  );
}
