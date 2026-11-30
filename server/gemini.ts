import { GoogleGenAI, Type } from '@google/genai';
import type {
  DeadlineStatus,
  DecisionConfidence,
  SearchCitation,
  SearchResponse,
  TaskPriority,
} from '../src/types.ts';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please check your environment secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractReadableErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed?.error?.message) return parsed.error.message;
  } catch {
    // Not raw JSON
  }
  return raw;
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = extractReadableErrorMessage(err).toLowerCase();
      const isTransient =
        msg.includes('503') ||
        msg.includes('unavailable') ||
        msg.includes('high demand') ||
        msg.includes('429') ||
        msg.includes('rate') ||
        msg.includes('timeout');
      if (!isTransient || attempt === maxAttempts) {
        throw new Error(extractReadableErrorMessage(err));
      }
      const delayMs = attempt === 1 ? 800 : 1800;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new Error(extractReadableErrorMessage(lastErr));
}

export function formatSecondsToTimestamp(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function parseTimestampToSeconds(ts: string): number {
  const parts = ts.trim().split(':').map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

export interface ParsedSegment {
  speaker: string;
  timestamp: string;
  seconds: number;
  text: string;
}

export async function transcribeAudioBuffer(
  audioBuffer: Buffer,
  mimeType: string,
  language: 'auto' | 'en' | 'hi' = 'auto'
): Promise<{ rawText: string; segments: ParsedSegment[]; durationEstimate: number }> {
  const ai = getAiClient();
  const base64Audio = audioBuffer.toString('base64');

  const response = await withRetry(() =>
    ai.models.generateContent({
      model: process.env.GEMINI_TRANSCRIPTION_MODEL || process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: mimeType || 'audio/webm',
              data: base64Audio,
            },
          },
          {
            text:
              'Transcribe this meeting audio verbatim. ' + (language === 'hi' ? 'The spoken language is Hindi: use Devanagari script, retaining English product names and technical expressions naturally. ' : language === 'en' ? 'The spoken language is English. ' : 'Automatically detect English, Hindi, or mixed Hinglish. Use Devanagari for Hindi words and preserve English terms as spoken. ') + 'Format every speaker turn on its own line starting with a [MM:SS] timestamp and speaker label, like:\n' +
              '[00:05] Speaker 1: Hello everyone, let us begin.\n' +
              '[00:18] Speaker 2: Sounds good.\n' +
              'Use actual names if speakers introduce or address each other clearly; otherwise use Speaker 1, Speaker 2, etc. Do not summarize or skip spoken words.',
          },
        ],
      },
    })
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('Transcription returned empty text from the audio file.');
  }

  let segments = parseTranscriptLines(rawText);

  // If the transcription model returned unformatted prose without timestamps/speakers,
  // segment it cleanly using gemini-4-hydrogen without altering spoken content.
  if (segments.length === 0) {
    segments = await normalizeTranscriptWithLLM(rawText);
  }

  const maxSec = segments.reduce((max, s) => Math.max(max, s.seconds), 0);
  return {
    rawText,
    segments,
    durationEstimate: maxSec > 0 ? maxSec + 10 : Math.max(15, segments.length * 12),
  };
}

export function parseTranscriptLines(rawText: string): ParsedSegment[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed: ParsedSegment[] = [];
  const lineRegex = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*([^:\n]{1,48}):\s*(.+)$/;
  const speakerOnlyRegex = /^([^:\n]{2,40}):\s*(.+)$/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(lineRegex);
    if (match) {
      const ts = match[1].length === 4 ? `0${match[1]}` : match[1];
      parsed.push({
        timestamp: ts,
        seconds: parseTimestampToSeconds(ts),
        speaker: match[2].trim(),
        text: match[3].trim(),
      });
      continue;
    }

    const spMatch = line.match(speakerOnlyRegex);
    if (spMatch) {
      const sec = parsed.length * 12;
      parsed.push({
        timestamp: formatSecondsToTimestamp(sec),
        seconds: sec,
        speaker: spMatch[1].trim(),
        text: spMatch[2].trim(),
      });
    }
  }

  return parsed;
}

