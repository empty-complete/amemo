// «Вопросы»: частые вопросы о Каталисте и слова приложения — из glossary.json, без обращения к модели.
import { useTranslation } from "react-i18next";
import { Fold } from "../../ui/Fold";
import { langOf, questions, terms } from "./glossary";

export function Questions() {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  return (
    <div className="chat-help">
      <section aria-labelledby="chat-help-faq">
        <h3 id="chat-help-faq">{t("chat.faq")}</h3>
        {questions(lang).map((item) => (
          <Fold key={item.id} className="chat-faq" level={4} summary={item.q}>
            <p>{item.a}</p>
          </Fold>
        ))}
      </section>
      <section aria-labelledby="chat-help-words">
        <h3 id="chat-help-words">{t("chat.words")}</h3>
        <dl className="chat-words">
          {terms(lang).map((term) => (
            <div key={term.id}>
              <dt className="sr-only">{term.term}</dt>
              <dd>
                {term.what} {term.use}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
