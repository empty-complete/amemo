"""Большая очередь проверки для снимков ui-review (план 2026-12-15-amemo-catalyst-review, задача 15).

Поверх образца seed_sample.py: сотни черновиков модели со смысловыми пунктами, вопросы человеку (опровергнутое,
правки) и остальное (замечания, высокий риск, изменился источник) — как в базе владельца 15 декабря, в уменьшенном
виде. Половина пунктов, кроме смысловых, получает совет Каталиста (часть — «уверен»), одна заметка Каталиста
нарушает правила (в ней «\\n\\n» и имя инструмента), в служебной памяти — один урок. Пишется прямо в базу:
автопроверка здесь не нужна.

Запуск: python tools/seed_review_queue.py (настройки — как у службы: AMEMO_DSN, AMEMO_AGENT).
"""
from __future__ import annotations

from datetime import datetime, timezone

from amemo import authorship, db, records, review, settings
from amemo.agents import lessons
from amemo.ids import uuid7
from amemo.maintenance import runs
from amemo.records import Item

MODEL = "model:claude-code"
COUNTS = {"semantic": 600, "warning": 120, "semantic_doubt": 40, "high_risk": 40, "source_changed": 20, "edit": 12}
# вопрос человеку — опровергнутое (review.lane_sql); замечания и прочее видны, когда их причину назвали
DETAILS = {"semantic_doubt": {"outcome": "refuted"}}
TOPICS = ["Ветровая нагрузка", "Снеговой район", "Крепление кронштейна", "Температура стекла", "Анкер в бетоне",
          "Шаг стоек", "Прогиб ригеля", "Тепловой зазор"]


def payload(n: int) -> dict:
    topic = TOPICS[n % len(TOPICS)]
    text = f"{topic}: значение {n % 17 + 1},{n % 10} для объекта {n // 8 + 1}"
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "body": {"ru": text + "."}}


def main() -> int:
    s = settings.load()
    person = s.agent
    with db.connect(s.dsn) as conn:
        db.prepare(conn)                # идёт до образца: база ещё пустая
        total = sum(COUNTS.values())
        made = []
        for start in range(0, total, 100):
            batch = [Item("atom", payload(n)) for n in range(start, min(total, start + 100))]
            done = records.commit(conn, batch, agent=MODEL, reason="sample review queue")
            made += [(r.record_id, r.revision_id, done.changeset_id) for r in done.revisions]
        reasons = [r for r, k in COUNTS.items() for _ in range(k)]
        items = []
        with conn.transaction():
            records._ensure_agent(conn, person)
            for (record_id, revision_id, changeset), reason in zip(made, reasons):
                item = review.insert_item(conn, "atom", record_id, revision_id, reason, changeset_id=changeset,
                                          details=DETAILS.get(reason, {}), agent=person, at=datetime.now(timezone.utc))
                if item:
                    items.append((item["id"], revision_id, reason))
        run = runs.start(conn, role="verifier", client="claude-code", requested="claude-opus-5-5",
                         interval_end=None)
        runs.finish(conn, run, state="done")
        advised = 0
        for n, (item_id, revision_id, reason) in enumerate(items):
            if reason == "semantic" or n % 2:
                continue
            sure = n % 3 != 0
            conn.execute(
                "INSERT INTO catalyst_verdict (id, run_id, review_item_id, revision_id, kind, recommend, sure, reason, "
                "state, decided_at) VALUES (%s, %s, %s, %s, 'recommendation', %s, %s, %s, 'published', now())",
                (uuid7(), run, item_id, revision_id, "reject" if n % 7 == 0 else "accept", sure,
                 "Замечание автопроверки не меняет смысла записи." if sure else "Не видно, откуда это значение."))
            advised += 1
        records.commit(conn, [Item("atom", {
            "kind": "note", "label": {"ru": "Ошибка вызова amemo_link_propose"},
            "summary_plain": {"ru": "Ошибка вызова amemo_link_propose"},
            "body": {"ru": "Вызов amemo_link_propose с id 01a27668-91c5-72e3-8c46-50b2525a847b отказал.\\n\\n"
                           "Смещения считать от названия."}})], agent=authorship.KEEPER_AGENT, reason="Catalyst note")
        lessons.flag_existing(conn)
        lessons.add(conn, "Цитату давать текстом; смещения необязательны.")
    print(f"review queue: {len(items)} items, {advised} with advice")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
