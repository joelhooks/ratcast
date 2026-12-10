# Ratcast

Ratcast hosts podcasts on Cloudflare Workers, R2, and Durable Objects, using Effect and Alchemy. The feed serves only committed releases, and a release keeps the exact snapshot the operator approved.

- Give an agent an expiring bearer grant scoped to specific shows and actions. Through MCP at `/mcp`, it can read, edit drafts, prepare a release, or cancel a waiting schedule if its grant allows it. Only an operator can publish. An unreviewed edit cannot slip into a working release or a scheduled one.
- Ratcast reports filtered, deduplicated downloads using IAB Podcast Measurement v2.2 rules. It does not claim IAB certification. Set the stats key to enable counting.
- `ratcast import` validates v2 episode bundles and preserves original publication dates, chapters, transcripts, and people. It plans by default; `--yes` writes drafts, never publishes. Backup and restore preserve the committed feed bytes. Podcast Index and Podping notifications are off by default.

## Quick start

Use Node 24.18 or newer, pnpm 11.29, and FFmpeg (including `ffprobe`). Clone this repository and run:

```sh
pnpm install --frozen-lockfile
cp deploy/example.config.ts deploy/local.config.ts
```

Set `accountId`, `workerName`, `bucketName`, `stateStoreName`, and `profile` in the copied file. Enable R2 and the default Workers subdomain on your Cloudflare account. Use a fresh state-store name, different from the podcast Worker name. The default config name is `local`; set `RATCAST_DEPLOY_CONFIG` to choose another `deploy/<name>.config.ts`. Keep your local config out of Git. It contains names and an account ID, never secrets.

Create a Cloudflare API token scoped to **only that account**. For this setup, grant **Account Settings: Read**, **Workers R2 Storage: Edit**, and **Workers Scripts: Edit** (Workers product-level Admin to create new Workers where Cloudflare uses scoped Workers roles). The one-time state-store bootstrap also needs **Account Secrets Store: Edit** to create and bind its secrets. The normal plan also reads Secrets Store metadata; use **Account Secrets Store: Read** for the ongoing token if it does not manage state-store secrets. The default Workers subdomain requires no zone token. [Cloudflare permission reference](https://developers.cloudflare.com/fundamentals/api/reference/permissions/).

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

For prepared releases, run `pnpm ratcast publish --help`. For bundle import, run `pnpm ratcast import --help`. Run `pnpm check` and `pnpm test` before contributing.

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY.md)
