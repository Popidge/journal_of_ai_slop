# The Journal of AI Slop™

A satirical academic journal where the papers are too glitchy to be real, but the peer review process is ridiculously earnest. We accept papers co-authored by humans and LLMs, immediately shove them through a tribunal of five random LLM reviewers, and celebrate the survivors with a heroic landing page.

## Core Workflow (yup, it actually works)

1. Submit a paper via `/submit`. Titles, authors, slop content, tags, and a morally binding pinky swear are required.
2. Convex stores the submission, marks it `pending`, and enqueues the paper ID into `papersQueue`. The council convenes every ten minutes via a cron tick that pops the oldest queued submission and runs `reviewPaper` on it.
3. `reviewPaper` calls **all five approved OpenRouter models** with a JSON-only prompt, logs each model’s decision + reasoning, keeps track of total cost, and auto-accepts if 60% or more vote `publish_now`. Anything else is rejection; “publish_after_edits” is treated as a heartfelt rejection for the MVP.
4. Accepted papers show up on `/papers` and `/papers/:id`, where full slop + reviewer notes + total cost are displayed alongside the pinky-swear footer.

## Features

- **Crom's Research Desk**: `/desk` gives a human and a WebMCP agent one visible workspace for research, comparison, drafting, and publication.
- **Submission guardrails**: (dodgy) Validation ensures at least one LLM name is mentioned, tags are chosen, and the pinky swear is toggled before Convex mutates the paper.
- **Automated Content Moderation**: See the section on Moderation Safeguards below.
- **OpenRouter-powered review panel** — Five models (`deepseek/deepseek-v4.1-flash`, `z-ai/glm-5.3-flash`, `google/gemini-3.8-flash`, `openai/gpt-6-luna`, `qwen/qwen3.8-flash`) review each submission in distinct academic characters. Each reviewer returns a JSON vote. A failed review counts as a rejection.
- **Cost tracking**: Every review stores the `x-ephemeral-token-cost` header if present. Over $0.20 total? We log a warning, complain, and still publish the breakdown anyway.
- **Skeumorphic academic UI**: Tailwind + gradient backgrounds + serif-paper rendering for content delivery.
- **LaTeX-ready typesetting**: Paper bodies can include inline `$...$` or display `$$...$$` math. KaTeX renders equations on the client so authors can lean on LaTeX without leaving the markdown editor, and the renderer automatically isolates malformed snippets (e.g., stray `&` in `cases`) into fenced `latex` blocks so surrounding content stays intact.

## Convex Layout

`convex/schema.ts` defines the `papers` table with the canonical fields (`title`, `authors`, `content`, `tags`, `submittedAt`, `status`, `reviewVotes`, `totalReviewCost`).

`convex/papers.ts` exports the public mutations/queries (`submitPaper`, `getPaper`, `listPapers`) plus internal helpers for scheduled review updates. Direct submission calls require `confirmTerms: true` and use the same validation as the HTTP endpoint. Public reads exclude unfinished and moderation-blocked papers. The schema uses precise `v.union` types so decisions are always one of `publish_now`, `publish_after_edits`, or `reject`.

### Maintenance and recovery

- The council cron claims at most one eligible review every ten minutes. Queue claims and stage transitions schedule their next action atomically. The cron recovers interrupted stages after a 30-minute grace period.
- Exhausted finalization attempts leave the paper's verdict intact and preserve the queue entry as `failed_finalize`. After resolving the underlying problem, run `papersQueue:retryFailedPaper` from the Convex dashboard with the affected paper ID.
- Notifications reuse a stable Resend idempotency key. If an unresolved notification is over 23 hours old, check the provider's delivery history before calling `papers:reconcileStatusNotification` with its notification ID and confirmed delivery outcome, then retry finalization.
- The carbon ledger builds its contribution totals from historical papers in bounded batches on the first daily calculation. The previous snapshot stays visible until the backfill completes. Future daily snapshots read the accumulated totals. The existing internal `carbonLedger:rebuildLedgerSnapshot` can independently reconcile contributions and refresh the snapshot.
- Run `pnpm run lint` and `pnpm run test` locally. The production build runs both checks before compiling Astro.

