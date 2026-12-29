import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setupServer } from "msw/node";
import { handlersAutobackup } from "./autobackup";
import { handlersCare } from "./care";
import { handlersConnections } from "./connections";
import { handlersCrystals } from "./crystals";
import { handlersDocuments } from "./documents";
import { handlersFind } from "./find";
import { handlers } from "./handlers";
import { handlersB } from "./handlers-b";
import { handlersC } from "./handlers-c";
import { chatHandlers } from "./handlers-chat";
import { handlersD } from "./handlers-d";
import { handlersDerived } from "./handlers-derived";
import { handlersE } from "./handlers-e";
import { handlersF } from "./handlers-f";
import { handlersLinking } from "./handlers-linking";
import { handlersRoles } from "./handlers-roles";
import { handlersU } from "./handlers-u";
import { handlersNeeds } from "./needs";
import { handlersNotes } from "./notes";
import { handlersPictures } from "./pictures";
import { handlersRights } from "./rights";
import { handlersSampleDocuments } from "./sampleDocuments";
import { handlersSampleRoutes } from "./sampleRoutes";
import { handlersSpeech } from "./speech";
import { handlersTags } from "./tags";
import { handlersTeam } from "./team";
import { handlersTeamWork } from "./teamWork";
import { handlersVersions } from "./versions";

const pdf = async () => {
  const b = readFileSync(resolve(process.cwd(), "src/mocks/fixtures/manual.pdf"));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

export const server = setupServer(
  ...handlersF(async () => {
    const b = readFileSync(resolve(process.cwd(), "src/mocks/fixtures/bundle-sample.zip"));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  }),
  ...handlersAutobackup,
  ...handlersCare,
  ...handlersNeeds,
  ...handlersNotes,
  ...handlersPictures,
  ...handlersDocuments,
  ...handlersU,
  ...handlersConnections,
  ...handlersSpeech,
  ...handlersVersions,
  ...handlersTeam,
  ...handlersTeamWork,
  ...handlersCrystals,
  ...handlersRights,
  ...handlersTags,
  ...handlersFind,
  ...chatHandlers(),
  ...handlersLinking,
  ...handlersE,
  ...handlersD,
  ...handlersDerived,
  ...handlersRoles,
  ...handlersC,
  ...handlersSampleDocuments,
  ...handlersB(pdf),
  ...handlers,
  ...handlersSampleRoutes,
);
