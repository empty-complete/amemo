// До модулей приложения. Отдельным файлом, потому что служба отдаёт /ui с CSP script-src 'self'
// и встроенный <script> браузер не выполнит. Имя без хэша — служба отдаёт его с no-cache.
(() => {
  // zod 4 без JIT: иначе при первом разборе он проверяет, разрешён ли Function, и сама проверка
  // нарушает CSP. Настройку zod читает из этого объекта; модули ещё не загружены, поэтому — здесь.
  globalThis.__zod_globalConfig = Object.assign(globalThis.__zod_globalConfig || {}, { jitless: true });

  // тема до первой отрисовки, без мигания
  let theme = null;
  try {
    theme = localStorage.getItem("amemo.theme");
  } catch {}
  try {
    if (theme !== "light" && theme !== "dark")
      theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.add(theme);
  } catch {}

  // как движется страница (styles/move.css) — тоже до первой отрисовки, по тому же правилу, что moveMode
  // в ui/motion/effects.ts: просьба системы «уменьшить движение» главнее выбора в настройках
  let effects = null;
  let motion = null;
  try {
    effects = localStorage.getItem("amemo.effects");
    motion = localStorage.getItem("amemo.motion");
  } catch {}
  let move = effects === "calm" ? "calm" : "spring";
  try {
    if (effects === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches) move = "fade";
  } catch {}
  if (motion === "still") move = "still";
  document.documentElement.dataset.move = move;
  if (move === "fade") document.documentElement.dataset.reduceMotion = "true";
})();
