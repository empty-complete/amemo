// «Приложения»: где amemo доступен — программы на компьютере и облачные чаты.
import { ConnectionsSection } from "../../connections/ConnectionsSection";
import { Group } from "../Row";

export function AppsPage() {
  return (
    <Group>
      <div className="setblock">
        <ConnectionsSection />
      </div>
    </Group>
  );
}
