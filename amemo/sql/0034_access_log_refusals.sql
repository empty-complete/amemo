-- Журнал доступа (0033): строки отказов во входе и в приглашении служба удаляет сама — старше 30 дней и сверх
-- последних 20 000 (amemo.team.prune_refusals), иначе клиент без входа растил бы журнал без предела. Строки входов,
-- приглашений, ролей, исключений и токенов по-прежнему не меняются и не удаляются; UPDATE и TRUNCATE запрещены.
CREATE FUNCTION amemo_access_log_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' AND OLD.action IN ('sign_in_refused', 'join_refused') THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'amemo: % в таблице % запрещено — записи не меняются и не удаляются', TG_OP, TG_TABLE_NAME;
END
$$;

DROP TRIGGER access_log_immutable ON access_log;
CREATE TRIGGER access_log_immutable BEFORE UPDATE OR DELETE ON access_log
    FOR EACH ROW EXECUTE FUNCTION amemo_access_log_guard();
