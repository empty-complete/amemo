// «Отправить…» of my version: the publish dialog of cloud crystals in its sending mode (PublishDialog, version).
import { Suspense } from "react";
import { PublishDialog } from "../team/lazy";

export function SendVersion({
  recordRef,
  label = "",
  crystal,
  head,
  onClose,
  onDone,
}: {
  recordRef: string;
  label?: string;
  crystal: { id: string; name: string };
  head: string;
  onClose: () => void;
  onDone: (status: string) => void;
}) {
  return (
    <Suspense fallback={null}>
      <PublishDialog
        refs={[recordRef]}
        label={label}
        version={{ recordRef, crystal, head }}
        onClose={onClose}
        onDone={onDone}
      />
    </Suspense>
  );
}
