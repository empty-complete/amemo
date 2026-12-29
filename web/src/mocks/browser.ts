import { setupWorker } from "msw/browser";
import { handlersAutobackup } from "./autobackup";
import { handlersCare } from "./care";
import { handlersConnections } from "./connections";
import { handlersCrystals } from "./crystals";
import { handlersDocuments } from "./documents";
import { handlersFind } from "./find";
import bundleZipUrl from "./fixtures/bundle-sample.zip?url";
import manualPdfUrl from "./fixtures/manual.pdf?url";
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
import { NEED_KINDS, SCENES } from "./needSamples";
import { handlersNeeds, needsMock } from "./needs";
import { handlersNotes } from "./notes";
import { handlersPictures } from "./pictures";
import { handlersRights } from "./rights";
import { handlersSampleDocuments } from "./sampleDocuments";
import { handlersSampleRoutes } from "./sampleRoutes";
import { showMode, startShow } from "./show";
import { handlersSpeech } from "./speech";
import { handlersTags } from "./tags";
import { sampleTalk } from "./talk";
import { handlersTeam } from "./team";
import { handlersTeamWork } from "./teamWork";
import { handlersVersions, versionsMock } from "./versions";

// the sample record shows a newer version in the cloud crystal «Лаборатория»
versionsMock.state = "newer";

const params = new URLSearchParams(location.search);
const scene = params.get("needs");
const state = [...SCENES, ...NEED_KINDS].find((s) => s === scene);
if (state) {
  needsMock.show(state);
  if (params.has("refuse")) needsMock.refuse = "changed";
}

// «?talk» in the address: a talk with Catalyst is there already, with one question in work
const mode = showMode(params);
const sample = mode && startShow(mode);
const talk = sample ? sample.talk : params.has("talk") ? sampleTalk() : undefined;

const pdf = async () => (await fetch(manualPdfUrl)).arrayBuffer();

export const worker = setupWorker(
  ...handlersF(async () => (await fetch(bundleZipUrl)).arrayBuffer()),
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
  ...chatHandlers(talk, sample?.scene),
  ...handlersLinking,
  ...handlersE,
  ...handlersD,
  ...handlersDerived,
  ...handlersRoles,
  ...handlersC,
  ...(sample ? handlersSampleDocuments : []),
  ...handlersB(pdf),
  ...handlers,
  ...(sample ? handlersSampleRoutes : []),
);
