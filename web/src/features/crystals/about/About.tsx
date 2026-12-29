// The page «О кристалле» (net-8, spec «Кристаллы», «Страница кристалла»): what it is about, topics, the number of
// records, the owner, neighbours. An administrator edits «О чём» and the topics, makes and closes links, adds and
// removes neighbours. A neighbour is only an introduction: «Посмотреть» asks the neighbour's own server directly.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../../api/errors";
import { q } from "../../../api/queries";
import { aboutApi, teamQ } from "../../../api/queries/team";
import type { components } from "../../../api/schema";
import { Check } from "../../../ui/Check";
import { Unfold } from "../../../ui/Fold";
import { dayText } from "../../../ui/format";
import { RegionState } from "../../../ui/RegionState";
import { DoorCode } from "../../settings/identity/DoorCode";
import { Group, Item, PageRow, Row } from "../../settings/Row";
import { NeighbourAsk } from "../../team/Asks";
import { roleName } from "../../team/words";
import { FarRecent, FarTopic } from "../far/FarTopic";
import { Handover } from "./Handover";
import { MovedSign } from "./Moved";
import "./i18n/load";
import "./about.css";

type Page = components["schemas"]["AboutPage"];
type Public = components["schemas"]["AboutPublic"];

export function About({ crystal }: { crystal: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const kept = useQuery(teamQ.about(crystal));
  const [fresh, setFresh] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [links, setLinks] = useState(false);
  const page = fresh ?? kept.data;
  if (!page)
    return kept.isError ? (
      <RegionState
        state="error"
        message={errorText(kept.error, t("about.no_link"))}
        retry={() => void kept.refetch()}
      />
    ) : (
      <RegionState state="loading" />
    );
  const admin = page.role === "admin";
  const date = page.fetched_at ? dayText(page.fetched_at, i18n.language) : null;
  const reread = () => qc.invalidateQueries({ queryKey: ["crystal-about", crystal] });
  const topicKey = (topic: Page["topics"][number]) => JSON.stringify([topic.tag, topic.folder, topic.name]);
  const selected = page.brief ? page.topics.find((topic) => topicKey(topic) === opened) : undefined;
  const refresh = async () => {
    setBusy(true);
    try {
      setFresh(await aboutApi.fresh(crystal));
      await reread();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="about" aria-label={t("about.title")}>
      <header className="about__head">
        <h1>{page.crystal.name}</h1>
        {page.role && <span className="about__role">{roleName(t, page.role)}</span>}
      </header>
      <Group>
        {admin ? (
          <Edit crystal={crystal} page={page} onDone={setFresh} />
        ) : (
          page.about && (
            <Row label={t("about.what")} hint={<span className="about__text">{page.about}</span>} />
          )
        )}
        {page.owner && <Row label={t("about.owner_label")} value={page.owner.name} />}
        <Row label={t("about.record_count")} value={page.records} />
        {admin && page.owner && page.handover && (
          <Handover
            crystal={crystal}
            owner={page.owner.uid}
            change={page.handover}
            onDone={(signed) => {
              setFresh(signed);
              void reread();
            }}
          />
        )}
        {page.topics.length > 0 && (
          <div className="setblock">
            <h2>{t("about.topics")}</h2>
            <ul className="about__topics">
              {page.topics.map((topic) => (
                <li key={topicKey(topic)}>
                  {page.brief ? (
                    // «кратко» (net-9): the list of the topic comes from the server when the person opens it
                    <Button
                      size="sm"
                      variant={selected === topic ? "secondary" : "ghost"}
                      aria-expanded={selected === topic}
                      onPress={() => setOpened(selected === topic ? null : topicKey(topic))}
                    >
                      {topic.name} · {topic.n}
                    </Button>
                  ) : (
                    <Link
                      to="/records"
                      search={topic.folder ? { folder: topic.folder } : { tag: [topic.tag ?? topic.name] }}
                    >
                      {topic.name} · {topic.n}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
            <Unfold open={!!selected}>
              {selected && (
                <FarTopic
                  key={topicKey(selected)}
                  crystal={crystal}
                  tag={selected.folder ? null : (selected.tag ?? selected.name)}
                  folder={selected.folder}
                />
              )}
            </Unfold>
          </div>
        )}
        <Row
          label={t("about.updated")}
          value={date}
          fault={page.closed ? t("about.closed") : page.no_connection && t("about.no_link")}
        >
          <Button size="sm" variant="ghost" isPending={busy} onPress={() => void refresh()}>
            {t("about.refresh")}
          </Button>
        </Row>
        {page.brief && <FarRecent crystal={crystal} />}
        <Neighbours crystal={crystal} page={page} admin={admin} onChange={() => void refresh()} />
        {admin &&
          page.url &&
          (!links ? (
            // in brief every request to the server is a press: the page itself asks nothing (spec, rule 7)
            <PageRow label={t("about.links")} onOpen={() => setLinks(true)} />
          ) : (
            <Links crystal={crystal} base={page.url} />
          ))}
        {/* the members' amemo takes a new address only from the owner's id it remembers: a later owner signs one
         * after the former owner signed the change (Handover) */}
        {admin && page.owner?.id === kept.data?.owner_id && (
          <MovedSign crystal={crystal} owner={page.owner?.id} />
        )}
      </Group>
      {/* a plain browser: «Подписать» of either form asks for the code of this computer once */}
      {admin && <DoorCode />}
    </section>
  );
}

function Edit({ crystal, page, onDone }: { crystal: string; page: Page; onDone: (p: Page) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(page.about ?? "");
  const [chosen, setChosen] = useState<string[]>(page.chosen ?? []);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  if (!open)
    return (
      <Row label={t("about.what")} hint={page.about && <span className="about__text">{page.about}</span>}>
        <Button size="sm" variant="outline" onPress={() => setOpen(true)}>
          {t("about.edit")}
        </Button>
      </Row>
    );
  const names = page.topics.map((x) => x.name).slice(0, 40);
  return (
    <form
      className="setblock about__edit"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setFailure("");
        try {
          // one line for the service: a line break in it is a hidden character
          const about = text.trim().replace(/\s*\n\s*/g, " ");
          onDone(await aboutApi.put(crystal, about || null, chosen));
          setOpen(false);
        } catch (err) {
          setFailure(errorText(err, t("about.no_link")));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Row label={t("about.what")}>
        <textarea
          aria-label={t("about.what")}
          className="fld"
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
        />
      </Row>
      <fieldset>
        <legend>{t("about.topics")}</legend>
        {names.map((name) => (
          <Check
            key={name}
            className="about__pick"
            checked={chosen.includes(name)}
            disabled={!chosen.includes(name) && chosen.length >= 20}
            onChange={(on) => setChosen((c) => (on ? [...c, name] : c.filter((x) => x !== name)))}
          >
            {name}
          </Check>
        ))}
      </fieldset>
      <div className="about__by-link">
        <h3>{t("about.by_link")}</h3>
        <p>{text.trim()}</p>
        <p>{chosen.join(" · ")}</p>
      </div>
      {failure && <p role="alert">{failure}</p>}
      <div className="about__actions">
        <Button size="sm" variant="ghost" onPress={() => setOpen(false)} isDisabled={busy}>
          {t("about.cancel")}
        </Button>
        <Button size="sm" type="submit" isPending={busy}>
          {t("about.save")}
        </Button>
      </div>
    </form>
  );
}

function Neighbours({
  crystal,
  page,
  admin,
  onChange,
}: {
  crystal: string;
  page: Page;
  admin: boolean;
  onChange: () => void;
}) {
  const { t } = useTranslation();
  const [seen, setSeen] = useState<Record<string, Public | string>>({});
  const [adding, setAdding] = useState(false);
  const [paste, setPaste] = useState("");
  const [found, setFound] = useState<Public | null>(null);
  const [failure, setFailure] = useState("");
  const crystals = useQuery({ ...q.crystals(), retry: false });
  const list = page.neighbours ?? [];
  if (list.length === 0 && !admin) return null;
  // a neighbour connected here already: «Открыть» instead of «Попросить доступ» (a revoked or detached one may ask again)
  const connected = (id: string) =>
    (crystals.data?.crystals ?? []).some(
      (c) => c.id === id && c.remote && !STOPPED.includes(c.remote.state ?? ""),
    );
  return (
    <div className="setblock about__neighbours">
      {admin ? (
        <Row label={t("about.seen_by_all")}>
          <Button size="sm" variant="ghost" aria-expanded={adding} onPress={() => setAdding(!adding)}>
            {t(adding ? "about.cancel" : "about.add")}
          </Button>
        </Row>
      ) : (
        <h2>{t("about.neighbours")}</h2>
      )}
      <ul className="setlist">
        {list.map((n) => {
          const looked = seen[n.id];
          const here = connected(n.crystal);
          return (
            <Item
              key={n.id}
              name={n.name || hostOf(n.url)}
              state={[
                (n.topics ?? []).join(", "),
                t("about.row", { count: n.records ?? 0 }),
                n.name && hostOf(n.url),
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <div className="about__actions">
                {!here && (
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={async () => {
                      try {
                        const p = await aboutApi.lookNeighbour(crystal, n.id);
                        setSeen((s) => ({ ...s, [n.id]: p }));
                      } catch (err) {
                        setSeen((s) => ({
                          ...s,
                          [n.id]: errorText(err, t("about.no_link")),
                        }));
                      }
                    }}
                  >
                    {t("about.look")}
                  </Button>
                )}
                {admin && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={async () => {
                      try {
                        await aboutApi.removeNeighbour(crystal, n.id);
                        onChange();
                      } catch (err) {
                        setSeen((s) => ({
                          ...s,
                          [n.id]: errorText(err, t("about.no_link")),
                        }));
                      }
                    }}
                  >
                    {t("about.remove")}
                  </Button>
                )}
                {here ? (
                  <Link to="/crystal/$id" params={{ id: n.crystal }} className="about__open">
                    {t("about.open")}
                  </Link>
                ) : (
                  <NeighbourAsk crystal={n.crystal} link={n.link} via={crystal} />
                )}
              </div>
              {typeof looked === "string" && <p role="alert">{looked}</p>}
              {looked && typeof looked !== "string" && (
                <p className="about__looked">
                  {looked.crystal.name} · {looked.about ?? ""} · {(looked.topics ?? []).join(", ")}
                </p>
              )}
            </Item>
          );
        })}
      </ul>
      {admin && adding && (
        <form
          className="about__add"
          onSubmit={async (e) => {
            e.preventDefault();
            setFailure("");
            try {
              if (!found) {
                setFound(await aboutApi.look(paste.trim()));
                return;
              }
              await aboutApi.addNeighbour(crystal, found);
              setFound(null);
              setPaste("");
              setAdding(false);
              onChange();
            } catch (err) {
              setFailure(errorText(err, t("about.no_link")));
            }
          }}
        >
          <Row label={t("about.crystal_link")}>
            <input
              aria-label={t("about.crystal_link")}
              className="fld"
              type="url"
              value={paste}
              onChange={(e) => {
                setPaste(e.target.value);
                setFound(null);
              }}
            />
          </Row>
          {found && (
            <p className="about__looked">
              {found.crystal.name} · {found.topics.join(", ")}
            </p>
          )}
          {failure && <p role="alert">{failure}</p>}
          <div className="about__actions">
            <Button size="sm" type="submit" variant="secondary" isDisabled={!paste.trim()}>
              {found ? t("about.add") : t("about.look")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** The exchange stands and waits for the person (amemo/sync.py STOPPED): the person is not there any more. */
const STOPPED = ["revoked", "other_server", "history_changed", "format_newer", "detached"];

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function Links({ crystal, base }: { crystal: string; base: string }) {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: ["crystal-about-links", crystal],
    queryFn: () => aboutApi.links(crystal),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const qc = useQueryClient();
  const [whom, setWhom] = useState("");
  const [made, setMade] = useState<string | null>(null);
  const [failure, setFailure] = useState("");
  // a link with waiting requests asks first: «Заявки по ней: N» · «Оставить» · «Закрыть»
  const [asking, setAsking] = useState<string | null>(null);
  const close = async (lid: string, keep: boolean) => {
    setFailure("");
    setAsking(null);
    try {
      await aboutApi.closeLink(crystal, lid, keep);
      await qc.invalidateQueries({ queryKey: ["crystal-about-links", crystal] });
    } catch (err) {
      setFailure(errorText(err, t("about.no_link")));
    }
  };
  return (
    <Group title={t("about.links")}>
      <form
        className="setblock about__links"
        onSubmit={async (e) => {
          e.preventDefault();
          setFailure("");
          try {
            const out = await aboutApi.makeLink(crystal, whom.trim() || null);
            setMade(out.code);
            setWhom("");
            await qc.invalidateQueries({
              queryKey: ["crystal-about-links", crystal],
            });
          } catch (err) {
            setFailure(errorText(err, t("about.no_link")));
          }
        }}
      >
        <Row label={t("about.whom")}>
          <input
            aria-label={t("about.whom")}
            className="fld"
            maxLength={80}
            value={whom}
            onChange={(e) => setWhom(e.target.value)}
          />
        </Row>
        <div className="about__actions">
          <Button size="sm" type="submit" variant="secondary">
            {t("about.make")}
          </Button>
        </div>
      </form>
      {made && (
        <p className="about__made">
          <code>{`${base}/about#${made}`}</code>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => void navigator.clipboard?.writeText(`${base}/about#${made}`)}
          >
            {t("about.copy")}
          </Button>
        </p>
      )}
      {failure && <p role="alert">{failure}</p>}
      <ul className="setlist">
        {(list.data ?? [])
          .filter((l) => !l.closed_at)
          .map((l) => (
            <Item
              key={l.id}
              name={l.label ?? new Date(l.created_at).toLocaleDateString()}
              action={
                asking === l.id ? (
                  <span className="about__ask">
                    <span>{t("about.close_asks", { count: l.asks })}</span>
                    <Button size="sm" variant="ghost" onPress={() => void close(l.id, true)}>
                      {t("about.keep")}
                    </Button>
                    <Button size="sm" variant="secondary" onPress={() => void close(l.id, false)}>
                      {t("about.close")}
                    </Button>
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => ((l.asks ?? 0) > 0 ? setAsking(l.id) : void close(l.id, false))}
                  >
                    {t("about.close")}
                  </Button>
                )
              }
            />
          ))}
      </ul>
    </Group>
  );
}
