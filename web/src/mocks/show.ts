// The walkthrough lives in the mock build only. Its addresses and writes use the same stores as the tests.
import type { components } from "../api/schema";
import { applyTheme } from "../app/theme";
import { setEffectsChoice } from "../ui/motion/effects";
import { cloudMock } from "./access";
import { autobackupMock } from "./autobackup";
import { careMock } from "./care";
import { resetConnections, SAMPLES } from "./connections";
import { db, MAIN_CRYSTAL, openSample, rememberEdit, sampleWriter } from "./db";
import { bibliography, citedBy, documentRows, type Row } from "./documents";
import graph from "./fixtures/graph-base.json";
import roles from "./fixtures/graph-roles-map.json";
import type { CatalystScene } from "./handlers-chat";
import { deviceDrafts, writeSample } from "./handlers-d";
import { documentSettings } from "./handlers-e";
import { resetMaintenance } from "./handlers-linking";
import { resetUpdates } from "./handlers-u";
import { keyMock, SAMPLE_IDS } from "./keys";
import { ANNA, ago, BUILD, id, samples, TIMUR } from "./needSamples";
import { needsMock } from "./needs";
import { notesMock } from "./notes";
import { noKey, peopleMock } from "./people";
import { picturesMock } from "./pictures";
import { rightsMock } from "./rights";
import { sampleTalk } from "./talk";
import { connectTeam, ME, TEAM, TEAM_NAME, team } from "./team";
import { teamWorkMock } from "./teamWork";
import { CLOUD_REF, R, VERSIONED, versionPayload, versionsMock } from "./versions";

type Mode = "sample" | "first";
type Need = components["schemas"]["Need"];
const KEY = "amemo.mock.show";
const MAIN = { id: MAIN_CRYSTAL, name: "Основной" };
const CLOUD = { id: TEAM, name: TEAM_NAME };
const MARIA = { uid: ME, name: "Мария Лунина", agent: "person:maria" };
const INBOX = id(911);
const MEMORY = id(912);
const AGENTS = id(913);
const CABLE = "Проекты/Канатная дорога";
const PLAN = "https://station.example.org/plan.png";
const meteo = (end: string) => `atm:0193b7c2-5e1a-7d40-9f2e-${end.padStart(12, "0")}`;
const road = `atm:${id(204)}`;

export function showMode(params: URLSearchParams): Mode | null {
  const asked = params.get("show");
  const mode = asked === "first" ? "first" : asked === null ? null : "sample";
  try {
    if (mode) sessionStorage.setItem(KEY, mode);
    const kept = sessionStorage.getItem(KEY);
    return kept === "sample" || kept === "first" ? kept : null;
  } catch {
    return mode;
  }
}

function people() {
  peopleMock.reset();
  if (db.show?.card) peopleMock.own = db.show.card;
  keyMock.name = db.person.name;
  peopleMock.servers = 1;
  const { own } = peopleMock;
  if (own.card && !db.show?.card) own.card.about = "Метеоролог станции";
  own.crystals = [{ remote: TEAM, crystal: TEAM_NAME, want: false, result: null }];
  const others = [
    { ...ANNA, agent: "person:belova", portrait: SAMPLE_IDS.entered, about: "Метеоролог" },
    { ...TIMUR, agent: "person:kim", portrait: SAMPLE_IDS.file, about: "Инженер" },
  ];
  peopleMock.rows = others.map(({ uid, name, agent, portrait, about }) => ({
    who: uid,
    name,
    num: null,
    label: null,
    met: [{ crystal: TEAM_NAME, host: null }],
    removed: false,
    card: { id: portrait, about },
    writers: [agent],
  }));
  team.members = [db.person, ...others].map(({ uid, name, agent }, i) => ({
    uid,
    name,
    agent,
    role: i ? "member" : "admin",
    joined_at: ago(480 - i * 48),
    invited_by: i ? ME : null,
    removed_at: null,
    removed_by: null,
    tokens: 1,
  }));
  team.tokens = team.tokens.map((token, i) => ({
    ...token,
    person: team.members[i]?.uid,
    created_at: ago(480 - i * 48),
    last_used_at: ago(i + 1),
  }));
  team.invitations = [];
  team.about = "Проверяем датчики на Чайной горе и ведём журнал наблюдений.";
  team.log = team.log.map((entry, i) => ({
    ...entry,
    action: i === 2 ? "team_init" : "join",
    actor: i === 2 ? null : team.members[2 - i]?.uid,
    person: i === 2 ? null : team.members[2 - i]?.uid,
    at: ago(384 + i * 48),
  }));
}

