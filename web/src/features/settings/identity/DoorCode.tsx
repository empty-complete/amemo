// keys-4: in a plain browser the key addresses answer 403 door; this window asks once for the code that
// `amemo identity` prints and gives it to withDoor, which keeps it for the session of the browser.
import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../../ui/IconButton";
import { Leaving } from "../../../ui/Leaving";
import { useCopy } from "../../../ui/useCopy";
import { onDoor } from "./api";
import { KeyDialog } from "./KeyDialog";

const COMMAND = "amemo identity";

export function DoorCode() {
  const { t } = useTranslation();
  const copy = useCopy(t("identity.copy_failed"));
  const [answer, setAnswer] = useState<((code: string | null) => void) | null>(null);
  const [code, setCode] = useState("");
  useEffect(
    () =>
      onDoor(
        () =>
          new Promise<string | null>((resolve) => {
            setCode("");
            setAnswer(() => resolve);
          }),
      ),
    [],
  );
  const done = (value: string | null) => {
    answer?.(value);
    setCode("");
    setAnswer(null);
  };
  return (
    <Leaving>
      {answer && (
        <KeyDialog
          title={t("identity.code")}
          onClose={() => done(null)}
          actions={
            <>
              <Button size="sm" variant="ghost" onPress={() => done(null)}>
                {t("identity.cancel")}
              </Button>
              <Button size="sm" isDisabled={!code.trim()} onPress={() => done(code)}>
                {t("identity.next")}
              </Button>
            </>
          }
        >
          <label>
            {t("identity.code")}
            <input
              className="fld"
              autoComplete="off"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && code.trim()) done(code);
              }}
            />
          </label>
          <span className="settings__id">
            <code>{COMMAND}</code>
            <IconButton icon="copy" label={t("identity.copy")} onPress={() => void copy.copy(COMMAND, "")} />
          </span>
          <span role="status" className="muted">
            {copy.message}
          </span>
        </KeyDialog>
      )}
    </Leaving>
  );
}
