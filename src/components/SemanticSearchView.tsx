import {
  AlertTriangle,
  ArrowUpRight,
  Loader2,
  Search,
  Sparkles,
} from 'lucide-react';
import React, { useState } from 'react';
import { searchMeetings } from '../api';
import type { Meeting, SearchResponse } from '../types';

interface SemanticSearchViewProps {
  meetings: Meeting[];
  initialMeetingId?: string;
  onJumpToCitation: (meetingId: string, seconds: number) => void;
}

const SUGGESTED_QUESTIONS = [
  'Who is responsible for the presentation?',
  'What did we decide about the billing schema?',
  'Which tasks are still unassigned or uncertain?',
  'What unresolved questions remain about the rollout?',
  'किसे प्रेजेंटेशन बनानी है?',
  'बुधवार तक कौन सा काम पूरा करना है?',
];

export function SemanticSearchView({
  meetings,
  initialMeetingId = '',
  onJumpToCitation,
}: SemanticSearchViewProps) {
  const [query, setQuery] = useState('');
  const [answerLanguage, setAnswerLanguage] = useState<'auto' | 'en' | 'hi'>('auto');
  const [scopeMeetingId, setScopeMeetingId] = useState(initialMeetingId);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runSearch = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setQuery(trimmed);
    setLoading(true);
    setError(null);
    try {
      const res = await searchMeetings({
        query: trimmed,
        meetingId: scopeMeetingId || undefined,
        answerLanguage,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Semantic search failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(query);
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-50">
          Ask EchoMind
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Ask natural-language questions across meeting transcripts using vector embeddings and grounded transcript citations.
        </p>
      </div>

      {/* Search Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-white/8 bg-[#101420] p-4 space-y-3"
      >
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder='Ask e.g. "Who is responsible for the presentation?"'
              className="w-full rounded-lg border border-white/10 bg-[#0A0D15] pl-10 pr-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <select
            value={answerLanguage}
            onChange={(e) => setAnswerLanguage(e.target.value as 'auto' | 'en' | 'hi')}
            aria-label="Answer language"
            className="rounded-lg border border-white/10 bg-[#0A0D15] px-3 py-2.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="auto">Auto answer</option>
            <option value="en">English answer</option>
            <option value="hi">Hindi answer</option>
          </select>

          <select
            value={scopeMeetingId}
            onChange={(e) => setScopeMeetingId(e.target.value)}
            aria-label="Filter search scope by meeting"
            className="rounded-lg border border-white/10 bg-[#0A0D15] px-3 py-2.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none sm:max-w-[220px]"
          >
            <option value="">All Meetings ({meetings.length})</option>
            {meetings.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>

          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 transition-colors disabled:opacity-40 whitespace-nowrap"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Searching...
              </>
            ) : (
              'Ask Question'
            )}
          </button>
        </div>

        {/* Suggested Prompts */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-xs text-slate-500">Try asking:</span>
          {SUGGESTED_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void runSearch(q)}
              disabled={loading}
              className="text-xs text-indigo-300 hover:text-indigo-200 underline decoration-indigo-500/30 underline-offset-4 transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      </form>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      {result && (
        <div className="space-y-6">
          {/* Grounded AI Answer */}
          <section className="rounded-xl border border-indigo-500/25 bg-[#101420] p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  AI-Synthesized Answer
                </h2>
              </div>
              <span className="text-xs text-slate-400 font-mono tabular-nums">
                Searched {result.searchedSegmentsCount} transcript segments
              </span>
            </div>

            <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-line">
              {result.answer}
            </p>

            {result.uncertaintyNote && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                <span>{result.uncertaintyNote}</span>
              </div>
            )}
          </section>

          {/* Verbatim Transcript Citations */}
          <section className="rounded-xl border border-white/8 bg-[#101420] p-6 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Referenced Transcript Excerpts ({result.citations.length})
              </h2>
              <p className="text-xs text-slate-400">
                Original spoken moments ranked by semantic similarity · Click to inspect in full transcript
              </p>
            </div>

            {result.citations.length === 0 ? (
              <p className="text-sm text-slate-400">
                No transcript segments matched your query.
              </p>
            ) : (
              <div className="divide-y divide-white/8">
                {result.citations.map((cit) => (
                  <div
                    key={cit.segmentId}
                    className="py-4 first:pt-1 last:pb-1 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="font-semibold text-slate-200">
                          {cit.speaker}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{cit.meetingTitle}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          Match {(cit.similarity * 100).toFixed(0)}%
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onJumpToCitation(cit.meetingId, cit.seconds)
                        }
                        className="inline-flex items-center gap-1 font-mono text-xs tabular-nums text-indigo-400 hover:text-indigo-300 hover:underline whitespace-nowrap"
                      >
                        Jump to {cit.timestamp}
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="text-sm text-slate-300 leading-relaxed">
                      “{cit.text}”
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
