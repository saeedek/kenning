# Milestone 2: Project Setup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saeed has the Kenning app (a bare first version) running on his own phone. It talks to a live server in the EU, and that server can start a background job and read and write the database. Every push to GitHub runs all the tests.

**Architecture:** One repository with three parts. `packages/engine` is milestone 1 and stays unchanged. `apps/server` is a Next.js app on Vercel (Frankfurt) with Supabase (Frankfurt) as the database, storage and sign-in, and Inngest for background jobs. `apps/mobile` is the Flutter app for iOS and Android. This milestone builds only the connections and the skeletons. Guide generation on the server is milestone 3, and the real app screens are milestone 4.

**Tech Stack:** Node 22, pnpm, TypeScript; Next.js 16 (App Router); Supabase (Postgres 17, Auth, Storage) with supabase-js and the Supabase CLI; Inngest TypeScript SDK v4 with `@inngest/test`; Flutter stable (3.47 at time of writing), `just_audio`, `audio_service`, `supabase_flutter`, `firebase_core`, `firebase_messaging`; GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-08-audio-learning-app-design.md` (full design: https://claude.ai/artifact/9zJeZAchdKsU4tsdqYX8Et)

## Decisions this plan needs from Saeed (asked with the plan)

1. **Test phone:** iPhone, Android, or both. An Android test build is quick from his PC. An iPhone build needs Xcode on his Mac mini and either a cable install or TestFlight.
2. **App id:** `com.studionarenj.kenning` (proposed). It can't be changed after the app is in the stores.
3. **New cloud projects**, all on free tiers for now:
   - Supabase project `kenning` in Frankfurt, under his existing Supabase organization. The free tier allows 2 active projects, and he has 1 (GetPerfecto).
   - Vercel project `kenning` on his account (Hobby). Vercel Pro ($20 a month) is needed before launch because Hobby forbids commercial use.
   - Firebase project `kenning` (Spark, free).
   - An Inngest account (free tier).

   Creating these is an outside action, so approving this plan approves creating them.

## Global Constraints

- Everything in the EU: Vercel functions region `fra1`, Supabase region `eu-central-1` (Frankfurt).
- Secrets live only in environment variables: locally in a git-ignored `.env.local`, then in Vercel project settings and GitHub Actions secrets. Never committed and never printed. `.env.example` files list the names with empty values.
- The Supabase service-role key is server-only and never ships in the app. The app gets only the URL and the publishable (anon) key.
- Row Level Security is on for every table, with no exceptions. A user can only read and write their own rows. Public guides become readable by everyone in a later milestone, through an explicit policy.
- Storage bucket `audio` is private. Files are reached only through signed URLs that the server creates.
- App id `com.studionarenj.kenning` (pending Saeed), display name "Kenning", minimum iOS 15, Android minSdk 24.
- `packages/engine` is not changed in this milestone, except for being imported by the server.
- No network calls in unit tests. Supabase policy tests run against the local Supabase stack (Docker) in CI, never against the live project.
- Node 22, TypeScript strict, ESM; Dart null-safe with `flutter analyze` clean.

## Review Focus

1. A signed-in user asks for another user's profile, guide or audio file. They must get nothing back, not an error that reveals the row exists. This is tested in Task 3 with pgTAP.
2. The app is built without server settings, or the server is unreachable. The home screen must show a clear "can't reach Kenning" state instead of crashing. This is tested in Task 6.
3. An Inngest request without a valid signature reaches `/api/inngest` in production. It must be rejected. This is tested in Task 4: the signing key is required when `NODE_ENV=production`.
4. Audio keeps playing when the phone locks or the app goes to the background, and lock-screen controls work. This is checked on the device in Task 8, with a widget test of the player state in Task 6.
5. A missing or malformed environment variable on the server must fail at startup with the variable's name, never at the first user request. This is tested in Task 2.

---

## File Structure

```
apps/server/                 Next.js app (Vercel)
  app/api/health/route.ts    GET → { ok, version, db: "up" | "down" }
  app/api/inngest/route.ts   Inngest serve endpoint
  lib/env.ts                 zod-validated server env
  lib/supabase.ts            server client (service role) + user client helper
  lib/inngest/client.ts      Inngest client (id "kenning")
  lib/inngest/functions.ts   ping function (proves the job path)
  test/*.test.ts             vitest
supabase/
  config.toml                Supabase CLI project config
  migrations/<ts>_init.sql   profiles, guides, chapters, audio bucket, RLS
  tests/rls.test.sql         pgTAP policy tests
apps/mobile/                 Flutter app
  lib/main.dart              boot: env, Supabase, Firebase, audio handler
  lib/config.dart            build-time config (--dart-define)
  lib/home_screen.dart       server status + sample player
  lib/audio/player.dart      audio_service handler over just_audio
  assets/sample.mp3          10 s sample from the milestone 1 smoke run
  test/*.dart                widget/unit tests
.github/workflows/ci.yml     engine + server + supabase + flutter jobs
```

### Task 1: Workspace and CI

**Files:** Modify `pnpm-workspace.yaml` (add `apps/*`). Create `.github/workflows/ci.yml`, and extend the root `README.md` with "Repository layout".

- Steps:
  1. Add `apps/*` to the workspace.
  2. Write the workflow. It runs on push and on pull requests to `main`, with four jobs:
     - `engine`: Node 22, pnpm, `apt-get install ffmpeg`, `pnpm -F engine test`, `tsc --noEmit`.
     - `server`: `pnpm -F server test` and `pnpm -F server build`.
     - `supabase`: `supabase/setup-cli`, `supabase start`, `supabase test db`.
     - `mobile`: `subosito/flutter-action` (stable), `flutter analyze`, `flutter test`.
  3. Push to a branch and confirm all jobs go green. The server, supabase and mobile jobs are added in the tasks that create those parts, so Task 1 ships only `engine`.
- Commit `ci: run engine tests on every push`.

### Task 2: Server skeleton

**Files:** Create `apps/server` (Next.js 16, App Router, TypeScript, no UI beyond a placeholder page), `lib/env.ts`, `app/api/health/route.ts`, `test/env.test.ts`, `test/health.test.ts`, `.env.example`, and `vercel.json` (`regions: ["fra1"]`).

**Interfaces:** produces `getEnv(): ServerEnv`. ServerEnv holds `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `INNGEST_EVENT_KEY?`, `INNGEST_SIGNING_KEY?` (required when `NODE_ENV=production`), `ANTHROPIC_API_KEY?`, `ELEVENLABS_API_KEY?` and `GEMINI_API_KEY?`. The keys stay optional until milestone 3 uses them. It also produces `GET /api/health → 200 { ok: true, version: <git sha or "dev">, db: "up" | "down" }`.

- Tests:
  - `getEnv` throws a message naming the missing variable, e.g. `/SUPABASE_URL/`, and never includes any value.
  - Production without `INNGEST_SIGNING_KEY` throws.
  - The health check returns `db: "down"`, not a 500, when the Supabase ping rejects. Supabase is faked.
- Commit `feat(server): Next.js skeleton with env validation and health check`, and add the CI `server` job.

### Task 3: Database schema and policies

**Files:** `supabase/config.toml`, `supabase/migrations/<ts>_init.sql`, `supabase/tests/rls.test.sql`.

**Schema (the first slice; later milestones add columns):**
- `profiles`:
  - `id uuid pk references auth.users on delete cascade`
  - `commute_minutes int check (commute_minutes between 5 and 30) default 20`
  - `default_level`, `default_style`, `default_pace`: text with check constraints using the engine's values
  - `background text`
  - `created_at timestamptz default now()`
  - A row is created by trigger on sign-up.
- `guides`:
  - `id uuid pk default gen_random_uuid()`
  - `owner uuid references profiles`
  - `topic text not null`
  - `request jsonb not null` (the engine's `GuideRequest`)
  - `status text check (status in ('queued','outlining','voicing','ready','failed')) default 'queued'`
  - `visibility text check (visibility in ('private','public')) default 'private'`
  - `outline jsonb`
  - `report jsonb`
  - `created_at timestamptz`
- `chapters`:
  - `guide_id uuid references guides on delete cascade`
  - `index int`
  - `title text`
  - `seconds real`
  - `audio_path text`
  - `transcript jsonb`
  - primary key `(guide_id, index)`
- Storage bucket `audio`, private, with object paths `<owner>/<guide>/<chapter>.mp3`.
- RLS:
  - Owners can select, insert and update their own `profiles` and `guides`.
  - `chapters` can be read through their guide's owner.
  - Only the service role writes `chapters` and `audio`.

- pgTAP tests, run with two users A and B:
  - B selecting A's guide returns 0 rows.
  - B can't update A's guide.
  - B can't insert a chapter.
  - The anon role sees nothing.
  - Sign-up creates the profile.
  - `commute_minutes 45` is rejected.
- Commit `feat(db): initial schema with row level security`, and add the CI `supabase` job.

### Task 4: Background jobs

**Files:** `lib/inngest/client.ts`, `lib/inngest/functions.ts`, `app/api/inngest/route.ts`, `test/inngest.test.ts`.

**Interfaces:**
- Produces the Inngest client `id: "kenning"` and the event `kenning/ping { data: { note: string } }`.
- Produces the function `ping`. It writes a row to a `job_pings` table (service role only, RLS on, no policies) and returns `{ pong: note }`.
- Milestone 3 replaces `ping` with `guide/requested`.
- Tests:
  - With `@inngest/test`, `ping` returns `{ pong: "hi" }` and calls the (faked) insert once.
  - The serve handler is created with `signingKey` when it is set. This connects to Review Focus 3.
- Commit `feat(server): Inngest client and ping job`.

### Task 5: Cloud projects and first deploy (outside actions: covered by Saeed's approval of this plan)

- Steps:
  1. **Supabase.** Create project `kenning` in `eu-central-1` through the Supabase connector. Push the migration with `supabase db push`, or with the connector's `apply_migration`. Run the advisors (`get_advisors` security) and fix every RLS warning.
  2. **Vercel.** Create the project from the GitHub repo with root `apps/server` and region `fra1`. Set the env vars in Vercel. Saeed pastes secret values into Vercel's settings page himself, never into chat; I add the non-secret ones.
  3. **Inngest.** Saeed creates the account. Then connect the Vercel integration, or set `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` in Vercel, and sync the app at `https://<deployment>/api/inngest`.
- Verify:
  - `GET https://<deployment>/api/health` returns `{ ok: true, db: "up" }`.
  - Sending `kenning/ping` from the Inngest dashboard writes a `job_pings` row, which is checked with the connector's `execute_sql`.
  - Record the deployment URL and the project ids in project memory. Record no secrets.

### Task 6: Flutter app skeleton

**Files:** `apps/mobile` (`flutter create --org com.studionarenj --project-name kenning`), `lib/config.dart`, `lib/main.dart`, `lib/home_screen.dart`, `lib/audio/player.dart`, `assets/sample.mp3`, `test/home_screen_test.dart`, `test/player_test.dart`.

**Interfaces:**
- `AppConfig.fromEnvironment()` reads `SERVER_URL`, `SUPABASE_URL` and `SUPABASE_ANON_KEY` from `--dart-define`.
- `HealthClient.check(): Future<ServerStatus>`, where ServerStatus is one of `online(version)`, `offline(reason)` or `notConfigured`.
- `KenningAudioHandler extends BaseAudioHandler` wraps `just_audio`, with `play`, `pause` and `seek` plus media-item metadata for the lock screen.
- The home screen shows the app name, the "This app's guides are written and voiced by AI." line, the server status, and a play/pause button for the bundled sample.
- Tests:
  - The home screen shows "Can't reach Kenning" for `offline`, and "Server not set up in this build" for `notConfigured`. It never throws.
  - Tapping play moves the handler's `playbackState.playing` to true. The player is faked.
- The CI `mobile` job is added.
- Commit `feat(mobile): Flutter skeleton with server status and background audio`.

### Task 7: Firebase and push setup

- Steps:
  1. Saeed creates the Firebase project `kenning`, or approves me doing it with the Firebase CLI on his PC.
  2. Run `flutterfire configure` for iOS and Android. This generates `firebase_options.dart`, which is not secret and is committed. The `google-services.json` and `GoogleService-Info.plist` files are committed as well, as Firebase documents.
  3. For iOS push, Saeed uploads an APNs key from his Apple Developer account to Firebase.
  4. The app asks for notification permission after the first play, not at launch, and logs its FCM token in debug builds.
- Verify: a test message sent from the Firebase console arrives on the test phone. Sending real pushes from the server is milestone 3.
- Commit `feat(mobile): Firebase and push token`.

### Task 8: Test build on Saeed's phone

- **Android** (from his PC through Remote Control): `flutter build apk --debug` with the dart-defines from the deployment, then install by cable (`adb install`) or by sending him the APK.
- **iPhone** (from his Mac mini): open `ios/Runner.xcworkspace`, sign with his team, and install by cable. A TestFlight build is optional and needs an App Store Connect app record with this app id.
- Saeed checks on the phone:
  1. The server status shows online.
  2. The sample plays.
  3. The sample keeps playing with the screen locked, and the lock-screen controls work.
  4. The test push from Task 7 arrives.

## Done when

- CI is green on `main` for engine, server, supabase and mobile.
- The live `/api/health` reports `db: "up"`, and a ping job writes its row.
- Saeed has the app on his phone, and all four checks in Task 8 pass.

## What Saeed does in this milestone

- Answers the 3 decisions above.
- Creates the Inngest account and, if he prefers, the Firebase project.
- Pastes secret values into the Vercel settings page.
- Uploads an APNs key to Firebase (for iPhone).
- Plugs in his phone, or opens the build on it, and runs the four checks.
