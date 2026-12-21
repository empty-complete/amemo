# Каталист 03 · Чат, контекст и первый разбор — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Из заметки или графа получить проверенный ответ по конкретным версиям атомов с возможностью перейти к исходникам.

**Architecture:** Общий черновик фиксирует ссылки на контекст. Служба проверяет его до выдачи заданий и при подтверждении. Старые чаты доступны рядом с новыми запусками.

**Tech Stack:** React, TypeScript, CodeMirror, PostgreSQL, Starlette, Vitest, Playwright, pytest

---

[Итоговая спецификация](../specs/2026-12-21-amemo-catalyst-design.md), разделы 1, 4–6, 8.1. Зависимости — [план 01](2026-12-21-amemo-catalyst-01-scope.md), [план 02](2026-12-21-amemo-catalyst-02-runtime.md).

## Границы и файлы

- В `amemo/service/http_chat.py` существующий `conversation` принимает ограниченный набор полей, в `amemo/agents/chat.py` старые слоты связаны с историей. Не выдавать специалистам собственные старые слоты. Новые запросы идут через jobs из 02.
- Оболочка `web/src/app/shell/Sidebar.tsx` и экран `web/src/features/chat/AgentChat.tsx` получают поведение, совместимое с редизайном. Хранить состояние черновика по базе, владельцу и ID потока.
- Для связи истории с запуском добавить `amemo/sql/0047_catalyst_turn_job.sql` с локальной записью `catalyst_turn_job(thread, job, ordinal)`. Не помещать новые значения в старый CHECK поля task.

## Как выполнять

Работать в чистой ветке `feat/catalyst-03-dialogue` от базы с зависимостями. Имена миграций рассчитаны на порядок 01–07. Перед началом занять следующий свободный номер в `amemo/sql/`, не менять применённые миграции. Для новой таблицы указать класс в `amemo/sync_schema.py` и проверить `tests/test_sync_tables.py`, для секретов проверить `amemo/backup.py`. ID создавать через `amemo/ids.py`.

Тесты и полные сборки выполняют только GitHub Actions согласно `AGENTS.md`. Для первого красного шага создать черновой PR в `main` из ветки с тестом. Проверка `commits` на push проверяет только сообщения коммитов. Следующие push обновляют тот же PR. В шагах ниже «красный» означает отказ указанного сценария по ожидаемой причине, «зелёный» — успешную проверку того же сценария и регрессий на новом HEAD.

```bash
git push --set-upstream origin HEAD
gh pr create --draft --base main --fill
gh pr checks --watch --fail-fast
```

Для каждого изменения HTTP синхронно править `docs/api/http-v1.openapi.yaml`, поставляемую копию `amemo/service/http-v1.openapi.yaml` и `web/src/api/schema.d.ts` через `npm --prefix web run api:types`. Регистрация обработчиков в `amemo/service/app.py`, сверка в `tests/test_service_contract.py`. Строки интерфейса в `web/src/i18n/ru.json` и `web/src/i18n/en.json`. Ответы об ошибке не выдают чужие данные.

### Task 1. Заморозить выделение при наборе

**Files:** Создать `web/src/features/chat/context.ts` и `web/src/features/chat/ContextChips.tsx`. Изменить `web/src/features/write/BodyEditor.tsx`, `web/src/features/write/RecordEditor.tsx`, `web/src/features/record/Body.tsx`, `web/src/features/chat/Composer.tsx`. Тест — `web/src/features/chat/context.test.ts`.

- [ ] **1. Зафиксировать поведение** в `web/src/features/chat/context.test.ts`.

```typescript
import { expect, it } from "vitest";
import { freezeContext } from "./context";

it("keeps the first revision while typing", () => {
  const input = [{ ref: "a", revision: 3, quote: "мысль" }];
  const saved = freezeContext(input);
  input[0].revision = 4;
  expect(saved[0]).toEqual({ ref: "a", revision: 3, quote: "мысль" });
});
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- web/src/features/chat/context.test.ts` и `git commit -m "test(catalyst): freeze visible note selections in chat drafts"`. Отправить ветку, дождаться `web / web`. Ожидается отсутствие `freezeContext`.

