// «Подключения и траты»: which account works first, how dear the work may be, and the numbers amemo keeps about it.
import { Button } from "@heroui/react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { play } from "../../ui/motion/chips";
import { travels } from "../../ui/motion/slide";
import { useConnections } from "../chat/api";
import { GrayRows, Group, Row } from "../settings/Row";
import { Confirm } from "../team/Confirm";
import { remark } from "../write/submitQueue";
import { type Provider, useProviders, WAYS } from "./api";
import { useDeed } from "./deed";
import { Money } from "./Money";
import { Failed, OneOf } from "./parts";
import { type Spending, useSpending } from "./spending";
import { useSpent } from "./state";

const MODES = ["economy", "balanced", "quality"] as const;

type Way = { client: string; name: string; key?: string };

/** The connections that are there, in the order they work. */
function waysOf(order: readonly string[], providers: readonly Provider[]): Way[] {
  return order.flatMap((client) => {
    const way = WAYS[client];
    const provider = providers.find((p) => p.id === way?.of);
    if (!way || !provider) return [];
    const { name, accounts, account, installed } = provider;
    if (!way.key) {
      const out = !installed || account.state === "signed_out" || account.state === "missing";
      return out ? [] : [{ client, name }];
    }
    const keys = accounts.filter((a) => a.kind === "api_key");
    const key = keys.find((a) => a.active) ?? keys[0];
    return key ? [{ client, name, key: key.label ?? "" }] : [];
  });
}

export function UsageMore() {
  const { t } = useTranslation();
  const { owner } = useConnections();
  const listed = useProviders(owner);
  const { query: spending } = useSpending();
  const { erase } = useSpent();
  const [asks, setAsks] = useState(false);
  const error = (!spending.data && spending.error) || (!listed.data && listed.error);
  if (error)
    return <Failed error={error} again={() => Promise.all([spending.refetch(), listed.refetch()])} />;
  const providers = listed.data?.providers;
  const keys = providers?.some((p) => p.accounts.some((a) => a.kind === "api_key"));
  return (
    <>
      <Order providers={providers} />
      <Group title={t("keeper.more.spending")}>
        {keys && <Money />}
        <Mode />
      </Group>
      <Group title={t("keeper.more.stats")}>
        <Row label={t("keeper.more.stays")}>
          <Button size="sm" variant="outline" className="catalyst__bad" onPress={() => setAsks(true)}>
            {t("keeper.more.erase")}
          </Button>
        </Row>
      </Group>
      <Leaving>
        {asks && (
          <Confirm
            title={t("keeper.more.erase_ask")}
            text={t("keeper.more.erase_text")}
            action={t("keeper.more.erase")}
            onClose={() => setAsks(false)}
            run={async () => {
              await erase.mutateAsync();
              remark(t("keeper.more.erased"));
            }}
          />
        )}
      </Leaving>
    </>
  );
}

function Order({ providers }: { providers?: Provider[] }) {
  const { t } = useTranslation();
  const { query, save } = useSpending();
  const { faultOf, run } = useDeed();
  const rows = useRef(new Map<string, HTMLElement>());
  const were = useRef<Map<string, number>>(undefined);
  // while a change is on its way its new value stands
  const order = (save.isPending && save.variables.order) || query.data?.order;
  // both rows go to their new places from where they stood
  // biome-ignore lint/correctness/useExhaustiveDependencies: the order is what moves them
  useLayoutEffect(() => {
    const from = were.current;
    were.current = undefined;
    if (!from || !travels()) return;
    for (const [client, el] of rows.current) {
      const way = (from.get(client) ?? el.offsetTop) - el.offsetTop;
      if (way) play(el, [{ translate: `0 ${way}px` }, { translate: "0 0" }], 300, "--sp-move");
    }
  }, [order]);
  if (!order || !providers)
    return (
      <Group title={t("keeper.more.order")}>
        <GrayRows count={2} />
      </Group>
    );
  const ways = waysOf(order, providers);
  // one connection has no order
  if (ways.length < 2) return null;
  const signed = ways.findIndex((way) => way.key === undefined);
  const swap = (client: string, other: string) => {
    were.current = new Map([...rows.current].map(([id, el]) => [id, el.offsetTop]));
    // a connection that is not there now keeps its place
    const next = order.map((c) => (c === client ? other : c === other ? client : c));
    void run(client, () => save.mutateAsync({ order: next }));
  };
  return (
    <Group title={t("keeper.more.order")} info={t("keeper.more.order_info")}>
      {ways.map(({ client, name, key }, i) => {
        const words =
          key === undefined ? t("keeper.more.by_plan", { name }) : t("keeper.more.by_key", { name, key });
        const arrow = (way: "up" | "down", other?: Way) => (
          <button
            type="button"
            className="iconbtn catalyst__arrow"
            data-way={way}
            aria-label={t(`keeper.more.${way}`, { name: words })}
            aria-disabled={!other || undefined}
            onClick={() => other && swap(client, other.client)}
          >
            <Icon name="down" />
          </button>
        );
        const first = key !== undefined && i < signed;
        return (
          <Row
            key={client}
            ref={(el) => {
              if (el) rows.current.set(client, el);
              else rows.current.delete(client);
            }}
            long
            label={words}
            info={first && t("keeper.more.key_first")}
            tone={first ? "warning" : undefined}
            fault={faultOf(client)}
          >
            {arrow("up", ways[i - 1])}
            {arrow("down", ways[i + 1])}
          </Row>
        );
      })}
    </Group>
  );
}

function Mode() {
  const { t } = useTranslation();
  const { query, save } = useSpending();
  const { faultOf, run } = useDeed();
  return (
    <OneOf
      label={t("keeper.more.mode")}
      info={t("keeper.more.mode_info")}
      value={save.isPending ? save.variables.mode : query.data?.mode}
      options={MODES.map((mode) => [mode, t(`keeper.more.${mode}`)])}
      fault={faultOf("mode")}
      set={(mode) => void run("mode", () => save.mutateAsync({ mode: mode as Spending["mode"] }))}
    />
  );
}
