# Third-party notices

## Podstead (design ancestor)

Ratcast's feed and private storage design started with [Will King's Podstead](https://github.com/wking-io/podstead). `packages/feed/src/rss.ts` adapts the RSS renderer in Podstead's `src/render.ts` at commit `1ec40e8a35ceb7ad26649f3812ea29112f5a15fb`. Podstead is released under the MIT License:

```text
MIT License

Copyright (c) 2026 Podstead contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Download statistics and importing

- [OP3](https://github.com/skymethod/op3), commit `92a9976c254b24f3209b40195d453f0902e86dba`: adapted the request classification approach from `worker/backend/downloads.ts` and `worker/backend/bots.ts`.
- [PodKit](https://github.com/Zesty0wl/podkit), commit `c1ed9ff2c4ad461d264e3b745766d65f0930fcf2`: reference for keyed request identities, pinned user-agent list validation, and importing feed dates and GUIDs.
- [OPAWG user-agents-v2](https://github.com/opawg/user-agents-v2), commit `a7e170b4cdc123e30c5036fe77c807e5d447927c`: the bundled `apps/worker/src/stats/opawg.json` extracts the name, pattern and category from its bot, app, device and library lists.

```text
MIT License

Copyright (c) 2023 skymethod
Copyright (c) 2025-2026 Neil Johnson
Copyright (c) 2022 Open Podcast Analytics Working Group

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Vendored lint tools

- The anti-slop Oxlint rules are distributed with their [license](tools/oxlint/anti-slop/LICENSE) and [source record](tools/oxlint/anti-slop/UPSTREAM.md).
- The vendored Stylistic padding rule retains its [license](tools/oxlint/anti-slop/vendor/eslint-stylistic/LICENSE) and [source record](tools/oxlint/anti-slop/vendor/eslint-stylistic/UPSTREAM.md).
- The landmines Oxlint rules retain their [license](tools/oxlint/landmines/LICENSE) and [source record](tools/oxlint/landmines/UPSTREAM.md).

## Rat Stack

The capability contracts, projections and sandbox support in `packages/capability` and the Worker Loader integration in `apps/worker/src/ReaderSandbox.ts` adapt Rat Stack revision `3556f248a05467596102a7ce20f5a352d9beaff8`. The same revision informed the public discovery documents and protocol adapters. The tagged error lint rule in `scripts/oxlint-plugin-patterns.ts` adapts Rat Stack revision `9483e49427d0ed03f99e102c90ee98917fd3b74a`. See the [upstream MIT license](packages/capability/LICENSE).

## Browser playback

[hls.js](https://github.com/video-dev/hls.js) 1.7.5 is distributed under [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0). Copyright 2017 Dailymotion. Portions derived from video.js copyright 2013–2015 Brightcove. The reader build bundles the playback library at `/hls.js` and serves the upstream notices at `/hls-license.txt`.

[Media Chrome](https://github.com/muxinc/media-chrome) 4.19.5 provides the audio and video web components. Copyright 2020 Mux, Inc. Its MIT license ships at `/media-chrome-license.txt`.
