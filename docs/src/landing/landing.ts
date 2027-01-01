/** Behaviour for the landing page. Everything is readable without it. */
const still = matchMedia("(prefers-reduced-motion: reduce)");
const small = matchMedia("(max-width: 56rem)");
const root = document.documentElement;
const all = <T extends Element = HTMLElement>(selector: string, from: ParentNode = document) => [...from.querySelectorAll<T>(selector)];
const pick = <T extends Element = HTMLElement>(selector: string, from: ParentNode = document) => from.querySelector<T>(selector) as T;

// ── Copy buttons
for (const button of all<HTMLButtonElement>("[data-copy]")) {
  const label = pick("span", button);
  let timer = 0;
  button.addEventListener("click", async () => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(button.dataset.copy ?? "");
    } catch {
      ok = false;
    }
    button.classList.toggle("copied", ok);
    button.classList.toggle("failed", !ok);
    label.textContent = ok ? "Copied" : "Failed";
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      button.classList.remove("copied", "failed");
      label.textContent = "Copy";
    }, 1800);
  });
}

// ── Tabs, with arrow keys
function tabs(host: Element, onSelect?: (index: number) => void) {
  const buttons = all<HTMLButtonElement>("[role=tab]", host);
  const panels = buttons.map((b) => document.getElementById(b.getAttribute("aria-controls") ?? ""));
  const select = (index: number) => {
    buttons.forEach((b, i) => {
      b.setAttribute("aria-selected", String(i === index));
      b.tabIndex = i === index ? 0 : -1;
      panels[i]?.toggleAttribute("data-on", i === index);
    });
    onSelect?.(index);
  };
  buttons.forEach((b, i) => {
    b.addEventListener("click", () => select(i));
    b.addEventListener("keydown", (event) => {
      const last = buttons.length - 1;
      const next = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: last }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      go((next + buttons.length) % buttons.length);
    });
  });
  const go = (next: number) => {
    select(next);
    buttons[next].focus();
  };
  return { select, count: buttons.length };
}
for (const host of all("[data-tabs]")) tabs(host);

// ── Stage: CSS plays each demo, the progress bar ending moves to the next one
const stage = pick(".stage");
for (const code of all(".code", stage)) {
  const point = (code.dataset.lines ?? "").split(",").map(Number);
  all(".line", code).forEach((line, i) => {
    line.style.setProperty("--n", String(i));
    line.classList.toggle("point", point.includes(i + 1));
  });
}
let paused = false;
let current = 0;
const demo = tabs(stage, (index) => {
  current = index;
  restart();
});
function restart() {
  stage.classList.remove("live");
  if (still.matches || paused) return; // without "live" the finished demo shows
  void stage.offsetWidth; // restart the CSS animations
  stage.classList.add("live");
}
// Once a visitor picks a demo or starts reading one, it stays. Play starts the tour again.
let chosen = false;
for (const tab of all("[role=tab]", stage)) {
  tab.addEventListener("click", () => (chosen = true));
  tab.addEventListener("keydown", () => (chosen = true));
}
pick(".demos").addEventListener("focusin", () => (chosen = true));
stage.addEventListener("animationend", (event) => {
  if (event.animationName === "fill" && !chosen) demo.select((current + 1) % demo.count);
});

const pauseButton = pick<HTMLButtonElement>("[data-pause]");
pauseButton.hidden = still.matches;
still.addEventListener("change", () => {
  pauseButton.hidden = still.matches;
  restart();
});
let onScreen = false;
const applyPause = () => {
  root.classList.toggle("paused", paused);
  stage.classList.toggle("paused", paused || !onScreen);
};
pauseButton.addEventListener("click", () => {
  paused = !paused;
  pick("span", pauseButton).textContent = paused ? "Play" : "Pause";
  if (!paused) chosen = false;
  applyPause();
  restart();
});
let started = false;
new IntersectionObserver(
  ([entry]) => {
    onScreen = entry.isIntersecting;
    if (onScreen && !started) {
      started = true;
      restart();
    }
    applyPause();
  },
  // On a phone the demo is taller than the screen, so it starts once the code is in view.
  small.matches ? { rootMargin: "0px 0px -40% 0px" } : { threshold: 0.15 },
).observe(stage);
// There the output plays when the reader gets to it, and the tour waits.
const terms = new IntersectionObserver(
  (entries) => {
    const reading = entries.some((entry) => entry.isIntersecting);
    stage.classList.toggle("read", reading);
    if (reading && small.matches) chosen = true;
  },
  { rootMargin: "0px 0px -25% 0px" },
);
for (const term of all(".term", stage)) terms.observe(term);

