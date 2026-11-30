import React, { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { AudioLines, CheckCircle2, KeyRound, Loader2, LockKeyhole, Server, ShieldCheck } from 'lucide-react';
import { hasBrowserSupabaseConfig, supabase } from '../supabase';

type Health = {
  mode: 'supabase' | 'local-demo';
  supabaseReady?: boolean;
  openAiReady?: boolean;
  geminiReady?: boolean;
  ready?: boolean;
};

export function AuthGate({ children }: { children: React.ReactNode }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [demoAccepted, setDemoAccepted] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then(async (response) => {
        if (!response.ok) throw new Error('The EchoMind server did not respond correctly.');
        return response.json() as Promise<Health>;
      })
      .then((value) => { if (active) setHealth(value); })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : 'Could not connect to EchoMind.'); });
    if (supabase) {
      supabase.auth.getSession().then(({ data }) => {
        if (!active) return;
        setSession(data.session);
        setAuthReady(true);
      }).catch(() => { if (active) setAuthReady(true); });
      const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
        setSession(nextSession);
        setAuthReady(true);
        setNotice('');
      });
      return () => {
        active = false;
        listener.subscription.unsubscribe();
      };
    }
    setAuthReady(true);
    return () => { active = false; };
  }, []);

  const submitAuth = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (isSignUp) {
        const { data, error: authError } = await supabase.auth.signUp({ email: email.trim(), password });
        if (authError) throw authError;
        if (!data.session) {
          setNotice('Account created. Check your inbox to confirm your email, then sign in.');
          setIsSignUp(false);
        } else {
          setSession(data.session);
        }
      } else {
        const { data, error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (authError) throw authError;
        setSession(data.session);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  if (!health && error) {
    return <div className="min-h-screen grid place-items-center bg-[#080B14] px-5 text-slate-100"><div className="w-full max-w-lg rounded-2xl border border-rose-400/20 bg-[#111827] p-7"><h1 className="text-xl font-semibold">EchoMind server unavailable</h1><p className="mt-2 text-sm text-slate-400">{error}</p><p className="mt-3 text-xs text-slate-500">Start the server with npm run dev and refresh this page.</p></div></div>;
  }

  if (!health) {
    return (
      <div className="min-h-screen grid place-items-center bg-[#080B14] text-slate-200">
        <div className="flex items-center gap-3 text-sm"><Loader2 className="h-5 w-5 animate-spin text-indigo-400" /> Connecting to EchoMind…</div>
      </div>
    );
  }

  if (health.mode === 'local-demo') {
    return (
      <div className="min-h-screen bg-[#080B14] px-5 py-12 text-slate-100">
        <div className="mx-auto max-w-3xl">
          <div className="mb-8 flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br from-indigo-500 to-blue-600"><AudioLines className="h-5 w-5" /></div>
            <div><div className="text-xl font-bold">EchoMind</div><div className="text-xs text-slate-500">Intelligent Meeting Action Assistant</div></div>
          </div>
          <section className="rounded-2xl border border-amber-400/20 bg-[#111827] p-7 shadow-2xl">
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-amber-400/25 bg-amber-400/10 px-3 py-1 text-xs font-semibold text-amber-200">DEMO MODE · LOCAL ONLY</div>
            <h1 className="text-2xl font-semibold">Connect your backend to enable private workspaces</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-400">Supabase is not configured on this server. You can explore the preloaded sample meeting in local demo mode. This mode uses local SQLite storage and is not suitable for real or confidential recordings.</p>
            <div className="mt-6 grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-white/8 bg-black/20 p-4"><Server className="mb-2 h-4 w-4 text-indigo-300" /><div className="text-sm font-semibold">Supabase project</div><p className="mt-1 text-xs text-slate-500">Create a project, run the migration in supabase/migrations/001_echomind.sql, and add the URL and keys to your server environment.</p></div>
              <div className="rounded-xl border border-white/8 bg-black/20 p-4"><KeyRound className="mb-2 h-4 w-4 text-indigo-300" /><div className="text-sm font-semibold">AI provider keys</div><p className="mt-1 text-xs text-slate-500">Add OPENAI_API_KEY for Whisper and GEMINI_API_KEY for summaries, decisions, embeddings, translation and grounded answers.</p></div>
            </div>
            <button type="button" onClick={() => setDemoAccepted(true)} className="mt-7 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold hover:bg-indigo-500">Continue in Demo Mode</button>
            <p className="mt-3 text-xs text-slate-500">The demo is visibly labeled and remains separate from the production Supabase workspace.</p>
          </section>
        </div>
        {demoAccepted && <><div className="fixed inset-x-0 top-0 z-50 bg-amber-400 px-3 py-2 text-center text-xs font-bold tracking-wide text-slate-950">DEMO MODE · LOCAL SQLITE DATA · DO NOT UPLOAD CONFIDENTIAL MEETINGS</div>{children}</>}
      </div>
    );
  }

  if (!hasBrowserSupabaseConfig) {
    return (
      <div className="min-h-screen grid place-items-center bg-[#080B14] px-5 text-slate-100">
        <div className="w-full max-w-xl rounded-2xl border border-rose-400/20 bg-[#111827] p-7">
          <h1 className="text-xl font-semibold">Supabase browser configuration missing</h1>
          <p className="mt-2 text-sm text-slate-400">The server is configured for Supabase, but the browser cannot initialize Supabase Auth. Add these public values to the Vite build environment and rebuild.</p>
          <pre className="mt-5 overflow-x-auto rounded-xl bg-black/30 p-4 text-xs text-indigo-200">VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co{'\n'}VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY</pre>
        </div>
      </div>
    );
  }

  if (!authReady) return <div className="min-h-screen grid place-items-center bg-[#080B14] text-slate-300"><Loader2 className="h-5 w-5 animate-spin" /></div>;

  if (!session) {
    return (
      <div className="min-h-screen bg-[#080B14] px-5 py-12 text-slate-100">
        <div className="mx-auto max-w-md">
          <div className="mb-8 flex items-center gap-3"><div className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br from-indigo-500 to-blue-600"><AudioLines className="h-5 w-5" /></div><div><div className="text-xl font-bold">EchoMind</div><div className="text-xs text-slate-500">Your private meeting intelligence workspace</div></div></div>
          <form onSubmit={submitAuth} className="rounded-2xl border border-white/10 bg-[#111827] p-7 shadow-2xl">
            <div className="mb-5 flex items-center gap-2 text-xs text-emerald-300"><ShieldCheck className="h-4 w-4" /> Secured with Supabase Auth and row-level security</div>
            <h1 className="text-2xl font-semibold">{isSignUp ? 'Create your workspace' : 'Welcome back'}</h1>
            <p className="mt-2 text-sm text-slate-400">{isSignUp ? 'Create an account to save and search your meetings.' : 'Sign in to access your saved meetings and action items.'}</p>
            <label className="mt-6 block text-xs font-medium text-slate-300">Email</label>
            <input type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} className="mt-2 w-full rounded-lg border border-white/10 bg-[#080B14] px-3 py-3 text-sm outline-none focus:border-indigo-500" />
            <label className="mt-4 block text-xs font-medium text-slate-300">Password</label>
            <input type="password" required minLength={8} autoComplete={isSignUp ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} className="mt-2 w-full rounded-lg border border-white/10 bg-[#080B14] px-3 py-3 text-sm outline-none focus:border-indigo-500" />
            {error && <div role="alert" className="mt-4 rounded-lg border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</div>}
            {notice && <div className="mt-4 rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-3 text-xs text-emerald-200">{notice}</div>}
            <button disabled={busy} className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-3 text-sm font-semibold hover:bg-indigo-500 disabled:opacity-50">{busy && <Loader2 className="h-4 w-4 animate-spin" />}{isSignUp ? 'Create account' : 'Sign in'}</button>
            <button type="button" onClick={() => { setIsSignUp(!isSignUp); setError(''); setNotice(''); }} className="mt-4 w-full text-center text-xs text-indigo-300 hover:text-indigo-200">{isSignUp ? 'Already have an account? Sign in' : 'New to EchoMind? Create an account'}</button>
          </form>
        </div>
      </div>
    );
  }

  return <>{!health.ready && <div className="border-b border-amber-400/20 bg-amber-400/10 px-4 py-2 text-center text-xs text-amber-200">AI services need setup before audio processing: {[
    !health.openAiReady && 'OPENAI_API_KEY (Whisper)',
    !health.geminiReady && 'GEMINI_API_KEY (meeting intelligence)',
  ].filter(Boolean).join(' · ')}</div>}{children}<button onClick={() => void supabase?.auth.signOut()} className="fixed right-4 top-4 z-40 rounded-lg border border-white/10 bg-[#111827]/90 px-3 py-2 text-xs text-slate-300 shadow-lg backdrop-blur hover:bg-[#1b2336]">Sign out</button></>;
}
