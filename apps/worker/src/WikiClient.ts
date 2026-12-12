import { publicTools } from "@ratcast/reader/Capabilities";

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

const listen = async (event) => {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement) || !details.open ||
      !details.querySelector("media-controller[audio]")) return;
  document.removeEventListener("toggle", listen, true);
  try {
    await import("/controls.js");
  } catch {
    return;
  }
  for (const audio of document.querySelectorAll("audio")) audio.controls = false;
  document.getElementById("reader").dataset.controls = "ready";
};
document.addEventListener("toggle", listen, true);

const context = navigator.modelContext;
if (context?.registerTool) {
  const tools = ${JSON.stringify(publicTools)};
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
