// Once after the update that stopped copying files: two lines at the top of the main view, closed with a cross.
// Only in a personal base that already holds copies (earlier_copies); not on a team server page and not while the
// first launch or the connection wizard is open. The answer «no copies» sets the mark as well, so a new base never
// asks again.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { useFirstShown } from "../../app/first/shown";
import { IconButton } from "../../ui/IconButton";
import { remember, remembered } from "../../ui/remember";
import { useWizardShown } from "../connections/wizardStore";
import "./i18n/load";
import "./documents.css";

export function DocsNotice() {
  const { t } = useTranslation();
  const [done, setDone] = useState(() => remembered("docs-notice"));
  const session = useQuery({ ...q.session(), enabled: !done });
  const own = !!session.data?.owner && !session.data?.role;
  const view = useQuery({
    queryKey: ["settings-documents"],
    queryFn: async () => data(await api.GET("/settings/documents")),
    enabled: !done && own,
  });
  const wizard = useWizardShown();
  const card = useFirstShown();
  const earlier = view.data?.earlier_copies;
  useEffect(() => {
    if (!done && earlier === false) {
      remember("docs-notice");
      setDone(true);
    }
  }, [done, earlier]);
  if (done || !own || earlier !== true || wizard || card) return null;
  return (
    <div className="docs-notice" role="status">
      <p>
        {t("docs.notice.no_copy")} {t("docs.notice.kept")}
      </p>
      <IconButton
        icon="cross"
        label={t("window.close")}
        onPress={() => {
          remember("docs-notice");
          setDone(true);
        }}
      />
    </div>
  );
}