function settings(restored: boolean) {
  resetConnections(...SAMPLES.show(!!db.show?.wizard));
  cloudMock.open();
  rightsMock.reset();
  const rights = db.show?.rights;
  if (rights) {
    rightsMock.state.version = rights.version;
    rightsMock.state.given = new Map(rights.given);
    rightsMock.state.chosen = new Map(rights.chosen);
  }
  if (!restored) {
    cloudMock.window();
    const ask = cloudMock.ask({ client_name: "Claude Cloud" });
    cloudMock.decide(ask.id, { decision: "approve", crystals: { [MAIN.id]: "service", [TEAM]: "read" } });
    cloudMock.typed(ask.id);
    const grant = db.access.grants[0];
    if (grant) Object.assign(grant, { created_at: ago(72), last_used_at: ago(1) });
  }
  rightsMock.state.used = ["claude-code"];
  rightsMock.state.server.set(TEAM, "read");
  autobackupMock.show("idle");
  autobackupMock.view.last = ago(5);
  resetMaintenance(ago(4));
  resetUpdates({ current: "0.1.0a20", state: "idle", checked_at: ago(2), latest: null, message: "" });
}

// The cable car cases use other ids for some of the same records. Link every occurrence to one page.
function news() {
  needsMock.show("crowded");
  needsMock.gone = new Set(db.show?.gone);
  needsMock.cloud = CLOUD;
  const news = teamWorkMock.state.news;
  const events = news.get(BUILD.id)?.events ?? [];
  news.delete(BUILD.id);
  news.set(TEAM, { events });
  teamWorkMock.state.kinds.set(TEAM, { team: true, allowed: null });
  const refs = new Map<string, string>([["Канатная дорога на Чайную гору", road]]);
  versionsMock.news = {};
  const link = (one: Need["refs"][number]) => {
    if (!one.title) return;
    const known = refs.get(one.title);
    if (known) one.ref = known;
    else refs.set(one.title, one.ref);
  };
  const connect = (row: Need) => {
    if (row.crystal) row.crystal = row.crystal.id === BUILD.id ? CLOUD : MAIN;
    if (row.who?.name === "Ирина Волкова") row.who = ANNA;
    row.refs.forEach(link);
    row.items.forEach(connect);
    if (row.kind === "declined") row.key = row.key.replace(/:[^:]+$/, `:${R.shared}`);
    if (row.kind === "versions" && row.refs[0]) {
      const i = Object.keys(versionsMock.news).length;
      const version = id(117 + i);
      versionsMock.news[row.refs[0].ref] = { ref: meteo(`e0${i}`), version };
      row.values = { ...row.values, version };
    }
    if (row.kind === "two_values") {
      const values = row.values as NonNullable<components["schemas"]["NeedValues"]["two_values"]>;
      values.sides.forEach(link);
    }
    if (row.kind === "signin") row.values = { ...row.values, until: ago(-1) };
  };
  const pair = samples("double")[0];
  if (pair) {
    pair.refs = pair.refs.map((r) => ({ ...r, title: "Иван Орлов" }));
    needsMock.rows.push(pair);
  }
  // Some rows share objects with other scenes in needSamples.
  needsMock.rows = structuredClone(needsMock.rows);
  needsMock.rows.forEach((row) => {
    if (row.key !== pair?.key) connect(row);
    else row.crystal = MAIN;
  });
  needsMock.done = structuredClone(needsMock.done);
  for (const { row } of needsMock.done) row.refs.forEach(link);
  for (const { ref, label } of events) if (label) refs.set(label, ref);
  return { refs, pair: pair?.refs ?? [] };
}

