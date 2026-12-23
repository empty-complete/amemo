import { Button } from "@heroui/react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, problemText } from "../../api/errors";
import { folderApi } from "../../api/folders";
import type { components } from "../../api/schema";
import { savedScope, saveScope } from "../../features/map/prefs";
import { Select } from "../../ui/Select";
import { inFolder, moveFolderPreferences, remapFolderPath } from "./folderTree";

type Folder = components["schemas"]["Folder"];
const pathsOf = (folders: Folder[]): string[] => folders.flatMap((f) => [f.path, ...pathsOf(f.children)]);
const leafOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
type Choice = { from: string; parent: string; name: string; error?: string };

export function useFolderMove(folders: Folder[] | undefined) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const router = useRouter();
  const navigate = useNavigate();
  const paths = useMemo(() => new Set(pathsOf(folders ?? [])), [folders]);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [focus, setFocus] = useState<string | null>(null);
  // the tree on screen comes from its own queries (by crystal and author): look again once they have arrived
  const loading = useIsFetching({ queryKey: ["folders"] });
  // biome-ignore lint/correctness/useExhaustiveDependencies: loading — the trees on screen changed
  useEffect(() => {
    if (!focus || choice || !paths.has(focus)) return;
    const row = document.querySelector<HTMLElement>(`[data-folder-path="${CSS.escape(focus)}"]`);
    if (row) {
      row.focus();
      // A rewritten filter closes the narrow column. Its hidden link cannot receive focus.
      if (document.activeElement !== row) {
        document.querySelector<HTMLButtonElement>('.bar__menu[aria-expanded="false"]')?.focus();
      }
      setFocus(null);
    }
  }, [choice, focus, paths, loading]);

  const destination = ({ parent, name }: Choice) =>
    (parent ? `${parent}/` : "") + name.trim().normalize("NFC");
  function validation(c: Choice) {
    if (!paths.has(c.from) || (c.parent && !paths.has(c.parent))) return t("error.code.folder_not_found");
    if (!c.name.trim() || c.name.includes("/")) return t("error.code.folder_invalid");
    const to = destination(c);
    if (to !== c.from && paths.has(to)) return t("error.code.folder_exists");
    return null;
  }
  async function rename(source: string, destination: string) {
    const { from, to } = await folderApi.rename(source, destination);
    moveFolderPreferences(from, to);
    const scope = savedScope();
    if (scope.folder) {
      const folder = remapFolderPath(scope.folder, from, to);
      if (folder !== scope.folder) saveScope({ ...scope, folder });
    }
    setChoice(null);
    const active = router.state.location.search.folder;
    if (active && inFolder(active, from)) {
      await navigate({
        search: (prev) => ({ ...prev, folder: remapFolderPath(active, from, to) }) as never,
        replace: true,
      });
    }
    setFocus(to);
    await Promise.all(
      ["folders", "records", "records-about", "record", "history", "changes", "graph"].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }
  async function submit(c: Choice) {
    if (pending.current || inFolder(c.parent, c.from)) return;
    if (validation(c)) {
      setChoice(c);
      return;
    }
    const to = destination(c);
    if (to === c.from) return;
    pending.current = true;
    setBusy(true);
    try {
      await rename(c.from, to);
    } catch (e) {
      setChoice({ ...c, error: e instanceof ApiError ? problemText(e) : String(e) });
      void qc.invalidateQueries({ queryKey: ["folders"] });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function close() {
    if (!choice || pending.current) return;
    setFocus(choice.from);
    setChoice(null);
  }
  const invalid = choice && validation(choice);
  const error = invalid ?? choice?.error;
  return {
    rename,
    choose: (from: string) => setChoice({ from, parent: parentOf(from), name: leafOf(from) }),
    drop: (from: string, parent: string | null) => submit({ from, parent: parent ?? "", name: leafOf(from) }),
    dialog: choice && (
      <ModalOverlay
        isOpen
        onOpenChange={(open) => !open && close()}
        isDismissable={!busy}
        className="modal-overlay"
      >
        <Modal className="modal">
          <Dialog className="modal__in" aria-label={t("folders.move_branch", { name: leafOf(choice.from) })}>
            <Heading slot="title">{t("folders.move_branch", { name: leafOf(choice.from) })}</Heading>
            <form
              className="folder-move"
              onSubmit={(e) => {
                e.preventDefault();
                void submit(choice);
              }}
            >
              <div className="folder-move__field">
                <span aria-hidden="true">{t("folders.move_title")}</span>
                <Select
                  label={t("folders.move_title")}
                  disabled={busy}
                  value={choice.parent}
                  onChange={(parent) => setChoice({ ...choice, parent, error: undefined })}
                >
                  <option value="">{t("folders.root")}</option>
                  {[...paths]
                    .filter((path) => !inFolder(path, choice.from))
                    .map((path) => (
                      <option key={path} value={path}>
                        {path}
                      </option>
                    ))}
                </Select>
              </div>
              <label>
                {t("folders.name")}
                <input
                  className="fld"
                  value={choice.name}
                  disabled={busy}
                  onChange={(e) => setChoice({ ...choice, name: e.target.value, error: undefined })}
                />
              </label>
              {error && (
                <p className="fielderr" role="alert">
                  {error}
                </p>
              )}
              <div className="editor__foot">
                <button
                  className="pillbtn"
                  type="submit"
                  disabled={busy || !!invalid || destination(choice) === choice.from}
                >
                  {t("folders.move_confirm")}
                </button>
                <Button type="button" variant="ghost" onPress={close} isDisabled={busy}>
                  {t("folders.cancel")}
                </Button>
              </div>
            </form>
          </Dialog>
        </Modal>
      </ModalOverlay>
    ),
  };
}
