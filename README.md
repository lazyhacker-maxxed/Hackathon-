# EchoMind — Intelligent Meeting Action Assistant

EchoMind turns meeting recordings into searchable, editable meeting intelligence for English, Hindi (Devanagari), and mixed Hindi-English speech.

## Included

- React 19, TypeScript, Tailwind CSS, responsive dark dashboard.
- Supabase Auth, PostgreSQL, private Supabase Storage, and row-level security.
- Server-side OpenAI Whisper transcription with automatic language detection or explicit English/Hindi selection.
- Gemini structured summaries, decisions, task ownership, deadlines, priority, unresolved questions, embeddings, translation and grounded Q&A.
- Editable Pending, In Progress, and Completed tasks.
- Original transcript and optional English/Hindi translation.
- Recording consent, delete-audio-after-processing option, signed playback URLs and meeting deletion.
- Clearly labeled local SQLite demo mode with a Hinglish sample meeting.

## Production setup

### 1. Supabase

1. Create a Supabase project.
2. Run supabase/migrations/001_echomind.sql in the Supabase SQL Editor.
3. Confirm the private meeting-audio bucket and storage policies exist (the migration creates them).
4. Copy the project URL, publishable/anon key and service-role key from Project Settings → API.

The browser uses only the publishable/anon key. SUPABASE_SERVICE_ROLE_KEY is server-only; never place it in a VITE_ variable or commit it. The API validates bearer tokens with Supabase Auth and scopes every query by the authenticated user ID. RLS independently protects user-owned tables and audio objects.

### 2. AI provider keys

- OPENAI_API_KEY: server-side Whisper audio transcription.
- GEMINI_API_KEY: transcript analysis, decisions, action items, translation, embeddings and grounded search answers.

Add keys to your host's server secret settings. Never put AI keys in frontend source or browser storage.

### 3. Environment variables

Copy .env.example to .env for local development and set real values.

| Variable | Scope | Purpose |
| --- | --- | --- |
| SUPABASE_URL | Server | Supabase project URL |
| SUPABASE_ANON_KEY | Server | Supabase project publishable/anon key |
| SUPABASE_SERVICE_ROLE_KEY | Server secret | Backend data and storage operations after user authentication |
| OPENAI_API_KEY | Server secret | Whisper transcription |
| GEMINI_API_KEY | Server secret | Meeting intelligence and search |
| VITE_SUPABASE_URL | Build-time public | Browser authentication |
| VITE_SUPABASE_ANON_KEY | Build-time public | Browser authentication |

Keep the server and browser Supabase URL/key pairs identical.

### 4. Install, check, build, run

Use Node.js 20+.

~~~bash
npm install
npm run typecheck
npm run build
npm run dev
~~~

Open http://localhost:3000. In production, build the frontend and run npm start behind HTTPS with NODE_ENV=production.

### 5. First use

1. Create an EchoMind account or sign in.
2. Upload MP3, WAV, WebM, M4A, OGG, AAC or FLAC audio, or record through the microphone.
3. Confirm every participant was notified and consented.
4. Select Auto Detect, English or Hindi. Auto Detect preserves the recognized script; Hindi is transcribed in Devanagari and mixed English terms are kept naturally.
5. Optionally delete the original audio after successful processing.
6. Review the transcript, summary, decisions, tasks, owners and deadlines. Edit extracted tasks where needed.
7. Search in English, Hindi or Hinglish. Answers cite meeting titles and transcript timestamps and disclose unknown owners/deadlines.

## Demo mode

When Supabase server variables are absent, EchoMind displays a DEMO MODE · LOCAL ONLY setup screen. Choose Continue in Demo Mode to explore the sample meeting and existing local UI. This mode uses local SQLite storage, is not suitable for confidential recordings or production, and remains separate from authenticated Supabase workspaces.

## Privacy and security

- Obtain recording consent from all participants before capturing or uploading.
- Audio is stored in a private bucket under a per-user path. Playback uses short-lived signed URLs after authentication.
- Delete audio after processing removes the recording object while retaining transcript and insights until the meeting is deleted.
- Deleting a meeting cascades through transcript, segment, decision, task and question records and removes its audio object.
- Production API routes validate the user session and filter all data access by user_id. RLS is enabled as defense in depth.
- The service-role key bypasses RLS by design; it is server-only and used after user identity has been verified.

## Architecture

React + TypeScript → Supabase Auth → authenticated Express API → Supabase Postgres/Storage → Whisper transcription → Gemini analysis, translation, embeddings and grounded Q&A.

The original SQLite files and endpoints remain for the explicitly labeled demo fallback only. The production implementation is in server/supabase-runtime.ts.
