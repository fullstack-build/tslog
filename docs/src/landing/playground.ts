import { Logger } from "../../../src/index.browser.js";

type Level = "silly" | "trace" | "debug" | "info" | "warn" | "error" | "fatal";
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function start() {
  const form = document.querySelector<HTMLFormElement>(".playground form") as HTMLFormElement;
  const log = el("pg-log");
  const min = el<HTMLSelectElement>("pg-min");
  const mask = el<HTMLInputElement>("pg-mask");
  const message = el<HTMLInputElement>("pg-msg");
  const data = el<HTMLTextAreaElement>("pg-data");
  const problem = el("pg-error");

  const settings = () => ({
    type: new FormData(form).get("type") as "pretty" | "json",
    minLevel: min.value as Uppercase<Level>,
    keys: mask.value
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean),
  });

  function showConfig() {
    const { type, minLevel, keys } = settings();
    const lines = [`  type: "${type}",`, `  minLevel: "${minLevel}",`];
    if (keys.length) lines.push(`  mask: { keys: ${JSON.stringify(keys).replaceAll(",", ", ")} },`);
    el("pg-config").textContent = `const log = new Logger({\n${lines.join("\n")}\n});`;
  }

  function print(line: string, level?: Level) {
    const row = document.createElement("div");
    const name = level?.toUpperCase();
    const index = name ? line.indexOf(name) : -1;
    if (level && name && index >= 0) {
      const tag = document.createElement("span");
      tag.className = "lv";
      tag.dataset.level = level;
      tag.textContent = name;
      row.append(line.slice(0, index), tag, line.slice(index + name.length));
    } else {
      row.className = "note";
      row.textContent = line;
    }
    log.append(row);
    while (log.childElementCount > 60) log.firstElementChild?.remove();
    log.scrollTop = log.scrollHeight;
  }

  function fire(level: Level) {
    let payload: unknown;
    try {
      payload = data.value.trim() ? JSON.parse(data.value) : undefined;
      problem.textContent = "";
    } catch {
      problem.textContent = "That isn't valid JSON yet. Check the quotes and commas.";
      return;
    }
    const { type, minLevel, keys } = settings();
    // "hidden" keeps your DevTools console clean. The transport gets the line tslog would have printed.
    const logger = new Logger({
      type: "hidden",
      minLevel,
      mask: { keys },
      pretty: { template: "{{hh}}:{{MM}}:{{ss}}.{{ms}}\t{{logLevelName}}\t", timeZone: "local" },
      attachedTransports: [{ format: type, write: (_record, line) => print(line, level) }],
    });
    const args = [message.value, payload].filter((a) => a !== undefined && a !== "");
    if (!logger.isLevelEnabled(level.toUpperCase() as Uppercase<Level>)) {
      print(`${level} is below ${minLevel}, so nothing is printed.`);
      return;
    }
    logger[level](...args);
  }

  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("input", showConfig);
  for (const button of document.querySelectorAll<HTMLButtonElement>(".fire [data-level]")) {
    button.addEventListener("click", () => fire(button.dataset.level as Level));
  }
  document.querySelector("[data-clear]")?.addEventListener("click", () => log.replaceChildren());

  showConfig();
  fire("info");
  fire("warn");
  log.scrollTop = 0;
}