const TEXT: Record<string, string> = {
  "01": "Станция на мачте М-2. Раз в минуту передаёт температуру, влажность и давление по RS-485.",
  "02": "Проверяем по эталонному термометру. В мороз ниже −40 °C снимаем показания вручную.",
  "03": "Ёмкостный датчик на северной стороне мачты. После заморозка сверяем с психрометром.",
  "04": "Датчик подключён к третьему входу станции. Перед обходом сверяем ноль с барометром.",
  "05": "Мачта держится на трёх растяжках. После ветра проверяем натяжение и крепление к плите.",
  "06": "На первой странице приведена комплектация, на второй — диапазоны и погрешности датчиков.",
  "07": "У прежней партии Т-1 диапазон уже. При поверке смотрим на год выпуска.",
  "08": "На площадке у нижней станции сравниваем датчики МС-1 с контрольными приборами.",
  "09": "Рабочий диапазон нового Т-1 указан на второй странице руководства.",
  "0a": "При поверке разность с эталонным термометром не должна превышать 0,3 градуса.",
  "0c": "Давление записываем в гектопаскалях без пересчёта к уровню моря.",
  "0d": "Нижний край датчика располагаем в двух метрах от земли, выше зимних сугробов.",
  "0e": "Один пакет в минуту. Часы станции сверяем в начале каждой смены.",
  "0f": "При отключении сети станция переходит на запасной аккумулятор.",
  "10": "Закрываем крышку до щелчка и проверяем уплотнение у кабельного ввода.",
  "11": "В сильный мороз термометр работает, но производитель не гарантирует точность.",
  "12": "Старый датчик оставляем запасным. На площадке уже стоит новая серия.",
  "13": "Для журнала наблюдений достаточно половины градуса. У нового датчика есть запас.",
  "14": "Температура, при которой пар начинает конденсироваться. На холодном датчике образуется иней.",
  "15": "Датчики не ниже 2 м от земли — так снег не заметает их зимой. Высоту меряем от плиты.",
  "16": "После заморозка показания стоят у 100 % час или два. После оттаивания всё возвращается.",
  "17": "Положить оба термометра в тень. Через четверть часа сравнить и записать разность.",
  "18": "Иней на корпусе даёт 99–100 %. Испытать обогрев или заменить датчик?",
  "19": "Станция отправляет три показания в одном пакете. При пропуске проверяем обе клеммы линии.",
  "1a": "Измеряли у блока питания при работающих датчиках. На обогрев нужен отдельный запас.",
  "1b": "За минуту температура меняется меньше погрешности Т-1. Более частый опрос не нужен.",
  "1c": "У первого образца был алюминиевый корпус. На новой станции стоит полимерный.",
  "1d": "На краях шкалы датчик продолжает измерять влажность, но точность уже неизвестна.",
  "1e": "Проверить верхний и средний хомуты, растяжки и основание. Записать, что нашли.",
  "1f": "Когда на корпусе иней, рядом с показанием отмечаем время последней ручной сверки.",
};

function logText() {
  const date = (days: number) =>
    new Date(ago(days * 24)).toLocaleDateString("ru", { day: "2-digit", month: "2-digit" });
  return [
    `На мачте [[${meteo("05")}|М-2]] сравнили [[${meteo("03")}|В-2]] с психрометром.`,
    "",
    "| День | В-2, % | Психрометр, % | Воздух, °C |",
    "| --- | ---: | ---: | ---: |",
    `| ${date(3)} | 99 | 88 | −2,4 |`,
    `| ${date(2)} | 100 | 89 | −4,0 |`,
    `| ${date(1)} | 97 | 87 | −3,1 |`,
    "",
    "> [!warning] Иней на датчике",
    "> При инее берём показания психрометра. В-2 завышает влажность на 10–11 пунктов.",
    "",
    `![План площадки](${PLAN})`,
    "",
    `См. [[${VERSIONED}|погрешность В-2]] и [[${meteo("18")}|вопрос об обогреве]].`,
  ].join("\n");
}

function dateRecord(ref: string, recorded_at: string) {
  const row = db.records.find((r) => r.ref === ref);
  const view = db.views[ref];
  if (row && view) row.recorded_at = view.recorded_at = recorded_at;
  const event = db.events.find((e) => e.ref === ref);
  if (event) event.at = recorded_at;
}

