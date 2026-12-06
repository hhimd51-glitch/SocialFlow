# SocialFlow — notes for people and agents working on the code

SocialFlow schedules one post to TikTok, Instagram, YouTube and Telegram. User-facing docs are in Russian
(`README.md`, `docs/`); code, comments and commit messages are in English.

## Commands

```bash
npm run dev          # local mode: embedded database under .data/, demo accounts, no keys needed
npm run typecheck    # next typegen && tsc --noEmit — run typegen first, route types are generated
npm run lint
npm test             # PGlite in memory; TEST_DATABASE_URL=postgres://… runs the same suite on real Postgres
npm run build
```

Run all four checks before calling a change done. After editing `src/lib/db/schema.ts`, run
`npm run db:generate` and commit the new file in `drizzle/`.

## Where things are

- `src/lib/domain.ts` — shared vocabulary (providers, roles, statuses, per-network options). No server imports.
- `src/lib/providers/` — one adapter per network behind the `Provider` interface (`types.ts`). `rules.ts` is
  pure data plus one validation function, used by the composer in the browser and again on the server.
  `sandbox.ts` simulates a network for demo accounts.
- `src/lib/services/` — business logic. Functions take `db` as the first argument and never read cookies.
- `src/lib/worker/` — `runTick` publishes what is due, then runs periodic jobs. Targets are claimed with
  `FOR UPDATE SKIP LOCKED` and a lock timeout; a target is never handed to two workers.
- `src/lib/actions/` — Server Actions. Every one starts with `inWorkspace(slug, minRole, …)`.
- `src/lib/auth/` — session (`getSessionUser`), membership check (`authorize`, `requireAccess`), `openWorkspace` for pages.
- `src/lib/i18n/ru.ts`, `en.ts` — dictionaries. `ru.ts` defines the shape; `en.ts` must match it or the build fails.

## Rules that are easy to break

**Access control lives next to the data.** The database schema `app` has no row-level security; nothing reaches
it except this server. Every page calls `openWorkspace(params, minRole)` and every action calls `inWorkspace`.
`src/proxy.ts` only does courtesy redirects — never rely on it for protection.

**Server Actions return codes, not sentences.** `{ ok: true, … } | { ok: false, error: "code" }`; the client
translates the code with `useActionError(scope)`. Actions cannot read the locale from the route.

**Publishing must be idempotent from the worker's side.** If a network call may have succeeded but the answer
was lost, the target is failed with `interrupted` rather than retried, so nothing is posted twice.

**Networks are described by codes, never by logos.** `LineBullet` draws `TT`, `IG`, `YT`, `TG` in the network's
line colour. The four colours in `globals.css` were validated for colour-blind separation as a set — change them
together or not at all. Failure is a diamond, not just red: YouTube's line is red too.

**Dictionary keys are typed.** `t("posts.title")` is checked at compile time. For keys built at run time use
`translateDynamic`, which returns `null` when the key is missing.

## Next.js 16 with Cache Components

`cacheComponents` and `partialPrefetching` are on. Things that differ from older Next.js and have already bitten:

- The root layout is `src/app/[lang]/layout.tsx`. Every page is a static shell plus `<Suspense>`; anything that
  reads params, cookies or the database must be inside a Suspense boundary, or the build fails.
- Page shape: `export default function Page(props) { return <Suspense fallback={…}><Content {...props} /></Suspense> }`.
- `getSessionUser()` calls `await io()` first, so everything after a session check is request-time and may use
  `Date.now()`. Do not read the clock before a session check.
- Middleware is `src/proxy.ts`.
- After a mutation call `refresh()` from `next/cache`. Use `after()` from `next/server` for work that should not
  delay the response.
- Navigating away keeps the previous page mounted but hidden. Never hard-code element ids (use `useId`; `Field`
  passes one to its child), and reset dialogs on unmount.
- Typed route props: `PageProps<"/[lang]/w/[workspace]/posts">`, `LayoutProps`, `RouteContext`.

## Local mode and tests

Local mode (`isLocalMode()` in `src/lib/env.ts`) swaps Supabase for PGlite, files on disk and a signed-cookie
sign-in. It is on by default in `next dev` when nothing is configured and must be asked for with `LOCAL_MODE=1`
in a production build. Its sign-in has no password: it is for one machine, not for the internet.

Tests exercise services and the worker against a real Postgres (PGlite by default) and adapters against
scripted HTTP responses (`tests/helpers/fetch.ts`). No test talks to a real network. When you add a network call, add the
recorded-response test with it.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
