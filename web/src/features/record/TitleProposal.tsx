import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { landOwnSaves } from "../write/afterOwnSaves";
import { isTitleProposal, kindQuery, proposalsQuery } from "./Kind";
import "./kind.css";

export interface TitleBody {
  field: "label";
  lang: string;
  before: string;
  variants: string[];
  reason: string;
}

/** Under the record's title: the keeper's better title by kind (spec 2026-12-08-amemo-ux-overhaul-design, part 1,
 * «Заголовок записи», step 2) — up to three variants; nothing changes until the owner takes one. */
export function TitleProposal({ recordRef }: { recordRef: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const state = useQuery(kindQuery(recordRef));
  const owner = !!state.data?.can_change;
  const list = useQuery(proposalsQuery(recordRef, owner));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<{ proposal: string; index: number; title: string } | null>(null);
  const p = (list.data ?? []).find((x) => x.state === "pending" && isTitleProposal(x));
  if (!owner || !p) return null;
  const body = p.body as unknown as TitleBody;
  const act = async (run: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try {
      await run();
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "stale_revision"
          ? t("titleProposal.stale")
          : errorText(e, t("region.offline")),
      );
    } finally {
      setBusy(false);
      for (const key of [
        ["enrichment", recordRef],
        ["kind", recordRef],
        ["record", recordRef],
      ])
        qc.invalidateQueries({ queryKey: key });
    }
  };
  const accept = (choice: number) =>
    act(async () => {
      await landOwnSaves(recordRef);
      return data(
        await api.POST("/enrichment/proposals/{id}/accept", {
          params: { path: { id: p.id } },
          body: {
            choice,
            ...(edit?.proposal === p.id && edit.index === choice ? { title: edit.title } : {}),
          },
        }),
      );
    });
  const reject = () =>
    act(async () =>
      data(await api.POST("/enrichment/proposals/{id}/reject", { params: { path: { id: p.id } }, body: {} })),
    );
  return (
    <section className="title-proposal" aria-labelledby="title-proposal-h">
      <h2 id="title-proposal-h">{t("titleProposal.title")}</h2>
      {body.reason && <p className="muted">{body.reason}</p>}
      <ul aria-labelledby="title-proposal-h">
        {body.variants.map((title, i) => (
          <li key={title}>
            {edit?.proposal === p.id && edit.index === i ? (
              <input
                aria-label={t("titleProposal.edit")}
                maxLength={80}
                value={edit.title}
                onChange={(e) => setEdit({ ...edit, title: e.target.value })}
              />
            ) : (
              <>
                <span>{title}</span>{" "}
                <button
                  className="linkbtn"
                  type="button"
                  disabled={busy}
                  onClick={() => setEdit({ proposal: p.id, index: i, title })}
                >
                  {t("titleProposal.edit")}
                </button>
              </>
            )}{" "}
            <Button
              size="sm"
              variant="secondary"
              isDisabled={busy}
              aria-label={t("titleProposal.accept", { title })}
              onPress={() => accept(i)}
            >
              {t("titleProposal.use")}
            </Button>
          </li>
        ))}
      </ul>
      <Button size="sm" variant="ghost" isDisabled={busy} onPress={reject}>
        {t("titleProposal.reject")}
      </Button>
      {error && (
        <p role="alert" className="kind__error">
          {error}
        </p>
      )}
    </section>
  );
}
