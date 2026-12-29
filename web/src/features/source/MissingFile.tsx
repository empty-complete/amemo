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
  const [begun, setBegun] = useState(false);
  return (
    <>
      {may && (gone || begun) ? (
        <Suspense fallback={null}>
          <FindFiles
            id={id}
            version={version}
            card={card}
            gone={gone}
            partly={partly}
            begin={() => setBegun(true)}
          />
        </Suspense>
      ) : (
        gone && <span className="muted">{t("docs.file.missing")}</span>
      )}
      {!may && partly && <span className="muted">{t("error.partly")}</span>}
    </>
  );
}
