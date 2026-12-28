// The file can come back while the path is being typed. Keep the form and its answer until the person leaves.
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import "../documents/i18n/load";

const FindFiles = lazy(async () => ({ default: (await import("../documents/FindFiles")).FindFiles }));

export function MissingFile({
  id,
  version,
  card,
  gone,
  may,
  partly,
}: {
  id: string;
  version: number;
  card?: string;
  gone: boolean;
  may: boolean;
  partly?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<boolean | undefined>();
  return (
    <>
      {gone && (
        <div className="file-missing">
          <span>{t("docs.card.no_file")}</span>
          {may && (
            <>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                className="smallbtn"
                aria-expanded={!!open}
                onClick={() => setOpen(!open)}
              >
                {t("docs.do.choose")}
              </button>
            </>
          )}
        </div>
      )}
      {partly && <span className="muted">{t("error.partly")}</span>}
      {may && open !== undefined && (
        <div hidden={!open}>
          <Suspense fallback={null}>
            <FindFiles id={id} version={version} card={card} />
          </Suspense>
        </div>
      )}
    </>
  );
}
