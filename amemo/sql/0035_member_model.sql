-- Сервер команды: явное имя модели участника (X-Amemo-Agent: model:…) принадлежит тому участнику, который первым им
-- воспользовался. Захваты задач и пунктов проверки привязаны к имени агента, поэтому модель другого участника с тем же
-- именем отвечает 409 model_taken и не может продолжить, отпустить или решить чужой захват (amemo.team.claim_model).
-- Модели по умолчанию (model:member.<имя>) уникальны сами и здесь не записываются.
CREATE TABLE member_model (
    agent         text PRIMARY KEY REFERENCES agent (id) CHECK (agent LIKE 'model:%'),
    person        uuid NOT NULL REFERENCES member (person) ON UPDATE CASCADE,
    first_used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX member_model_person ON member_model (person);
