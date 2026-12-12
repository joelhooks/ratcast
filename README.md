# Ratcast

Host a podcast on your own Cloudflare account. Ratcast publishes an RSS feed and a searchable website from the same release. Each episode has a permanent page where listeners can watch, switch to audio, or follow a transcript link to the exact moment a guest mentioned something.

**An agent can draft an episode and prepare a release. You decide when it goes live.** [Give your agent the walkthrough](AGENTS.md) or run the whole exchange locally.

## Try it in a terminal

Install Node 24.18 or newer, pnpm 11.29 and FFmpeg with `ffprobe`. From a clone of this repository, run

```sh
pnpm install --frozen-lockfile
pnpm demo
```

The demo starts the real Worker locally, generates a cover and a 30-second tone, and gives an MCP client a short-lived grant for one show. The client drafts an episode and prepares a release. The demo revokes the grant, publishes the approved snapshot as the operator and checks the feed and audio byte ranges. Open the printed show URL or run the printed search command. Ctrl-C stops the demo. Use `pnpm demo --check` to run once and exit. No cloud account or API keys are needed.

## How it works

| What you want to do | Where it lives |
| --- | --- |
| Keep a draft change out of an approved release | [Alchemy Domain aggregate](packages/domain/src/Podcast/Podcast.aggregate.ts) and [release planning](packages/domain/src/Podcast/Planning.ts) |
| Run publishing and retries | [Cloudflare Worker](apps/worker/src/RatcastWorker.ts), [R2 release storage](apps/worker/src/R2ReleaseObjects.ts) and [Alchemy stack](apps/infra/stack.ts) |
| Give an agent scoped editing access | [MCP server](apps/worker/src/Mcp.ts) and [local end-to-end example](apps/worker/test/Demo.ts) |
| Publish the same information to readers and tools | [Library](packages/reader/src/Library.ts), [Effect contracts](packages/reader/src/Capabilities.ts) and [discovery routes](apps/worker/src/Discovery.ts) |
| Add video or supply a different host | [Video adapter](apps/cli/src/video.ts) and [playback sources](packages/reader/src/Video.ts) |

Effect services separate provider calls from the release model. The Alchemy Domain aggregate owns one show's commands and events. Durable Objects keep state. A workflow writes media references and the feed to R2 before the Worker serves a new generation. An operator can publish a prepared release even if an agent has started editing the next one.

