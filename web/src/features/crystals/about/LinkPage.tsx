// The page a stranger opens by the link of an administrator (net-8): https://<address>/about#<code> → /ui/about. No
// sign-in: the code from the fragment goes to POST /about/look, the answer is the name, «О чём», the topics and the
// number of records, or «Ссылка закрыта» (a wrong, a closed and no code look the same).
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../../api/schema";
import { takeCode } from "../../team/JoinPage";
import "./i18n/load";
import "./about.css";

type Public = components["schemas"]["AboutPublic"];

export function AboutLinkPage() {
  const { t } = useTranslation();
  const [code] = useState(takeCode);
  const [page, setPage] = useState<Public | null>(null);
  const [failure, setFailure] = useState<"closed" | "no_link" | null>(code ? null : "closed");

  useEffect(() => {
    if (!code) return;
    let live = true;
    fetch("/api/v1/about/look", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "omit",
      body: JSON.stringify({ link: code }),
    })
      .then(async (res) => {
        if (!live) return;
        if (res.ok) setPage((await res.json()) as Public);
        else setFailure(res.status === 404 ? "closed" : "no_link");
      })
      .catch(() => live && setFailure("no_link"));
    return () => {
      live = false;
    };
  }, [code]);

  return (
    <main className="signin">
      <section className="signin__box about" aria-label={t("about.title")} aria-busy={!page && !failure}>
        {failure && (
          <p className="fielderr" role="alert">
            {failure === "closed" ? t("about.link_closed") : t("about.no_link")}
          </p>
        )}
        {!page && !failure && <p className="muted">…</p>}
        {page && (
          <>
            <h1 className="title">{page.crystal.name}</h1>
            {page.about && (
              <div>
                <h2>{t("about.what")}</h2>
                <p className="about__text">{page.about}</p>
              </div>
            )}
            {page.topics.length > 0 && (
              <div>
                <h2>{t("about.topics")}</h2>
                <ul className="about__topics">
                  {page.topics.map((topic) => (
                    <li key={topic}>{topic}</li>
                  ))}
                </ul>
              </div>
            )}
            <p>{t("about.records", { count: page.records })}</p>
          </>
        )}
      </section>
    </main>
  );
}
