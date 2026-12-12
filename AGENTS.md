# Working with Ratcast

Start with [the local demo](README.md#try-it-in-a-terminal). Run `pnpm install --frozen-lockfile` and `pnpm demo --check` to exercise a local Worker, an MCP editor and an operator. The [demo source](apps/worker/test/Demo.ts) shows the exact calls.

## Help someone host a show

1. Read [the setup guide](README.md#deploy-a-show). Establish the show slug, public origin and permanent feed address. Keep deployment-specific values in the ignored `deploy/local.config.ts`. Keep credentials in the process environment.
2. Run the Alchemy plan for the intended profile and stage. Report the resource changes. Preserve state, the existing bucket and the original feed URL for a live show.
3. Upload the cover and audio before referencing their keys. Use `pnpm ratcast import --help` to plan an existing show migration. Verify the dates and GUIDs before writing drafts.
4. With a scoped editing grant, connect to `/mcp`, discover the tools, draft the episode and prepare a release. Return the release ID, changes and unresolved questions for the operator's review. The operator publishes the exact prepared snapshot.
5. After commit, run `pnpm ratcast verify "$RATCAST_URL" SHOW_SLUG`. Check the episode page, enclosure byte ranges, RSS title and GUID, and one timestamp. For [video](README.md#add-video), verify the poster, captions, HLS playback and audio switch. Keep asset IDs and service tokens out of public metadata.

## Research a published episode

Start at `/llms.txt` or `/mcp/public`. Search a short phrase, read a result and fetch the surrounding transcript. Cite the episode link with `?t=SECONDS` and check attribution against the recording. The research tools are read-only.

## Change the software

Use the pinned Effect version and the existing Alchemy Domain model. Keep network calls in adapters outside deterministic aggregate decisions. Decode provider data with Schema, name service operations with `Effect.fn`, use typed errors and model exclusive phases as variants. Keep the HTML, Markdown, JSON and agent tools on the same release. Run `pnpm check` and `pnpm test`. The Worker tests use a local fault harness, so let them finish before deploying from the same checkout.

For a worked example of [Devin Jameson’s Effect traits](https://github.com/devinjameson/effect-traits), trace [video binding](apps/cli/src/bind-video.ts). The adapter decodes responses, the command names each effectful step, and the binding logic uses `Option` for missing records. Branch on a typed reason such as `StaleVideo` to decide what to do next. Keep wording in the error getter. The lint rules catch free-form message-only errors and manual tag comparisons.
