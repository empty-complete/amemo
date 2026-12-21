import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { Icon } from "../../ui/icons";
import { useText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { useCrystal } from "../crystals/choice";
import { sentence } from "./shown";
import "./catalogue.css";

export function KindCatalogue() {
  const { t } = useTranslation();
  const { lang, text } = useText();
  const { id, main } = useCrystal();
  // Without a selection the schema API serves the main crystal. Keep its
  // counts and the list opened from a tile in the same crystal.
  const crystal = id ?? main?.id;
  const types = useQuery({ ...q.templates("atom", id), staleTime: 0 });
  const vocab = useQuery({ ...q.vocab("kind", id), staleTime: 0 });
  const definitions = new Map(vocab.data?.map((entry) => [entry.code, entry.definition]));
  const byName = new Intl.Collator(lang);
  const entries = (types.data ?? [])
    .map((type) => {
      const label = sentence(text(type.label) || type.code, lang);
      const definition = text(definitions.get(type.code));
      const meaning =
        type.pack === "core"
          ? t(`catalogue.meanings.${type.code}`, { defaultValue: definition })
          : definition;
      return { type, label, meaning };
    })
    .sort((a, b) => {
      const noteFirst = Number(b.type.code === "note") - Number(a.type.code === "note");
      return noteFirst || byName.compare(a.label, b.label) || byName.compare(a.type.code, b.type.code);
    });
  const error = types.error ?? vocab.error;
  const session = useQuery(q.session());
  return (
    <section className="catalogue" aria-labelledby="catalogue-title">
      <header className="catalogue__head">
        <h1 id="catalogue-title">{t("catalogue.title")}</h1>
        {session.data?.can_write && session.data.agent.startsWith("person:") && (
          <Link className="chipbtn" to="/kinds" search={{ view: "templates" }}>
            <Icon name="pencil" size={14} />
            {t("catalogue.manage")}
          </Link>
        )}
      </header>
      {error ? (
        <RegionState
          state="error"
          message={errorText(error, t("region.offline"))}
          retry={() => {
            void types.refetch();
            void vocab.refetch();
          }}
        />
      ) : types.isPending || vocab.isPending ? (
        <RegionState state="loading" />
      ) : !entries.length ? (
        <RegionState state="empty" text={t("catalogue.empty")} />
      ) : (
        <ul className="catalogue__grid">
          {entries.map(({ type, label, meaning }) => (
            <li key={type.code}>
              <Link
                className="catalogue__tile"
                to="/records"
                search={{ target: "atom", kind: [type.code], crystal }}
              >
                <strong>{label}</strong>
                {meaning && <span className="catalogue__meaning">{meaning}</span>}
                <span className="catalogue__count">
                  {typeof type.records === "number"
                    ? t("records.count", { count: type.records })
                    : t("catalogue.unknown")}
                  <Icon name="chev" size={13} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