async function normalizeTranscriptWithLLM(rawText: string): Promise<ParsedSegment[]> {
  const ai = getAiClient();
  const response = await withRetry(() =>
    ai.models.generateContent({
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      contents: `Split this verbatim transcript into sequential speaker turns with approximate [MM:SS] timestamps while preserving the exact words.\n\nTranscript:\n${rawText}`,
      config: {
        systemInstruction:
          'You convert raw transcripts into structured speaker segments without inventing words or changing meaning.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              speaker: { type: Type.STRING },
              timestamp: { type: Type.STRING },
              text: { type: Type.STRING },
            },
            required: ['speaker', 'timestamp', 'text'],
          },
        },
      },
    })
  );

  try {
    const arr = JSON.parse((response.text ?? '[]').trim()) as Array<{
      speaker: string;
      timestamp: string;
      text: string;
    }>;
    if (Array.isArray(arr) && arr.length > 0) {
      return arr.map((item, idx) => {
        const secs = parseTimestampToSeconds(item.timestamp) || idx * 10;
        return {
          speaker: item.speaker || 'Speaker 1',
          timestamp: formatSecondsToTimestamp(secs),
          seconds: secs,
          text: item.text,
        };
      });
    }
  } catch {
    // Fallback single segment
  }

  return [
    {
      speaker: 'Speaker 1',
      timestamp: '00:00',
      seconds: 0,
      text: rawText,
    },
  ];
}

export interface AnalyzedInsights {
  summary: string;
  participants: string[];
  decisions: Array<{
    text: string;
    timestamp: string;
    seconds: number;
    confidence: DecisionConfidence;
    sourceQuote: string;
  }>;
  tasks: Array<{
    title: string;
    owner: string;
    deadline: string | null;
    deadlineStatus: DeadlineStatus;
    priority: TaskPriority;
    timestamp: string;
    seconds: number;
    sourceQuote: string;
    uncertaintyNote: string;
  }>;
  questions: Array<{
    question: string;
    askedBy: string;
    timestamp: string;
    seconds: number;
    context: string;
  }>;
}

