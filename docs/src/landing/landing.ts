/** Behaviour for the landing page. Everything is readable without it. */
const still = matchMedia("(prefers-reduced-motion: reduce)");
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
    label.textContent = ok ? "Copied" : "Failed";
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      button.classList.remove("copied");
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

// ── Headline
const pairs = all(".pair");
let shown = 0;
let paused = false;
let headline = 0;
function nextHeadline() {
  clearTimeout(headline);
  headline = window.setTimeout(() => {
    if (paused || still.matches || document.hidden) return nextHeadline();
    const old = pairs[shown];
    old.classList.add("out");
    headline = window.setTimeout(() => {
      old.classList.remove("out", "run");
      old.removeAttribute("data-on");
      shown = (shown + 1) % pairs.length;
      pairs[shown].setAttribute("data-on", "");
      pairs[shown].classList.add("run");
      nextHeadline();
    }, 420);
  }, 5200);
}
pairs[0].classList.add("run");
nextHeadline();

// ── Stage: CSS plays each demo, the progress bar ending moves to the next one
const stage = pick(".stage");
for (const code of all(".code", stage)) {
  const point = (code.dataset.lines ?? "").split(",").map(Number);
  all(".line", code).forEach((line, i) => {
    line.style.setProperty("--n", String(i));
    line.classList.toggle("point", point.includes(i + 1));
  });
}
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
  { threshold: 0.15 },
).observe(stage);

// Looping drawings only run while they are on screen
const seen = new IntersectionObserver((entries) => {
  for (const entry of entries) entry.target.classList.toggle("seen", entry.isIntersecting);
});
for (const drawing of all(".runtimes")) seen.observe(drawing);

// ── Request: scrolling moves two requests through the files. Everything follows from one number, so it also runs backwards.
const request = pick(".request");
const track = pick(".track", request);
const app = pick(".app", request);
const records = all(".rec", request);
const lanes = all(".lane", request);
const beats = all(".beats li", request);
const ticks = all(".ticks i", request);
const pinned = matchMedia("(min-width: 72rem) and (min-height: 46rem) and (prefers-reduced-motion: no-preference)");
// One entry per moment: scroll position, caption, how far each request is and has been (0 is the top, 5 the driver).
const moments: [from: number, beat: number, at: [number, number], reach: [number, number]][] = [
  [0, 0, [0, 0], [0, 0]],
  [0.04, 0, [1, 0], [1, 0]],
  [0.09, 0, [1, 1], [1, 1]],
  [0.17, 1, [2, 1], [2, 1]],
  [0.23, 1, [3, 1], [3, 1]],
  [0.29, 1, [3, 2], [3, 2]],
  [0.35, 1, [3, 3], [3, 3]],
  [0.41, 1, [4, 3], [5, 3]],
  [0.47, 1, [1, 3], [5, 3]],
  [0.54, 2, [1, 4], [5, 5]],
  [0.61, 2, [1, 1], [5, 5]],
  [0.68, 3, [1, 1], [5, 5]],
  [0.83, 4, [1, 1], [5, 5]],
];
const sources = all("[data-src]", app);
let moment = -1;
let stops: number[] = [];
function measure() {
  const top = app.getBoundingClientRect().top;
  stops = [
    0,
    ...all("[data-stop]", app).map((s) => {
      const box = s.getBoundingClientRect();
      return box.top - top + 14;
    }),
  ];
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
  // The log line that has just appeared names the source line that wrote it.
  const line = index === 0 ? sources[0].dataset.src : records[index - 1]?.querySelector(".at")?.textContent?.replace(/^src\/(\w+)\.ts/, "$1");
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
  for (const row of sources) {
    row.classList.toggle("lit", row.dataset.src === line);
    row.classList.toggle("bad-line", index === 9);
  }
  request.classList.toggle("failed", index >= 9);
  request.classList.toggle("joined", index >= 11);
  request.classList.toggle("exact", index >= 12);
}
function followRequest() {
  if (!pinned.matches) return;
  const box = track.getBoundingClientRect();
  const progress = (60 - box.top) / (box.height - innerHeight + 60);
  showMoment(
    Math.max(
      0,
      moments.findLastIndex(([from]) => progress >= from),
    ),
  );
}
function setRequest() {
  request.classList.toggle("live", pinned.matches);
  moment = -1;
  if (pinned.matches) {
    measure();
    return followRequest();
  }
  for (const lane of lanes) lane.removeAttribute("style");
  for (const el of all(".lit, .bad-line", request)) el.classList.remove("lit", "bad-line");
}
// Pinning changes the height of this section, so a resize or rotation puts the reader back where they were.
let reading = 0;
let below = 0;
const setupBlock = pick(".setup", request);
const remember = () => {
  const box = track.getBoundingClientRect();
  reading = (60 - box.top) / (pinned.matches ? box.height - innerHeight + 60 : box.height);
  below = setupBlock.getBoundingClientRect().top;
};
pinned.addEventListener("change", () => {
  const [progress, offset] = [reading, below];
  setRequest();
  if (progress <= 0) return;
  const box = track.getBoundingClientRect();
  let move = setupBlock.getBoundingClientRect().top - offset;
  if (progress <= 1) move = pinned.matches ? box.top - 60 + progress * (box.height - innerHeight + 60) : app.getBoundingClientRect().top - 80;
  scrollBy({ top: move, behavior: "instant" });
});
document.fonts.ready.then(setRequest);
if (!pinned.matches && !still.matches) {
  const draw = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) if (isIntersecting) target.classList.remove("wait");
    },
    { rootMargin: "0px 0px -35% 0px" },
  );
  for (const part of [app, pick(".output", request)]) {
    part.classList.add("wait");
    draw.observe(part);
  }
}

// ── Lines: scrolling pulls the layers apart and lights the one being read
const pipeline = pick(".pipeline");
const slabs = all("[data-slab]", pipeline).reverse();
const steps = all("[data-step]", pipeline);
const scrolly = matchMedia("(min-width: 56.01rem) and (prefers-reduced-motion: no-preference)");
function followLine() {
  if (!scrolly.matches) return;
  const top = pipeline.getBoundingClientRect().top / innerHeight;
  pipeline.style.setProperty("--p", Math.min(1, Math.max(0, (0.8 - top) / 0.6)).toFixed(3));
  const now = Math.max(
    0,
    steps.findLastIndex((s) => s.getBoundingClientRect().top < innerHeight * 0.55),
  );
  pipeline.style.setProperty("--now", String(now));
  pipeline.style.setProperty("--last", String(Math.max(0, now - 3)));
  steps.forEach((s, i) => {
    s.classList.toggle("now", i === now);
    slabs[i].classList.toggle("now", i === now);
  });
}
function setScrolly() {
  if (!scrolly.matches) {
    for (const name of ["--p", "--now", "--last"]) pipeline.style.removeProperty(name);
    for (const el of [...steps, ...slabs]) el.classList.remove("now");
  }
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
      followRequest();
      followLine();
    });
  },
  { passive: true },
);
addEventListener("resize", () => {
  setRequest();
  followLine();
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