// Looping drawings only run while they are on screen
const seen = new IntersectionObserver((entries) => {
  for (const entry of entries) entry.target.classList.toggle("seen", entry.isIntersecting);
});
for (const drawing of all(".runtimes")) seen.observe(drawing);

// ── Request: on a wide screen the section is pinned and scrolling moves two requests through the files.
// On a phone it scrolls like any other part of the page, and one request is followed down through them.
const request = pick(".request");
const track = pick(".track", request);
const app = pick(".app", request);
const records = all(".output .rec", request);
const lanes = all(".lane", request);
const beats = all(".beats li", request);
const ticks = all(".ticks i", request);
const pin = pick(".pin", request);
const output = pick(".output", request);
const sources = all("[data-src]", app);
const pinned = matchMedia("(min-width: 72rem) and (min-height: 48rem) and (prefers-reduced-motion: no-preference)");
const flowing = matchMedia("(max-width: 63.99rem) and (min-height: 32rem) and (prefers-reduced-motion: no-preference)");
// One entry per moment: scroll position, caption, how far each request is and has been (0 is the shop, 6 the driver).
const moments: [from: number, beat: number, at: [number, number], reach: [number, number]][] = [
  [0, 0, [0, 0], [0, 0]],
  [0.05, 0, [1, 0], [1, 0]],
  [0.13, 1, [2, 0], [2, 0]],
  [0.19, 1, [2, 1], [2, 1]],
  [0.26, 1, [2, 2], [2, 2]],
  [0.31, 1, [3, 2], [3, 2]],
  [0.36, 1, [4, 2], [4, 2]],
  [0.41, 1, [4, 3], [4, 3]],
  [0.46, 1, [4, 4], [4, 4]],
  [0.5, 1, [5, 4], [6, 4]],
  [0.55, 1, [2, 4], [6, 4]],
  [0.6, 2, [1, 5], [6, 6]],
  [0.65, 2, [1, 2], [6, 6]],
  [0.7, 2, [1, 1], [6, 6]],
  [0.76, 3, [1, 1], [6, 6]],
  [0.87, 4, [1, 1], [6, 6]],
];
let moment = -1;
let stops: number[] = [];
let stick = 60;
/** How far the pinned part has scrolled through its track, 0 to 1. */
const scrolled = (box = track.getBoundingClientRect()) => (stick - box.top) / (box.height - pin.offsetHeight);
const sourceOf = (record?: Element) => record?.querySelector(".at")?.textContent?.replace(/^src\/(\w+)\.ts/, "$1");
function light(line: string | undefined, bad: boolean) {
  for (const row of sources) {
    row.classList.toggle("lit", row.dataset.src === line);
    row.classList.toggle("bad-line", bad);
  }
}
function measure() {
  stick = Number.parseFloat(getComputedStyle(pin).top) || 0;
  const top = app.getBoundingClientRect().top;
  stops = all("[data-stop]", app).map((s) => s.getBoundingClientRect().top - top + 14);
  const link = pick<SVGSVGElement>(".link", request);
  const from = pick(".output mark", request).getBoundingClientRect();
  const row = pick('[data-src="db:9"]', app).getBoundingClientRect();
  const card = pick('[data-src="db:9"]', app).closest(".file")?.getBoundingClientRect();
  const origin = link.getBoundingClientRect();
  if (!card || !origin.width) return;
  const [x1, y1, x2, y2] = [
    from.left - 4 - origin.left,
    from.top + from.height / 2 - origin.top,
    card.right - origin.left,
    row.top + row.height / 2 - origin.top,
  ];
  const bend = (x1 - x2) / 2;
  pick<SVGPathElement>("path", link).setAttribute("d", `M${x1} ${y1}C${x1 - bend} ${y1} ${x2 + bend} ${y2} ${x2} ${y2}`);
}
function showMoment(index: number) {
  if (index === moment) return;
  moment = index;
  const [, beat, at, reach] = moments[index];
  const last = stops[stops.length - 1];
  lanes.forEach((lane, i) => {
    lane.style.setProperty("--y", `${stops[at[i]]}px`);
    lane.style.setProperty("--reach", String(stops[reach[i]] / last));
  });
  records.forEach((r, i) => {
    r.classList.toggle("on", i < index);
  });
  beats.forEach((b, i) => {
    b.classList.toggle("now", i === beat);
  });
  ticks.forEach((t, i) => {
    t.classList.toggle("now", i === beat);
  });
  // The log line that has just appeared names the source line that wrote it.
  light(index === 0 ? sources[0].dataset.src : sourceOf(records[index - 1]), index === 11 || index === 13);
  // The visitor clicks twice. Each click starts a request.
  request.classList.toggle("click-1", index >= 1);
  request.classList.toggle("click-2", index >= 3);
  request.classList.toggle("failed", index >= 11);
  request.classList.toggle("joined", index >= 14);
  request.classList.toggle("exact", index >= 15);
}
function followRequest() {
  const progress = scrolled();
  // The cursor reaches the button just before the first click.
  request.style.setProperty("--reach-buy", Math.min(1, Math.max(0, (progress + 0.12) / 0.15)).toFixed(3));
  showMoment(
    Math.max(
      0,
      moments.findLastIndex(([from]) => progress >= from),
    ),
  );
}

