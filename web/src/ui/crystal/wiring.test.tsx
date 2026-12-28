// Кристалл Каталиста следит за настоящими источниками: стадией хранителя, заданиями Каталиста, запросами диалога,
// диктовкой и предложениями, ждущими человека (gap G7).
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useEffect, useState } from "react";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { AgentChat } from "../../features/chat/AgentChat";
import { draftKey, updateDraft } from "../../features/chat/context";
import { DialogueComposer } from "../../features/chat/DialogueComposer";
import { ResourceDecision } from "../../features/chat/ResourceDecision";
import { RevisionReport } from "../../features/chat/RevisionReport";
import { openedJob } from "../../features/chat/results";
import { CatalystHero } from "../../features/chat/slots";
import { StatusBar } from "../../features/statusbar/StatusBar";
import session from "../../mocks/fixtures/session.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { CatalystCrystal } from "./CatalystCrystal";
import { crystalSignals } from "./signals";
import { inputFromActivity } from "./useCatalystCrystalState";

type Agents = components["schemas"]["ChatAgents"];
/** The job of a saved chat. */
const JOB = "0193b000-0000-7000-8000-0000000000c1";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  server.use(...chatHandlers());
  keeperIn("idle");
});
afterEach(async () => {
  crystalSignals.reset();
  openedJob(JOB); // the talk follows it until it is opened
  await i18n.changeLanguage("ru");
});

/** Кристалл, который появляется через `after` мс. */
function Later({ after, size }: { after: number; size: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), after);
    return () => clearTimeout(timer);
  }, [after]);
  return shown ? <CatalystCrystal size={size} /> : null;
}

const crystal = () => document.querySelector<HTMLElement>(".cr");

/** Подключённый хранитель хозяина с заданной стадией работы. */
function keeperIn(activity: string) {
  const agents: Agents = {
    enabled: true,
    paused: false,
    independent_review: false,
    activity: { state: activity as NonNullable<Agents["activity"]>["state"], reason: null },
    agents: [
      {
        slot: "linker",
        client: "claude-code",
        model: "claude-opus-5-5",
        effort: null,
        connected: true,
        available: true,
        source: "settings",
        reason: null,
      },
    ],
  };
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("/api/v1/chat/agents", () => HttpResponse.json(agents)),
  );
}

describe("входы из данных службы", () => {
  test("стадия «answering» — ответ пишется, задания идут — думает, задания ждут — нужен человек", () => {
    expect(inputFromActivity({ keeper: true, activity: "answering" })).toMatchObject({
      streaming: true,
      running: true,
    });
    expect(inputFromActivity({ keeper: true, activity: "idle", jobs: 1 }).running).toBe(true);
    expect(inputFromActivity({ keeper: true, activity: "idle", waiting: 2 }).attention).toBe(true);
    expect(inputFromActivity({ keeper: true, activity: "idle" })).toMatchObject({
      running: false,
      streaming: false,
      attention: false,
    });
  });
});

describe("живой кристалл", () => {
  test("пока модель пишет ответ — «отвечает»", async () => {
    keeperIn("answering");
    await renderWithApp(<CatalystCrystal size={32} />);
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "answering"));
  });

  test("идущее задание Каталиста (команда) — «думает» и без открытого чата", async () => {
    server.use(http.get("*/api/v1/catalyst/jobs", () => HttpResponse.json({ jobs: [], active: 1 })));
    await renderWithApp(<CatalystCrystal size={32} />);
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "thinking"));
  });

  test("задание ждёт решения человека — «нужен человек»", async () => {
    const job: components["schemas"]["CatalystJob"] = {
      id: "0193b000-0000-7000-8000-000000000022",
      version: 3,
      state: "waiting_user",
      proposal: null,
      steps: [],
    };
    server.use(http.get("*/api/v1/catalyst/jobs", () => HttpResponse.json({ jobs: [job], active: 0 })));
    await renderWithApp(<CatalystCrystal size={32} />);
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "attention"));
  });

  test("задание само ждёт подписку или следующую попытку — это не вопрос человеку", async () => {
    const job: components["schemas"]["CatalystJob"] = {
      id: "0193b000-0000-7000-8000-000000000023",
      version: 4,
      state: "waiting_budget",
      proposal: {
        id: "0193b000-0000-7000-8000-0000000000d3",
        step: "dialectician",
        switch: "provider_limit",
        clients: ["codex-api"],
        cost: 28,
        waiting: "subscription",
        retry: Math.floor(Date.now() / 1000) + 3600,
      } as components["schemas"]["CatalystJob"]["proposal"],
      steps: [],
    };
    server.use(http.get("*/api/v1/catalyst/jobs", () => HttpResponse.json({ jobs: [job], active: 0 })));
    await renderWithApp(<CatalystCrystal size={32} />);
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(crystal()).not.toHaveAttribute("data-state", "attention");
  });

  test("запрос в новый диалог (команда) — «думает», пока он отправляется", async () => {
    const owner = "crystal-wiring";
    updateDraft(draftKey(owner, null), {
      text: "compare these",
      entries: [
        { kind: "mention", type: "crystal", id: "01a292a2-77b1-7888-8989-000000000001", label: "Lab" },
      ],
      scoped: true,
    });
    let release = () => {};
    server.use(
      http.post("/api/v1/catalyst/dialogue", async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return HttpResponse.json({
          id: crypto.randomUUID(),
          thread: crypto.randomUUID(),
          state: "queued",
          version: 1,
        });
      }),
    );
    await renderWithApp(
      <>
        <CatalystCrystal size={32} />
        <DialogueComposer
          owner={owner}
          thread={null}
          onThread={() => {}}
          legacyReady={false}
          threadsKey={["threads", owner]}
        />
      </>,
    );
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "idle"));
    const user = userEvent.setup();
    await user.click(screen.getByRole("textbox"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "thinking"));
    release();
  });
});