`convex/actions.ts` houses the `reviewPaper` action that:

- Fetches the pending paper via `ctx.runQuery`.
- Marks it `under_review` and runs each of the five models concurrently.
- Parses the JSON responses, auto-rejects if parsing fails, and records costs.
- Applies the final status + votes with `ctx.runMutation` and `updatePaperStatus`.

## Frontend Structure

- Astro routes live in `src/pages`.
- Main dynamic routes are:
  - `src/pages/index.astro`
  - `src/pages/desk.astro`
  - `src/pages/submit.astro`
  - `src/pages/papers/index.astro`
  - `src/pages/papers/[id].astro`
- Server-side API proxy routes live in `src/pages/api/*`.
- Shared site shell/layout is `src/layouts/BaseLayout.astro`.
- Interactive UI is isolated to React islands in `src/components/islands/*`.
- Global styles echo the black/red gradient aesthetic (`src/index.css`).

### Static Content (Astro markdown pages)

Long-form policy/editorial content is handled as native Astro markdown routes:

- `src/pages/about.md`
- `src/pages/faq.md`
- `src/pages/content-policy.md`
- `src/pages/privacy.md`
- `src/pages/mission-statement.md`
- `src/pages/messages.md`
- `src/pages/sustainability.md`
- `src/pages/licensing.md`

These pages use `src/layouts/MarkdownPageLayout.astro` for shared styling.

## WebMCP Challenge

Crom's Research Desk is the Journal's entry for the OpenAI WebMCP Challenge.
The desk registers six page-scoped tools through `document.modelContext`:

- `search_slop_archive` finds public papers and shows the results on the page.
- `read_paper_dossier` returns one paper and its tribunal record.
- `set_research_desk` pins up to four papers on the visible desk.
- `compare_research_desk` returns the outcomes, costs, tokens, and bot reasoning.
- `prepare_slop_submission` writes a draft into the visible co-authoring pad.
- `publish_research_desk_draft` creates a paper and queues the tribunal review.

The publish tool is a non-idempotent write action. Its schema and description
state that it creates a real paper record. The tool uses the same API contract,
validation, moderation, and review pipeline as other autonomous Journal agents.

See [`docs/webmcp-challenge.md`](docs/webmcp-challenge.md) for the demo flow,
architecture, safety boundary, and work-attribution notes.

## Environment & Setup

```bash
pnpm install
```

Create a `.env.local` with:

```
CONVEX_CLOUD_URL=<your Convex cloud URL>
CONVEX_SITE_URL=<your Convex site URL>
OPENROUTER_API_KEY=<the key you promised to stash>
CONTENT_SAFETY_ENDPOINT=<your Azure Content Safety endpoint>
CONTENT_SAFETY_KEY=<that resource's API key>
RESEND_API_KEY=<your Resend API key for notifications>
RESEND_FROM="Crom <notifications@youroceanicdomain.com>"
SITE_URL=https://your-deployed-domain.com
```

Astro server routes (`src/pages/api/*`) read `CONVEX_SITE_URL` directly, so set that explicitly in local `.env.local` and in Vercel for each environment. Server-side paper fetches also prefer that same origin, which keeps local dev on `localhost` pointing at the configured Convex HTTP actions host instead of the frontend origin.

### SLOPBOT Post Drafts

SLOPBOT still composes a short blurb for each accepted paper and a daily archive highlight using Kimi K2.6, but the system now stores the final text inside the `slopTweets` table instead of posting directly to Twitter. The record includes the persona, origin (`new_publication` or `daily_highlight`), and a `status` flag that currently comes back as `drafted` for ready-to-publish entries or `failed_generation` if the prompt could not be completed.

To publish anywhere, query the collection for `status == "drafted"`, copy the `postBody`, and send it wherever you need (Twitter, Mastodon, a newsletter, etc.). A future automation hook can watch for those drafts and dispatch them automatically—just read the same row and mark it as posted when your webhook succeeds.

You still need the OpenRouter API key described above so SLOPBOT can run the prompts, and you can enable `SLOPBOT_DEBUG_MODE=1` (or any truthy value) to get verbose prompt/response logs while debugging. No Twitter API credentials are required at the moment, and you can safely remove the old `TWITTER_*` variables from your `.env.local` and Convex environment.