const NOTES: Record<string, string> = {
  "Канатная дорога на Чайную гору": "От нижней станции до чайного дома девять опор. Подъём за шесть минут.",
  "Высота опоры": "От плиты до башмака четвёртой опоры намерили 12 метров. В паспорте указано 14.",
  "Уход за кабинами": "Кабины моют вручную раз в неделю. Проверить, осталась ли щётка на нижней станции.",
  "Ветер для остановки": "При порывах свыше 12 м/с движение прекращают. Замер у пятой опоры.",
  "Длина пролёта": "От оси четвёртой опоры до пятой по чертежу 186 м.",
  "Масса кабины": "До установки сидений пустая кабина весила 2,8 т.",
  "Опоры 5 и 6 из бетона": "Кран не пройдёт по размытой дороге. Зальём обе опоры на месте.",
  "Стальные опоры": "Собираем секции внизу, на склоне соединяем болтами.",
  "Как снимать людей с кабины": "На учениях сверяем порядок действий с дежурным и отмечаем время спуска.",
  "Порядок утреннего пуска": "Снять показания МС-1 и осмотреть трассу. Первый круг пройти без пассажиров.",
  "Как менять ролики на опоре": "Сменный комплект хранить парами. После замены внести номера в журнал.",
  "Мороз для остановки": "Ниже −30 °C дежурный сверяется с паспортом привода.",
  "Осмотр опор": "После сильного ветра осматриваем фундамент, болты и положение роликов.",
  "Ветер на опоре 5": "На открытом участке порывы вдвое сильнее, чем у станции внизу.",
  "Диаметр каната": "На барабане указан диаметр 42 мм. Проверить бирку второй бухты.",
  "Кто делает расчёт?": "До пятницы нужен расчёт ветровой нагрузки на опору 4.",
  "Расчёт опоры 4 делаю я": "Тимур пришлёт расчёт вместе с замерами ветра.",
  "Договор на ремонт": "До подписания добавить срок поставки роликов и стоимость подъёма на склон.",
  "Смена длится двенадцать часов": "Дежурный принимает журнал в восемь утра и передаёт в восемь вечера.",
  "Ветер для остановки по расчёту": "В проекте указан предел 15 м/с. Сравнить с приказом начальника дороги.",
  "Длина пролёта по расчёту": "С учётом перепада высот между опорами получается 188 метров.",
  "Масса кабины по расчёту": "С сиденьями и ограждением пустая кабина весит 3,1 тонны.",
  "Пуск на неделю позже": "Кабины придут седьмого числа. Нужен ещё день на испытания без пассажиров.",
  "Пуск первого июня": "Открыть дорогу к началу сезона, если успеем принять все кабины.",
  "Снег задержит монтаж на неделю": "После снегопада кран не доберётся до пятой опоры. Переносим монтаж.",
  "Кто везёт бетон?": "До заливки четвёртой опоры уточнить у подрядчика, какая машина пойдёт наверх.",
  "Опор на трассе девять": "Четыре опоры стоят на склоне, остальные на двух площадках.",
  "Подъём занимает шесть минут": "Замерили по часам от закрытия дверей до остановки у чайного дома.",
  "Запасной привод дизельный": "В баке должно хватать топлива на два полных круга.",
  "Ролики меняют парами": "Так износ на осях каретки остаётся равномерным.",
  "Канат растягивается за лето": "В сентябре снять метки натяжителя и сравнить с весенними.",
  "Ролики шумят на морозе": "Проверить смазку при следующем осмотре перед пуском.",
  "Опора 4": "Стоит у начала крутого участка, на высоте 860 м.",
  "Опора № 4": "Обозначение четвёртой опоры в паспорте дороги.",
  "Порядок осмотра дороги весной": "После схода снега проверить основания опор и водоотвод.",
};

const OBSERVATIONS: Record<string, string> = {
  "0f0": "Здесь собраны наблюдения и результаты поверки В-2 на мачте М-2.",
  "941": "К рассвету корпус холоднее воздуха. На нём оседает влага.",
  "942": "Под крышкой видны капли. Осмотреть уплотнитель и просушить плату.",
  "943": "На солнце корпус нагревается на три градуса. Помогает белый экран.",
  "944": "До поправок сравнить В-2 с психрометром в тени.",
  "945": "В сухой камере показание за неделю выросло на один пункт.",
  "946": "Поправку вносить только после поверки эталонного термометра.",
  "958": "На холодной плате конденсат. При поверке В-2 записывать и температуру корпуса.",
  "94c": "На снимке видны следы воды у кабельного ввода.",
  "94f": "Вести питание обогрева отдельной парой от блока у основания мачты.",
};