describe("где стоит большой кристалл", () => {
  test("пустой чат: живой кристалл в 128 px над приветствием", async () => {
    await renderWithApp(<AgentChat />);
    await waitFor(() => expect(document.querySelector(".chat-start .chat-hero .cr")).not.toBeNull());
    const hero = document.querySelector<HTMLElement>(".chat-hero .cr");
    expect(hero?.style.getPropertyValue("--cr-size")).toBe("128px");
    expect(hero).toHaveAttribute("data-state", "idle");
  });

  // a saved chat whose legacy turns come back empty: a Catalyst request thread, or turns hidden by a policy change
  const savedChat = (items: components["schemas"]["DialogueHistory"]["items"]) => {
    const thread = "0193b7c2-5e1a-7d40-9f2e-000000000001";
    const at = "2026-12-21T10:00:00Z";
    const meta = { id: thread, title: "Catalyst", created_at: at, updated_at: at };
    server.use(
      http.get("/api/v1/chat/threads/:slot", () => HttpResponse.json({ threads: [meta] })),
      http.get("/api/v1/chat/conversations/:slot", () => HttpResponse.json({ thread: meta, turns: [] })),
      http.post("/api/v1/catalyst/dialogue/threads/:thread", () => HttpResponse.json({ items })),
    );
  };

  test("чат, начатый запросом Каталисту, уже не пустой: большого кристалла нет", async () => {
    savedChat([
      {
        message: "compare these",
        job: {
          id: JOB,
          version: 1,
          state: "running",
          proposal: null,
          steps: [],
        },
      },
    ]);
    await renderWithApp(<AgentChat />);
    await screen.findByText("compare these");
    expect(document.querySelector(".chat-hero")).toBeNull();
    expect(document.querySelector(".chat-start")).toBeNull();
  });

  test("ходы чата скрыты сменой доступа, запросов нет: чат снова пустой, с кристаллом и приветствием", async () => {
    savedChat([]);
    await renderWithApp(<AgentChat />);
    await waitFor(() => expect(document.querySelector(".chat-start .chat-hero .cr")).not.toBeNull());
    expect(document.querySelector(".chat-greeting")).not.toBeNull();
  });

  test("идёт обход: большой кристалл уступает сцене обхода, но держит место", async () => {
    const running: components["schemas"]["MaintenanceProgress"] = {
      running: true,
      run: null,
      phase: null,
      total: 10,
      seen: 3,
      recent: [],
      events: [],
      proposed: null,
      last: null,
    };
    server.use(http.get("/api/v1/maintenance/progress", () => HttpResponse.json(running)));
    await renderWithApp(<AgentChat />);
    await waitFor(() => expect(document.querySelector(".chat-start .chat-hero__room")).not.toBeNull());
    expect(document.querySelector(".chat-hero .cr")).toBeNull();
    // один большой кристалл — у сцены обхода
    expect(
      document.querySelectorAll(".cr[style*='--cr-size: 128px'], .cr[style*='--cr-size: 96px']"),
    ).toHaveLength(1);
  });

  test("не подключён и идёт обход: сцены обхода тут нет, кристалл остаётся на месте", async () => {
    const running: components["schemas"]["MaintenanceProgress"] = {
      running: true,
      run: null,
      phase: null,
      total: 10,
      seen: 3,
      recent: [],
      events: [],
      proposed: null,
      last: null,
    };
    server.use(
      http.get("/api/v1/maintenance/progress", () => HttpResponse.json(running)),
      http.get("/api/v1/chat/agents", () =>
        HttpResponse.json({
          enabled: false,
          paused: false,
          independent_review: false,
          activity: { state: "disconnected", reason: null },
          agents: [],
        } satisfies Agents),
      ),
    );
    await renderWithApp(<AgentChat />);
    await waitFor(() => expect(document.querySelector(".chat-empty .chat-hero")).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(document.querySelector(".chat-hero__room")).toBeNull();
    expect(document.querySelector(".chat-empty .chat-hero .cr")).not.toBeNull();
  });

  test("Каталист не подключён: кристалл спит рядом с кнопкой подключения", async () => {
    server.use(
      http.get("/api/v1/chat/agents", () =>
        HttpResponse.json({
          enabled: false,
          paused: false,
          independent_review: false,
          activity: { state: "disconnected", reason: null },
          agents: [],
        } satisfies Agents),
      ),
    );
    await renderWithApp(<AgentChat />);
    await waitFor(() => expect(document.querySelector(".chat-empty .chat-hero .cr")).not.toBeNull());
    expect(document.querySelector(".chat-hero .cr")).toHaveAttribute("data-state", "sleeping");
  });
});

describe("строка состояния говорит то же, что кристалл", () => {
  beforeEach(() => {
    const job: components["schemas"]["CatalystJob"] = {
      id: "0193b000-0000-7000-8000-000000000022",
      version: 3,
      state: "waiting_user",
      proposal: null,
      steps: [],
    };
    server.use(http.get("*/api/v1/catalyst/jobs", () => HttpResponse.json({ jobs: [job], active: 0 })));
  });

  test("вопрос ждёт в «Новом», строка его не повторяет", async () => {
    await renderWithApp(<StatusBar onChat={() => {}} />);
    await waitFor(() =>
      expect(document.querySelector(".sbar__catalyst .cr")).toHaveAttribute("data-state", "idle"),
    );
    expect(document.querySelector(".sbar__state")).toBeNull();
  });

  test("пока одно задание ждёт решения, в строке видно, что Каталист думает", async () => {
    const user = userEvent.setup();
    keeperIn("working");
    await renderWithApp(
      <>
        <CatalystCrystal size={32} />
        <StatusBar onChat={() => {}} />
      </>,
    );
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "attention"));
    const figure = await screen.findByRole("button", { name: "Catalyst: Thinking" });
    expect(figure.querySelector(".cr")).toHaveAttribute("data-state", "thinking");
    await user.click(figure);
    const win = within(await screen.findByRole("dialog", { name: "Catalyst" }));
    expect(win.getByText("Thinking")).toBeVisible();
    expect(win.getByRole("button", { name: "Run" })).toBeDisabled();
  });
});