- [ ] **3. Реализовать правило** в указанном модуле.

```typescript
type Entry = { ref: string; revision: number; quote?: string; start?: number; end?: number };
export function freezeContext(input: readonly Entry[]) {
  return input.map(entry => Object.freeze({ ...entry }));
}
```

- [ ] **4.** Отдавать из редактора диапазон и текст, для чтения привязывать выделение к исходному полю. Хранить начало включительно и конец исключительно в кодовых точках исходного текста. Явно переводить индексы UTF-16. При расхождении Markdown и отображения требовать однозначного совпадения. Несохранённое выделение отмечать как текст черновика без права незаметного применения.

- [ ] **5.** На первом введённом символе сохранить снимок. В видимых вложениях разрешить удаление, закрепление и явное обновление. Смена открытого атома не меняет готовый запрос. Прикреплённый файл передавать по локальному ID и версии, исключить произвольные пути. Перед отправкой показывать, какие именно фрагменты уйдут.

- [ ] **6. Проверить сквозной случай.** В `web/src/features/chat/AgentChat.test.tsx` открыть заметку с двумя одинаковыми фразами после эмодзи. Выделить вторую, начать ввод, перейти к другой заметке. До отправки модель не вызвана, после отправки получена только вторая фраза первой версии.

- [ ] **7. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): freeze visible note selections in chat drafts"`, `git push` и `gh pr checks --watch`. Должны пройти `web / web` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 2. Разрешить упоминания и точные подграфы

**Files:** Создать `web/src/features/chat/mentions.ts`, `web/src/features/map/selection.ts`. Изменить `web/src/features/map/MemoryMap.tsx`, `web/src/features/map/model.ts`, `web/src/features/chat/Composer.tsx`, `web/src/api/queries/index.ts`, `amemo/recipes.py`. Тест — `web/src/features/map/selection.test.ts`.

- [ ] **1. Зафиксировать поведение** в `web/src/features/map/selection.test.ts`.

```typescript
import { expect, it } from "vitest";
import { induced } from "./selection";

it("retains isolated selected nodes", () => {
  const graph = induced(["a", "b", "b"], [{source: "a", target: "x", rel: "ref"}]);
  expect(graph).toEqual({ids: ["a", "b"], links: []});
});
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- web/src/features/map/selection.test.ts` и `git commit -m "test(catalyst): bind scoped mentions and preserve isolated graph selections"`. Отправить ветку, дождаться `web / web`. Ожидается отсутствие `induced`.

- [ ] **3. Реализовать правило** в указанном модуле.

```typescript
import type { Link } from "./model";

export function induced(input: string[], links: Link[]) {
  const ids = new Set(input);
  return { ids: [...ids], links: links.filter(e => ids.has(e.source) && ids.has(e.target)) };
}
```

- [ ] **4.** На сервере сначала разрешить каждый ID по правам 01, затем получать только рёбра между разрешёнными вершинами. Возвращать все выбранные вершины, включая одинокие, с пересчитанными степенями. В карте отделить мультивыбор и уровень 0 от расширения вида на 1–3 шага. Кнопка «Спросить Каталиста» фиксирует выбранные версии.

- [ ] **5.** В `mentions.ts` связывать `$` с ролями, `&` с кристаллами, `@` с `mentionKind()` из `web/src/features/write/mentionKind.ts`, `#` с тегами, `[[` с атомами. Сохранять ссылку только после выбора. Искать постранично по доступным данным. Два одинаковых имени, формула и e-mail не создают неявных ссылок.

