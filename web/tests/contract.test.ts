// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import backups from "../src/mocks/fixtures/backups.json";
import base from "../src/mocks/fixtures/base.json";
import card from "../src/mocks/fixtures/card-e3.json";
import changes from "../src/mocks/fixtures/changes.json";
import folders from "../src/mocks/fixtures/folders.json";
import graphA3 from "../src/mocks/fixtures/graph-a3.json";
import graphBase from "../src/mocks/fixtures/graph-base.json";
import graphBig from "../src/mocks/fixtures/graph-big.json";
import graphE3 from "../src/mocks/fixtures/graph-e3.json";
import history from "../src/mocks/fixtures/history-a3.json";
import links from "../src/mocks/fixtures/links-a3.json";
import objects from "../src/mocks/fixtures/objects-b.json";
import records from "../src/mocks/fixtures/records.json";
import recordsB from "../src/mocks/fixtures/records-b.json";
import reviewItems from "../src/mocks/fixtures/review-items.json";
import reviewViews from "../src/mocks/fixtures/review-views.json";
import search from "../src/mocks/fixtures/search.json";
import searchOff from "../src/mocks/fixtures/search-semantic-off.json";
import session from "../src/mocks/fixtures/session.json";
import similar from "../src/mocks/fixtures/similar-a3.json";
import templates from "../src/mocks/fixtures/templates.json";
import vocabClass from "../src/mocks/fixtures/vocab-entity_class.json";
import vocabKind from "../src/mocks/fixtures/vocab-kind.json";
import vocabProperty from "../src/mocks/fixtures/vocab-property.json";
import vocabRel from "../src/mocks/fixtures/vocab-rel.json";

const spec = parse(readFileSync(resolve(process.cwd(), "../docs/api/http-v1.openapi.yaml"), "utf8"));
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ $id: "openapi", components: spec.components });

function check(name: string, data: unknown) {
  const ok = ajv.validate({ $ref: `openapi#/components/schemas/${name}` }, data);
  expect(ajv.errorsText(ajv.errors, { dataVar: name })).toBe("No errors");
  expect(ok).toBe(true);
}

test("session.json — Session", () => check("Session", session));
test("base.json — Base", () => check("Base", base));
test("folders.json — FolderTree", () => check("FolderTree", folders));
test("records.json — RecordList", () => check("RecordList", records));
test("search.json — SearchResult", () => check("SearchResult", search));
test("search-semantic-off.json — SearchResult", () => check("SearchResult", searchOff));
test("vocab-kind.json — VocabEntry[]", () => {
  for (const v of [...vocabKind, ...vocabClass, ...vocabRel]) check("VocabEntry", v);
});

test("records-b.json — RecordView", () => {
  for (const v of Object.values(recordsB)) check("RecordView", v);
});
test("card-e3.json — PropertyCard", () => check("PropertyCard", card));
test("objects-b.json — ObjectView", () => {
  for (const o of Object.values(objects)) check("ObjectView", o);
});
test("changes.json, history-a3.json — ChangesResult", () => {
  check("ChangesResult", changes);
  check("ChangesResult", history);
});
test("links-a3.json — LinkView[]", () => {
  for (const l of links) check("LinkView", l);
});
test("similar-a3.json — SearchResult", () => check("SearchResult", similar));

test("graph-*.json — GraphResult", () => {
  for (const g of [graphBase, graphE3, graphA3, graphBig]) check("GraphResult", g);
});

test("templates.json — TemplateView[], vocab-property.json — VocabEntry[]", () => {
  for (const t of templates) check("TemplateView", t);
  for (const v of vocabProperty) check("VocabEntry", v);
});

test("review-*.json — ReviewItem, ReviewItemView; backups.json — Backup", () => {
  for (const i of reviewItems) check("ReviewItem", i);
  for (const v of Object.values(reviewViews)) check("ReviewItemView", v);
  for (const b of backups) check("Backup", b);
});