describe("строка состояния: готово", () => {
  test("ответ закончен — только поза кристалла", async () => {
    await renderWithApp(<StatusBar onChat={() => {}} />);
    await waitFor(() =>
      expect(document.querySelector(".sbar__catalyst .cr")).toHaveAttribute("data-state", "idle"),
    );
    act(() => crystalSignals.done());
    await waitFor(() =>
      expect(document.querySelector(".sbar__catalyst .cr")).toHaveAttribute("data-state", "done"),
    );
    expect(document.querySelector(".sbar__state")).toBeNull();
  });
});

describe("один опрос заданий", () => {
  test("три живых кристалла опрашивают GET /catalyst/jobs одним таймером", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/v1/catalyst/jobs", () => {
        calls += 1;
        return HttpResponse.json({ jobs: [], active: 1 });
      }),
    );
    // как в приложении: строка состояния сразу, шапка панели и большой кристалл позже
    await renderWithApp(
      <>
        <CatalystCrystal size={16} />
        <Later after={600} size={32} />
        <Later after={1200} size={128} />
      </>,
    );
    await waitFor(() => expect(document.querySelectorAll(".cr")).toHaveLength(3), { timeout: 3_000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const first = calls;
    // задание идёт: опрос раз в 2 с — два запроса за 4 с, сколько бы кристаллов ни было
    await new Promise((resolve) => setTimeout(resolve, 4_100));
    expect(calls - first).toBeLessThanOrEqual(2);
  }, 15_000);
});

