export const readerScript = `
"use strict";
const recording = document.querySelector(".player");
if (recording) {
  const audio = recording.querySelector("audio");
  const video = recording.querySelector("video");
  const screen = recording.querySelector(".screen");
  const play = recording.querySelector(".play");
  const mode = recording.querySelector(".mode");
  const notice = recording.querySelector('[role="status"]');
  const timeline = Array.from(document.querySelectorAll(".timed[data-start]"));
  const links = Array.from(recording.querySelectorAll("a[data-position]"));
  const duration = Number(recording.dataset.duration);
  let media = video ?? audio;
  let position = 0;
  let loading = false;
  let hls;
  let active;
  let lastTime = -1;
  const sync = time => {
    position = time;
    const second = Math.floor(time);
    if (lastTime === second) return;
    lastTime = second;
    const current = timeline.findLast(row => Number(row.dataset.start) <= time);
    if (current !== active) {
      active?.classList.remove("active");
      active = current;
      active?.classList.add("active");
    }
    for (const link of links) {
      const to = new URL(link.href);
      to.searchParams.set("t", second + (link.dataset.position === "youtube" ? "s" : ""));
      link.href = to.href;
    }
  };
  const select = next => {
    const previous = media;
    previous.pause();
    media = next;
    media.playbackRate = previous.playbackRate;
    media.volume = previous.volume;
    media.muted = previous.muted;
    audio.hidden = media !== audio;
    screen.hidden = media !== video;
    mode.textContent = media === video ? "Audio only" : "Watch video";
    notice.textContent = "";
  };
  const failed = () => {
    if (media === video) {
      select(audio);
      audio.currentTime = position;
      hls?.destroy();
      hls = undefined;
      video.controls = false;
      play.hidden = false;
      notice.textContent = "Video unavailable. Press play for audio or try the video again.";
    } else {
      notice.textContent = "Playback failed. Try the audio download.";
    }
  };
  const resume = () => {
    const target = media;
    target.play().catch(() => {
      if (target === media && target.paused && !target.error) notice.textContent = "Press play to continue.";
    });
  };
  const startVideo = async () => {
    if (loading) return;
    loading = true;
    notice.textContent = "Loading video…";
    try {
      const native = video.canPlayType("application/vnd.apple.mpegurl");
      const useLibrary = !native || window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.42E01E"');
      const Hls = useLibrary ? await import("/hls.js").then(module => module.default, () => undefined) : undefined;
      if (media !== video) return;
      if (Hls?.isSupported()) {
        const separateCaptions = new URL(play.href).hostname === "stream.mux.com" && !!video.querySelector("track");
        hls = new Hls({startPosition: position, renderTextTracksNatively: !separateCaptions});
        hls.on(Hls.Events.ERROR, (_, error) => {
          if (error.fatal && media === video) failed();
        });
        hls.loadSource(play.href);
        hls.attachMedia(video);
      } else if (!native) {
        return failed();
      } else if (video.error) {
        video.load();
      }
      video.controls = true;
      if (document.activeElement === play) video.focus({preventScroll: true});
      play.hidden = true;
      resume();
    } catch {
      if (media === video) failed();
    } finally {
      loading = false;
    }
  };
  const seek = (time, autoplay) => {
    if (!Number.isFinite(time) || time < 0 || time >= duration) return;
    sync(time);
    if (media === video && !video.controls) {
      play.setAttribute("aria-label", time ? "Play video from " + time + " seconds" : "Play video");
      if (autoplay) startVideo();
    } else {
      media.currentTime = time;
      if (autoplay) resume();
    }
  };
  if (video) {
    audio.hidden = true;
    mode.hidden = false;
    play.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      startVideo();
    });
    video.addEventListener("loadedmetadata", () => {
      if (media === video) video.currentTime = position;
    });
    mode.addEventListener("click", () => {
      const playing = !media.paused;
      const time = media.readyState ? media.currentTime : position;
      select(media === audio ? video : audio);
      seek(time, playing);
    });
  }
  for (const target of recording.querySelectorAll("audio,video")) {
    target.addEventListener("timeupdate", () => {
      if (media === target && target.readyState) sync(target.currentTime);
    });
    target.addEventListener("play", () => { notice.textContent = ""; });
    target.addEventListener("error", () => {
      if (media === target && (target === audio || video.controls)) failed();
    });
  }
  document.addEventListener("click", event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest("a[data-seek]");
    if (link?.dataset.seek !== recording.dataset.episode) return;
    event.preventDefault();
    const time = Number(link.dataset.at);
    seek(time, true);
    const url = new URL(location.href);
    url.searchParams.set("t", time);
    history.replaceState(null, "", url);
    if (media === video && recording.getBoundingClientRect().top < 0) {
      recording.scrollIntoView({block: "start"});
    }
  });
  const start = new URLSearchParams(location.search).get("t");
  if (start) {
    seek(Number(start), false);
    if (document.querySelector(".passages")) active?.scrollIntoView({block: "center"});
  }
}
document.addEventListener("play", event => {
  for (const player of document.querySelectorAll("audio,video")) {
    if (player !== event.target && !player.paused) player.pause();
  }
}, true);
document.addEventListener("keydown", event => {
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey ||
      event.target.isContentEditable || event.target.closest("input,textarea,select")) return;
  event.preventDefault();
  const input = document.querySelector('input[type="search"]');
  if (input) input.focus();
  else location.assign("/search#q");
});
const context = navigator.modelContext;
if (context?.registerTool) {
  const tools = JSON.parse(document.querySelector("script[data-tools]").dataset.tools);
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
