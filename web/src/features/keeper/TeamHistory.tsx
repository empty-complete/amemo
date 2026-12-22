import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { EditorProps } from "./teamTypes";

const GITHUB = ["import", "package", "private", "public"];
const READ = ["import", "package"];
const show = (v: unknown): string =>
  v === null || v === undefined || (Array.isArray(v) && v.length === 0)
    ? "—"
    : typeof v === "string"
      ? v
      : Array.isArray(v)
        ? v.map(show).join(", ")
        : JSON.stringify(v);

export function TeamHistory({ team, review }: EditorProps) {
  const { t } = useTranslation();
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
    <section>
      <label>
        {t("teamBuilder.repository")}{" "}
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          {["local", "import", "private", "public", "package"].map((v) => (
            <option key={v} value={v}>
              {t(`teamBuilder.${v}`)}
            </option>
          ))}
        </select>
      </label>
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
                  required
                  value={pin[field]}
                  onChange={(e) => setPin({ ...pin, [field]: e.target.value })}
                />
              </label>
            ))}
          <button type="submit">{t("teamBuilder.remote_preview")}</button>
        </form>
      )}
      <details>
        <summary>{t("teamBuilder.history")}</summary>
        <button type="button" onClick={() => review({ action: "reset", data: {} })}>
          {t("teamBuilder.reset")}
        </button>
        <ul>
          {team.history.map((h) => (
            <li key={h.commit}>
              <label>
                <input
                  type="checkbox"
                  checked={picked.includes(h.commit)}
                  disabled={!picked.includes(h.commit) && picked.length === 2}
                  onChange={(e) => {
                    compare.reset();
                    setPicked(
                      e.target.checked ? [...picked, h.commit] : picked.filter((c) => c !== h.commit),
                    );
                  }}
                />{" "}
                {h.summary} · {h.commit.slice(0, 10)}
              </label>{" "}
              <button type="button" onClick={() => review({ action: "restore", data: { commit: h.commit } })}>
                {t("teamBuilder.restore")}
              </button>
            </li>
          ))}
        </ul>
        {team.history.length > 1 && (
          <button
            type="button"
            title={picked.length === 2 ? undefined : t("teamBuilder.compare_pick")}
            disabled={picked.length !== 2 || compare.isPending}
            onClick={() => compare.mutate(pair)}
          >
            {t("teamBuilder.compare")}
          </button>
        )}
        {compare.error && <p role="alert">{errorText(compare.error, t("chat.offline"))}</p>}
        {compare.data && (
          <section aria-label={t("teamBuilder.compare")}>
            {compare.data.changes.length === 0 && <p>{t("teamBuilder.same")}</p>}
            <ul>
              {compare.data.changes.map((c) => (
                <li key={`${c.section}.${c.id}`}>
                  <span>
                    {t(`teamBuilder.section_${c.section}`)} <code>{c.id}</code> ·{" "}
                    {t(`teamBuilder.${c.change}`)}
                    {c.previous && ` · ${c.previous} → ${c.id}`}
                    {c.fields.map((f) => (
                      <span key={f.field}>
                        {" · "}
                        {f.field}: {show(f.before)} → {show(f.after)}
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </details>
    </section>
  );
}
