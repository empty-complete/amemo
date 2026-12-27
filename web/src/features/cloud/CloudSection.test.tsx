// «Облачные чаты»: одна кнопка, вход и разрешение в браузере, готовый адрес, отказ одной фразой, «Свой адрес».
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { claudeLink, detailKey } from "./api";
import { CloudSection } from "./CloudSection";

const off = {
  enabled: false,
  state: "off",
  address: null,
  connector_url: null,
  action_url: null,
  detail: null,
  grants: 0,
  window_until: null,
  one_button: true,
  own_address: false,
};

function status(body: Record<string, unknown>) {
  server.use(http.get("/api/v1/cloud-access", () => HttpResponse.json({ ...off, ...body })));
}

test("выключено: тот же переключатель и одна фраза о стороннем сервисе; «Свой адрес» свёрнут", async () => {
  status({});
  let started = false;
  server.use(
    http.post("/api/v1/cloud-access/start", () => {
      started = true;
      return HttpResponse.json({ ...off, enabled: true, state: "starting" });
    }),
  );
  await renderWithApp(<CloudSection />);
  const open = await screen.findByRole("switch", { name: "Открыть доступ" });
  expect(open).not.toBeChecked();
  expect(screen.getByText(/сторонний сервис Tailscale/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Свой адрес" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText(/туннел|funnel/i)).toBeNull();
  await waitFor(() => expect(open).toBeEnabled());
  await userEvent.setup().click(open);
  await waitFor(() => expect(started).toBe(true));
  expect(await screen.findByText("Получаем адрес…")).toBeInTheDocument();
});

test("включённый доступ: переключатель назван тем, чем управляет, и отмечен включённым", async () => {
  status({ enabled: true, state: "needs_sign_in", action_url: "https://login.tailscale.com/a/x" });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByRole("switch", { name: "Открыть доступ" })).toBeChecked();
});

test("вход в Tailscale: «Войти» открывает страницу входа в браузере", async () => {
  status({ enabled: true, state: "needs_sign_in", action_url: "https://login.tailscale.com/a/x" });
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  await renderWithApp(<CloudSection />);
  expect(await screen.findByText("Войдите в Tailscale в браузере и вернитесь сюда.")).toBeInTheDocument();
  expect(screen.queryByText("https://login.tailscale.com/a/x")).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Войти" }));
  expect(opened).toHaveBeenCalledWith("https://login.tailscale.com/a/x", "_blank", "noopener,noreferrer");
  // the app may not open the browser: the link itself is there to copy
  expect(await screen.findByText("https://login.tailscale.com/a/x")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Скопировать ссылку" })).toBeInTheDocument();
  opened.mockRestore();
});

test("разрешение публичного адреса: «Разрешить»", async () => {
  status({ enabled: true, state: "needs_approval", action_url: "https://login.tailscale.com/f/funnel" });
  await renderWithApp(<CloudSection />);
  expect(
    await screen.findByText("Разрешите в Tailscale публичный адрес и вернитесь сюда."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Разрешить" })).toBeEnabled();
});

test("ожидание сказано словами: чего нет и что сделать", async () => {
  // the details of the helper: gate/main.go
  status({
    enabled: true,
    state: "needs_approval",
    action_url: "https://login.tailscale.com/admin/machines",
    detail: "the tailnet asks its admin to approve a new computer",
  });
  const first = await renderWithApp(<CloudSection />);
  expect(
    await screen.findByText("Одобрите новый компьютер в Tailscale и вернитесь сюда."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Правила" })).toBeNull();
  first.unmount();
  status({ enabled: true, state: "starting", detail: "cannot reach Tailscale yet" });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByText("Tailscale не отвечает. Проверьте интернет.")).toBeInTheDocument();
});

test("правила не пускают этот компьютер: «Правила» открывают их страницу, «Разрешить» остаётся", async () => {
  const consent = "https://login.tailscale.com/f/funnel";
  const policy = "https://login.tailscale.com/admin/acls";
  const wait = {
    enabled: true,
    state: "needs_approval",
    detail: "the permission has not reached this computer: the Tailscale policy may not cover it",
  };
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const user = userEvent.setup();
  // the consent page is still offered: whether the person has allowed is not known
  status({ ...wait, action_url: consent });
  const first = await renderWithApp(<CloudSection />);
  expect(
    await screen.findByText("Уже разрешили? Добавьте этот компьютер в правила Tailscale."),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Правила" }));
  expect(opened).toHaveBeenLastCalledWith(policy, "_blank", "noopener,noreferrer");
  expect(await screen.findByText(policy)).toBeInTheDocument(); // the link itself, if the browser did not open
  await user.click(screen.getByRole("button", { name: "Разрешить" }));
  expect(opened).toHaveBeenLastCalledWith(consent, "_blank", "noopener,noreferrer");
  first.unmount();
  // nothing more to allow: the policy alone is left
  status({ ...wait, action_url: policy });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByRole("button", { name: "Правила" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Разрешить" })).toBeNull();
  opened.mockRestore();
});

test("человек в браузере: состояние спрашивается и за закрытым окном, а по возвращении сразу", async () => {
  let body: Record<string, unknown> = {
    ...off,
    enabled: true,
    state: "needs_approval",
    action_url: "https://login.tailscale.com/f/funnel",
  };
  server.use(http.get("/api/v1/cloud-access", () => HttpResponse.json(body)));
  const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    await renderWithApp(<CloudSection />);
    await screen.findByText("Разрешите в Tailscale публичный адрес и вернитесь сюда.");
    body = { ...off, enabled: true, state: "starting" };
    expect(await screen.findByText("Получаем адрес…", {}, { timeout: 5000 })).toBeInTheDocument();
    // the next question of the timer is 3 seconds away: the window that got the focus does not wait for it
    seen.mockReturnValue("visible");
    body = { ...off, enabled: true, state: "on", address: "https://amemo.tail0.ts.net" };
    fireEvent.focus(window);
    expect(await screen.findByText("Адрес готов. Чаты могут подключаться.")).toBeInTheDocument();
  } finally {
    seen.mockRestore();
  }
}, 10_000);

test("готово: адрес для чата с копированием и «Подключить чат»", async () => {
  status({
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
  });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByText("https://amemo.tail0.ts.net/mcp")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Скопировать" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Подключить чат/ })).toBeInTheDocument();
  expect(screen.getByText("Адрес готов. Чаты могут подключаться.")).toBeInTheDocument();
});

/** Доступ открыт, адрес готов; нажатия, открывающие окно входа, посчитаны. */
function ready() {
  const now = {
    ...off,
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
    window_until: null as string | null,
  };
  const seen = { waits: 0 };
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(now)),
    http.post("/api/v1/cloud-access/window", () => {
      seen.waits += 1;
      now.window_until = new Date(Date.now() + 600_000).toISOString();
      return HttpResponse.json(now);
    }),
  );
  return seen;
}

test("«Добавить в Claude»: в ссылке только имя и адрес, и то же нажатие открывает окно входа", async () => {
  const seen = ready();
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const user = userEvent.setup();
  await renderWithApp(<CloudSection />);
  const add = await screen.findByRole("button", { name: "Добавить в Claude" });
  await waitFor(() => expect(add).toBeEnabled());
  expect(opened).not.toHaveBeenCalled();
  await user.click(add);
  expect(opened).toHaveBeenCalledWith(
    "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=amemo" +
      "&connectorUrl=https%3A%2F%2Famemo.tail0.ts.net%2Fmcp",
    "_blank",
    "noopener,noreferrer",
  );
  expect(await screen.findByText(/Теперь начните вход в чате/)).toBeInTheDocument();
  expect(seen.waits).toBe(1);
  // a browser does not tell whether the page opened: its link stays, until another chat is connected
  expect(screen.getByText(claudeLink("https://amemo.tail0.ts.net/mcp"))).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Подключить чат" }));
  await waitFor(() => expect(seen.waits).toBe(2));
  expect(screen.queryByText(claudeLink("https://amemo.tail0.ts.net/mcp"))).toBeNull();
  opened.mockRestore();
});

test("«Открыть ChatGPT»: адрес скопирован, страница открыта, сказано, куда его вставить", async () => {
  const seen = ready();
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await renderWithApp(<CloudSection />);
  const go = await screen.findByRole("button", { name: "Открыть ChatGPT" });
  await waitFor(() => expect(go).toBeEnabled());
  await user.click(go);
  expect(await screen.findByText(/имя amemo, адрес — в «Server URL»/)).toBeInTheDocument();
  expect(write).toHaveBeenCalledWith("https://amemo.tail0.ts.net/mcp");
  expect(opened).toHaveBeenCalledWith("https://chatgpt.com/plugins", "_blank", "noopener,noreferrer");
  await waitFor(() => expect(seen.waits).toBe(1));
  opened.mockRestore();
  write.mockRestore();
});

test("готово, но с этого компьютера адрес не проверить: спокойная заметка, не тревога", async () => {
  status({
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
    detail: "the address could not be checked from this computer: apps can still reach it",
  });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByText("Адрес готов. Чаты могут подключаться.")).toBeInTheDocument();
  expect(screen.getByText("Отсюда адрес не проверить, но чаты могут подключиться.")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("отказ: доступ выключен, причина одной фразой, переключатель снова доступен", async () => {
  status({ detail: "this tailnet does not allow public addresses: its admin must turn on Funnel" });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Сеть Tailscale запрещает публичные адреса.");
  expect(screen.getByRole("switch", { name: "Открыть доступ" })).toBeEnabled();
});

test("без помощника: переключатель недоступен, «Свой адрес» раскрыт", async () => {
  status({ one_button: false });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByRole("switch", { name: "Открыть доступ" })).toBeDisabled();
  expect(screen.getByText("Нужен свой адрес")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Свой адрес" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByLabelText("Публичный адрес")).toHaveValue("");
});

test("причины службы переводятся по ключу; незнакомая — общий текст", () => {
  expect(detailKey("the public address helper is damaged: reinstall amemo")).toBe("damaged");
  expect(detailKey("the public address helper is not installed with this amemo")).toBe("not_shipped");
  expect(detailKey("this tailnet does not allow public addresses: its admin must turn on Funnel")).toBe(
    "funnel_off",
  );
  expect(detailKey("the public address helper stopped")).toBe("stopped");
  expect(detailKey("the public address stopped working: amemo is trying again")).toBe("lost");
  expect(detailKey("the cloud port is off (AMEMO_CLOUD_PORT=off)")).toBe("port_off");
  expect(detailKey("the cloud port 8768 is busy: free it and restart amemo")).toBe("port_busy");
  expect(detailKey("cannot start: boom")).toBe("stopped");
  expect(detailKey("the cloud port must differ from the service port")).toBe("port_same");
  expect(detailKey("port 8767 is the amemo service itself: only the cloud port may be public")).toBe(
    "port_same",
  );
  expect(detailKey("the tailnet gave no https name: turn on HTTPS for the tailnet")).toBe("no_public");
  expect(detailKey("the public address is not available: Funnel not available; x")).toBe("no_public");
  expect(detailKey("cannot ask the tailnet about public addresses: eof")).toBe("no_public");
  expect(detailKey("the address got no certificate: timeout")).toBe("no_public");
  expect(detailKey("the sign-in to Tailscale was not finished")).toBe("not_finished");
  expect(detailKey("something new")).toBe("unknown");
});

test("незнакомая причина помощника не попадает на экран как есть", async () => {
  status({ detail: "the tailnet gave no https name: turn on HTTPS for the tailnet" });
  await renderWithApp(<CloudSection />);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Tailscale не выдал публичный адрес. Попробуйте ещё раз.");
  expect(alert).not.toHaveTextContent(/tailnet|HTTPS/);
});

test("включено: раздел перечитывает доступ — пропавший адрес и новый выданный доступ видны без перезахода", async () => {
  const on = {
    ...off,
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
  };
  let body: Record<string, unknown> = on;
  let grants: unknown[] = [];
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(body)),
    http.get("/api/v1/cloud-access/grants", () => HttpResponse.json({ grants, restored: [] })),
  );
  await renderWithApp(<CloudSection />);
  expect(await screen.findByText("Адрес готов. Чаты могут подключаться.")).toBeInTheDocument();
  // the code was typed on the chat's page: a grant appears
  const now = new Date().toISOString();
  grants = [
    {
      id: "01900000-0000-7000-8000-0000000000dd",
      kind: "sign_in",
      client_name: "ChatGPT",
      redirect_host: "chatgpt.com",
      known: true,
      name_unverified: false,
      agent: "model:cloud-chatgpt.com-00dd",
      write: false,
      crystals: [],
      key_tail: null,
      outside: true,
      outdated: false,
      created_at: now,
      last_used_at: now,
    },
  ];
  body = { ...on, grants: 1 };
  expect(await screen.findByText("ChatGPT (chatgpt.com)", {}, { timeout: 6000 })).toBeInTheDocument();
  // the address is lost: the section says so
  body = {
    ...on,
    grants: 1,
    state: "error",
    detail: "the public address stopped working: amemo is trying again",
  };
  expect(
    await screen.findByText("Адрес перестал работать. amemo пробует вернуть его сам.", {}, { timeout: 6000 }),
  ).toBeInTheDocument();
}, 15_000);

test("адрес есть, но ещё не отвечает из интернета: строка ожидания, а не «Адрес готов»", async () => {
  status({
    enabled: true,
    state: "starting",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
    detail: "checking the address from the internet",
  });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByText(/Проверяем адрес из интернета/)).toBeInTheDocument();
  expect(screen.queryByText(/Адрес готов/)).toBeNull();
});

test("клавиатура и чтение с экрана: фокус идёт к следующему действию, состояние — в одной живой области", async () => {
  let body: Record<string, unknown> = off;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(body)),
    http.post("/api/v1/cloud-access/start", () => {
      body = { ...off, enabled: true, state: "starting" };
      return HttpResponse.json(body);
    }),
  );
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const user = userEvent.setup();
  const { container } = await renderWithApp(<CloudSection />);
  const open = await screen.findByRole("switch", { name: "Открыть доступ" });
  await waitFor(() => expect(open).toBeEnabled());
  open.focus();
  await user.keyboard(" ");
  // focus stays on the switch until the next action appears
  await waitFor(() => expect(screen.getByRole("switch")).toHaveFocus());
  const live = container.querySelector(".cloud-set__live");
  expect(live).toHaveAttribute("role", "status");
  expect(live).toHaveTextContent("Получаем адрес…");
  body = { ...off, enabled: true, state: "needs_sign_in", action_url: "https://login.tailscale.com/a/x" };
  // the next action appears: focus moves to it; the same live region says what changed
  await waitFor(() => expect(screen.getByRole("button", { name: "Войти" })).toHaveFocus(), { timeout: 6000 });
  expect(container.querySelector(".cloud-set__live")).toBe(live);
  expect(live).toHaveTextContent("Войдите в Tailscale в браузере и вернитесь сюда.");
  expect(live?.querySelectorAll('[role="status"]').length).toBe(0);
  // the fallback link is announced by a region that was there before the press
  const fallback = container.querySelector(".cloud-set__fallback");
  expect(fallback).toHaveAttribute("aria-live", "polite");
  // and it is not nested in the status region, which would announce it twice
  expect(live?.contains(fallback)).toBe(false);
  await user.keyboard("{Enter}");
  expect(await screen.findByText("https://login.tailscale.com/a/x")).toBeInTheDocument();
  expect(container.querySelector(".cloud-set__fallback")).toBe(fallback);
  opened.mockRestore();
}, 15_000);

test("сохранённый свой адрес: «Свой адрес» раскрыт, в поле этот адрес, рядом — что сделать с ним при выходе", async () => {
  status({ address: "https://amemo.example.org", own_address: true });
  await renderWithApp(<CloudSection />);
  expect(await screen.findByRole("button", { name: "Свой адрес" })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByLabelText("Публичный адрес")).toHaveValue("https://amemo.example.org");
  expect(screen.getByText(/отключите и свой адрес/)).toBeInTheDocument();
  expect(screen.queryByText(/сторонний сервис Tailscale/)).toBeNull();
});

test("фокус не возвращается к переключателю, если человек ушёл к другой кнопке раздела", async () => {
  let body: Record<string, unknown> = off;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(body)),
    http.post("/api/v1/cloud-access/start", () => {
      body = { ...off, enabled: true, state: "starting" };
      return HttpResponse.json(body);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<CloudSection />);
  const open = await screen.findByRole("switch", { name: "Открыть доступ" });
  await waitFor(() => expect(open).toBeEnabled());
  open.focus();
  await user.keyboard(" ");
  await waitFor(() => expect(screen.getByRole("switch")).toHaveFocus());
  const own = screen.getByRole("button", { name: "Свой адрес" });
  own.focus();
  body = {
    ...off,
    enabled: true,
    state: "starting",
    address: "https://amemo.tail0.ts.net",
    detail: "checking the address from the internet",
  };
  await screen.findByText(/Проверяем адрес из интернета/, {}, { timeout: 6000 });
  expect(own).toHaveFocus();
}, 15_000);