export async function analyzeMeetingTranscript(
  segments: Array<{ speaker: string; timestamp: string; seconds: number; text: string }>,
  meetingTitle?: string
): Promise<AnalyzedInsights> {
  if (segments.length === 0) {
    return {
      summary: 'No spoken content has been captured yet.',
      participants: [],
      decisions: [],
      tasks: [],
      questions: [],
    };
  }

  const ai = getAiClient();
  const formattedTranscript = segments
    .map((s) => `[${s.timestamp}] ${s.speaker}: ${s.text}`)
    .join('\n');

  const todayIso = new Date().toISOString().slice(0, 10);

  const response = await withRetry(() =>
    ai.models.generateContent({
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      contents: `Meeting Title: ${meetingTitle ?? 'Untitled Meeting'}\nCurrent Date Reference: ${todayIso}\n\nVerbatim Transcript:\n${formattedTranscript}`,
      config: {
        systemInstruction:
          'You are EchoMind, a precision multilingual meeting intelligence engine. Analyze ONLY the provided verbatim transcript. Understand Hindi written in Devanagari, English, and natural Hindi-English code-switching (Hinglish). Preserve speaker names and English technical terms.\n' +
          'CRITICAL GROUNDING RULES:\n' +
          '1. NEVER invent task owners, deadlines, or decisions that were not spoken in the transcript.\n' +
          '2. If a task was mentioned without a clear, unambiguous assignee, set owner to "Unassigned" and explain in uncertaintyNote.\n' +
          '3. If a deadline was not explicitly stated, set deadline to "" and deadlineStatus to "none". If a deadline is vague (e.g., "soon", "next week sometime"), put that exact phrase in deadline and set deadlineStatus to "uncertain". Only use "explicit" when a specific date, day, or time is clearly committed.\n' +
          '4. For decisions, set confidence to "confirmed" only when speakers clearly agreed; set confidence to "uncertain" if tentative, conditional, or deferred.\n' +
          '5. Always cite the exact transcript timestamp ("MM:SS") and a brief verbatim sourceQuote from the transcript.\n' +
          '6. Extract unresolved questions or open blockers that were raised without a conclusive answer.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: {
              type: Type.STRING,
              description: 'Concise 2-4 sentence factual summary grounded strictly in the transcript.',
            },
            participants: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Distinct speaker names or labels present in the transcript.',
            },
            decisions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING },
                  timestamp: { type: Type.STRING },
                  confidence: {
                    type: Type.STRING,
                    description: 'Must be "confirmed" or "uncertain".',
                  },
                  sourceQuote: { type: Type.STRING },
                },
                required: ['text', 'timestamp', 'confidence', 'sourceQuote'],
              },
            },
            tasks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  owner: {
                    type: Type.STRING,
                    description: 'Exact participant name/label who agreed or was assigned, or "Unassigned" if unclear.',
                  },
                  deadline: {
                    type: Type.STRING,
                    description: 'Explicit date/day/time or exact vague phrase, or empty string if none mentioned.',
                  },
                  deadlineStatus: {
                    type: Type.STRING,
                    description: 'Must be "explicit", "uncertain", or "none".',
                  },
                  priority: {
                    type: Type.STRING,
                    description: 'Must be "Low", "Medium", "High", or "Urgent".',
                  },
                  timestamp: { type: Type.STRING },
                  sourceQuote: { type: Type.STRING },
                  uncertaintyNote: { type: Type.STRING },
                },
                required: [
                  'title',
                  'owner',
                  'deadline',
                  'deadlineStatus',
                  'priority',
                  'timestamp',
                  'sourceQuote',
                  'uncertaintyNote',
                ],
              },
            },
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  question: { type: Type.STRING },
                  askedBy: { type: Type.STRING },
                  timestamp: { type: Type.STRING },
                  context: { type: Type.STRING },
                },
                required: ['question', 'askedBy', 'timestamp', 'context'],
              },
            },
          },
          required: ['summary', 'participants', 'decisions', 'tasks', 'questions'],
        },
      },
    })
  );

  const raw = (response.text ?? '{}').trim();
  const parsed = JSON.parse(raw) as {
    summary?: string;
    participants?: string[];
    decisions?: Array<{
      text: string;
      timestamp: string;
      confidence: string;
      sourceQuote: string;
    }>;
    tasks?: Array<{
      title: string;
      owner: string;
      deadline: string;
      deadlineStatus: string;
      priority: string;
      timestamp: string;
      sourceQuote: string;
      uncertaintyNote: string;
    }>;
    questions?: Array<{
      question: string;
      askedBy: string;
      timestamp: string;
      context: string;
    }>;
  };

  const uniqueSpeakers = Array.from(
    new Set(
      (parsed.participants && parsed.participants.length > 0
        ? parsed.participants
        : segments.map((s) => s.speaker)
      ).filter(Boolean)
    )
  );

  const validConfidence = (v: string): DecisionConfidence =>
    v === 'uncertain' ? 'uncertain' : 'confirmed';

  const validDeadlineStatus = (v: string): DeadlineStatus => {
    if (v === 'explicit' || v === 'uncertain' || v === 'none') return v;
    return 'none';
  };

  const validPriority = (v: string): TaskPriority => {
    if (v === 'Low' || v === 'Medium' || v === 'High' || v === 'Urgent') return v;
    return 'Medium';
  };

  return {
    summary: parsed.summary || 'Transcript analyzed.',
    participants: uniqueSpeakers,
    decisions: (parsed.decisions ?? []).map((d) => ({
      text: d.text,
      timestamp: d.timestamp || '00:00',
      seconds: parseTimestampToSeconds(d.timestamp || '00:00'),
      confidence: validConfidence(d.confidence),
      sourceQuote: d.sourceQuote || '',
    })),
    tasks: (parsed.tasks ?? []).map((t) => {
      const ds = validDeadlineStatus(t.deadlineStatus);
      return {
        title: t.title,
        owner: t.owner && t.owner.trim() ? t.owner.trim() : 'Unassigned',
        deadline: ds === 'none' || !t.deadline?.trim() ? null : t.deadline.trim(),
        deadlineStatus: ds,
        priority: validPriority(t.priority),
        timestamp: t.timestamp || '00:00',
        seconds: parseTimestampToSeconds(t.timestamp || '00:00'),
        sourceQuote: t.sourceQuote || '',
        uncertaintyNote: t.uncertaintyNote || '',
      };
    }),
    questions: (parsed.questions ?? []).map((q) => ({
      question: q.question,
      askedBy: q.askedBy || 'Unknown',
      timestamp: q.timestamp || '00:00',
      seconds: parseTimestampToSeconds(q.timestamp || '00:00'),
      context: q.context || '',
    })),
  };
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const ai = getAiClient();
  const result = await withRetry(() =>
    ai.models.embedContent({
      model: process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-2',
      contents: texts,
    })
  );

  const embeddings = result.embeddings ?? [];
  return embeddings.map((e) => e.values ?? []);
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export async function semanticSearchMeetings(
  query: string,
  candidates: Array<{
    segmentId: string;
    meetingId: string;
    meetingTitle: string;
    speaker: string;
    timestamp: string;
    seconds: number;
    text: string;
    embedding: number[] | null;
  }>,
  onSaveEmbedding: (segmentId: string, embedding: number[]) => void | Promise<void>,
  answerLanguage: 'auto' | 'en' | 'hi' = 'auto'
): Promise<SearchResponse> {
  if (candidates.length === 0) {
    return {
      query,
      answer: 'There are no transcribed meetings available to search yet.',
      uncertaintyNote: 'Upload an audio file, record a meeting, or load the sample meeting first.',
      citations: [],
      searchedSegmentsCount: 0,
    };
  }

  // Explicit local demo fallback: lexical evidence retrieval only. No AI-generated facts.
  // Unicode tokenization and common Hindi/English equivalents support demo search.
  if (!process.env.GEMINI_API_KEY) {
    const stop = new Set(['who','will','the','a','an','is','are','was','were','what','which','to','for','by','on','at','तक','कौन','किसे','को','का','की','के','है','हैं','क्या','करना','सा']);
    const aliases: Record<string, string[]> = {
      'प्रेजेंटेशन': ['presentation','deck','प्रस्तुति'],
      'बुधवार': ['wednesday','wed'],
      'काम': ['task','work'],
      'पूरा': ['complete','finish','ready','deliver'],
      'बनानी': ['prepare','make','create'],
      'जिम्मेदारी': ['owner','responsible','assigned'],
      'डेडलाइन': ['deadline','due'],
      'निर्णय': ['decision','decided'],
    };
    const tokens = (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((token) => !stop.has(token));
    const expanded = Array.from(new Set(tokens.flatMap((token) => [token, ...(aliases[token] || [])])));
    const scored = candidates.map((candidate) => {
      const haystack = (candidate.speaker + ' ' + candidate.text + ' ' + candidate.meetingTitle).toLowerCase();
      const hits = expanded.filter((term) => haystack.includes(term));
      const score = expanded.length ? hits.length / expanded.length : 0;
      return {
        segmentId: candidate.segmentId, meetingId: candidate.meetingId,
        meetingTitle: candidate.meetingTitle, speaker: candidate.speaker,
        timestamp: candidate.timestamp, seconds: candidate.seconds, text: candidate.text,
        similarity: Number(score.toFixed(4)),
      };
    }).sort((a, b) => b.similarity - a.similarity);
    const citations = scored.filter((item) => item.similarity > 0).slice(0, 6);
    const isHindi = answerLanguage === 'hi' || (answerLanguage === 'auto' && /[\u0900-\u097F]/.test(query));
    const evidence = citations.slice(0, 3).map((item) =>
      item.meetingTitle + ' · ' + item.timestamp + ' · ' + item.speaker + ': “' + item.text + '”'
    ).join('\n');
    const answer = citations.length
      ? (isHindi ? 'डेमो मीटिंग में मिला प्रासंगिक साक्ष्य:\n' + evidence : 'Relevant evidence in your demo meetings:\n' + evidence)
      : (isHindi ? 'सहेजी गई डेमो मीटिंग्स में इस प्रश्न का स्पष्ट उत्तर नहीं मिला।' : 'I could not find clear evidence for this question in the saved demo meetings.');
    return {
      query, answer,
      uncertaintyNote: citations.length
        ? 'Demo mode uses transcript keyword matching, not AI semantic reasoning. Verify the cited original transcript before relying on the result.'
        : 'No matching transcript evidence was found. No owner or deadline has been inferred.',
      citations, searchedSegmentsCount: candidates.length,
    };
  }

  // Ensure all candidate segments have embeddings computed via Gemini embeddings
  const missing = candidates.filter((c) => !c.embedding || c.embedding.length === 0);
  if (missing.length > 0) {
    // Batch embed in chunks of 20
    for (let i = 0; i < missing.length; i += 20) {
      const batch = missing.slice(i, i + 20);
      const vectors = await embedTexts(
        batch.map((b) => `[${b.meetingTitle}] ${b.speaker}: ${b.text}`)
      );
      for (let idx = 0; idx < batch.length; idx++) {
        const item = batch[idx];
        if (vectors[idx] && vectors[idx].length > 0) {
          item.embedding = vectors[idx];
          await onSaveEmbedding(item.segmentId, vectors[idx]);
        }
      }
    }
  }

  const [queryVec] = await embedTexts([query]);
  const queryTerms = (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter((t) => t.length > 1);

  const scored: SearchCitation[] = candidates
    .map((c) => {
      const vecSim = c.embedding && queryVec ? cosineSimilarity(queryVec, c.embedding) : 0;
      const hay = `${c.speaker} ${c.text} ${c.meetingTitle}`.toLowerCase();
      const lexicalHits = queryTerms.filter((t) => hay.includes(t)).length;
      const lexicalBoost =
        queryTerms.length > 0 ? (lexicalHits / queryTerms.length) * 0.12 : 0;
      return {
        segmentId: c.segmentId,
        meetingId: c.meetingId,
        meetingTitle: c.meetingTitle,
        speaker: c.speaker,
        timestamp: c.timestamp,
        seconds: c.seconds,
        text: c.text,
        similarity: Number((vecSim + lexicalBoost).toFixed(4)),
      };
    })
    .sort((a, b) => b.similarity - a.similarity);

  const topCitations = scored.slice(0, 6);
  const contextText = topCitations
    .map(
      (c, idx) =>
        `Source ${idx + 1} | Meeting: "${c.meetingTitle}" | [${c.timestamp}] ${c.speaker}: "${c.text}"`
    )
    .join('\n');

  const ai = getAiClient();
  const synthesis = await withRetry(() =>
    ai.models.generateContent({
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      contents: `User Question: ${query}\nAnswer language: ${answerLanguage === 'hi' ? 'Hindi' : answerLanguage === 'en' ? 'English' : 'match the language of the question'}\n\nRetrieved Transcript Excerpts (ordered by semantic relevance):\n${contextText}`,
      config: {
        systemInstruction:
          'You answer user questions about meetings using ONLY the retrieved transcript excerpts provided. Understand English, Hindi and Hinglish queries even when transcripts use a different language or script. Answer in the requested language. ' +
          'Always reference specific speakers and [MM:SS] timestamps when answering. ' +
          'If the retrieved excerpts do not contain a clear answer, or if ownership/deadlines/decisions are uncertain or unassigned, explicitly state that in uncertaintyNote and in your answer. Never invent facts.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            answer: { type: Type.STRING },
            uncertaintyNote: {
              type: Type.STRING,
              description: 'Optional note if information is missing, uncertain, or unassigned; empty string if clear.',
            },
          },
          required: ['answer', 'uncertaintyNote'],
        },
      },
    })
  );

  const parsed = JSON.parse((synthesis.text ?? '{}').trim()) as {
    answer?: string;
    uncertaintyNote?: string;
  };

  return {
    query,
    answer: parsed.answer || 'No grounded answer could be generated.',
    uncertaintyNote: parsed.uncertaintyNote?.trim() || null,
    citations: topCitations,
    searchedSegmentsCount: candidates.length,
  };
}
