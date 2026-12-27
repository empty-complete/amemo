import { createFileRoute, retainSearchParams } from "@tanstack/react-router";
import { z } from "zod";
import { crystalParam } from "../features/crystals/choice";
import { NewRecord } from "../features/write/NewRecord";

declare module "@tanstack/history" {
  interface HistoryState {
    fromMapCard?: boolean;
  }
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
  component: function NewRoute() {
    const s = Route.useSearch();
    return (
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
    );
  },
});
