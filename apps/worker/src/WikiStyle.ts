export const wikiStyle = `
:root{color-scheme:light dark;--paper:#fff;--ink:#171820;--quiet:#5c5f77;--rule:#ccd0da;--link:#173bb5;--visited:#593997;--accent:#c8006e;--tint:#eff1f5}
@media(prefers-color-scheme:dark){
  :root{--paper:#181825;--ink:#cdd6f4;--quiet:#a6adc8;--rule:#45475a;--link:#89b4fa;--visited:#cba6f7;--accent:#ff69b4;--tint:#1e1e2e}
}
*{box-sizing:border-box}
body{background:var(--paper);color:var(--ink);font:16px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere;margin:0 auto;padding:1.5rem 0 2rem;max-width:80ch;width:calc(100% - 2rem)}
a,summary{color:var(--link);cursor:pointer;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:.18em}
a:visited{color:var(--visited)}
a:hover,summary:hover,a.stamp{color:var(--accent)}
a.stamp:hover{text-decoration-thickness:2px}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.skip{position:absolute;top:-12rem;padding:.5rem;background:var(--paper)}
.skip:focus{top:.5rem;z-index:2}
header,.byline,nav,footer,.links,form{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35em 1em}
header{align-items:center;margin-bottom:1rem;gap:1.25rem;flex-wrap:nowrap}
header img{width:6.75rem;height:auto;display:block}
header h1,header p{margin:0}
header p{margin-top:.5em;font-size:.92em}
.brand,.brand:visited{font-size:1.1rem;font-weight:bold;color:var(--ink);text-decoration:none}
header.compact{gap:.75rem}
.compact img{width:2.5rem}
nav,footer,.meta,.links,summary,.stamp{font-size:.875rem}
.meta,footer{color:var(--quiet)}
nav{padding:.6rem 0;border-block:1px solid var(--rule);margin-bottom:1.25rem}
nav a[aria-current],nav a[aria-current]:visited{color:inherit;font-weight:bold;text-decoration:none}
nav a:last-child{margin-inline-start:auto}
footer{margin-top:2rem;border-top:1px solid var(--rule);padding-top:1rem}
.source{white-space:nowrap}.source svg{vertical-align:-.2em}
h1,h2,h3{line-height:1.3;text-wrap:balance}
h1{font-size:clamp(1.45rem,4.2vw,1.9rem);letter-spacing:-.045em;margin:.4em 0}
h2{font-size:1.15rem;letter-spacing:-.025em;margin:1.65rem 0 .6rem}
h3{font-size:1rem;margin:0}
p{margin:.65em 0}
ol,ul{list-style:none;margin:.5rem 0;padding:0}
li{margin:.6em 0}
article{display:flow-root;padding:.75rem 0;border-top:1px solid var(--rule);scroll-margin-top:1rem}
article h3 img{float:right;width:5.5rem;height:auto;margin-left:1.2rem}
article h3 a:focus-visible img,article h3 a:hover img{outline:2px solid var(--accent);outline-offset:2px}
media-controller{display:block;width:100%;--media-primary-color:#fff;--media-secondary-color:#15151e;--media-control-background:#15151e;--media-control-hover-background:#333343;--media-range-track-background:#646477;--media-range-bar-color:#ff69b4;--media-font-family:inherit;--media-control-padding:9px}
media-controller:not(:defined) media-control-bar,.poster media-control-bar,.poster media-loading-indicator{display:none}
media-controller[audio]{clear:both;margin:.65rem 0;max-width:34rem}
.player media-controller[audio]{max-width:none;height:42px}
@keyframes native-controls{from{visibility:hidden}to{visibility:visible}}
audio::-webkit-media-controls-enclosure{animation:native-controls .16s steps(1)}
media-control-bar{width:100%;align-items:center;background:#15151e}
media-time-display{min-width:14ch;font-variant-numeric:tabular-nums}
media-time-range{min-width:2rem;flex:1}
media-volume-range{max-width:4.5rem}
media-controller:not([audio]){aspect-ratio:16/9}
media-controller:fullscreen{aspect-ratio:auto}
media-controller:fullscreen video{height:100%;object-fit:contain}
media-controller:defined audio{display:none}
@media(max-width:48rem){media-volume-range,media-pip-button{display:none}}
@media(max-width:38rem){media-controller{--media-control-padding:6px;--media-button-icon-width:20px}media-time-display{font-size:11px;--media-control-padding:4px}media-control-bar{flex-wrap:wrap}media-time-range{order:-1;flex:0 0 100%;min-height:0;height:22px}media-seek-forward-button{margin-right:auto}media-time-display{margin-right:auto}}
@media(max-width:24rem){media-seek-backward-button,media-seek-forward-button{display:none}media-time-display{margin-right:auto}}
article .watch{float:left;font-size:.875rem;margin-right:1em}
article:target{border-top-color:var(--accent)}
article .meta{margin:.3em 0}
article .byline{column-gap:.8em;row-gap:0}
.question{font-size:.94rem;margin-bottom:1.15rem}
.question + section h2{margin-top:0}
article .links{margin-top:.5rem}
audio{display:block;width:100%;height:2.4rem;margin:.65rem 0;max-width:32rem}
.player{position:sticky;top:0;z-index:1;background:var(--paper);padding:.25em 0 .65em;border-bottom:1px solid var(--rule)}
.player audio{max-width:none}
.player media-controller[audio] audio{height:100%;margin:0}
@media(max-width:38rem){.player media-controller[audio]{height:58px}}
.player p:empty{display:none}
.player [hidden]{display:none}
.player:has(.screen:not([hidden])){position:static}
.screen{position:relative;margin:.4rem 0 .75rem;background:#000}
.screen .preview{position:absolute;inset:0;z-index:1;width:100%;height:100%;object-fit:contain;pointer-events:none}
.screen video{display:block;width:100%;aspect-ratio:16/9}
.screen video::cue{font-family:system-ui,sans-serif;font-size:clamp(14px,3vw,22px);background-color:#000d;color:#fff}
.screen video:fullscreen::cue,media-controller:fullscreen video::cue{font-size:clamp(16px,4.5vmin,48px)}
.screen .started:has(media-captions-button[aria-checked=true]){display:flex;flex-direction:column;aspect-ratio:auto}
.screen .started:has(media-captions-button[aria-checked=true]) video{height:auto;min-height:0;flex:1 1 auto}
.screen .started:has(media-captions-button[aria-checked=true])::part(vertical-layer){position:relative;flex:none}
.screen media-control-bar:has(media-captions-button[aria-checked=true]){opacity:1}
.play,.play:visited{display:grid;place-items:center;position:absolute;inset:0;z-index:1;color:white}
.play svg{box-sizing:content-box;padding:1rem;border-radius:50%;background:#000c}
.play:hover svg,.play:focus-visible svg{background:var(--accent);color:var(--paper)}
button.mode{padding:0;background:transparent;border:none;color:var(--link);text-decoration:underline;text-underline-offset:.18em}
#reader[data-audio] .screen{display:none}
#reader[data-audio] .player media-controller[audio]{display:block}
#reader[aria-busy] .play::after,.screen [role=status]{position:absolute;bottom:4%;left:50%;transform:translateX(-50%);padding:.25em .5em;background:#000c;color:#fff;margin:0;max-width:98%;width:max-content;pointer-events:none;z-index:2}
#reader[aria-busy] .play::after{content:"Loading…"}
#reader[aria-busy] .play{cursor:progress}
@media(scripting:none){.player media-controller[audio][hidden]{display:block}button.mode{display:none}}
button.mode:hover{color:var(--accent)}
.notes{white-space:pre-line}
.timed{display:grid;grid-template-columns:8ch 1fr;gap:.65rem;align-items:baseline;scroll-margin-block:10rem 3rem}
.stamp{font-variant-numeric:tabular-nums;white-space:nowrap}
.timed.active,.timed:target{background:var(--tint)}
.passages li{margin:1.2em 0}
blockquote{margin:1rem 0;border-left:3px solid var(--accent);padding-inline-start:1rem}
blockquote p{margin:.2em 0}
input,button{font:inherit;color:inherit;background:var(--tint);border:1px solid var(--quiet);padding:.4em .6em}
input{flex:1;min-width:12ch}
button{cursor:pointer}
form{gap:.5em;align-items:stretch}
@media(max-width:36rem){
  body{font-size:15px;padding-top:1rem}
  header{gap:.75rem}header img{width:4.75rem}
  article h3 img{width:4rem;margin-left:.75rem}
  article h3{text-wrap:pretty}
  .byline{gap:.12rem .65rem}
  nav{font-size:.81rem;gap:.5rem .6rem}nav a:last-child{margin-inline-start:0}
  .timed{grid-template-columns:7.3ch 1fr;gap:.45rem}
}
@media(max-height:27rem){.player{position:static}}
`;