/** Give every list row a body, so that the pencil can save it and a link opens the same record as the map. */
function records({ refs, pair }: ReturnType<typeof news>) {
  db.folders.push(CABLE);
  const december = new Date();
  december.setMonth(11, 1);
  if (december.getTime() > Date.now()) december.setFullYear(december.getFullYear() - 1);
  const recent: Record<string, number> = { "16": 0.1, "15": 0.4, "0b": 1, "1e": 2, "18": 24, "03": 25 };
  for (const [i, row] of db.records.entries()) {
    const { ref, label, about, value, kind_or_class: kind } = row;
    const end = ref.slice(-2);
    const text = TEXT[end];
    const old = db.views[ref];
    const mine = row.agent.startsWith("person:") || ref === VERSIONED;
    const agent = mine ? db.person.agent : "model:claude-code";
    const at = i === 0 ? december.toISOString() : ago(recent[end] ?? (i + 2) * 9);
    const body = end === "16" ? logText() : text;
    const payload = {
      kind,
      label: { ru: label },
      summary_plain: { ru: text ?? label },
      tags: row.tags,
      about: about.map((a) => a.ref),
      ...(value ? { content: { values: [{ ...value, property: "value" }] } } : {}),
      ...old?.payload,
      ...(body ? { body: { ru: body } } : {}),
    };
    const written = sampleWriter(agent);
    Object.assign(row, written, { recorded_at: at });
    db.views[ref] = {
      ancestors: old?.ancestors ?? [],
      sources: old?.sources ?? [],
      review_state: old?.review_state ?? "none",
      usefulness: null,
      ...row,
      revision: ref === VERSIONED ? 3 : 1,
      payload,
      open_items: [],
    } as (typeof db.views)[string];
    if (end === "1e") db.placement[ref] = INBOX;
    if (end === "1f") db.placement[ref] = AGENTS;
    db.events.push({
      type: "revision",
      id: id(2000 + i),
      at,
      ref,
      label,
      ...written,
      revision: ref === VERSIONED ? 3 : 1,
    } as (typeof db.events)[number]);
  }
  for (const ref of Object.keys(db.views)) {
    if (!db.records.some((r) => r.ref === ref)) delete db.views[ref];
  }
  for (const item of db.reviewItems) {
    item.created_at = db.views[item.ref]?.recorded_at ?? ago(24);
    if (item.closed_at) item.closed_at = ago(3);
  }
  const check = meteo("1e");
  const note = db.views[check];
  const summary = db.records.find((row) => row.ref === check);
  const item = db.reviewItems.find((one) => one.ref === check && one.reason === "edit");
  if (note && summary && item) {
    const changeset = id(983);
    const at = ago(1);
    const body = note.payload;
    const review = db.reviewViews[item.id];
    if (review?.proposed) {
      review.proposed.agent = "model:claude-code";
      review.item.created_by = "model:claude-code";
      review.proposed.payload.body.ru = "Проверить все три хомута и растяжки. Записать, что нашли.";
      Object.assign(review, { current: { revision: 2, payload: body } });
    }
    Object.assign(note, { open_items: [item], payload: { ...body, tags: [] } });
    summary.tags = [];
    rememberEdit(check, changeset);
    summary.tags = ["метео"];
    summary.recorded_at = at;
    Object.assign(note, { revision: 2, recorded_at: at, payload: { ...body, tags: summary.tags } });
    notesMock.put(check, { catalyst: { changeset, at, acts: [{ do: "tag", label: "метео" }], left: [] } });
    db.events.push({
      type: "revision",
      id: id(984),
      at,
      ref: check,
      label: summary.label,
      ...sampleWriter(),
      changeset,
      revision: 2,
    } as (typeof db.events)[number]);
  }
  const put = (ref: string, label: string, text: string, kind: string, crystal: string, about = [road]) => {
    const folder = crystal === MAIN.id ? CABLE : undefined;
    writeSample(
      ref,
      {
        label: { ru: label },
        summary_plain: { ru: text },
        body: { ru: text },
        kind,
        about,
        tags: [folder ? "трасса" : "наблюдения"],
        scope: { folder },
      },
      crystal,
    );
    const recorded_at = ago(20 + db.records.length * 2);
    const row = db.records[0];
    const view = db.views[ref];
    if (!row || !view) return;
    if (crystal === TEAM) {
      const event = teamWorkMock.state.news.get(TEAM)?.events.find((one) => one.ref === ref);
      const anna = Object.values(versionsMock.news).some((other) => other.ref === ref);
      const by = (event ? event.by.uid === ANNA.uid : anna || db.records.length % 2) ? ANNA : TIMUR;
      const agent = by === ANNA ? "person:belova" : "person:kim";
      const written = sampleWriter(agent, by);
      Object.assign(row, written);
      Object.assign(view, written);
    }
    row.recorded_at = view.recorded_at = recorded_at;
    const event = db.events.at(-1);
    if (event) {
      Object.assign(event, { at: recorded_at, agent: row.agent, credit: row.credit, person: view.person });
    }
  };
  const shared = new Set(teamWorkMock.state.news.get(TEAM)?.events.map((event) => event.ref));
  for (const row of needsMock.rows)
    if (row.crystal?.id === TEAM) for (const { ref } of row.refs) shared.add(ref);
  for (const [label, ref] of refs) {
    const event = teamWorkMock.state.news.get(TEAM)?.events.find((one) => one.ref === ref);
    const kind = event?.kind ?? (ref === road ? "project" : label.endsWith("?") ? "question" : "note");
    const text = NOTES[label] ?? `${label}. Сверить с журналом нижней станции на следующем обходе.`;
    const other = versionsMock.news[ref];
    const crystal = shared.has(ref) && !other ? TEAM : MAIN.id;
    put(ref, label, text, kind, crystal, ref === road ? [meteo("08")] : [road]);
    if (other) {
      const updates: Record<string, string> = {
        "Как снимать людей с кабины": "До учений проверить радиосвязь с дежурным на обеих станциях.",
        "Ветер на опоре 5": "На пятой опоре ветер измеряем каждый час, а при порывах каждые десять минут.",
        "Смена длится двенадцать часов": "Зимой дежурные сменяют друг друга каждые восемь часов.",
      };
      put(other.ref, `${label} · Метеостанция`, updates[label] ?? text, kind, TEAM);
      dateRecord(ref, ago(74));
      dateRecord(other.ref, ago(26));
    }
  }
  pair.forEach(({ ref }, i) => {
    const text = i ? "Подписал акт приёмки опор." : "Ведёт монтаж на Чайной горе.";
    put(ref, "Иван Орлов", text, "person", MAIN.id);
  });
  // The bridges of the map use another ten station records. A click on a witness opens its page.
  for (const { ref, label, kind_or_class: kind } of roles.nodes) {
    const text = OBSERVATIONS[ref.slice(-3)] ?? label;
    const about = [kind === "topic" ? meteo("03") : meteo("f0")];
    const ru = { ru: text };
    writeSample(ref, { kind, label: { ru: label }, about, body: ru, summary_plain: ru });
    dateRecord(ref, ago(24 * 7 + db.records.length));
  }
  db.graph.edges.push(...structuredClone([...graph.edges, ...roles.edges.filter((e) => e.rel !== "about")]));
  const mine = db.views[VERSIONED];
  if (mine) {
    const label = "Влажность выше 90 % зимой на Чайной горе";
    put(CLOUD_REF, label, TEXT["03"] ?? label, "parameter", TEAM, [meteo("03")]);
    const row = db.records[0];
    const view = db.views[CLOUD_REF];
    const written = sampleWriter("person:belova", ANNA);
    const at = ago(2);
    if (row && view) {
      Object.assign(row, written, { recorded_at: at });
      Object.assign(view, {
        ...written,
        recorded_at: at,
        revision: 3,
        sources: structuredClone(mine.sources),
        payload: { ...versionPayload(CLOUD_REF, null, mine.payload), label: { ru: label } },
      });
    }
    const event = db.events.at(-1);
    if (event) Object.assign(event, written, { at, revision: 3 });
  }
  for (const [i, text] of memory.entries()) {
    put(meteo(`d00${i}`), text, text, "note", MEMORY, [meteo("08")]);
  }
  for (const row of db.records) {
    if (db.placement[row.ref] !== MEMORY) continue;
    const written = sampleWriter("model:keeper");
    Object.assign(row, written);
    const view = db.views[row.ref];
    if (view) Object.assign(view, written);
    const event = db.events.find((e) => e.ref === row.ref);
    if (event) Object.assign(event, written);
  }
  db.kindPages.decision = { start: { ru: "## Что решили\n\n## Почему", en: "## Decision\n\n## Why" } };
  db.kindPages.method = { start: { ru: "## Приборы\n\n## Порядок работы", en: "## Tools\n\n## Steps" } };
}

