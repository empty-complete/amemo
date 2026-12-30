// The list of a topic of a crystal kept in brief (net-9): «ножи · 38», rows «название · дата», «Показать ещё».
// Read from the server only when the person opens the topic; «Недавние» are the kept pages and need no request.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";
import { dayText } from "../../../ui/format";
import { RegionState } from "../../../ui/RegionState";
import { farApi } from "./api";
import "./i18n/load";
import "./far.css";

type Item = components["schemas"]["FarList"]["items"][number];

export function FarTopic({
  crystal,
  tag,
  folder,
}: {
  crystal: string;
  tag?: string | null;
  folder?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const [more, setMore] = useState<Item[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useQuery({
    queryKey: ["far-topic", crystal, tag ?? null, folder ?? null],
    queryFn: () => farApi.records(crystal, { tag, folder }),
    // opening the topic is the press: nothing here asks the server again by itself, and closing it drops the answer,
    // so the next press asks again, after «Нет связи» too
    staleTime: "static",
    gcTime: 0,
    retry: false,
  });
  const page = first.data;
  if (!page)
    return first.isError ? (
      <RegionState
        state="error"
        message={errorText(first.error, t("far.no_link"))}
        retry={() => void first.refetch()}
      />
    ) : (
      <RegionState state="loading" />
    );
  if (page.state === "no_connection") return <p className="far__strip">{t("far.no_link")}</p>;
  if (page.state === "closed") return <p className="far__strip">{t("far.closed")}</p>;
  const items = [...page.items, ...more];
  const next = more.length ? cursor : page.next_cursor;
  if (!items.length) return <p className="far__strip">{t("far.nothing")}</p>;
  const day = (v?: string | null) => (v ? dayText(v, i18n.language, { month: "short" }) : "");
  const showMore = async () => {
    setBusy(true);
    try {
      const got = await farApi.records(crystal, { tag, folder }, next);
      setMore((m) => [...m, ...got.items]);
      setCursor(got.next_cursor ?? null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="far__group far__topic">
      <ul className="setlist far__list">
        {items.map((item) => (
          <li key={item.wire}>
            <Link to="/far/$crystal/$wire" params={{ crystal, wire: item.wire }}>
              {[item.label ?? item.wire, day(item.recorded_at)].filter(Boolean).join(" · ")}
            </Link>
          </li>
        ))}
      </ul>
      {next && (
        <Button size="sm" variant="outline" isPending={busy} onPress={() => void showMore()}>
          {t("far.more")}
        </Button>
      )}
    </div>
  );
}

export function FarRecent({ crystal }: { crystal: string }) {
  const { t } = useTranslation();
  const recent = useQuery({
    queryKey: ["far-recent", crystal],
    queryFn: () => farApi.recent(crystal),
  });
  const items = recent.data?.items ?? [];
  if (!items.length) return null;
  return (
    <div className="setblock far__group">
      <h2>{t("far.recent")}</h2>
      <ul className="setlist far__list">
        {items.map((item) => (
          <li key={item.wire}>
            <Link to="/far/$crystal/$wire" params={{ crystal, wire: item.wire }}>
              {item.label ?? item.wire}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