describe("конец задания", () => {
  const A = "0193b000-0000-7000-8000-0000000000b1";
  const B = "0193b000-0000-7000-8000-0000000000b2";
  /** Задания идут (`before`), затем список идущих становится `after`; `states` — чем кончилось каждое. */
  const finish = async (before: string[], after: string[], states: Record<string, string>) => {
    let running = before;
    server.use(
      http.get("*/api/v1/catalyst/jobs", () =>
        HttpResponse.json({ jobs: [], active: running.length, running }),
      ),
      http.get("*/api/v1/catalyst/jobs/:id", ({ params }) =>
        HttpResponse.json({
          id: String(params.id),
          version: 2,
          state: states[String(params.id)] as components["schemas"]["CatalystJob"]["state"],
          proposal: null,
          steps: [],
        }),
      ),
    );
    const seen: string[] = [];
    await renderWithApp(<CatalystCrystal size={32} />);
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "thinking"));
    const watch = new MutationObserver(() => seen.push(crystal()?.dataset.state ?? ""));
    const el = crystal();
    if (el) watch.observe(el, { attributes: true, attributeFilter: ["data-state"] });
    running = after;
    // опрос во время задания — раз в 2 с
    await waitFor(() => expect(crystal()).not.toHaveAttribute("data-state", "thinking"), { timeout: 4_000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    watch.disconnect();
    return seen;
  };

  test("задание выполнено — вспышка «готово»", async () => {
    expect(await finish([A], [], { [A]: "completed" })).toContain("done");
  }, 10_000);

  test.each(["failed", "cancelled", "waiting_budget"])(
    "задание %s — без вспышки «готово»",
    async (state) => {
      expect(await finish([A], [], { [A]: state })).not.toContain("done");
    },
    10_000,
  );

  test("сеанс приложения пропал: задание ещё в очереди — без вспышки «готово»", async () => {
    expect(await finish([A], [], { [A]: "queued" })).not.toContain("done");
  }, 10_000);

  test("два задания: одно выполнено, другое упало — без вспышки «готово»", async () => {
    expect(await finish([A, B], [], { [A]: "failed", [B]: "completed" })).not.toContain("done");
  }, 10_000);
});

describe("решение по заданию", () => {
  test("отмена ждущего задания сразу снимает «нужен человек», не дожидаясь опроса", async () => {
    const job: components["schemas"]["CatalystJob"] = {
      id: "0193b000-0000-7000-8000-000000000022",
      version: 3,
      state: "waiting_user",
      proposal: null,
      steps: [],
    };
    let decided = false;
    server.use(
      http.get("*/api/v1/catalyst/jobs", () => HttpResponse.json({ jobs: decided ? [] : [job], active: 0 })),
      http.post(`*/api/v1/catalyst/jobs/${job.id}/actions`, () => {
        decided = true;
        return HttpResponse.json({ id: job.id, version: 4, state: "cancelled" });
      }),
    );
    await renderWithApp(
      <>
        <CatalystCrystal size={32} />
        <ResourceDecision job={job} refresh={() => {}} />
      </>,
    );
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "attention"));
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    // опрос — раз в 10 с; ждём заметно меньше
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "idle"), { timeout: 2_000 });
  });
});

describe("оценка повторной ревизии в библиотеке отчётов", () => {
  test("оценка ждёт запуска — «нужен человек»", async () => {
    const id = "0193b000-0000-7000-8000-0000000000a1";
    const report: components["schemas"]["RevisionReport"] = {
      id,
      created: "2026-12-20T10:00:00Z",
      finished: "2026-12-20T10:05:00Z",
      mode: "full",
      state: "completed",
      coverage: {
        atoms: 3,
        structural: 3,
        model: 0,
        reused: 0,
        skipped: 0,
        pending: 0,
        uncertain: 0,
        completed_checks: 3,
      },
      method: "structural",
      findings: [],
      job: {
        id: "0193b000-0000-7000-8000-0000000000a2",
        version: 2,
        state: "completed",
        proposal: null,
        steps: [],
      },
      skip_reasons: {},
    };
    server.use(
      http.get(`*/api/v1/catalyst/reports/${id}`, () => HttpResponse.json(report)),
      http.post("*/api/v1/catalyst/revision/preview", () =>
        HttpResponse.json({
          report: "0193b000-0000-7000-8000-0000000000a3",
          scope: { atoms: null, crystals: ["01a292a2-77b1-7888-8989-000000000001"] },
          atoms: 3,
          mode: "incremental",
          max_calls: 4,
          max_cost: 2,
          crystal_names: ["Lab"],
        } satisfies components["schemas"]["RevisionOffer"]),
      ),
    );
    await renderWithApp(
      <>
        <CatalystCrystal size={32} />
        <RevisionReport id={id} owner="crystal-wiring" />
      </>,
    );
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "idle"));
    await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "attention"));
    // the person starts it: while the request is sent the crystal thinks, it no longer asks
    let release = () => {};
    server.use(
      http.post("*/api/v1/catalyst/dialogue", async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return HttpResponse.json({
          id: crypto.randomUUID(),
          thread: crypto.randomUUID(),
          state: "queued",
          version: 1,
        });
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Start, up to $0.02" }));
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "thinking"));
    release();
  });
});

