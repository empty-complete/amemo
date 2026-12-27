-- Ключ доступа для любого приложения (план 2026-12-15-amemo-cloud-access): та же выдача oauth_grant и тот же токен
-- oauth_token, только без входа через браузер — человек делает ключ в приложении, служба показывает его один раз и
-- хранит sha256. Токены в копию базы не идут (amemo/backup.py, NO_DATA), поэтому и ключ туда не попадает.

-- kind: вход приложения (sign_in) или ключ (key). У ключа нет клиента OAuth, адреса возврата и адреса ресурса: смена
-- публичного адреса ключей не гасит. key_tail — последние 4 знака ключа, по ним человек его узнаёт; outside — годится
-- ли доступ из интернета (false — ключ только этого компьютера).
ALTER TABLE oauth_grant ALTER COLUMN client DROP NOT NULL;
ALTER TABLE oauth_grant ALTER COLUMN client_host DROP NOT NULL;
ALTER TABLE oauth_grant ALTER COLUMN resource DROP NOT NULL;
ALTER TABLE oauth_grant ADD COLUMN kind text NOT NULL DEFAULT 'sign_in' CHECK (kind IN ('sign_in', 'key'));
ALTER TABLE oauth_grant ADD COLUMN key_tail text CHECK (key_tail ~ '^[A-Za-z0-9_-]{4}$');
ALTER TABLE oauth_grant ADD COLUMN outside boolean NOT NULL DEFAULT true;
ALTER TABLE oauth_grant ADD CONSTRAINT oauth_grant_shape CHECK (
    CASE WHEN kind = 'key'
        THEN client IS NULL AND client_host IS NULL AND resource IS NULL AND key_tail IS NOT NULL
        ELSE client IS NOT NULL AND client_host IS NOT NULL AND resource IS NOT NULL AND key_tail IS NULL AND outside
    END);

ALTER TABLE oauth_token DROP CONSTRAINT oauth_token_kind_check;
ALTER TABLE oauth_token ADD CONSTRAINT oauth_token_kind_check CHECK (kind IN ('access', 'refresh', 'key'));

-- Доступы, выключенные восстановлением копии, теперь видны человеку («Отключено после восстановления»). Приложение,
-- которое с тех пор вошло снова, такой строки уже не ждёт. Имя сверяется тоже: у программ этого компьютера адрес
-- возврата общий, 127.0.0.1.
UPDATE oauth_grant g SET revoked_why = 'person'
WHERE g.revoked_why = 'restored' AND EXISTS (
    SELECT 1 FROM oauth_grant n WHERE n.client_host = g.client_host AND n.client_name = g.client_name
        AND n.revoked_at IS NULL AND n.created_at > g.revoked_at);
