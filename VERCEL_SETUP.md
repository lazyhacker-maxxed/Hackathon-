# EchoMind on Vercel

The Vite frontend is static; `api/[...route].ts` provides the authenticated API as a Vercel Function.

## Required setup

1. Create a Supabase project.
2. In Supabase SQL Editor, run `supabase/migrations/001_echomind.sql`.
3. In Vercel → Project → Settings → Environment Variables, add these for Production (and Preview if needed):

- `SUPABASE_URL` — Supabase project URL
- `SUPABASE_ANON_KEY` — Supabase publishable/anon key
- `SUPABASE_SERVICE_ROLE_KEY` — Supabase service-role secret (server-only)
- `OPENAI_API_KEY` — enables Whisper transcription
- `GEMINI_API_KEY` — enables meeting analysis, summaries, tasks and search
- `VITE_SUPABASE_URL` — same Supabase project URL
- `VITE_SUPABASE_ANON_KEY` — same publishable/anon key

4. Redeploy the latest commit after adding environment variables.
5. Open `https://YOUR_DOMAIN/api/health`. It should return JSON with `mode: "supabase"` and `ready: true`.

Never use the service-role key in a `VITE_` variable, frontend source, or a public repository.

## Vercel limitations

Vercel Functions have a request-body size limit, so large recordings may fail to upload. Use a short audio clip for testing. Live WebSocket updates are not available from this Express serverless endpoint; the recorded audio is processed when the meeting is finalized. For a production release with long recordings and real-time transcription, deploy the persistent WebSocket/audio backend on a long-running host or move audio uploads directly to Supabase Storage.