describe("пауза и продолжение ревизии", () => {
  test("продолжить приостановленную ревизию — кристалл сразу думает, не дожидаясь опроса", async () => {
    const id = "0193b000-0000-7000-8000-0000000000d1";
    const job = "0193b000-0000-7000-8000-0000000000d2";
    let resumed = false;
    const report = (): components["schemas"]["RevisionReport"] => ({
      id,
      created: "2026-12-20T10:00:00Z",
      finished: null,
      mode: "full",
      state: resumed ? "running" : "paused",
      coverage: {
        atoms: 3,
        structural: 1,
        model: 0,
        reused: 0,
        skipped: 0,
        pending: 2,
        uncertain: 0,
        completed_checks: 1,
      },
      method: "structural",
      findings: [],
      job: {
        id: job,
        version: resumed ? 3 : 2,
        state: resumed ? "running" : "paused",
        proposal: null,
        steps: [],
      },
      skip_reasons: {},
    });
    server.use(
      http.get(`*/api/v1/catalyst/reports/${id}`, () => HttpResponse.json(report())),
      http.get("*/api/v1/catalyst/jobs", () =>
        HttpResponse.json({ jobs: [], active: resumed ? 1 : 0, running: resumed ? [job] : [] }),
      ),
      http.post(`*/api/v1/catalyst/jobs/${job}/actions`, () => {
        resumed = true;
        return HttpResponse.json({ id: job, version: 3, state: "running" });
      }),
    );
    await renderWithApp(
      <>
        <CatalystCrystal size={32} />
        <RevisionReport id={id} owner="crystal-wiring" />
      </>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    // опрос в покое — раз в 10 с; ждём заметно меньше
    await waitFor(() => expect(crystal()).toHaveAttribute("data-state", "thinking"), { timeout: 2_000 });
  });
});

describe("шапка панели", () => {
  test("переключатель «чат в центре» — значок с подписью, без слов в строке", async () => {
    await renderWithApp(<AgentChat onLayout={() => {}} />);
    const toggle = await screen.findByRole("button", { name: "Center chat" });
    expect(toggle.textContent?.trim()).toBe("");
    expect(toggle.querySelector("svg")).not.toBeNull();
  });
});

describe("большой кристалл не опрашивает ход обхода сам", () => {
  test("большой кристалл один, без сцены обхода: ни одного запроса хода обхода", async () => {
    let asked = 0;
    server.use(
      http.get("/api/v1/maintenance/progress", () => {
        asked += 1;
        return HttpResponse.json({
          running: false,
          run: null,
          phase: null,
          total: null,
          seen: 0,
          recent: [],
          events: [],
          proposed: null,
          last: null,
        } satisfies components["schemas"]["MaintenanceProgress"]);
      }),
    );
    await renderWithApp(<CatalystHero withPass />);
    await waitFor(() => expect(document.querySelector(".chat-hero .cr")).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(asked).toBe(0);
  });
});

describe("сигналы", () => {
  test("снятие ожидания, взятого до сброса, не уводит счёт ниже нуля", () => {
    const stale = crystalSignals.hold();
    crystalSignals.reset();
    stale();
    const fresh = crystalSignals.hold();
    expect(crystalSignals.get().attention).toBe(true);
    fresh();
    expect(crystalSignals.get().attention).toBe(false);
  });

  test("«нужен человек» держится, пока ждёт хоть одно место", () => {
    const a = crystalSignals.hold();
    const b = crystalSignals.hold();
    a();
    a();
    expect(crystalSignals.get().attention).toBe(true);
    b();
    expect(crystalSignals.get().attention).toBe(false);
  });
});
