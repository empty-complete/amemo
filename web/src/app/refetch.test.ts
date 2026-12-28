import { onlineManager, QueryClient } from "@tanstack/react-query";
import { networkModeAt } from "./refetch";

test("without a network the service of this computer is asked, a server is not", async () => {
  onTestFinished(() => onlineManager.setOnline(true));
  onlineManager.setOnline(false);
  const asked: string[] = [];
  const ask = (host: string) => {
    const networkMode = networkModeAt(host);
    const client = new QueryClient({ defaultOptions: { queries: { networkMode } } });
    const queryFn = () => asked.push(host);
    void client.fetchQuery({ queryKey: ["session"], queryFn });
    return client.getQueryState(["session"])?.fetchStatus;
  };
  expect(ask("127.0.0.1")).toBe("fetching");
  expect(ask("amemo.example.com")).toBe("paused");
  await vi.waitFor(() => expect(asked).toEqual(["127.0.0.1"]));
});