function documents(restored: boolean) {
  const manual = db.objects[meteo("a1").slice(4)];
  const sheet = db.objects[meteo("a2").slice(4)];
  if (!manual || !sheet) return;
  sheet.original_name = "Наблюдения_В-2.xlsx";
  for (const file of [manual, sheet]) {
    file.logical_paths = [`D:\\Документы\\${file.original_name}`];
    for (const v of file.versions) v.recorded_at = ago((3 - v.n) * 72);
  }
  for (const source of db.views[meteo("16")]?.sources ?? []) {
    if (source.object === sheet.id)
      Object.assign(source, { object_name: sheet.original_name, object_version: 2 });
  }
  for (const field of db.card.fields) {
    for (const item of field.candidates ?? []) {
      if (item.source?.includes("ноябрь")) item.source = "Наблюдения В-2, B4:C9";
    }
  }
  const books: [string, string, string, string, string][] = [
    ["06", "Руководство МС-1", "Метеоприбор", "2024", "Комплектация станции и точность датчиков."],
    ["07", "Паспорт Т-1, 2019", "Метеоприбор", "2019", "Первая серия термометров для открытой площадки."],
    ["d10", "Журнал наблюдений В-2", "Мария Лунина", "2023", "Влажность по В-2 и по психрометру."],
    ["d11", "Нагрузка на опоры", "Тимур Ким", "2022", "Расчёт для порывов ветра до 30 м/с."],
    ["d12", "Иней на мачте", "Анна Белова", "2021", "Результаты утренних обходов мачты М-2."],
    ["d13", "Трасса на Чайную гору", "Иван Орлов", "2020", "Схема опор и длины пролётов."],
  ];
  const rows = books.map(([end, label, author, year, text], i): Row => {
    const ref = meteo(end);
    const card = ref.slice(4);
    const file = i === 0 ? manual : i === 2 ? sheet : undefined;
    const version = file?.versions[i === 0 ? 1 : 0];
    const row: Row = {
      id: card,
      card,
      label,
      author,
      year,
      type: i < 2 ? "book" : "report",
      status: i === 3 ? "draft" : "checked",
      object: file?.id ?? null,
      kind: file ? "file" : null,
      version: version?.n ?? null,
      name: file?.original_name ?? null,
      size: version?.size ?? null,
      pages: file?.pages ?? null,
      state: i === 0 ? "in_place" : i === 2 ? "not_found" : i === 3 ? "changing" : "no_file",
      records: 0,
      proposals: 0,
    };
    if (!restored && !db.views[ref]) {
      const about = [i === 3 || i === 5 ? road : meteo("01")];
      const ru = { ru: text };
      writeSample(ref, { kind: "document", label: { ru: label }, about, body: ru, summary_plain: ru });
      dateRecord(ref, ago((i + 1) * 24));
    }
    const view = db.views[ref];
    if (view && !restored) Object.assign(view.payload, { bib: bibliography(row) });
    return row;
  });
  documentRows.set(db.show?.documents ?? rows);
  for (const row of documentRows.listed) {
    row.records = citedBy(row.id).length;
    const file = row.object && db.objects[row.object];
    if (!restored || !file || file.logical_paths.length) continue;
    // Dropped files had bytes in memory only. Keep the card without promising a copy.
    const version = file.versions.find((v) => v.n === row.version);
    if (version) version.state = "not_found";
    row.state = "not_found";
  }
  for (const request of careMock.requests) request.asked = ago(2);
  Object.assign(careMock, { trash: 0, duplicates: 0, scans: 0, changed: 0 });
  documentSettings.docs = { path: "D:\\Документы", exists: true, locked: false };
  documentRows.zotero = {
    enabled: true,
    picked: ["STATION1"],
    whole: false,
    notes: false,
    read_at: ago(10),
    groups: [],
    job: null,
    zotero: { state: "ready", version: "8.0", count: rows.length },
  };
}

