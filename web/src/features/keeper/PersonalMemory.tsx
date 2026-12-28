import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { ProfileConsent } from "./ProfileConsent";
import { memoryKey, refreshMemory } from "./profile";
import "./catalyst-ui.css";
import { Fold } from "../../ui/Fold";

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
        <Fold level={4} summary={t("memory.sources")}>
          <ul>
            {item.sources.map((s, i) => (
              <li key={s.ref}>
                {/* the record by a link, never by its id */}
                <Link to="/atom/$ref" params={{ ref: s.ref }}>
                  {t("memory.source_n", { n: i + 1 })}
                </Link>
              </li>
            ))}
          </ul>
        </Fold>
      )}
      {action === null ? (
        // one outlined action (correct or include), the removing ones plain
        (item ? (["correct", "delete", "forget"] as const) : (["include"] as const)).map((a) => (
          <Button
            key={a}
            size="sm"
            variant={a === "correct" || a === "include" ? "outline" : "ghost"}
            onPress={() => {
              setText(note.note);
              choose(a);
            }}
          >
            {t(`memory.${a}`)}
          </Button>
        ))
      ) : (
        <div>
          {action === "correct" && (
            <textarea
              className="fld"
              aria-label={t("memory.correct")}
              maxLength={1000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          {action === "forget" && <p>{t("memory.forget_info")}</p>}
          <Button
            size="sm"
            variant={action === "delete" || action === "forget" ? "danger" : "primary"}
            onPress={() => change.mutate(action)}
            isDisabled={change.isPending || (action === "correct" && !text.trim())}
          >
            {t(`memory.${action}`)}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => choose(null)}>
            {t("crystals.cancel")}
          </Button>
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
      <div className="cat-ui">
        {state.data && (
          <Fold
            className="kmem keeper-set__runs"
            level={4}
            summary={<>{t("memory.notes", { count: state.data.items.length })}</>}
          >
            <label>
              {t("memory.agreement")}
              <textarea
                className="fld"
                value={statement}
                maxLength={1000}
                onChange={(e) => setStatement(e.target.value)}
              />
            </label>
            <Button
              size="sm"
              variant="primary"
              isDisabled={!statement.trim() || record.isPending}
              onPress={() => record.mutate()}
            >
              {t("memory.include")}
            </Button>
            {record.error && <p role="alert">{errorText(record.error, t("region.offline"))}</p>}
            <ul>
              {state.data.items.map((n) => (
                <MemoryEntry key={n.ref} note={n} item={n} />
              ))}
            </ul>
          </Fold>
        )}
        {!!state.data?.legacy.length && (
          <Fold className="kmem keeper-set__runs" level={4} summary={t("memory.legacy")}>
            <ul>
              {state.data.legacy.map((n) => (
                <MemoryEntry key={n.ref} note={n} />
              ))}
            </ul>
          </Fold>
        )}
      </div>
    </>
  );
}
