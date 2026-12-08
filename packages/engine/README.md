# Kenning engine

Turns a topic or a document into an audio guide sized to the listener's time.

## Setup

- Node 22
- `pnpm install`
- ffmpeg on your PATH (used to join chapter audio and to convert Gemini output)

Put your keys in a local `.env` file in `packages/engine/`. It is git-ignored: never commit it and never paste keys into chat, issues or logs. The variables (see `.env.example` at the repo root):

| Variable | Used for |
|---|---|
| `ANTHROPIC_API_KEY` | Outline, chapter scripts, fact check (always required) |
| `ELEVENLABS_API_KEY` | `--voice elevenlabs` |
| `OPENAI_API_KEY` | `--voice openai` |
| `GEMINI_API_KEY` | `--voice gemini` |
| `ELEVENLABS_CREDIT_LIMIT` | Spend guard, default 100000 when unset or empty |
| `ELEVENLABS_VOICES` / `OPENAI_VOICES` / `GEMINI_VOICES` | Optional. Voice ids separated by commas, in host order (Teacher, Learner, Expert; one host uses the first). Unset means the built-in voices. A guide needs at least as many voices as hosts. ElevenLabs voices must be in your My Voices. |

A command that is missing a key stops before any paid call and names the variable.

## Make one guide

```
pnpm guide --topic "how vaccines work" --minutes 10 --level beginner --style examples \
  --pace normal --hosts 2 --voice openai --out out/vaccines
pnpm guide --topic "this paper" --pdf ./paper.pdf --minutes 30 --voice elevenlabs --out out/paper
```

Options: `--topic`, one of `--pdf path` / `--docx path` / `--url URL`, `--minutes` (5 to 30), `--level` (beginner, intermediate, advanced), `--style` (stories, step-by-step, examples, questions, dense), `--pace` (relaxed, normal, fast), `--hosts` (1 to 3), `--background`, `--note`, `--voice` (elevenlabs, openai, gemini), `--out`.

The output folder holds `outline.json`, `chapter-01.mp3` and so on, `transcript.md`, `sources.md` and `report.json` (length deviation, timing, cost).

## Listen test

```
pnpm listen-test
```

Reads `listen-test.yaml` (five 30 minute guides). Rows 4 (a PDF) and 5 (an article link) have empty placeholders: fill in `path` and `url` first, or they are skipped and `summary.md` says so. Each script is written once, then voiced by ElevenLabs, OpenAI and Gemini into `out/listen-test/<n>/<provider>/`. `out/listen-test/summary.md` compares duration against target, first-chapter time and cost per provider.

## Cost per run

ElevenLabs voices with Eleven v4 through Text to Dialogue (consecutive lines go in one request of up to 2,000 characters, so the hosts sound like a real conversation). v4 charges 1 credit per character; a word is about 6 characters.

- One 30 minute guide at normal pace: about 4,500 words, 27,000 characters, 27,000 credits.
- Full listen test (five guides, rows 1 to 4 at normal pace and row 5 fast at 5,400 words): (4 x 4,500 + 5,400) = 23,400 words, about 140,400 credits: more than the 121k monthly allowance and the default 100,000 limit, so shorten the rows before running it. Only one voicing per guide uses ElevenLabs.
- Claude: roughly $0.30 to $1 per 30 minute guide (outline, chapters, fact check), so a few dollars for the listen test. OpenAI and Gemini voicing add a small amount per guide; `report.json` has exact figures.

Spend guard: before any audio is made, the estimated credits (words x 6 x 1, summed over the batch) are compared with `ELEVENLABS_CREDIT_LIMIT`. If the estimate is higher, the command refuses and makes no TTS call.

## Tests

`pnpm test` and `pnpm exec tsc --noEmit -p .` need no network and no keys.
