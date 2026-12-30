// The plan's "files" counts cards with a file. Only the second press sends text to the model (lit-20).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Window, WindowFoot } from "../../ui/Window";
import "./i18n/load";
import "./lookup.css";

export async function fillPlan(cards: string[]) {
  const result = data(await api.POST("/documents/fill", { body: { cards, preview: true } }));
  return result as components["schemas"]["FillPlan"];
}

export function useFillCards(selection: string[]) {
  // The list behind the open window can refresh, even with the same count.
  const [cards] = useState(() => [...selection]);
  const changed = cards.length !== selection.length || cards.some((id, i) => id !== selection[i]);
  return { cards, changed };
}

export function fillChanged(error: unknown, files: number, marker?: string) {
  return (error instanceof ApiError && error.code === "fill_changed") || (files > 0 && !marker);
}

export function FillNotice({ count }: { count: number }) {
  const { t } = useTranslation();
  if (!count) return <>{t("docs.fill.none")}</>;
  return (
    <>
      <span>{count === 1 ? t("docs.fill.one") : t("docs.fill.many", { count })}</span>{" "}
      {t("docs.fill.pages")} {t("docs.fill.partial")} {t("docs.fill.empty")}
    </>
  );
}

export function Fill({ cards: selection, onClose }: { cards: string[]; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { cards, changed: selectionChanged } = useFillCards(selection);
  const plan = useQuery({
    queryKey: ["fill-plan", cards],
    queryFn: () => fillPlan(cards),
    // Keep the plan the person saw, even when focus returns or the cache is invalidated.
    staleTime: "static",
    gcTime: 0,
  });
  const ask = useMutation({
    mutationFn: async (plan: string) =>
      data(await api.POST("/documents/fill", { body: { cards, ask: true, plan } })),
    onSuccess: () => {
      // the open card reads its fields from ["record"] (documents-pages-4)
      for (const key of [["documents"], ["document-card"], ["doc-jobs"], ["card-proposals"], ["record"]])
        void client.invalidateQueries({ queryKey: key });
      onClose();
    },
  });
  const files = plan.data?.files ?? 0;
  const marker = plan.data?.plan;
  const changed = selectionChanged || fillChanged(ask.error, files, marker);
  return (
    <Window
      title={t("docs.fill.title")}
      isDismissable={!ask.isPending}
      onOpenChange={(open) => !open && onClose()}
    >
      {plan.isSuccess && (
        <p className="lookup__line">
          <FillNotice count={files} />
        </p>
      )}
      {(changed || plan.error || ask.error) && (
        <p className="lookup__error" role="alert">
          {changed ? t("docs.fill.changed") : errorText(plan.error ?? ask.error, t("chat.offline"))}
        </p>
      )}
      <WindowFoot>
        <Button
          size="sm"
          isDisabled={!files || changed || !plan.isSuccess || plan.isFetching}
          isPending={ask.isPending}
          onPress={() => marker && ask.mutate(marker)}
        >
          {t("docs.fill.do.ask")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