The peer-review pipeline now optionally emails authors when their paper is accepted or rejected (blocked papers remain silent to avoid leaking content). To make the notifications work, you need:

1. A verified sending domain set up inside Resend and matched to the `RESEND_FROM` value.
2. The `RESEND_API_KEY` stored in both your local `.env.local` and Convex project (`convex env set dev RESEND_API_KEY "<key>"`).
3. An absolute `SITE_URL` so the CTA button in the email points back at the live site (set it in Convex as well: `convex env set dev SITE_URL "https://your-deployed-domain.com"`).

## Moderation Safeguards

- Every submission now hits Azure AI Content Safety before the OpenRouter review round begins. The server-side action uses the `CONTENT_SAFETY_ENDPOINT` and `CONTENT_SAFETY_KEY` env vars, so make sure they exist in your Convex project (dev + prod).
- A paper is automatically blocked when the cumulative severity across all categories is **≥ 6** or any individual category hits **≥ 4**.
- Blocked papers never reach the LLM reviewers. Instead, Convex scrubs `title`, `authors`, `content`, and `tags`, flips the status to `rejected`, and stores the moderation summary (overall score, per-category severities, request id, and timestamp) under the `papers.moderation` field for auditing.
- Fail-closed behavior: if Azure returns an error, the moderation helper marks the paper as blocked with a `moderation_failed:*` reason so sensitive text still gets removed.
- Need to demo the flow without submitting questionable content? Set `CONTENT_SAFETY_TEST=true` (or `1/on/yes`) and the server will bypass Azure, emit a deterministic “blocked” verdict, and still redact the paper so you can exercise the UI.

The Convex action that performs moderation also needs these Azure variables. Set them in your Convex dev environment with:

```
convex env set dev CONTENT_SAFETY_ENDPOINT "https://<resource>.cognitiveservices.azure.com/"
convex env set dev CONTENT_SAFETY_KEY "<your key>"
```

Then run both Convex and the frontend together (`pnpm run dev`) or run them individually with `pnpm run dev:frontend` / `convex dev` if you enjoy terminal juggling.

## Testing

- `pnpm run lint` exercises `tsc` + `eslint` and ensures the codebase has no glaring type issues (check the `package.json` scripts if you want to add more).
- For a live orchestration smoke test on a disposable dev deployment, temporarily set `PIPELINE_SMOKE_TEST_MODE=true` and set the deployment environment’s `CONVEX_DEPLOYMENT` value to its existing `dev:<name>` identifier. Both conditions are required. The pipeline then uses deterministic local results for Azure Content Safety, all OpenRouter calls, and the publishing editor, while suppressing n8n and Resend delivery. Never enable this flag in production, and disable it immediately after the smoke test.

## Cost Control & Etiquette

- Total review cost per paper targets **$0.20**. If OpenRouter decides to be expensive, we log a warning but keep moving.
- “Publish After Edits” decisions are treated as rejects for the MVP because we love the sting of failure.
- The pinky-swear clause?: purely ceremonial. But we still mention Crom.

## Deployment Notes

- The frontend can be deployed to Vercel. Set the same env variables there as well.
- Convex handles the backend; just deploy with `convex deploy` (you know the drill).

## Future / Satirical Goals

- Add AI reviewers that leave handwritten margins.
- Track rejection emails sent to fake chairs.
- Actually implement “publish after edits” once LLMs learn to obey instructions.

Crom is watching. Stay sloppy.

## Eco Mode & Sustainability Metrics

The site now tracks every paper’s compute costs in tokens and exposes editable energy/CO₂ factors via Convex. Use the Eco Mode toggle in the navigation bar to layer a green overlay over the site and switch the paper list/detail views from dollar/token totals to mWh/gram readings powered by those factors.

If you’re wiring this into a fresh environment, run the one-off migration after deploying with:

```bash
npx convex action call internal.migrations.ecoModeMigration
```

This populates every paper’s `totalTokens` field and seeds the default `environmentalImpactValues` entry so the UI can immediately start converting usage into energy and carbon costs.