const memory = [
  "Мария ведёт журнал наблюдений МС-1.",
  "Сравниваем В-2 с психрометром.",
  "В отчётах нужны единицы СИ.",
];

const scene: CatalystScene = {
  remembers: { notes: memory },
  replies: [
    {
      match: /влажн|ине[йяе]|мороз|обмерз|humidity|frost/i,
      text: "Иней завышает показания В-2 на десять пунктов.",
      ref: meteo("16"),
      followup: "Как проверить?",
    },
    {
      match: /высот|мачт|height|mast/i,
      text: "Датчики на мачте ставим не ниже двух метров от земли.",
      ref: meteo("15"),
      followup: "Почему два метра?",
    },
    {
      match: /кто|когда|who|when/i,
      text: "Тимур пришлёт расчёт опоры к пятнице.",
      ref: `atm:${id(213)}`,
      followup: "Что измерить?",
    },
    { text: "На Чайную гору поднимаются за шесть минут.", ref: road, followup: "Сколько опор?" },
  ],
  write(offer) {
    const { record, text, title, links, folder } = offer;
    if (!record || db.views[record]) return;
    offer.crystal ??= INBOX;
    writeSample(
      record,
      {
        kind: "note",
        label: { ru: title },
        body: { ru: text },
        summary_plain: { ru: text },
        about: links.map((one) => one.ref),
        scope: { folder: folder ?? undefined },
      },
      offer.crystal,
    );
    db.save();
  },
};