// The phone version. The page does all the moving: a dot stays at one height, and each line lights up when it gets there.
const buy = pick(".buy", app);
const latest = pick(".latest .rows", request);
const rows = pick("div", latest);
const second = (line: string) => records.findIndex((r) => r.dataset.req === "2" && sourceOf(r) === line) + 1;
/** What the dot passes on its way down: where, the line to light up, and how many log lines there are by then. */
const path: { el: Element; line: string; count: number; early?: number }[] = [
  { el: buy, line: "checkout:9", count: 1, early: 90 },
  { el: buy, line: "checkout:9", count: second("checkout:9"), early: 20 },
  ...["middleware:12", "auth:7", "orders:9"].map((line) => ({ el: pick(`[data-src="${line}"]`, app), line, count: second(line) })),
  { el: pick('[data-src="db:9"]', app), line: "db:9", count: second("db:12") - 1 },
  { el: pick(".driver", app), line: "db:12", count: second("db:12") },
  ...["middleware:15", "checkout:12"].map((line) => ({ el: pick(`.back [data-src="${line}"]`, app), line, count: second(line) })),
];
const failure = path.findIndex((p) => p.line === "db:12") + 1;
let passes: number[] = [];
let dotAt = 0;
let step = -1;
function measurePath() {
  const top = app.getBoundingClientRect().top;
  dotAt = Number.parseFloat(getComputedStyle(pick(".lane-2 .pill", app)).top) || innerHeight * 0.46;
  passes = path.map(({ el, early = 0 }) => {
    const box = el.getBoundingClientRect();
    return box.top + box.height / 2 - top - early;
  });
}
function followPath() {
  const at = dotAt - app.getBoundingClientRect().top;
  request.style.setProperty("--reach-buy", Math.min(1, Math.max(0, 1 - (passes[0] - at) / 140)).toFixed(3));
  // The whole output follows below the files, with one request picked out and then the line that failed.
  request.classList.toggle("joined", output.getBoundingClientRect().top < innerHeight * 0.6);
  request.classList.toggle("exact", pick("mark", output).getBoundingClientRect().top < innerHeight * 0.7);
  const now = passes.findLastIndex((y) => at >= y) + 1;
  if (now === step) return;
  step = now;
  const { line, count } = path[now - 1] ?? { line: undefined, count: 0 };
  light(line, now === failure || now === path.length);
  request.classList.toggle("click-1", now >= 1);
  request.classList.toggle("click-2", now >= 2);
  request.classList.toggle("failed", now >= failure);
  // Like a terminal: rows are only added, and the newest one is at the bottom.
  [...rows.children].forEach((row, i) => {
    row.classList.toggle("on", i < count);
  });
  rows.style.setProperty("--count", String(count));
}
function setRequest() {
  request.classList.toggle("live", pinned.matches || flowing.matches);
  moment = -1;
  step = -1;
  if (pinned.matches) {
    measure();
    return followRequest();
  }
  for (const lane of lanes) lane.removeAttribute("style");
  for (const record of records) record.classList.add("on");
  if (flowing.matches) {
    measurePath();
    return followPath();
  }
  light(undefined, false);
}
// Pinning changes the height of this section, so a resize or rotation puts the reader back where they were.
let reading = 0;
let below = 0;
const next = pick(".hello");
const remember = () => {
  const box = track.getBoundingClientRect();
  reading = pinned.matches ? scrolled(box) : (60 - box.top) / box.height;
  below = next.getBoundingClientRect().top;
};
function keepPlace() {
  const [progress, offset] = [reading, below];
  setRequest();
  if (progress <= 0) return;
  const box = track.getBoundingClientRect();
  let move = next.getBoundingClientRect().top - offset;
  if (progress <= 1) move = pinned.matches ? box.top - stick + progress * (box.height - pin.offsetHeight) : app.getBoundingClientRect().top - 80;
  scrollBy({ top: move, behavior: "instant" });
}
for (const query of [pinned, flowing]) query.addEventListener("change", keepPlace);
document.fonts.ready.then(setRequest);
if (!pinned.matches && !flowing.matches && !still.matches) {
  const draw = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) if (isIntersecting) target.classList.remove("wait");
    },
    { rootMargin: "0px 0px -35% 0px" },
  );
  for (const part of [app, output]) {
    part.classList.add("wait");
    draw.observe(part);
  }
}

