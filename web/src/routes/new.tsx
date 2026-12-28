import { createFileRoute, redirect, retainSearchParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { usePageName } from "../app/tabs/names";
import { draftFor, draftKeyAt } from "../app/tabs/ownDraft";
import { crystalParam } from "../features/crystals/choice";
import { useDraft } from "../features/write/drafts";
import { NewRecord } from "../features/write/NewRecord";

declare module "@tanstack/history" {
  interface HistoryState {
    fromMapCard?: boolean;
  }
}

/** The tab of a new record: its title as it is typed. Apart from the editor, which is not drawn anew for it. */
function TypedName({ of }: { of: string | null }) {
  const { t } = useTranslation();
  usePageName(useDraft(of).draft?.label?.trim() || t("edit.new_title"), "note");
  return null;
}

export const Route = createFileRoute("/new")({
  validateSearch: z.object({
    crystal: crystalParam,
    about: z.string().optional().catch(undefined),
    kind: z.string().optional().catch(undefined),
    related: z.string().optional().catch(undefined),
    issue: z.string().optional().catch(undefined),
    // папка новой записи из меню дерева: путь или «-» — корень; без него — из настроек
    folder: z.string().optional().catch(undefined),
    // отклонение: что было (запись, с которой начали)
    was: z.string().optional().catch(undefined),
    // решение отвечает на вопрос (страница вопроса, «Ответить»): связь answers уже задана
    answers: z.string().optional().catch(undefined),
    // черновик «В запись» из просмотра PDF (lit-19): карточка, страница и цитата уже в нём
    draft: z
      .string()
      .regex(/^[0-9a-f]{1,32}$/)
      .optional()
      .catch(undefined),
  }),
  // запись, начатая в папке одного кристалла, пишется в него: путь сюда берёт кристалл с собой, кроме тех, что назвали
  // его явно (TopBar: кристалл, выбранный только для просмотра, места не меняет). У записи — кристалл той (NewRecord)
  search: { middlewares: [retainSearchParams(["crystal"])] },
  beforeLoad: ({ search, preload }) => {
    // the form of a deviation keeps its text by what it was begun at
    if (preload || search.draft || search.kind === "deviation") return;
    const draft = draftFor(search);
    if (draft) throw redirect({ to: "/new", search: { ...search, draft }, state: true, replace: true });
  },
  component: function NewRoute() {
    const s = Route.useSearch();
    return (
      <>
        <TypedName of={s.kind === "deviation" ? null : draftKeyAt(s)} />
        <NewRecord
          about={s.about}
          kind={s.kind}
          related={s.related}
          issue={s.issue}
          folder={s.folder}
          was={s.was}
          answers={s.answers}
          draft={s.draft}
        />
      </>
    );
  },
});
