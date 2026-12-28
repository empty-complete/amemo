import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { FirstLine } from "../../ui/FirstLine";
import { Icon } from "../../ui/icons";
import { RelativeTime } from "../../ui/RelativeTime";
import { CrystalSelect } from "../crystals/CrystalSelect";
import { useCrystal } from "../crystals/choice";
import { publicText } from "../write/quickDrafts";
import "./thought-suggestions.css";

/** Three recent records may already be the whole list. Count with the destination's filter. */
function AllRecords({ crystal }: { crystal: string | null }) {
  const { t } = useTranslation();
  const filter = crystal ? { crystal } : {};
  const total = useQuery(q.recordTotal(null, filter));
  if ((total.data ?? 0) <= 3) return null;
  return (
    <Link className="thought-suggestions__all" to="/records" search={filter as never}>
      {t("folders.all")}
      <Icon name="chev" />
    </Link>
  );
}

/** scope identifies the open vault and login. A marked draft keeps the recent-notes view. */
export function ThoughtSuggestions({ text, scope }: { text: string; scope: string }) {
  const { t, i18n } = useTranslation();
  const heading = useId();
  // Use the current end of a long draft; check the whole text for private spans before taking an excerpt.
  const query = publicText(text) === text ? Array.from(text.trim()).slice(-512).join("") : "";
  const [settled, setSettled] = useState("");
  useEffect(() => {
    if (!query) {
      setSettled("");
      return;
    }
    const timer = setTimeout(() => setSettled(query), 350);
    return () => clearTimeout(timer);
  }, [query]);
  const { id: crystal, labels } = useCrystal();
  const results = useQuery({
    ...q.thoughtSuggestions(query, scope, i18n.language, crystal),
    enabled: !query || settled === query,
  });
  return (
    <section className="thought-suggestions" aria-labelledby={heading}>
      <div className="thought-suggestions__head">
        <h2 id={heading} tabIndex={-1}>
          {t(query ? "thoughtSuggestions.related" : "thoughtSuggestions.recent")}
        </h2>
        <CrystalSelect />
      </div>
      <div aria-live="polite" aria-busy={results.isPending}>
        {results.isPending ? (
          <p className="waits">{t("thoughtSuggestions.loading")}</p>
        ) : results.isError ? (
          <p>
            {t("thoughtSuggestions.failed")}{" "}
            <button type="button" className="navlink" onClick={() => void results.refetch()}>
              {t("region.retry")}
            </button>
          </p>
        ) : results.data.length === 0 ? (
          <p>{t(query ? "thoughtSuggestions.noRelated" : "thoughtSuggestions.noRecent")}</p>
        ) : (
          <ul>
            {results.data.map((note) => (
              <li key={note.ref}>
                <Link to="/atom/$ref" params={{ ref: note.ref }} data-thought-ref={note.ref}>
                  <Icon name="file" />
                  <span className="thought-suggestions__main">
                    <span className="thought-suggestions__title">
                      {note.title || t("thoughtSuggestions.untitled")}
                    </span>
                    <span className="thought-suggestions__sub">
                      {labels && <CrystalLabel name={note.crystal.name} />}
                      <FirstLine recordRef={note.ref} />
                      <RelativeTime at={note.recorded_at} />
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!query && results.isSuccess && results.data.length === 3 && <AllRecords crystal={crystal} />}
    </section>
  );
}
