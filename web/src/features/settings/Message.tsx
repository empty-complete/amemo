// One message in the settings window. Changing pages does not shorten the time to undo an action.
import { Button } from "@heroui/react";
import { useSyncExternalStore } from "react";
import { Fault } from "./Row";

type Message = {
  text: string;
  error?: boolean;
  button?: string;
  press?: () => void;
  finish?: () => void;
  removing?: string;
};

let line: Message | undefined;
let timer: ReturnType<typeof setTimeout>;
const watchers = new Set<() => void>();
const watch = (fn: () => void) => {
  watchers.add(fn);
  return () => watchers.delete(fn);
};

function end(pressed = false) {
  clearTimeout(timer);
  window.removeEventListener("pagehide", finish);
  const old = line;
  line = undefined;
  for (const fn of watchers) fn();
  if (pressed) old?.press?.();
  else old?.finish?.();
}
const finish = () => end();
const start = () => {
  clearTimeout(timer);
  timer = setTimeout(finish, 6000);
};

export function announce(message: Message) {
  end();
  line = message;
  for (const fn of watchers) fn();
  window.addEventListener("pagehide", finish);
  start();
}

export const useMessage = () => useSyncExternalStore(watch, () => line);

export function SettingsMessage() {
  const message = useMessage();
  if (!message) return null;
  return (
    <div className="set-message" role="status">
      {message.error ? <Fault>{message.text}</Fault> : message.text}
      {message.button && (
        <Button
          size="sm"
          variant="ghost"
          onFocus={() => clearTimeout(timer)}
          onBlur={start}
          onHoverStart={() => clearTimeout(timer)}
          onHoverEnd={start}
          onPress={() => end(true)}
        >
          {message.button}
        </Button>
      )}
    </div>
  );
}
