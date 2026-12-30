import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

// под нагрузкой (полный прогон, CI) ленивые куски и моки отвечают дольше секунды
configure({ asyncUtilTimeout: 3000 });

if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

if (typeof window !== "undefined" && typeof globalThis.ResizeObserver === "undefined") {
  // jsdom не знает ResizeObserver; вкладкам HeroUI он нужен только для индикатора
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

if (typeof Element !== "undefined" && !Element.prototype.getAnimations) {
  // jsdom без Web Animations; React Aria ждёт окончания анимаций при смене вкладок
  Element.prototype.getAnimations = () => [];
}

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  // jsdom draws nothing: CodeMirror measures its lines once it has a place to scroll to
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
}

import { loadLocale, setupI18n } from "../app/i18n";

if (typeof document !== "undefined") {
  await setupI18n("ru");
  await loadLocale("en"); // a test may switch the language with changeLanguage alone
}

import { cloudMock } from "../mocks/access";
import { autobackupMock } from "../mocks/autobackup";
import { careMock } from "../mocks/care";
import { checkResponse } from "../mocks/contract";
import { resetRuns } from "../mocks/crystals";
import { db } from "../mocks/db";
import { resetDocuments } from "../mocks/documents";
import { deviceDrafts, writeLog } from "../mocks/handlers-d";
import { resetMaintenance } from "../mocks/handlers-linking";
import { keyMock } from "../mocks/keys";
import { needsMock } from "../mocks/needs";
import { server } from "../mocks/node";
import { notesMock } from "../mocks/notes";
import { peopleMock } from "../mocks/people";
import { picturesMock } from "../mocks/pictures";
import { rightsMock } from "../mocks/rights";
import { resetSpeech } from "../mocks/speech";
import { resetTeam } from "../mocks/team";
import { teamWorkMock } from "../mocks/teamWork";
import { resetVersions } from "../mocks/versions";

// каждый ответ мока сверяется с контрактом; расхождение валит тест, в котором случилось
const offContract: Promise<string[]>[] = [];
server.events.on("response:mocked", ({ request, response }) => {
  offContract.push(checkResponse(request, response));
});

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(async () => {
  const errors = (await Promise.all(offContract.splice(0))).flat();
  server.resetHandlers();
  db.reset();
  keyMock.reset();
  peopleMock.reset(); // after db: the card stands on its key
  cloudMock.reset();
  resetRuns();
  resetMaintenance();
  teamWorkMock.reset();
  rightsMock.reset();
  resetTeam();
  resetVersions();
  resetDocuments();
  resetSpeech();
  careMock.reset();
  autobackupMock.reset();
  needsMock.reset();
  notesMock.reset();
  picturesMock.reset();
  writeLog.length = 0;
  deviceDrafts.clear();
  expect(errors, "ответы моков не по контракту").toEqual([]);
});
afterAll(async () => {
  // react-aria's live announcer posts on a timer (~100 ms); let it run while jsdom still has a document
  await new Promise((resolve) => setTimeout(resolve, 200));
  server.close();
});
