// «Скопировать в «Основной»»: a record of a cloud crystal gets a record of the person's own, paired with it. The cloud
// text goes into the main personal crystal: a chat or the Catalyst that reads it is named first. «Сохранить у себя»
// makes one of a typed text that may not go into its crystal any more; what others have there stays as it is.
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText, LocalError } from "../../api/errors";
import type { components } from "../../api/schema";
import { useCrystal } from "../crystals/choice";
import type { OwnTextNow } from "../live/fields";
import { Exposure, needsExposure } from "../versions/Exposure";
import { failed, remark, say } from "../write/submitQueue";
import { arriveOwn } from "./arrival";
import { recordPath } from "./ref";

/** publish: the own version goes on into another cloud crystal; text: what is typed over a record that takes no text of
 * this person any more. */
type Then = "own" | "publish" | { text: OwnTextNow };

export function useOwnVersion(
  view: Pick<components["schemas"]["RecordView"], "ref" | "versions" | "crystal">,
  /** All of the typed text is in the own record now: it goes from its place. The answer puts it back there. */
  onTaken: () => () => void,
) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const main = useCrystal().main?.name;
  const [asked, setAsked] = useState<Then | null>(null);
  const [busy, setBusy] = useState(false);
  /** The record that «Отправить копию в ›» sends: this one, or its own version. */
  const [publish, setPublish] = useState<string | null>(null);
  const make = async (then: Then) => {
    setBusy(true);
    try {
      const text = typeof then === "object" ? await then.text() : null;
      if (typeof then === "object" && !text) return;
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
      if (text) {
        const back = onTaken();
        const undo = async () => {
          const { skipped } = data(await api.POST("/records/away", { body: { refs: [made.ref] } }));
          if (skipped.length) throw new LocalError(t("page.try_again"));
          back();
          void qc.invalidateQueries();
          await navigate(recordPath(view.ref));
        };
        // one that was there already is not put away
        const done = main ? t("session.own_done", { crystal: main }) : t("session.saved");
        if (made.created === false) remark(done);
        else say(made.ref, done, t("write.undo"), undo);
      } else {
        const words = [
          t(made.created === false ? "version.own_existing" : "version.own_made"),
          // a deviation cannot keep its «было» in a personal crystal: say what it became
          made.kind_changed ? t("version.own_note") : "",
        ];
        arriveOwn(made.ref);
        remark(words.filter(Boolean).join(" "));
      }
      void navigate({ to: "/atom/$ref", params: { ref: made.ref } });
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  const ask = (then: Then) => (needsExposure(view.versions?.exposes) ? setAsked(then) : void make(then));
  return {
    ask,
    busy,
    /** The name of the crystal the own record goes into. */
    main,
    publish,
    setPublish,
    /** The question before anything is written, under the title. */
    question: asked && (
      <Exposure
        exposes={view.versions?.exposes}
        crystal={view.crystal?.name ?? ""}
        onCancel={() => setAsked(null)}
        onOk={() => {
          setAsked(null);
          void make(asked);
        }}
      />
    ),
  };
}
export type OwnVersion = ReturnType<typeof useOwnVersion>;