- [ ] **6.** Открывать чат в центре или рядом с заметкой согласно текущей компоновке. При возврате из карточки сохранять прокрутку чата, камеру, выбор узлов и черновик. Бейдж считает только разрешённые невиденные итоги и нерешённые подтверждения.

- [ ] **7. Проверить сквозной случай.** В `web/e2e/map-history.spec.ts` проверить переход граф → ответ → атом → назад. В `web/src/features/chat/AgentChat.test.tsx` выбрать запись за пределом первой страницы и роль с псевдонимом. Открытие соседей на карте не меняет отправленный набор.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): bind scoped mentions and preserve isolated graph selections"`, `git push` и `gh pr checks --watch`. Должны пройти `web / web` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 3. Соединить Каталиста, Диалектика и Рецензента

**Files:** Создать `amemo/catalyst/orchestrator.py` и `amemo/catalyst/evidence.py`. Изменить `amemo/agents/chat.py`, `amemo/service/http_catalyst.py`, `web/src/features/chat/api.ts`, `web/src/features/chat/AgentChat.tsx` и `web/src/features/chat/Answer.tsx`. Тест — `tests/test_catalyst_orchestrator.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_orchestrator.py`.

```python
from amemo.catalyst.orchestrator import steps

def test_compare_and_direct_command():
    assert steps("open") == {}
    assert steps("compare") == {"dialectician": [], "reviewer": ["dialectician"]}
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_orchestrator.py` и `git commit -m "test(catalyst): orchestrate a bounded dialectical review from chat"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие ограниченного плана.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def steps(intent):
    if intent == "open":
        return {}
    if intent == "compare":
        return {"dialectician": [], "reviewer": ["dialectician"]}
    raise ValueError("unknown_intent")
```

- [ ] **4.** Разрешать intent только из серверного реестра. Для open вызвать инструмент по ID без модели. Для compare получить версии и минимальные выдержки по 01, запустить граф 02. Определить встроенные инструкции на английском в `amemo/catalyst/roles/dialectician.md` и `amemo/catalyst/roles/reviewer.md`. Диалектик формулирует два тезиса, контекст, временную последовательность и сильнейшую альтернативу. Рецензент получает исходные фрагменты и проверяемые утверждения.

- [ ] **5.** Проверить структуру из раздела 6.1, точное существование цитаты в выданном диапазоне и соответствие версии. Удалить неподтверждённое основание с объяснением недостаточности данных. Отмечать несогласие, ограничивать повторные шаги. Записывать через 02 только служебные результаты. Возвращать карточки по проверенным ссылкам.

- [ ] **6.** В `web/src/features/chat/Answer.tsx` привязать действия к версии и отпечатку. При редактировании выделения показать разницу и требовать отдельное согласие. На сервере проверять совпадение диапазона и текущей версии, при расхождении вернуть 409 с предложением пересмотреть. При записи учитывать авторство 01. Создание нового атома — отдельный подтверждаемый путь.

- [ ] **7. Проверить сквозной случай.** В `tests/test_agent_chat.py` и `tests/test_chat_threads.py` сохранить старую историю. Новому сценарию подставить недопустимую третью ссылку и имитацию инструкции внутри записи. Получить ответ по двум разрешённым версиям без записи. Отдельно проверить повтор принятия правки и отказ при устаревшем основании.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): orchestrate a bounded dialectical review from chat"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

## Приёмка и возврат

- [ ] Сквозной тест `web/e2e/catalyst-context.spec.ts` проходит на русском и английском, с клавиатуры доступны выбор, удаление контекста и возврат. Ответ содержит две открываемые карточки, список атомов не меняется.
- [ ] При отключении новых поручений прежние чаты остаются читаемыми. Никогда не перенаправлять узкое поручение в старый поиск по всему хранилищу.

- [ ] Обновить индексы через `graphify update .` и `python3 tools/index-text.py build`. Сверить изменения с `git diff --stat origin/main...HEAD` и приложить к PR результаты Actions для последнего коммита, включая проверки обновления базы.
