import { publicTools } from "@ratcast/reader/Capabilities";
import type { Page } from "@ratcast/reader/Types";

export const readerScript = `
document.addEventListener("keydown", (event) => {
  const { target } = event;
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey ||
      !(target instanceof HTMLElement) || target.isContentEditable ||
      target.closest("input,textarea,select")) return;
  event.preventDefault();
  const input = document.querySelector('input[type="search"]');
  if (input) input.focus();
  else location.assign("/search#q");
});

document.addEventListener("play", (event) => {
  for (const player of document.querySelectorAll("audio,video")) {
    if (player !== event.target && !player.paused) player.pause();
  }
}, true);

// A short hover or keyboard focus can cover the next page's round trip.
// Limit speculation to public wiki documents, never media or agent calls.
if (!navigator.connection?.saveData && !["2g", "slow-2g"].includes(navigator.connection?.effectiveType)) {
  const seen = new Set();
  let timer;
  const anticipate = (event) => {
    clearTimeout(timer);
    const a = event.target.closest?.("a[href]");
    if (!a || a.origin !== location.origin || a.pathname === location.pathname ||
        a.search || a.hash || a.download || seen.has(a.href) || seen.size >= 5 ||
        !/^\\/(?:$|(?:episodes|guests|interests|references)(?:\\/[a-z0-9-]+)*$)/.test(a.pathname)) return;
    timer = setTimeout(() => {
      if (!a.matches(":hover,:focus")) return;
      const link = document.createElement("link");
      link.rel = "prefetch";
      link.as = "document";
      link.href = a.href;
      seen.add(a.href);
      document.head.append(link);
    }, 80);
  };
  document.addEventListener("pointerover", anticipate);
  document.addEventListener("focusin", anticipate);
}

const upgradeAudio = async () => {
  try {
    await import("/controls.js");
  } catch {
    return;
  }
  for (const audio of document.querySelectorAll("audio")) audio.controls = false;
  document.getElementById("reader").dataset.controls = "ready";
};
const listen = (event) => {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement) || !details.open ||
      !details.querySelector("media-controller[audio]")) return;
  document.removeEventListener("toggle", listen, true);
  upgradeAudio();
};
document.addEventListener("toggle", listen, true);

const context = navigator.modelContext;
if (context?.registerTool) {
  const tools = ${JSON.stringify(publicTools).replaceAll("<", "\\u003c")};
  for (const {name, description, inputSchema} of tools) {
    context.registerTool({
      name, description, inputSchema,
      annotations: {readOnlyHint: true, consequentialHint: false, untrustedContentHint: true},
      async execute(input, options) {
        const response = await fetch("/api/" + encodeURIComponent(name), {
          method: "POST",
          credentials: "omit",
          headers: {"content-type": "application/json"},
          body: JSON.stringify(input ?? {}),
          signal: options?.signal
        });
        if (!response.ok) throw new Error(name + " failed (" + response.status + ")");
        return response.json();
      }
    });
  }
}
`;

export const playerScript = `
const root = document.getElementById("reader");
const url = document.getElementById("start-player").dataset.src;
const events = new AbortController();
const options = { signal: events.signal, capture: true };
let loading, pending;
const finish = () => {
  events.abort();
  root.removeAttribute("aria-busy");
};
const start = () => {
  if (loading) return;
  const hint = document.createElement("link");
  hint.rel = "modulepreload";
  hint.href = "/controls.js";
  document.head.append(hint);
  loading = import(url).catch(() => {
    finish();
    const mode = root.querySelector(".mode");
    const switchMode = audio => {
      root.querySelector(".screen").hidden = audio;
      root.querySelector("media-controller[audio]").hidden = !audio;
      mode.textContent = audio ? "Watch video" : "Audio only";
    };
    switchMode(root.hasAttribute("data-audio"));
    root.removeAttribute("data-audio");
    mode.addEventListener("click", () => switchMode(!root.querySelector(".screen").hidden));
    root.querySelector(".screen [role=status]").textContent = "Video controls unavailable. Open the stream or choose audio.";
  });
};
const target = event => event.target.closest?.(".play, .mode, a[data-seek]");
const anticipate = event => { if (target(event)) start(); };
for (const event of ["pointerover", "pointerdown", "focusin"]) {
  root.addEventListener(event, anticipate, options);
}
root.addEventListener("click", event => {
  const button = target(event);
  if (!button || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  event.stopPropagation();
  pending = button;
  root.toggleAttribute("data-audio", button.matches(".mode"));
  root.setAttribute("aria-busy", "true");
  start();
}, options);
root.addEventListener("playerready", () => {
  finish();
  if (root.hasAttribute("data-audio")) {
    const screen = root.querySelector(".screen");
    const switched = new MutationObserver(() => {
      if (!screen.hidden) return;
      switched.disconnect();
      root.removeAttribute("data-audio");
    });
    switched.observe(screen, { attributes: true, attributeFilter: ["hidden"] });
  }
  pending?.click();
}, options);
if (new URLSearchParams(location.search).has("t")) start();
`;

const audioScript = `
const player = document.querySelector(".player");
const audio = player.querySelector("audio");
const notice = player.querySelector("[role=status]");
const links = player.querySelectorAll("a[data-position]");
const valid = time => Number.isFinite(time) && time >= 0 && time < Number(player.dataset.duration);
const rows = Array.from(document.querySelectorAll(".timed[data-start]"));
let active, previous;
const sync = time => {
  if (!valid(time)) return;
  const seconds = Math.floor(time);
  if (seconds !== previous) {
    previous = seconds;
    for (const link of links) {
      const url = new URL(link.href);
      url.searchParams.set("t", seconds + (link.dataset.position === "youtube" ? "s" : ""));
      link.href = url.href;
    }
  }
  const row = rows.findLast(item => Number(item.dataset.start) <= time);
  if (active !== row) {
    active?.classList.remove("active");
    row?.classList.add("active");
    active = row;
  }
};
audio.addEventListener("play", upgradeAudio, { once: true });
audio.addEventListener("playing", () => { notice.textContent = ""; });
audio.addEventListener("error", () => { notice.textContent = "Playback failed. Try the audio download."; });
audio.addEventListener("timeupdate", () => {
  if (audio.readyState && !audio.seeking) sync(audio.currentTime);
});
const initial = Number(new URLSearchParams(location.search).get("t"));
if (initial > 0 && valid(initial)) {
  audio.currentTime = initial;
  sync(initial);
  active?.scrollIntoView({ block: "center" });
}
document.addEventListener("click", event => {
  const stamp = event.target.closest?.("a[data-seek]");
  if (!stamp || stamp.dataset.seek !== player.dataset.episode || event.button ||
      event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const time = Number(stamp.dataset.at);
  if (!valid(time)) return;
  event.preventDefault();
  audio.currentTime = time;
  sync(time);
  const url = new URL(location.href);
  url.searchParams.set("t", String(time));
  history.replaceState(null, "", url);
  audio.play().catch(() => {
    if (audio.paused && !audio.error) notice.textContent = "Press play to continue.";
  });
});
`;

export const hasVideo = (page: Page) =>
  page.kind === "episode" && page.recordings[0]?.watch !== undefined;

const withPlayer = readerScript + playerScript;

const withAudio = readerScript + audioScript;

export const pageScript = (page: Page) => {
  if (hasVideo(page)) {
    return withPlayer;
  }

  return page.kind !== "show" && page.recordings.length > 0
    ? withAudio
    : readerScript;
};
