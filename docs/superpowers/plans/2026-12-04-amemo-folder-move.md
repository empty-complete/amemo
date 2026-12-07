# Folder moves in the sidebar

## Follow-up from the independent service review

Chromium and SQL checks confirmed that moving the sample branch preserves record IDs, revision hashes, empty descendants and the registry's creation metadata. The [service regressions](../../../web/e2e/service/folder-state.spec.ts) also cover what the UI remembers after a successful move.

- [x] Home restores the moved descendant filter. A stale filter with zero results can be cleared directly from the map.
- [x] A new note saved after moving its configured default folder lands at the new path. SQL confirms the old branch stays absent.
- [x] The open History panel shows the move without a reload.
- [x] At 412 × 800, a keyboard move from a filtered records list returns focus to the visible Menu button after the drawer closes.

## Initial implementation

Use the full-cycle plan’s navigation acceptance case and legacy W9 sidebar requirements. The existing HTTP PATCH moves the full subtree atomically. The client supplies the full destination path, including a bare folder name for a move to root.

- [x] In `web/src/app/shell/Folders.test.tsx` seed Ресурсы/Астралит/Листы, a record and a duplicate. Open the menu with Shift+F10, check the available destinations and verify that resolving a duplicate issues one rename and preserves expanded descendants.
- [x] In `web/e2e/service/folder-move.spec.ts` exercise Chromium drag and keyboard actions against the real service. Read the folder of the original record reference before and after each move and reload. Watch the new tests fail at the absent entry points.
- [x] In `web/src/app/shell/Folders.tsx` extend the existing drop handler with a folder MIME type, add a root target and a person-only folder menu action. Use one validation and submit path for both gestures. Keep record drops intact.
- [x] In `web/src/app/shell/FolderMove.tsx` use a native destination selector and an editable leaf name, exclude the source subtree, detect a duplicate before PATCH, and leave the chooser available on a server conflict. Add the control labels to `web/src/i18n/{ru,en}.json`.
- [x] In `web/src/app/shell/folderTree.ts` map the expanded paths from the old prefix to the confirmed destination, then reveal the new ancestors. Invalidate tree, record list and record detail queries after success.
- [x] Run the focused Vitest suite, real-service Playwright regression, isolated PostgreSQL folder tests, typecheck, Biome and whitespace checks. Refresh the repository indexes. Submit the results to the coordinator for independent review.

## Verification

Before implementation the keyboard test could not find the move action, and a real browser drag left the original record in its source folder. The completed service scenario checks four moves, an attempted cycle, a known duplicate, a concurrent HTTP 409, keyboard focus, a clean axe scan of the dialog, the active folder URL and the original record link after reload. Independent review is coordinated separately.
