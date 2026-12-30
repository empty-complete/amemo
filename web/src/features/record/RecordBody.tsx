// What a record says (FINAL 3): the value large, the text, the formula or the table, the quote with its source, then
// rows «word – value». One component for the record of today and for any of its versions, which is compared with base.
// An empty part is not drawn, and no part has a heading.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { formatValue } from "../../ui/format";
import { type LangString, pickText } from "../../ui/lang";
import { drawTitle } from "../../ui/textMarks";
import { leadOf, textOf } from "../../ui/textOf";
import { longTitle } from "../write/title";
import { type Content, RecordContent } from "./Content";
import { Change, conditionOf, Facts, mainValue, type useValues } from "./Facts";
import { RecordText } from "./RecordText";
import { type Attached, Sources } from "./Sources";
import "./record.css";

type View = components["schemas"]["RecordView"];

export const titleOf = (view: View, lang: string) =>
  pickText((view.payload as { label?: LangString }).label, lang);

export function RecordTitle({ view, base, id }: { view: View; base?: View; id: string }) {
  const { i18n } = useTranslation();
  const title = titleOf(view, i18n.language);
  return (
    <h1 id={id} className="rec__title" tabIndex={-1} data-long={longTitle(title)}>
      <Change was={base && drawTitle(titleOf(base, i18n.language))} now={drawTitle(title)} />
    </h1>
  );
}

function MainValue({ view, base }: { view: View; base?: View }) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const main = mainValue(view.payload);
  const was = base && mainValue(base.payload);
  const value = formatValue(main, lang);
  const old = base && formatValue(was, lang);
  const condition = main ? conditionOf(main, lang) : "";
  if (!value && !old) return null;
  return (
    <p className="rec__value">
      {/* a number and its unit stand in one line */}
      <span data-number={main?.value_text ? undefined : true}>
        <Change was={old} now={value} />
      </span>
      {condition && (
        <span className="rec__condition">
          <Change was={was && conditionOf(was, lang)} now={condition} />
        </span>
      )}
    </p>
  );
}

export function RecordBody({
  view,
  base,
  values,
  empty,
  card,
  target,
  pictures,
  preview,
  onSelection,
  onSource,
  onFile,
}: {
  view: View;
  /** The version the shown one is compared with: what changed is marked in its place. */
  base?: View;
  values: ReturnType<typeof useValues>;
  /** In the place of the text, when the record has none. */
  empty?: ReactNode;
  /** A document of today: what its files say of themselves, and the lines under them. */
  card?: { about: Parameters<typeof Sources>[0]["about"]; lines: ReactNode } | null;
  target?: Parameters<typeof RecordText>[0]["target"];
  /** Where the pictures of the text are kept. */
  pictures?: Parameters<typeof RecordText>[0]["pictures"];
  preview?: ReactNode;
  onSelection?: Parameters<typeof RecordText>[0]["onSelection"];
  onSource: Parameters<typeof Sources>[0]["onSource"];
  onFile: (file: Attached) => void;
}) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const { payload } = view;
  const content = (payload as { content?: Content | null }).content;
  const lead = leadOf(payload, lang);
  const wasLead = base && leadOf(base.payload, lang);
  const text = textOf(payload, lang) || (base && textOf(base.payload, lang));
  const bare = !lead && !wasLead && !text && !content?.formula && !content?.table;
  return (
    <>
      <MainValue view={view} base={base} />
      <div className="rec__text">
        {(lead || wasLead) && (
          <div className="prose rec__lead">
            <p>
              <Change was={wasLead} now={lead} />
            </p>
          </div>
        )}
        {preview ||
          (text && (
            <RecordText
              payload={payload}
              base={base?.payload}
              target={target}
              pictures={pictures}
              onSelection={onSelection}
            />
          ))}
        {!preview && bare && empty}
        <RecordContent content={content} />
      </div>
      <Sources view={view} base={base} about={card?.about} onSource={onSource} onFile={onFile} />
      {card?.lines}
      <Facts view={view} base={base} values={values} />
    </>
  );
}
