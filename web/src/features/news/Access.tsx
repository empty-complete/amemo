import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { allowSignIn, cloudSignIns } from "../cloud/api";
import { rightOptions } from "../rights/options";
import { chosen, type Mode, type Rights, SORTS } from "../rights/rights";
import { Row } from "../settings/Row";
import { useGuard } from "./guard";
import { type Need, values, whoOf } from "./kinds";
import "../rights/i18n/load";

export function Access({
  row,
  by,
  close,
  refuse,
  allowed,
}: {
  row: Need;
  by: Element;
  close: () => void;
  refuse: () => void;
  allowed: (code: string, host: string, until: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const query = useQuery({ ...cloudSignIns, staleTime: 0 });
  const { id } = values(row, "signin");
  const request = query.data?.requests.find((r) => r.id === id);
  const rights = query.data?.rights;
  const [modes, set] = useState<Partial<Record<"own" | "cloud", Mode>>>({});
  const { busy, run, error } = useGuard();
  const draft =
    rights &&
    SORTS.reduce<Rights>((previous, sort) => {
      const mode = modes[sort];
      return mode ? chosen(previous, { sort, mode }) : previous;
    }, rights);
  const approve = async (signal: AbortSignal) => {
    if (!draft || !request) return;
    const result = await allowSignIn(id, draft);
    if (!signal.aborted && result.confirm) allowed(result.confirm, request.redirect_host, request.expires_at);
  };
  return (
    <Window
      title={t("news.for", { who: whoOf(row, i18n.language) })}
      by={by}
      className="modal news-access"
      onOpenChange={close}
      busy={!!busy}
    >
      {draft &&
        SORTS.map((sort) => {
          const label = t(`rights.${sort}`);
          const names = draft.crystals.filter((c) => c.sort === sort).map((c) => c.name);
          return (
            <Row key={sort} label={label} hint={names.join(", ")}>
              <Select
                label={label}
                value={draft[sort].mode}
                onChange={(mode) => set({ ...modes, [sort]: mode as Mode })}
              >
                {rightOptions(t, "service")}
              </Select>
            </Row>
          );
        })}
      {(error || query.error || (query.data && !request)) && (
        <p role="alert" className="fielderr">
          {t(error || "news.failed")}
        </p>
      )}
      <WindowFoot>
        <button type="button" className="news-btn" disabled={!!busy} onClick={refuse}>
          {t("news.refuse")}
        </button>
        <button
          type="button"
          className="news-btn"
          disabled={
            !!busy ||
            !request ||
            !draft ||
            !draft.crystals.some((c) => c.effective !== "deny") ||
            SORTS.every((sort) => draft[sort].mode === "deny")
          }
          onClick={() => void run("allow", approve)}
        >
          {t("news.allow")}
        </button>
      </WindowFoot>
    </Window>
  );
}
