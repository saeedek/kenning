# Audio learning app: design (approved 2026-12-08)

The full approved design lives in the shared plan document:
https://claude.ai/artifact/9zJeZAchdKsU4tsdqYX8Et

This file records the decisions that implementation plans in this repository argue from.

## Product
- Native app for iPhone and Android, built with Flutter. Launch in Europe (EU, EEA, UK stores), English only.
- A user asks for a guide from a topic (Free and Plus) or from a PDF, Word file or link (Plus only, always private).
- Length: defaults to the commute time in the user's profile, overridable per guide; 10, 20 or 30 minutes at launch (45 and 60 later).
- Level: beginner, intermediate, advanced.
- Per guide, on the create screen: learning style (stories and analogies, step-by-step, lots of examples, questions to think about, short and dense), pace (relaxed 130, normal 150, fast 180 words a minute), background, a free-text note, and 1, 2 or 3 hosts (default 1; roles such as teacher, curious learner, expert). Sign-up only stores defaults.
- Chaptered audio: outline first; chapter 1 playable within about 2 minutes; chapters 5 to 10 minutes; final chapter is a recap, a 3-question audio quiz and "what to learn next". Whole guide within about 10% of the asked length.
- Every guide has sources and a transcript, a "Report a mistake" path, and is labelled as AI-generated in the app and in the audio intro (EU AI Act).
- Visibility: Plus chooses private or public per guide; Free guides are always public. Public guides join the shared catalogue after an automatic content check.

## Plans
- Free: 1 hour a month, guides up to 15 minutes, standard (cheaper) voice, topic guides only, always public.
- Plus: EUR 9.99 a month or EUR 89.99 a year, 2 hours a month, guides up to 30 minutes, ElevenLabs voice, offline downloads.
- Pro and top-ups are on hold for the first release.

## Stack
- App: Flutter; just_audio + audio_service; Firebase Cloud Messaging; RevenueCat; PostHog.
- Server and guide engine: TypeScript. Next.js on Vercel (EU region), Supabase (EU region), Inngest jobs.
- Scripts: Claude (stronger model for outline and chapters, cheaper model for fact checks and extraction), web search for topic sources.
- Voice: ElevenLabs Eleven v4 through Text to Dialogue (chosen by ear on 2026-12-08; 1 credit per character, so about 2 hours a month) on the owner's Creator subscription (121k credits a month) for Plus and the catalogue; Google Gemini TTS or OpenAI TTS for Free, chosen by the milestone 1 listen test.

## Milestones
1. Guide engine and voice test. 2. Project setup. 3. Background generation. 4. Core app. 5. Your own material. 6. Learning features. 7. Plans and payments. 8. Store readiness. 9. Beta, then launch.
