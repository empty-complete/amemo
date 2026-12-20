import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Row, Switch } from "../settings/Row";

const consentKey = ["catalyst-consent"] as const;
const memoryKey = ["catalyst-personal-memory"] as const;

function refreshMemory(client: QueryClient) {
  for (const key of [memoryKey, ["owner-chat"], ["chat-starters"], ["thought-suggestions"]]) {
    void client.resetQueries({ queryKey: key });
  }
  void client.invalidateQueries({ queryKey: ["catalyst-policy"] });
}

export function useProfileConsent(enabled = true) {
  return useQuery({
    queryKey: consentKey,
    queryFn: async () => data(await api.GET("/catalyst/consent")),
    enabled,
    retry: false,
  });
}

export function ProfileConsent() {
  const { t } = useTranslation();
  const consent = useProfileConsent();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: async (next: { profile: boolean; epoch: number }) =>
      data(await api.PUT("/catalyst/memory", { body: next })),
    onSuccess: (next) => {
      qc.setQueryData(consentKey, next);
      refreshMemory(qc);
    },
    onError: () => {
      void consent.refetch();
    },
  });
  if (!consent.data) return null;
  return (
    <>
      <Row label={t("memory.profile")} info={t("memory.consent")}>
        <Switch
          label={t("memory.profile")}
          checked={consent.data.profile}
          disabled={save.isPending}
          onChange={(profile) => consent.data && save.mutate({ profile, epoch: consent.data.epoch })}
        />
      </Row>
      {save.error && <p role="alert">{errorText(save.error, t("region.offline"))}</p>}
    </>
  );
}

type Note = components["schemas"]["CatalystMemoryNote"];
type State = components["schemas"]["CatalystMemoryState"];
type Action = "include" | "correct" | "delete" | "forget";

function MemoryEntry({ note, item }: { note: Note; item?: State["items"][number] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [action, choose] = useState<Action | null>(null);
  const [text, setText] = useState(note.note);
  const change = useMutation({
    mutationFn: async (selected: Action) =>
      data(
        await api.POST("/catalyst/memory/{atom}", {
          params: { path: { atom: note.ref.slice(4) } },
          body: { action: selected, revision: note.revision, ...(selected === "correct" ? { text } : {}) },
        }),
      ),
    onSuccess: () => {
      choose(null);
      refreshMemory(qc);
    },
  });
  return (
    <li>
      <strong>{note.label}</strong>
      <p>{note.note}</p>
      {item && (
        <p>
          {t(`memory.${item.purpose}`)} · {t(`keeper.role.${item.partition}`)}
        </p>
      )}
      {item && item.sources.length > 0 && (
        <details>
          <summary>{t("memory.sources")}</summary>
          <ul>
            {item.sources.map((s) => (
              <li key={s.ref}>
                <Link to="/atom/$ref" params={{ ref: s.ref }} search={{ view: "human" }}>
                  {s.ref} · v{s.revision}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
      {action === null ? (
        (item ? (["correct", "delete", "forget"] as const) : (["include"] as const)).map((a) => (
          <button
            key={a}
            type="button"
            className="pillbtn"
            onClick={() => {
              setText(note.note);
              choose(a);
            }}
          >
            {t(`memory.${a}`)}
          </button>
        ))
      ) : (
        <div>
          {action === "correct" && (
            <textarea
              aria-label={t("memory.correct")}
              maxLength={1000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          {action === "forget" && <p>{t("memory.forget_info")}</p>}
          <button
            type="button"
            className="pillbtn"
            onClick={() => change.mutate(action)}
            disabled={change.isPending || (action === "correct" && !text.trim())}
          >
            {t(`memory.${action}`)}
          </button>
          <button type="button" className="pillbtn" onClick={() => choose(null)}>
            {t("crystals.cancel")}
          </button>
        </div>
      )}
      {change.error && <p role="alert">{errorText(change.error, t("region.offline"))}</p>}
    </li>
  );
}

export function PersonalMemory() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [statement, setStatement] = useState("");
  const record = useMutation({
    mutationFn: async () => data(await api.POST("/catalyst/memory", { body: { text: statement } })),
    onSuccess: () => {
      setStatement("");
      void qc.invalidateQueries({ queryKey: memoryKey });
    },
  });
  const state = useQuery({
    queryKey: memoryKey,
    queryFn: async () => data(await api.GET("/catalyst/memory")),
    retry: false,
  });
  return (
    <>
      <ProfileConsent />
      {state.error && <p role="alert">{errorText(state.error, t("region.offline"))}</p>}
      {state.data && (
        <details className="kmem keeper-set__runs">
          <summary>{t("memory.notes", { count: state.data.items.length })}</summary>
          <label>
            {t("memory.agreement")}
            <textarea value={statement} maxLength={1000} onChange={(e) => setStatement(e.target.value)} />
          </label>
          <button
            type="button"
            className="pillbtn"
            disabled={!statement.trim() || record.isPending}
            onClick={() => record.mutate()}
          >
            {t("memory.include")}
          </button>
          {record.error && <p role="alert">{errorText(record.error, t("region.offline"))}</p>}
          <ul>
            {state.data.items.map((n) => (
              <MemoryEntry key={n.ref} note={n} item={n} />
            ))}
          </ul>
        </details>
      )}
      {!!state.data?.legacy.length && (
        <details className="kmem keeper-set__runs">
          <summary>{t("memory.legacy")}</summary>
          <ul>
            {state.data.legacy.map((n) => (
              <MemoryEntry key={n.ref} note={n} />
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