export function prepareShow(mode: Mode) {
  const restored = openSample(mode);
  if (!restored) {
    db.show = { mode, wizard: mode === "first", edits: {} };
    db.session.local = true;
    db.person = { ...MARIA };
    if (mode === "first") noKey();
    else db.key.saved = ago(120);
    const created_at = ago(24 * 50);
    db.crystals = [
      { ...MAIN, main: true, created_at },
      { id: INBOX, name: "Входящие", purpose: "inbox", main: false, created_at },
      { id: MEMORY, name: "Каталист", purpose: "catalyst", main: false, created_at },
      { id: AGENTS, name: "От агентов", purpose: "agent_inbox", main: false, created_at },
    ];
    connectTeam({ role: "admin", synced_at: ago(0.1) });
    const cloud = db.crystals.at(-1);
    if (cloud) cloud.created_at = ago(480);
  }
  people();
  settings(restored);
  versionsMock.sample = { cloud: CLOUD, author: ANNA.name, synced: ago(0.1) };
  versionsMock.state = db.show?.versions?.state ?? "apart_same";
  versionsMock.undo = db.show?.versions?.undo ?? null;
  versionsMock.role = "admin";
  versionsMock.places = 1;
  const questions = news();
  if (!restored) records(questions);
  documents(restored);
  if (!restored) db.records.sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
  const draft = id(1300).replaceAll("-", "");
  deviceDrafts.set(draft, {
    v: 1,
    id: draft,
    text: "Уточнить у Тимура дату следующей поверки В-2.",
    slot: "ru",
    about: meteo("03"),
    updated: ago(3),
    typing: false,
  });
  picturesMock.here.add(PLAN);
  const total = db.records.filter((row) => db.placement[row.ref] === TEAM).length;
  Object.assign(versionsMock.summary, {
    total,
    shared: 1,
    counts: { same: 0, newer: 0, mine_newer: 0, sets_only: 0, look: 1, kept: 0, equal: 0 },
  });
  db.save();
  const talk = sampleTalk();
  talk.unanswered = [];
  return { talk, scene };
}

export function startShow(mode: Mode) {
  try {
    const keys = ["amemo.locale", "amemo.theme", "amemo.effects"];
    const before = keys.map((key) => localStorage.getItem(key));
    localStorage.setItem("amemo.locale", "ru");
    const restore = () => {
      if (db.show) db.show.gone = [...needsMock.gone];
      db.save();
      keys.forEach((key, i) => {
        const value = before[i];
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      });
    };
    window.addEventListener("pagehide", restore, { once: true });
  } catch {
    // The sample data still works without browser storage.
  }
  applyTheme("system");
  setEffectsChoice("all");
  return prepareShow(mode);
}
