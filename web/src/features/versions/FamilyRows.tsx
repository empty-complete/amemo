// The rows of other cloud crystals that are the same record (net-2, «Один атом в нескольких кристаллах»): one line
// per crystal — «Такой же текст» or «Другой текст» · «Сравнить»; not folded — «Одна запись», «Разные записи»; folded
// by the person's click or with another text — «Разные записи»; marked apart — «Отменить». The service decides which rows these are (RecordView.versions.family).
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { refreshVersions, versionsApi } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { recordPath } from "../records/RecordLinks";
import { versionError } from "./words";
import "./i18n/load";

type Member = components["schemas"]["FamilyMember"];

export function FamilyRows({ recordRef, family }: { recordRef: string; family: Member[] | undefined }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!family || family.length === 0) return null;
  const run = async (key: string, call: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await call();
      refreshVersions(qc, recordRef);
      await qc.invalidateQueries({ queryKey: ["records"] });
    } catch (e) {
      setError(versionError(e, t));
    } finally {
      setBusy(null);
    }
  };
  return (
    <ul className="vfamily" aria-label={t("versions.title")}>
      {family.map((m) => (
        <li key={m.record} className="vfamily__row">
          <span className="vfamily__crystal">{m.crystal_name ?? ""}</span>
          <span className="vfamily__state">
            {m.same ? t("versions.family.same") : t("versions.family.differs")}
          </span>
          {!m.same && (
            <Link className="pillbtn" {...recordPath(m.record)}>
              {t("versions.family.compare")}
            </Link>
          )}
          {m.apart ? (
            <Button
              size="sm"
              variant="secondary"
              isPending={busy === `undo:${m.record}`}
              onPress={() => run(`undo:${m.record}`, () => versionsApi.apart(recordRef, m.record, true))}
            >
              {t("versions.act.undo")}
            </Button>
          ) : (
            (!m.folded || m.found === "person" || !m.same) && (
              <>
                {!m.folded && (
                  <Button
                    size="sm"
                    variant="secondary"
                    isPending={busy === `one:${m.record}`}
                    isDisabled={busy !== null}
                    onPress={() => run(`one:${m.record}`, () => versionsApi.one(recordRef, m.record))}
                  >
                    {t("versions.act.one")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  isPending={busy === `apart:${m.record}`}
                  isDisabled={busy !== null}
                  onPress={() => run(`apart:${m.record}`, () => versionsApi.apart(recordRef, m.record))}
                >
                  {t("versions.act.different")}
                </Button>
              </>
            )
          )}
        </li>
      ))}
      {error && (
        <li className="vfamily__error" role="alert">
          {error}
        </li>
      )}
    </ul>
  );
}
