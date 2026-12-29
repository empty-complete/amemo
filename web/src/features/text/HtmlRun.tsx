// The row of a page with scripts and the frame a press opens under it. The press is the permission, every time:
// nothing runs by itself and nothing is remembered. The address of the frame opens once, and nothing of ours is in it:
// no message goes there or is heard from there. What it may do its service says (amemo/service/http_run.py).
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { isDark } from "../../app/theme";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { failed } from "../write/submitQueue";
import type { RunPlace } from "./run";
import "../record/i18n/load";

/** `places`: the rows of a drawn text (run.ts). */
export function HtmlRun({ places }: { places: readonly RunPlace[] }) {
  return (
    <>
      {places.map(({ node, html, code, name }, i) =>
        createPortal(
          code ? <Code box={code} name={name} /> : <Row html={html} name={name || "HTML"} />,
          node,
          String(i),
        ),
      )}
    </>
  );
}

/** Above the code of a named page, or under the first lines when only code is shown. */
function Code({ box, name }: { box: HTMLElement; name?: string }) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    box.id = id;
    if (name) box.hidden = !open;
    else box.dataset.closed = String(!open);
  }, [box, id, name, open]);
  const button = (
    <button
      type="button"
      className="morebtn"
      data-drawn=""
      aria-expanded={open}
      aria-controls={id}
      onClick={() => setOpen(!open)}
    >
      {t(open ? "page.less" : "text.show_code")}
      <Icon name="down" size={14} className="turns" />
    </button>
  );
  if (!name) return button;
  return (
    <>
      <div className="run__row run__row--closed" data-drawn="">
        <span className="run__name">{name}</span>
        <span className="muted">{t("page.run_desktop")}</span>
      </div>
      <div className="run__more">{button}</div>
    </>
  );
}

function Row({ html, name }: { html: string; name: string }) {
  const { t } = useTranslation();
  const finger = useRef(false);
  const run = useMutation({
    mutationFn: async () => {
      const theme = isDark() ? "dark" : "light";
      return data(await api.POST("/run", { body: { html, theme } })).src;
    },
    // the service is on this computer
    networkMode: "always",
    onError: (e) => failed(errorText(e, t("region.offline"))),
  });
  const src = run.data;
  return (
    <>
      <div className="run__row" data-drawn="">
        <span className="run__name">{name}</span>
        <Button
          size="sm"
          variant="tertiary"
          isPending={run.isPending}
          onPress={(e) => {
            finger.current = e.pointerType === "touch";
            if (src) run.reset();
            else run.mutate();
          }}
        >
          {t(src ? "text.stop" : "text.run")}
        </Button>
      </div>
      <Unfold open={!!src}>
        {src && <Frame key={src} src={src} name={name} finger={finger.current} onStop={run.reset} />}
      </Unfold>
    </>
  );
}

function Frame({
  src,
  name,
  finger,
  onStop,
}: {
  src: string;
  name: string;
  finger: boolean;
  onStop: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  useOwnKeys(frame, !finger, onStop);
  return (
    // biome-ignore lint/a11y/useIframeTitle: the accessible label avoids a browser tooltip
    <iframe
      ref={frame}
      className="run__frame"
      aria-label={name}
      sandbox="allow-scripts"
      allow="focus-without-user-activation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      referrerPolicy="no-referrer"
      src={src}
    />
  );
}

/** The keys go to the frame only when the person gave them: the pointer is over it, or Tab led there. A page that
 * takes them while one types elsewhere gives them back, and the third time it is stopped. `on` is false for a page
 * opened by a finger: it leaves no pointer over the frame, so a press there cannot be told from a theft. */
function useOwnKeys(frame: RefObject<HTMLIFrameElement | null>, on: boolean, onStop: () => void) {
  const stop = useRef(onStop);
  stop.current = onStop;
  useEffect(() => {
    if (!on) return;
    let last = document.activeElement;
    let tab = false;
    let times = 0;
    let soon = 0;
    const onKey = (e: KeyboardEvent) => {
      tab = e.key === "Tab";
    };
    const onFocus = (e: FocusEvent) => {
      if (e.target === frame.current) return;
      last = e.target as Element;
      tab = false;
    };
    const look = () => {
      const node = frame.current;
      if (!node || document.activeElement !== node || tab || node.matches(":hover")) return;
      times++;
      if (times === 3) stop.current();
      if (last instanceof HTMLElement) last.focus({ preventScroll: true });
    };
    // which element has the keys now is known a moment after the window has lost them
    const onBlur = () => {
      window.clearTimeout(soon);
      soon = window.setTimeout(look);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.clearTimeout(soon);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [frame, on]);
}
