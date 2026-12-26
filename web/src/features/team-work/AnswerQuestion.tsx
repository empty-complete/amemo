// «Ответить» на странице открытого вопроса: новое решение со связью answers или выбор уже записанного решения.
// Связь answers из решения закрывает вопрос (RecordParts), событие «Вопрос закрыт» строит служба (amemo/news.py).
import { Button, Dropdown, Label } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { issueText } from "../../api/issues";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { useRemoteOf, writeGate } from "../team/state";
import { useSubmit } from "../write/useSubmit";
import { useKindsOf } from "./allowed";
import { type Picked, RecordPick } from "./RecordPick";
import "./parts.css";
import "./team-work.css";

type View = components["schemas"]["RecordView"];

/** The person may answer: a live question in a crystal that takes new records and the kind «decision». */
export function mayAnswer(o: {
  person: boolean;
  live: boolean;
  create: string | null;
  allowed?: string[];
}): boolean {
  return o.person && o.live && o.create === null && (!o.allowed || o.allowed.includes("decision"));
}

export function AnswerQuestion({ view }: { view: View }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const submit = useSubmit();
  const base = useId();
  const session = useQuery(q.session());
  const crystal = view.crystal?.id ?? null;
  const gate = writeGate(useRemoteOf(crystal).remote).create;
  const allowed = useKindsOf(crystal);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Picked>(null);
  // the link is sent after the undo window: a refusal is said here, next to «Ответить», not lost
  const [failure, setFailure] = useState("");
  const live = ["draft", "needs_review", "auto_verified", "verified"].includes(view.status);
  const person = !!session.data?.can_write && !!session.data.agent.startsWith("person:");
  if (!mayAnswer({ person, live, create: gate, allowed })) return null;
  const save = () => {
    if (!picked) return;
    setFailure("");
    submit(
      {
        proposals: [],
        links: [{ rel: "answers", src: picked.ref, dst: view.ref }],
        ...(crystal ? { crystal } : {}),
      },
      {
        label: picked.label,
        what: t("teamwork.news.event.question_closed").toLowerCase(),
        kind: "decision",
        about: [],
        onDone: () => {
          void qc.invalidateQueries({ queryKey: ["links"] });
          void qc.invalidateQueries({ queryKey: ["news"] });
        },
        onIssues: (list, message) => setFailure(list[0] ? issueText(list[0]) : message),
      },
    );
    setPicking(false);
    setPicked(null);
  };
  return (
    <>
      <Dropdown>
        <Button size="sm" variant="secondary" className="tw-answer">
          {t("teamwork.answer.menu")}
        </Button>
        <Dropdown.Popover>
          <Dropdown.Menu
            aria-label={t("teamwork.answer.menu")}
            onAction={(key) => {
              if (key === "new")
                void navigate({
                  to: "/new",
                  // no crystal in the address: it would become the chosen crystal; the form takes the question's
                  search: { kind: "decision", answers: view.ref } as never,
                });
              if (key === "pick") setPicking(true);
            }}
          >
            <Dropdown.Item id="new" textValue={t("teamwork.answer.new")}>
              <Label>{t("teamwork.answer.new")}</Label>
            </Dropdown.Item>
            <Dropdown.Item id="pick" textValue={t("teamwork.answer.pick")}>
              <Label>{t("teamwork.answer.pick")}</Label>
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
      {failure && (
        <p role="alert" className="tw-form__error">
          {failure}
        </p>
      )}
      <ModalOverlay
        isOpen={picking}
        onOpenChange={(open) => {
          setPicking(open);
          if (!open) setPicked(null);
        }}
        isDismissable
        className="modal-overlay"
      >
        <Modal className="modal">
          <Dialog className="modal__in" aria-labelledby={`${base}-title`}>
            <form
              className="tw-form"
              onSubmit={(e) => {
                e.preventDefault();
                save();
              }}
            >
              <Heading slot="title" id={`${base}-title`}>
                {t("teamwork.answer.pick")}
              </Heading>
              <div className="tw-form__field">
                <label htmlFor={`${base}-decision`} className="sr-only">
                  {t("teamwork.answer.search")}
                </label>
                <RecordPick
                  id={`${base}-decision`}
                  value={picked}
                  onChange={setPicked}
                  search={t("teamwork.answer.search")}
                  kind="decision"
                  crystal={crystal}
                />
              </div>
              <div className="tw-form__foot">
                <Button type="submit" isDisabled={!picked}>
                  {t("teamwork.answer.menu")}
                </Button>
                <Button variant="ghost" onPress={() => setPicking(false)}>
                  {t("teamwork.deviation.cancel")}
                </Button>
              </div>
            </form>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}
