// «Своя модель»: where it runs, its key and its name. Nothing is asked of the address before [Проверить]; what the check
// has found stands here, and only a model that answered can be saved. The key lives in this window alone and goes with it.
import { Button } from "@heroui/react";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import type { Agent } from "../chat/api";
import { Row } from "../settings/Row";
import { remark, say } from "../write/submitQueue";
import { atHome, before, type OwnCheck, type OwnModel, useOwn } from "./own";
import { Typed } from "./Typed";

/** The programs that show their models by themselves, and the usual service outside. */
const PLACES = {
  ollama: { name: "Ollama", address: "http://localhost:11434/v1" },
  lmstudio: { name: "LM Studio", address: "http://localhost:1234/v1" },
  openrouter: { name: "OpenRouter", address: "https://openrouter.ai/api/v1" },
  other: { name: "", address: "" },
} as const;
type Place = keyof typeof PLACES;
const LISTS: Place[] = ["ollama", "lmstudio"];
/** The entry «Вписать имя…»: no model is called so, a name has no space at its end. */
const BY_HAND = "by hand ";

function placeOf(address: string): Place {
  if (/^https:\/\/openrouter\.ai\//i.test(address)) return "openrouter";
  const port = atHome(address) ? /:(\d+)/.exec(address.slice("http://".length))?.[1] : undefined;
  return port === "11434" ? "ollama" : port === "1234" ? "lmstudio" : "other";
}

/** A model of the Ollama cloud answers under the address of this computer, but does not run on it. */
const inCloud = (name: string) => /[:-]cloud$/i.test(name);

type Field = "address" | "key" | "name";
/** The field each refusal is about, and its words (keeper.own.fault). */
const FAULTS: Record<string, Field> = {
  bad_address: "address",
  not_https: "address",
  silent: "address",
  key_refused: "key",
  no_model: "name",
};
/** These have words of their own for everybody (error.code). */
const OTHERS: Record<string, Field> = {
  address_private: "address",
  own_key_invalid: "key",
  own_name_invalid: "name",
};
type Wrong = { at?: Field; words: string };

function wrongOf(t: TFunction, error: unknown): Wrong {
  const code = error instanceof ApiError ? (error.code ?? "") : "";
  const at = FAULTS[code];
  if (at) return { at, words: t(`keeper.own.fault.${code}`) };
  return { at: OTHERS[code], words: errorText(error, t("region.offline")) };
}

const focusIn = (row: HTMLElement | null | undefined) =>
  row?.querySelector<HTMLElement>("input, .uisel button")?.focus();

/** A model of the cloud takes no room here. */
const sizeOf = (lang: string, bytes = 0) =>
  bytes < 1e7
    ? undefined
    : new Intl.NumberFormat(lang, {
        style: "unit",
        unit: "gigabyte",
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(bytes / 1e9);

export function OwnWindow({
  saved,
  was,
  worker,
  onClose,
  onSaved,
}: {
  /** The model saved before: there is one, so the window goes on from it. */
  saved?: OwnModel;
  /** Who answers now. */
  was?: Agent;
  /** The name of who goes on in the background. */
  worker?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const own = useOwn();
  const [place, setPlace] = useState<Place>(saved ? placeOf(saved.address) : "ollama");
  const [address, setAddress] = useState<string>(saved?.address ?? PLACES.ollama.address);
  const [key, setKey] = useState("");
  const [name, setName] = useState(saved?.name ?? "");
  /** The name is written by hand also where a list stands. */
  const [byHand, setByHand] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** What the last check of this address has found there. */
  const [found, setFound] = useState<OwnCheck>();
  /** It is true of what stands in the window now: the model may be saved. */
  const [good, setGood] = useState(false);
  const [wrong, setWrong] = useState<Wrong>();
  const [doing, setDoing] = useState<"check" | "save">();
  const rows = useRef<Partial<Record<Field, HTMLDivElement | null>>>({});
  const flight = useRef<AbortController>(undefined);
  useEffect(() => () => flight.current?.abort(), []);

  // the field a fault is about: the one of the key may only come with it
  useEffect(() => {
    if (wrong?.at) focusIn(rows.current[wrong.at]);
  }, [wrong]);
  useEffect(() => {
    if (byHand) focusIn(rows.current.name);
  }, [byHand]);

  const home = atHome(address);
  const outside = !home || inCloud(name);
  const hint = saved && address.trim() === saved.address ? saved.hint : null;
  const lists = LISTS.includes(place) && home && !byHand;
  const asksKey = !LISTS.includes(place) || !!hint || !!key || wrong?.at === "key";
  // at home the service takes the first model it finds there, elsewhere the person says which one
  const full =
    !!address.trim() && (home || !!name.trim()) && (place !== "openrouter" || !!key.trim() || !!hint);

  /** Something is changed: what the check has said is no longer about it. The names of the list are, until the address
   * is another one. */
  const anew = () => {
    flight.current?.abort();
    setDoing(undefined);
    setWrong(undefined);
    setGood(false);
  };
  const typed = (set: (value: string) => void) => (value: string) => {
    set(value);
    setDirty(true);
    anew();
  };
  const move = typed((value) => {
    setAddress(value);
    setFound(undefined);
  });
  const settle = (at: Place) => {
    setPlace(at);
    setAddress(PLACES[at].address);
    setKey("");
    setName("");
    setByHand(false);
    anew();
    setFound(undefined);
  };
  const body = (model: string) => ({
    address: address.trim(),
    name: model,
    // left out, it is the one that is kept for this address
    ...(key.trim() && { key: key.trim() }),
  });

  const check = async () => {
    if (!full || doing) return;
    anew();
    const mine = new AbortController();
    flight.current = mine;
    setDoing("check");
    try {
      const said = await own.check(body(name.trim()), mine.signal);
      if (mine.signal.aborted) return;
      setFound(said);
      setName(said.name);
      const at = FAULTS[said.result];
      if (at) setWrong({ at, words: t(`keeper.own.fault.${said.result}`) });
      else setGood(true);
      // a name written by hand that the list has
      if (said.models.includes(said.name)) setByHand(false);
    } catch (error) {
      if (mine.signal.aborted) return;
      setWrong(wrongOf(t, error));
    }
    setDoing(undefined);
  };
  const save = async () => {
    if (!found || doing) return;
    setDoing("save");
    try {
      await own.keep(body(found.name));
    } catch (error) {
      anew();
      return setWrong(wrongOf(t, error));
    }
    onSaved();
    onClose();
    const words = t("keeper.own.now", { model: found.name });
    const back = before(was);
    if (back) say("catalyst", words, t("keeper.undo"), () => own.giveBack(back));
    else remark(words);
  };
  const next = () => void (good ? save() : check());

  const fault = (at?: Field) =>
    wrong && wrong.at === at ? (
      <span className="fielderr" role="alert">
        {wrong.words}
      </span>
    ) : null;
  const row = (field: Field) => (el: HTMLDivElement | null) => {
    rows.current[field] = el;
  };
  const input = (field: Field, value: string, set: (value: string) => void, placeholder: string) => (
    <input
      className="fld"
      data-mono={field !== "key" || undefined}
      type={field === "key" ? "password" : "text"}
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      aria-label={t(field === "key" ? "keeper.key.value" : `keeper.own.${field}`)}
      aria-invalid={wrong?.at === field || undefined}
      placeholder={placeholder}
      value={value}
      onChange={(e) => set(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") next();
      }}
    />
  );
  const names = found?.models ?? [];
  const took = found?.seconds ?? 0;
  const digits = { maximumFractionDigits: took < 10 ? 1 : 0 };
  return (
    <Typed
      title={t("keeper.own.title")}
      lost={dirty && t("keeper.typed")}
      busy={doing === "save"}
      onClose={onClose}
      foot={(close) => (
        <>
          <Button size="sm" variant="outline" isDisabled={doing === "save"} onPress={close}>
            {t("keeper.cancel")}
          </Button>
          <Button size="sm" variant="primary" isDisabled={!full} isPending={!!doing} onPress={next}>
            {t(good ? "keeper.save" : "keeper.own.check")}
          </Button>
        </>
      )}
    >
      <p className="catalyst__lead">
        {[t("keeper.own.lead"), worker && t("keeper.own.stays", { name: worker })].filter(Boolean).join(" ")}
      </p>
      <Row
        label={t("keeper.own.where")}
        info={t(`keeper.own.${home ? (outside ? "cloud" : "home") : "outside"}_info`)}
        tone={outside ? "warning" : undefined}
      >
        <Select
          label={t("keeper.own.where")}
          line
          value={place}
          onChange={(id) => id !== place && settle(id as Place)}
        >
          {Object.entries(PLACES).map(([id, one]) => (
            <option key={id} value={id}>
              {one.name || t("keeper.own.other")}
            </option>
          ))}
        </Select>
      </Row>
      <Row ref={row("address")} label={t("keeper.own.address")}>
        {input("address", address, move, t("keeper.own.address_hint"))}
        {fault("address")}
      </Row>
      {asksKey && (
        <Row ref={row("key")} label={t("keeper.key.value")}>
          {input(
            "key",
            key,
            typed(setKey),
            hint ? t("keeper.by_key", { hint }) : place === "openrouter" ? "sk-…" : t("keeper.own.key_hint"),
          )}
          {fault("key")}
        </Row>
      )}
      <Row ref={row("name")} label={t("keeper.own.name")}>
        {lists ? (
          <Select
            label={t("keeper.own.name")}
            line
            value={name}
            onChange={(id) => {
              if (id === name) return;
              anew();
              setName(id === BY_HAND ? "" : id);
              setByHand(id === BY_HAND);
            }}
          >
            {!names.includes(name) && <option value={name}>{name || t("keeper.own.unnamed")}</option>}
            {names.map((one) => (
              <option key={one} value={one} data-note={sizeOf(i18n.language, found?.sizes[one])}>
                {one}
              </option>
            ))}
            <option value={BY_HAND}>{t("keeper.own.by_hand")}</option>
          </Select>
        ) : (
          input(
            "name",
            name,
            typed(setName),
            place === "openrouter" ? t("keeper.own.name_hint") : "qwen3:14b",
          )
        )}
        {fault("name")}
      </Row>
      {fault()}
      <div aria-live="polite">
        {found && good && (
          <div className="catalyst__ok">
            {found.result === "answers" ? (
              <>
                <Icon name="tick" />
                <b>{t("keeper.own.answers")}</b>
                <small>
                  {t("keeper.own.took", { n: new Intl.NumberFormat(i18n.language, digits).format(took) })}
                </small>
              </>
            ) : (
              <>
                <b>{t("keeper.own.poor")}</b>
                <InfoTip tone="warning">{t("keeper.own.poor_info")}</InfoTip>
              </>
            )}
          </div>
        )}
      </div>
    </Typed>
  );
}