- [Deploy a show](#deploy-a-show) · [Give an agent a grant](#give-an-agent-a-grant) · [Add video](#add-video) · [Explore the public wiki](#public-wiki)
- Optional stats filter and deduplicate downloads using IAB Podcast Measurement v2.2 rules. Ratcast does not claim IAB certification.
- `ratcast import` validates v2 episode bundles and preserves publication dates, chapters, transcripts and people. It plans by default. With `--yes`, it writes drafts. Backup and restore preserve the committed feed bytes. Podcast Index and Podping notifications are off by default.

## Deploy a show

```sh
cp deploy/example.config.ts deploy/local.config.ts
```

Set `homeShow: "my-show"` to serve the wiki at the root. Add `sourceRepo: "https://github.com/example/podcast"` to show a GitHub icon and a **Host your own** link to your public repository. Replace the example with your own URL or omit this field.

Set `accountId`, `workerName`, `bucketName`, `stateStoreName`, and `profile` in the copied file. Enable R2 and the default Workers subdomain on your Cloudflare account. Use a fresh state-store name, different from the podcast Worker name. The default config name is `local`; set `RATCAST_DEPLOY_CONFIG` to choose another `deploy/<name>.config.ts`. Keep your local config out of Git. It contains names and an account ID, never secrets.

Create a Cloudflare API token scoped to **only that account**. For this setup, grant **Account Settings: Read**, **Workers R2 Storage: Edit**, and **Workers Scripts: Edit** (Workers product-level Admin to create new Workers where Cloudflare uses scoped Workers roles). The one-time state-store bootstrap also needs **Account Secrets Store: Edit** to create and bind its secrets. The normal plan also reads Secrets Store metadata; use **Account Secrets Store: Read** for the ongoing token if it does not manage state-store secrets. The default Workers subdomain requires no zone token.

For an optional production `domain` (for example `podcasts.example.test`, or the zone apex), the zone must already be active in the same account. Scope **Zone: Read** and **Workers Routes: Write** to that zone. Alchemy looks up the zone and attaches a native Workers Custom Domain; Cloudflare lists the account permission **Workers Scripts: Write** for that endpoint. No **DNS: Edit** is needed. Omitting `domain` leaves custom domains unmanaged; it does not remove an existing attachment. [Cloudflare Workers permissions](https://developers.cloudflare.com/workers/authorization/workers/) · [Attach Worker Domain](https://developers.cloudflare.com/api/typescript/resources/workers/subresources/domains/methods/update/).

Export `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (the same ID as the config), and `CI=true` in your shell. Use the profile from your config in every command below. Keep Cloudflare credentials out of `.env`, the Alchemy profile, and command arguments. If the state store does not exist, bootstrap it once as a separate operation; the plan and deploy never create or upgrade it implicitly.

```sh
# Replace ratcast-example-state with the exact stateStoreName from your config.
pnpm --filter @ratcast/infra exec alchemy state bootstrap \
  --backend cloudflare --name ratcast-example-state --profile ratcast
pnpm infra:plan --profile ratcast --stage prod
# Read the plan before applying it.
pnpm infra:deploy --profile ratcast --stage prod --yes
```

Set `RATCAST_URL` to the deployed Worker URL. Generate a strong random `RATCAST_OPERATOR_TOKEN`, export it, and run `pnpm infra:operator-secret` once. If you want stats, export a 32-byte random, unpadded base64url `RATCAST_STATS_KEY` and run `pnpm infra:stats-key`. Never give an agent the operator token. Use `pnpm ratcast grant issue --help` to mint a scoped grant.

```sh
pnpm ratcast show create my-show --title 'My show' --description 'What it covers' \
  --author 'My team' --owner-name 'Show owner' --owner-email "$PODCAST_OWNER_EMAIL" \
  --cover cover.png
pnpm ratcast media put my-show ./cover.png
pnpm ratcast media put my-show ./episode.mp3
pnpm ratcast episode put my-show first --title 'First episode' --notes 'Episode notes' --audio episode.mp3
pnpm ratcast publish my-show first-release
pnpm ratcast verify "$RATCAST_URL" my-show
```

Set `PODCAST_OWNER_EMAIL` to a public contact address before creating the show. Publication is asynchronous; wait for the release to commit (`pnpm ratcast status my-show`) before verifying. The feed is `/shows/my-show/feed.xml`.

When creating a new show for a custom domain, use `--public-base https://podcasts.example.test` so the feed links use that origin. For an existing show, `pnpm ratcast verify https://podcasts.example.test my-show` checks what is already published without changing it. It checks feed type, same-origin media and range responses, and that the iTunes cover is JPEG or PNG and 1400–3000 px square.

For prepared releases, run `pnpm ratcast publish --help`. For bundle import, run `pnpm ratcast import --help`. Run `pnpm check` and `pnpm test` before contributing.

## Give an agent a grant

Generate the expiry locally. The issue command prints a secret once. Send it directly to your MCP client's secret store and keep it out of chat, shell history and Git.

```sh
expires=$(node -p 'new Date(Date.now() + 3600000).toISOString()')
pnpm ratcast grant issue --label editor --show my-show \
  --action read --action prepare --expires "$expires"
```

Point a Streamable HTTP MCP client at `$RATCAST_URL/mcp` with the grant as its bearer token. The agent can call `put_episode_draft` and `prepare_release`. Review the prepared episode, then run `pnpm ratcast publish my-show RELEASE_ID --prepared` with the operator token. Public research uses `/mcp/public` and needs no grant.

## Add video

[Media Chrome](https://www.media-chrome.org/) provides the audio and video controls. The same player handles both Mux and your own HLS streams. The episode page owns the player and timestamps. You can keep an external video link as a second destination. With Mux, you keep the master and Mux encodes and delivers adaptive HLS. With your own HLS origin, you serve the playlists and segments yourself. Audio-only shows need neither.

### Mux

Export `MUX_TOKEN_ID` and `MUX_TOKEN_SECRET` in the operator shell. Use a Mux Video token for the intended environment with read access for inspection and write access for new uploads. Publishing public playback can incur storage and delivery charges. The Worker never needs these credentials.

```sh
pnpm ratcast video upload ./episode.mp4 --public-playback
# Save the returned uploadId as UPLOAD_ID. Check until the status is Ready.
pnpm ratcast video status "$UPLOAD_ID"
pnpm ratcast video bind first "$UPLOAD_ID" --output proposed.json
```

If the show already has notes or video, pass `--reader reader.json` with your current full companion to `bind`. It checks the other published video URLs against that file so a stale copy cannot silently revert another episode. It writes a new file and refuses to overwrite an existing path. For a video already on Mux, skip the upload and use `pnpm ratcast video bind first "$ASSET_ID" --asset --output proposed.json`. An existing asset must have a public playback ID. For resumable uploads, use Mux's uploader and the same `--asset` path.

Review the proposed JSON. Check that speech lines up with the episode at the start, middle and end. Uploading this file replaces the live companion immediately. Save the previous version for rollback.

```sh
pnpm ratcast upload-reader my-show proposed.json
curl -fsS "$RATCAST_URL/episodes/first.json"
```

Keep the accepted file as your next `reader.json`. Visit `/episodes/first?t=10`, press play, then switch to audio. Publish the reviewed SRT and its matching WebVTT conversion together. The episode links to the original SRT and the player loads WebVTT on demand. It pairs brief adjacent replies for readability and keeps the source files intact. The Worker checks the show and episode GUIDs, audio URL and duration within one second. An incompatible recording loses its video automatically. This leaves the RSS feed, enclosure URLs and publication dates unchanged.

### Your own HLS

Use the same optional top-level `videos` array in the [companion schema](packages/reader/src/data/Companion.ts). Copy `slug` and `podcastGuid` from `show` in `/index.json`. Use `episodes: []` for a first deployment without wiki notes. For each video, copy `id`, `guid` and `audio` from the corresponding recording. Set `duration` to the video length in seconds and `source` to an object like this one.

```json
{
  "_tag": "Hls",
  "playback": "https://podcasts.example.test/video/first/master.m3u8",
  "poster": "https://podcasts.example.test/video/first/poster.jpg",
  "uploadedAt": 1704067200000
}
```

Use stable HTTPS URLs on the show's origin without query strings or fragments. Serve the poster, playlists and segments on those paths yourself. The upload command stores the metadata. `uploadedAt` is the first public video upload time in Unix milliseconds.

### Search and playback

The server renders a watch page with a poster, playable source, captions when available, Open Graph and Twitter cards, and a `PodcastEpisode` containing a `VideoObject`. Every chapter becomes a `Clip` linked to its start time. The same recordings appear in the video extension of `/sitemap.xml`, Markdown, JSON and the public reader tools. Only episode pages advertise video to search engines. The browser requests the stream on play and loads the local HLS library only when it needs it.

During a static rebuild, the [poster adapter](apps/worker/src/Poster.ts) fetches a 768 px Mux preview and embeds it once in the watch page if it fits in 32 KiB. A missing or oversized preview falls back to the original image URL. Social cards and structured data keep the full-size poster. A small script authorized by its SHA-256 digest loads Effect UI and Media Chrome when a visitor points at, focuses or activates a playback control. Timestamp links load the player immediately.

## Public wiki

[Effect UI](apps/worker/src/ReaderView.ts) renders the entire reader on the Worker. Only video pages hydrate that component in the browser. The [playback adapter](apps/worker/src/client/Playback.ts) connects its messages to the media elements. Transcripts and audio-only episodes use timestamps in the rendered HTML for seeking and highlighting. Media Chrome loads when audio starts or someone opens Listen on the homepage. Titles, episode notes, chapters, transcripts and ordinary links work with JavaScript off.

Each page includes a small [reader script](apps/worker/src/WikiClient.ts) for keyboard shortcuts and WebMCP. The Worker hashes the exact script in the content security policy. The homepage embeds guest portraits up to a combined 64 KiB of data URLs. Further portraits keep their image URLs. To include the header artwork in the first response, set `coverIcon` in your deployment config with `cover` set to the absolute cover URL from `/index.json` and `data` set to a WebP data URL of at most 4,096 characters. A 128 px square works well. Changing the cover URL automatically restores the regular image until you update the icon.

With `homeShow` enabled in production, the [static reader](apps/worker/src/StaticReader.ts) stores HTML, Markdown, JSON, discovery files and thumbnails in a single compressed R2 object. Each minute the scheduled Worker checks the committed generation, companion ETag and Worker version. A change triggers a rebuild. A companion upload also requests a rebuild immediately. The Worker swaps the complete object, then purges the public reader cache by tag. Cloudflare can serve subsequent hits without running the Worker. Search, editing, feed and media requests stay live.

Check `curl -sSI "$RATCAST_URL/"` for `x-ratcast-cache: static` and repeat a GET to check `cf-cache-status`. A new Worker can render requests directly until its first snapshot is ready. Allow for the one-minute rebuild interval and a minute of browser caching before verifying an update. If a purge fails, shared entries expire after five minutes with a one-minute revalidation window.

Run `pnpm build:reader` after editing the client. Install, demo, plan and deploy run this step automatically. The Worker serves its own bundles, loading controls on pages with media and HLS.js only when a video needs it.

Set `homeShow` to the published show slug in the deployment config. The Worker serves the committed release at `/` and preserves each `/episodes/<id>` address. Guest, interest and reference pages point back to the original recordings. Chapters and transcripts use `?t=<seconds>`. The player carries the current position between video, audio, the transcript and YouTube.

The same library serves HTML, Markdown and JSON. Append `.md` or `.json` to a path, use `/index.md` or `/index.json` at the root, or send an appropriate `Accept` header. The HTML includes canonical links, RSS discovery, social metadata and structured data. Search results and alternate documents are excluded from indexing. Inspect `/robots.txt` and `/sitemap.xml` after deployment.

### Ask the archive

Set `RATCAST_URL` to the public origin. These calls need no credentials.

```sh
pnpm ratcast wiki listPages --kind episode
pnpm ratcast wiki search --query "a phrase" --limit 5
pnpm ratcast wiki read --path /episodes/first
pnpm ratcast wiki transcript --episodeId first --start 90
pnpm ratcast wiki backlinks --path /episodes/first
```

Each result has a release generation, total, offset, next offset and hits. Pass the next offset until it is null. Follow a hit’s path with `read`, then use its episode ID and time to check the transcript. Cite the returned playable URL. Check the speaker against the audio before attributing a quote.

- Start at `/llms.txt` for endpoint examples or `/.well-known/agent-skills/index.json` for the research skill. The complete public Markdown archive is at `/llms-full.txt`.
- POST JSON to `/api/<name>`. See `/openapi.json`, `/capabilities.json` and `/tools.d.ts` for the five reader contracts. The same contracts supply the CLI, browser WebMCP tools, Effect RPC and AI toolkit projections.
- Use `/mcp/public` for anonymous tools, Markdown resources and the `cite-moment` prompt. Use `/a2a` for cited search results. The editorial endpoint at `/mcp` still requires a scoped grant.
- Optional Code Mode requires `RATCAST_CODE_MODE=true` at plan and deploy time, a Cloudflare Worker Loader and both rate limit bindings. Only then can MCP or `/api/execute` run a program against the public tools. The sandbox has no outbound network and limits each run to 12 tool calls and 65,536 output bytes.

### Add reviewed notes

An operator can replace the wiki companion with `pnpm ratcast upload-reader my-show ./reader.json`. This starts a rebuild of the matching public pages. The CLI checks the file against [the schema](packages/reader/src/data/Companion.ts), limits it to 4 MiB and verifies the upload digest. Keep the prior file for rollback. The upload leaves the feed, release generation and enclosure URLs unchanged.

Match the slug and podcast GUID. Each entry needs the public episode ID, GUID, audio URL, chapter and WebVTT keys, guest, role, summary, chapters, timed passages, quotes, interests and references. A replacement recording or changed track invalidates its old notes. An empty episodes array clears the annotations. An optional square 320 px JPEG can accompany the original cover key for display in the reader. Each episode may include a `thumbnail` data URL with a 192 px square lossy WebP portrait (single VP8 chunk, up to 65,536 characters). Matching portraits appear beside the linked title on the homepage.

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY.md)
