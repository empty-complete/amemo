import type { SVGProps } from "react";

const cross = <path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" />;

const paths = {
  mapNodes: (
    <>
      <path d="M4.6 9.7 7 5m2.4-.2 2.9 4.7m-6.7 1.6h5.2" />
      <circle cx="8" cy="3.6" r="1.7" />
      <circle cx="3.7" cy="11.4" r="1.7" />
      <circle cx="12.7" cy="11.4" r="1.7" />
    </>
  ),
  mic: (
    <>
      {" "}
      <rect x="6" y="1.5" width="4" height="8" rx="2" />
      <path d="M3.5 7a4.5 4.5 0 0 0 9 0M8 11.5v3M6 14.5h4" />
    </>
  ),
  memory: (
    <>
      <path d="M3.3 7 8 2.2h4.5a.8.8 0 0 1 .8.8v10a.8.8 0 0 1-.8.8H4.1a.8.8 0 0 1-.8-.8Z" />
      <path d="M8.6 3.9v2M10.8 3.9v2M5.8 10.6l2-1.6 2.1 1.4" />
    </>
  ),
  chat: (
    <path d="M13.7 7.3c0 3-2.6 5.2-5.8 5.2-.8 0-1.6-.1-2.4-.4l-3.1 1 .9-2.9a4.7 4.7 0 0 1-1.2-3C2.1 4.3 4.7 2 7.9 2c3.2 0 5.8 2.3 5.8 5.3Z" />
  ),
  /** A talk begins anew. */
  chatNew: (
    <>
      <path d="M13.7 7.3c0 3-2.6 5.2-5.8 5.2-.8 0-1.6-.1-2.4-.4l-3.1 1 .9-2.9a4.7 4.7 0 0 1-1.2-3C2.1 4.3 4.7 2 7.9 2c3.2 0 5.8 2.3 5.8 5.3Z" />
      <path d="M7.9 5.1v4.4M5.7 7.3h4.4" />
    </>
  ),
  sendUp: <path d="M8 13V3M3.9 7.2 8 3l4.1 4.2" />,
  toEnd: <path d="M8 3v10M3.9 8.8 8 13l4.1-4.2" />,
  /** Ends what runs. */
  stop: <rect x="3.5" y="3.5" width="9" height="9" rx="1.8" fill="currentColor" stroke="none" />,
  /** Takes back what the words beside it say. */
  undo: <path d="M5.4 2.8 2.4 5.8l3 3M2.6 5.8h6.9a4 4 0 0 1 0 8H6.2" />,
  fit: <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />,
  expand: <path d="M9.6 2.5h3.9v3.9m0-3.9L9 7M6.4 13.5H2.5V9.6m0 3.9L7 9" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4.6" />
      <path d="M10.4 10.4 14 14" />
    </>
  ),
  plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
  menu: <path d="M2.6 4.4h10.8M2.6 8h10.8M2.6 11.6h10.8" />,
  sidebar: <path d="M2.5 3.5h11v9h-11ZM6 3.5v9" />,
  sidebarRight: <path d="M2.5 3.5h11v9h-11ZM10 3.5v9" />,
  theme: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 2.4v11.2A5.6 5.6 0 0 0 8 2.4Z" fill="currentColor" />
    </>
  ),
  user: (
    <>
      <circle cx="8" cy="5.8" r="2.6" />
      <path d="M3 14c.8-2.4 2.7-3.6 5-3.6s4.2 1.2 5 3.6" />
    </>
  ),
  folder: <path d="M2 4.5a1 1 0 0 1 1-1h3.4l1.4 1.5H13a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z" />,
  /** a filter (funnel): whose records the library shows */
  funnel: <path d="M2.6 3.2h10.8L9.2 8.4v4.2l-2.4 1.2V8.4Z" />,
  stack: (
    <>
      <path d="M8 2 14 5 8 8 2 5Z" />
      <path d="m2 8 6 3 6-3" />
      <path d="m2 11 6 3 6-3" />
    </>
  ),
  tag: (
    <>
      <path d="M2.5 2.5h5l6 6-5 5-6-6Z" />
      <circle cx="5.5" cy="5.5" r="1" />
    </>
  ),
  chev: <path d="M6 3.8 10.2 8 6 12.2" />,
  down: <path d="M3.8 6 8 10.2 12.2 6" />,
  /** the plain tick inside a box or a chip; «check» is the tick in a circle */
  tick: <path d="m3.6 8.4 2.9 2.8 5.9-6.2" />,
  changes: <path d="M8 2v7M4.5 5.5h7M4.5 13h7" strokeWidth={1.5} />,
  filter: <path d="M2.4 4.4h11.2M4.6 8h6.8M6.6 11.6h2.8" />,
  choose: (
    <>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="m5 8 2.2 2.2L11 6" />
    </>
  ),
  minus: <path d="M4.2 8h7.6" />,
  check: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="m5.4 8.2 1.8 1.8 3.4-3.6" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.8V8l2.2 1.4" />
    </>
  ),
  cross,
  fault: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="m5.9 5.9 4.2 4.2M10.1 5.9l-4.2 4.2" />
    </>
  ),
  dash: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M5.5 8h5" />
    </>
  ),
  warn: (
    <>
      <path d="M8 2.2 14.2 13H1.8Z" />
      <path d="M8 6.4v3" />
      <path d="M8 11.3v.1" />
    </>
  ),
  archive: (
    <>
      <rect x="2" y="3" width="12" height="3.5" rx="1" />
      <path d="M3 6.5v6.5h10V6.5M6.5 9.5h3" />
    </>
  ),
  inbox: (
    <>
      <path d="M2 9.5 3.8 3.5h8.4L14 9.5v3H2Z" />
      <path d="M2 9.5h3.4l.8 1.5h3.6l.8-1.5H14" />
    </>
  ),
  refresh: (
    <>
      <path d="M13.2 8a5.2 5.2 0 1 1-1.5-3.7" />
      <path d="M12.4 1.8v2.8H9.6" />
    </>
  ),
  history: (
    <>
      <path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8" />
      <path d="M2.4 2.6v2.4h2.4" />
      <path d="M8 5.2V8l2 1.2" />
    </>
  ),
  /** a thing: a record of the family object */
  thing: <path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5ZM2.8 5 8 7.8 13.2 5M8 7.8v6" />,
  pencil: <path d="m10.6 2.6 2.8 2.8L6 12.8l-3.4.6.6-3.4Z" />,
  code: <path d="M5.6 4.4 2 8l3.6 3.6M10.4 4.4 14 8l-3.6 3.6" />,
  more: (
    <>
      <circle cx="3.6" cy="8" r=".6" fill="currentColor" />
      <circle cx="8" cy="8" r=".6" fill="currentColor" />
      <circle cx="12.4" cy="8" r=".6" fill="currentColor" />
    </>
  ),
  file: (
    <>
      <path d="M4 2h5l3 3v9H4Z" />
      <path d="M9 2v3h3" />
    </>
  ),
  link: (
    <>
      <path d="M6.6 9.4a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9" />
      <path d="M9.4 6.6a2.6 2.6 0 0 0-3.7 0L3.5 8.8a2.6 2.6 0 0 0 3.7 3.7l.9-.9" />
    </>
  ),
  copy: (
    <>
      <rect x="5.4" y="5.4" width="8" height="8" rx="1.4" />
      <path d="M10.6 5.4V3.6a1 1 0 0 0-1-1H3.6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1.8" />
    </>
  ),
  external: <path d="M9 3h4v4M13 3 7.4 8.6M11 9.6V13H3V5h3.4" />,
  hash: <path d="M5.6 2.4 4.4 13.6M11.6 2.4l-1.2 11.2M2.6 5.8h11M2 10.2h11" />,
  calendar: (
    <>
      <rect x="2.4" y="3.4" width="11.2" height="10" rx="1.4" />
      <path d="M2.4 6.6h11.2M5.4 2v2.6M10.6 2v2.6" />
    </>
  ),
  ruler: <path d="m2.4 10.6 8.2-8.2 3 3-8.2 8.2Zm2.6-2.6 1.4 1.4M7 6l1.4 1.4M9 4l1.4 1.4" />,
  text: <path d="M3 4.5h10M3 8h10M3 11.5h6" />,
  info: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.2v3.6M8 5.1v.1" />
    </>
  ),
  /** the round «!»: something here waits for the person (InfoTip, tone warning) */
  alert: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.8v3.8M8 11v.1" />
    </>
  ),
  /** «Общие» of the settings: two sliders */
  sliders: (
    <>
      <path d="M2.5 5h4.6M10.9 5h2.6M2.5 11h2.6M8.9 11h4.6" />
      <circle cx="9" cy="5" r="1.9" />
      <circle cx="7" cy="11" r="1.9" />
    </>
  ),
  shield: <path d="M8 2 3 4v4c0 3 2.2 5 5 6 2.8-1 5-3 5-6V4Z" />,
  /** Запомнить: карандаш на листе (кнопка записи в шапке). */
  remember: (
    <>
      <path d="M8.6 13.6H3.4V2.4h6.2L12.2 5v2" />
      <path d="M9.6 2.4V5h2.6" />
      <path d="m12.9 8.4 1.5 1.5-4.3 4.3-1.9.4.4-1.9Z" />
    </>
  ),
  /** Кристалл — отдельное собрание записей. */
  crystal: <path d="M8 2 13 6.2 8 14 3 6.2Z M3 6.2h10" />,
  merge: <path d="M3.5 2.5v2c0 3 4.5 2.8 4.5 6v3M12.5 2.5v2c0 3-4.5 2.8-4.5 6M5.8 11.4 8 13.6l2.2-2.2" />,
  moveTo: <path d="M2.5 8H10M7.4 5l3 3-3 3M13.5 3v10" />,
  agent: (
    <>
      <path d="M5.5 5h5A2.5 2.5 0 0 1 13 7.5v3a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 3 10.5v-3A2.5 2.5 0 0 1 5.5 5Z" />
      <path d="M6.4 8.4v1.2M9.6 8.4v1.2M8 2.6V5" />
    </>
  ),
  zip: <path d="M4 2h5l3 3v9H4ZM7 4.5h1.6M7 7h1.6M7 9.5h1.6" />,
  /* team crystals: the team mark, no connection, access revoked, another server, synchronisation off, not sent */
  team: (
    <>
      <circle cx="6" cy="5.4" r="2.1" />
      <path d="M2.4 13c.4-2.2 1.8-3.4 3.6-3.4s3.2 1.2 3.6 3.4M10.6 3.6a2 2 0 0 1 0 3.8M11.6 9.8c1.1.4 1.8 1.5 2 3.2" />
    </>
  ),
  cloud: <path d="M4.6 12.4h6.8a2.6 2.6 0 0 0 .6-5.1A3.8 3.8 0 0 0 5 6.1a3.2 3.2 0 0 0-.4 6.3Z" />,
  cloudOff: (
    <path d="M4.6 12.4h6.8a2.6 2.6 0 0 0 .6-5.1A3.8 3.8 0 0 0 5 6.1a3.2 3.2 0 0 0-.4 6.3ZM2.6 2.6l10.8 10.8" />
  ),
  lock: (
    <>
      <path d="M3.6 7.2h8.8v6.2H3.6Z" />
      <path d="M5.4 7.2V5.1a2.6 2.6 0 0 1 5.2 0v2.1" />
    </>
  ),
  unlink: (
    <path d="M6.6 9.4 9.4 6.6M5.2 7.6 3.9 8.9a2.3 2.3 0 0 0 3.2 3.2l1.3-1.3M10.8 8.4l1.3-1.3a2.3 2.3 0 0 0-3.2-3.2L7.6 5.2M2.6 2.6l1.6 1.6M11.8 11.8l1.6 1.6" />
  ),
  device: <path d="M3 4h10v6.4H3ZM1.6 12.4h12.8" />,
  pause: <path d="M6 3.6v8.8M10 3.6v8.8" />,
  upload: <path d="M8 10.4V2.8M4.6 6 8 2.6 11.4 6M3 10.6v2.6h10v-2.6" />,
  download: <path d="M8 2.6v7.6M4.6 6.8 8 10.2l3.4-3.4M3 10.6v2.6h10v-2.6" />,
  help: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M6.3 6.4a1.75 1.75 0 1 1 2.4 1.6c-.45.2-.7.55-.7 1v.3M8 11.3v.1" />
    </>
  ),
  back: <path d="M10 3.8 5.8 8l4.2 4.2" />,
  /** «Новое»: колокольчик. */
  bell: <path d="M4 11.2V7.4a4 4 0 0 1 8 0v3.8l1.2 1.3H2.8ZM6.6 13.8a1.5 1.5 0 0 0 2.8 0" />,
  /** Отклонение: путь свернул в сторону. */
  fork: <path d="M5 13.6V8.4c0-2 1.4-3.2 3.4-3.2h4.2M10.6 2.8l2.4 2.4-2.4 2.4M5 8.4V2.4" />,
  /** Решение: флажок. */
  flag: <path d="M3.6 14V2.4M3.6 2.8h8.2l-1.8 3 1.8 3H3.6" />,
  /** Отметить всё прочитанным: две галочки. */
  checks: <path d="m1.8 8.6 2.6 2.6 5.2-6M7.6 10.8l.4.4 6.2-6.2" />,
  /** Удалить: корзина. */
  trash: <path d="M2.8 4.3h10.4M6.4 4.3V2.6h3.2v1.7M4.3 4.3l.6 9.1h6.2l.6-9.1M6.8 6.9v4M9.2 6.9v4" />,
  /** Zotero: the letter Z, for «В Zotero» and «Отправить в Zotero» (own drawing, not Zotero's mark). */
  zotero: <path d="M4 3.4h8L4 12.6h8" />,
  /** «Запись»: лист с плюсом — начать новую запись, где бы ни стоял. */
  note: <path d="M9.4 2.4H3.6v11.2h8.8V5.4ZM9.4 2.4v3h3M8 7.2v4M6 9.2h4" />,
  /** «Назад» в шапке; вперёд — он же, повёрнутый. */
  arrow: <path d="M13.2 8H2.8M7 3.8 2.8 8 7 12.2" />,
  /** Закрыть вкладку: крестик без круга. */
  close: cross,
} as const;

export type IconName = keyof typeof paths;

/** Значок из одного набора, 16 px, всегда рядом с текстом или с подписью-подсказкой. */
export function Icon({
  name,
  size = 16,
  ...rest
}: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ flexShrink: 0 }}
      {...rest}
    >
      {paths[name]}
    </svg>
  );
}
