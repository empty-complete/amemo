-- Дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design, план 2026-12-15-amemo-duplicates).

-- 1. Причина очереди «дубликат»: две записи одного вида, похоже, об одной вещи.
ALTER TABLE review_item DROP CONSTRAINT review_item_reason_check;
ALTER TABLE review_item ADD CONSTRAINT review_item_reason_check CHECK (reason IN ('semantic', 'warning', 'high_risk',
    'semantic_doubt', 'edit', 'source_changed', 'audit', 'calibration', 'imported', 'divergence', 'duplicate'));
