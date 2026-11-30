import express from 'express';
import { createSupabaseRouter } from '../server/supabase-runtime.ts';

const app = express();
app.use(express.json({ limit: '10mb' }));

// Vercel serves the Vite frontend as static assets. This catch-all function
// exposes EchoMind's authenticated Express API under /api/*.
const router = createSupabaseRouter();
if (router) {
  app.use('/api', router);
} else {
  app.get('/api/health', (_req, res) => {
    res.status(503).json({
      ok: false,
      mode: 'unconfigured',
      ready: false,
      error: 'EchoMind backend is not configured. Add the Supabase server environment variables in Vercel.',
    });
  });
  app.use('/api', (_req, res) => {
    res.status(503).json({
      error: 'EchoMind backend is not configured. Set Supabase and AI provider environment variables in Vercel.',
    });
  });
}

export default app;
