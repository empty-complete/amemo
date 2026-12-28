// «Скопировать в «Основной»»: a record of a cloud crystal gets a record of the person's own, paired with it. The cloud
// text goes into the main personal crystal: a chat or the Catalyst that reads it is named first.
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import type { OwnTextNow } from "../live/fields";
import { Exposure, needsExposure } from "../versions/Exposure";
import { failed, remark } from "../write/submitQueue";
import { arriveOwn } from "./arrival";

/** publish: the own version goes on into another cloud crystal; text: what is typed in a shared text that is over here,
 * or lies over a record that takes no text any more. It is taken when it is sent, for more may be typed while the
 * question waits. */
type Then = "own" | "publish" | { text: OwnTextNow };

export function useOwnVersion(
  view: components["schemas"]["RecordView"],
  /** The editor is open: the question and the refusal of its text stand beside its button. */
  editing: boolean,
  /** Everything typed here is in the own record now. */
  onTaken: () => void,
) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [asked, setAsked] = useState<Then | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");
  /** The record that «Отправить копию в ›» sends: this one, or its own version. */
  const [publish, setPublish] = useState<string | null>(null);
  const make = async (then: Then) => {
    setRefusal("");
    setBusy(true);
    const shared = typeof then === "object";
    try {
      const text = shared ? await then.text() : null;
      if (shared && !text) return;
      const made = data(
        await api.POST("/records/{ref}/versions/own", {
          params: { path: { ref: view.ref } },
          body: text ? { payload: text.payload, ...(text.base ? { base: text.base } : {}) } : {},
        }),
      );
      // новая запись — в списках, папках, счётчиках и на карте сразу, без ожидания перечитывания (M5, M10)
      void qc.invalidateQueries();
      // this cloud row stays in its own crystal
      if (then === "publish") return setPublish(made.ref);
      const apart = !!text && made.created !== false && !made.answer;
      const words = [
        made.created === false
          ? t("version.own_existing")
          : t(apart ? "version.own_apart" : "version.own_made"),
        // a deviation cannot keep its «было» in a personal crystal: say what it became and that it waits
        made.kind_changed ? t("version.own_note") : "",
        made.status === "needs_review" ? t("version.own_review") : "",
      ];
      arriveOwn(made.ref);
      remark(words.filter(Boolean).join(" "));
      if (text) onTaken();
      void navigate({ to: "/atom/$ref", params: { ref: made.ref } });
    } catch (e) {
      const why = errorText(e, t("region.offline"));
      if (shared && editing) setRefusal(why);
      else failed(why);
    } finally {
      setBusy(false);
    }
  };
  const ask = (then: Then) => (needsExposure(view.versions?.exposes) ? setAsked(then) : void make(then));
  const question = asked && (
    <Exposure
      exposes={view.versions?.exposes}
      crystal={view.crystal?.name ?? ""}
      onCancel={() => setAsked(null)}
      onOk={() => {
        setAsked(null);
        void make(asked);
      }}
    />
  );
  const beside = editing && !!asked && typeof asked === "object";
  return {
    ask,
    busy,
    refusal,
    publish,
    setPublish,
    /** The question before anything is written: under the title, or beside the button of the shared text. */
    question: beside ? null : question,
    textQuestion: beside ? question : null,
  };
}
export type OwnVersion = ReturnType<typeof useOwnVersion>;
