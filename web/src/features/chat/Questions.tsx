// «Вопросы»: частые вопросы о Каталисте и слова приложения — из glossary.json, без обращения к модели.
import { useTranslation } from "react-i18next";
import { langOf, questions, terms } from "./glossary";

export function Questions() {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  return (
    <div className="chat-help">
      <section aria-labelledby="chat-help-faq">
        <h3 id="chat-help-faq">{t("chat.faq")}</h3>
        {questions(lang).map((item) => (
          <details key={item.id} className="chat-faq">
            <summary>{item.q}</summary>
            <p>{item.a}</p>
          </details>
        ))}
      </section>
      <section aria-labelledby="chat-help-words">
        <h3 id="chat-help-words">{t("chat.words")}</h3>
        <dl className="chat-words">
          {terms(lang).map((term) => (
            <div key={term.id}>
              <dt>{term.term}</dt>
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
