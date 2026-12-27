-- «Сейчас» (спецификация 2026-12-24-amemo-live-editing-design, «Данные»; общая страница
-- 2026-12-24-amemo-people-network-shared, раздел 8): кто записал общий текст вместе. Файл целиком для всех частей
-- «Сейчас»: одна пустая колонка. NULL — обычная ревизия; значение — {"room", "version", "with": [{"uid", "name"}],
-- "more"}. Проверки здесь нет: форму проверяет код (amemo/live.py, together_ok). В content_hash и vk1 не входит.
ALTER TABLE atom_revision ADD COLUMN together jsonb;