// ── Lines: scrolling pulls the layers apart and lights the one being read
const pipeline = pick(".pipeline");
const slabs = all("[data-slab]", pipeline).reverse();
const steps = all("[data-step]", pipeline);
const stack = pick<SVGSVGElement>(".stack", pipeline);
const tall = stack.getAttribute("viewBox") ?? "";
const scrolly = matchMedia(
  "(min-width: 56.01rem) and (prefers-reduced-motion: no-preference), (min-height: 32rem) and (prefers-reduced-motion: no-preference)",
);
function followLine() {
  if (!scrolly.matches) return;
  const top = pipeline.getBoundingClientRect().top / innerHeight;
  // On a phone the closed stack stays above the text and opens at the layer being read.
  pipeline.style.setProperty("--p", small.matches ? "0" : Math.min(1, Math.max(0, (0.8 - top) / 0.6)).toFixed(3));
  const line = small.matches ? (60 + stack.getBoundingClientRect().height + innerHeight) / 2 : innerHeight * 0.55;
  const now = Math.max(
    0,
    steps.findLastIndex((s) => s.getBoundingClientRect().top < line),
  );
  pipeline.style.setProperty("--now", String(now));
  pipeline.style.setProperty("--last", String(Math.max(0, now - 3)));
  steps.forEach((s, i) => {
    s.classList.toggle("now", i === now);
    slabs[i].classList.toggle("now", i === now);
    slabs[i].classList.toggle("down", i >= now && now > 0);
  });
}
function setScrolly() {
  if (!scrolly.matches) {
    for (const name of ["--p", "--now", "--last"]) pipeline.style.removeProperty(name);
    for (const el of [...steps, ...slabs]) el.classList.remove("now", "down");
  }
  stack.setAttribute("viewBox", scrolly.matches && small.matches ? "-200 -16 400 450" : tall);
  followLine();
}
let queued = false;
addEventListener(
  "scroll",
  () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      remember();
      if (pinned.matches) followRequest();
      else if (flowing.matches) followPath();
      followLine();
    });
  },
  { passive: true },
);
addEventListener("resize", () => {
  setRequest();
  setScrolly();
});
scrolly.addEventListener("change", setScrolly);
setScrolly();

// ── Playground: loads the library's own source when it comes near the screen
const playground = pick(".playground");
new IntersectionObserver(
  async ([entry], observer) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    (await import("./playground")).start();
  },
  { rootMargin: "600px" },
).observe(playground);
