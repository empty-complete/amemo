// A small .docx for a scene (the sample has none): a zip of three parts, stored without compression, so only the
// checksums are computed. Not a scene file: index.mjs reads only lit-NN.mjs.
import { crc32 } from "node:zlib";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

const TYPES = [
  `${HEAD}<Types xmlns="${PACKAGE}/content-types">`,
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  `<Override PartName="/word/document.xml" ContentType="${MAIN}"/></Types>`,
].join("");
const RELS = [
  `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">`,
  `<Relationship Id="rId1" Type="${OFFICE}" Target="word/document.xml"/></Relationships>`,
].join("");

const plain = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

/** A zip of [name, text] pairs: each part with its header, then the list of the parts and its end. */
function zip(parts) {
  const bodies = [];
  const list = [];
  let at = 0;
  for (const [name, text] of parts) {
    const path = Buffer.from(name, "ascii");
    const bytes = Buffer.from(text, "utf8");
    // what the header and the row of the list share: version 2.0, stored, 1 January 1980, checksum, sizes, name
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0);
    about.writeUInt16LE(0x21, 8);
    about.writeUInt32LE(crc32(bytes), 10);
    about.writeUInt32LE(bytes.length, 14);
    about.writeUInt32LE(bytes.length, 18);
    about.writeUInt16LE(path.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    const body = Buffer.concat([Buffer.from("PK\x03\x04"), about, path, bytes]);
    bodies.push(body);
    list.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), about, place, path]));
    at += body.length;
  }
  const rows = Buffer.concat(list);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(parts.length, 4);
  end.writeUInt16LE(parts.length, 6);
  end.writeUInt32LE(rows.length, 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...bodies, rows, Buffer.from("PK\x05\x06"), end]);
}

/** The bytes of a .docx: a heading and its paragraphs. */
export function docx(heading, paragraphs) {
  const line = (text, look = "") => `<w:p><w:r>${look}<w:t>${plain(text)}</w:t></w:r></w:p>`;
  const body = [
    line(heading, '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>'),
    ...paragraphs.map((text) => line(text)),
  ].join("");
  return zip([
    ["[Content_Types].xml", TYPES],
    ["_rels/.rels", RELS],
    ["word/document.xml", `${HEAD}<w:document xmlns:w="${WORD}"><w:body>${body}</w:body></w:document>`],
  ]);
}
