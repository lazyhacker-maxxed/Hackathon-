import 'dotenv/config';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import { createSupabaseRouter } from './server/supabase-runtime.ts';
import express, { type Request, type Response } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  UPLOADS_DIR,
  createMeetingRecord,
  createTaskRecord,
  deleteMeetingRecord,
  deleteTaskRecord,
  getMeeting,
  getMeetingDetail,
  getSearchableSegments,
  insertTranscriptSegments,
  listAllTasks,
  listMeetings,
  replaceMeetingInsights,
  seedDemoMeetingIfNeeded,
  updateMeetingMeta,
  updateQuestionResolved,
  updateSegmentEmbedding,
  updateTaskRecord,
} from './server/db.ts';
import {
  analyzeMeetingTranscript,
  embedTexts,
  formatSecondsToTimestamp,
  semanticSearchMeetings,
  transcribeAudioBuffer,
} from './server/gemini.ts';
import type {
  DeadlineStatus,
  TaskPriority,
  TaskStatus,
  WsBroadcastEvent,
} from './src/types.ts';

const PORT = Number(process.env.PORT || 3000);

// Seed realistic sample meeting on first boot
seedDemoMeetingIfNeeded(false);

const app = express();
app.use(express.json({ limit: '10mb' }));

// Production mode uses authenticated Supabase APIs. SQLite routes below remain the explicitly labeled demo fallback.
const supabaseRouter = createSupabaseRouter();
if (supabaseRouter) {
  app.use('/api', supabaseRouter);
  // Never fall through to the legacy SQLite API when production Supabase mode is enabled.
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Unknown EchoMind API route.' });
  });
}

// Allowed audio MIME types and extensions
const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.webm',
  '.m4a',
  '.ogg',
  '.aac',
  '.flac',
  '.mp4',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (
      file.mimetype.startsWith('audio/') ||
      file.mimetype === 'video/webm' ||
      file.mimetype === 'application/octet-stream' ||
      ALLOWED_AUDIO_EXTENSIONS.has(ext)
    ) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported file format. Please upload an audio file (MP3, WAV, WebM, M4A, OGG).'));
    }
  },
});

function resolveSafeUploadPath(filename: string): string | null {
  const safeBase = path.basename(filename);
  const resolved = path.resolve(UPLOADS_DIR, safeBase);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

function saveAudioToDisk(buffer: Buffer, originalName: string, mimeType: string): {
  filename: string;
  mimeType: string;
} {
  const extFromName = path.extname(originalName || '').toLowerCase();
  const ext = ALLOWED_AUDIO_EXTENSIONS.has(extFromName)
    ? extFromName
    : mimeType.includes('wav')
      ? '.wav'
      : mimeType.includes('mp3') || mimeType.includes('mpeg')
        ? '.mp3'
        : mimeType.includes('ogg')
          ? '.ogg'
          : '.webm';
  const filename = `${crypto.randomUUID()}${ext}`;
  const fullPath = resolveSafeUploadPath(filename);
  if (!fullPath) {
    throw new Error('Invalid upload storage path.');
  }
  fs.writeFileSync(fullPath, buffer);
  return {
    filename,
    mimeType: mimeType || 'audio/webm',
  };
}

function deleteAudioFromDisk(filename: string | null): void {
  if (!filename) return;
  const fullPath = resolveSafeUploadPath(filename);
  if (fullPath && fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // Ignore cleanup errors
    }
  }
}

function normalizeAudioMimeType(mimeType: string, filename: string): string {
  if (mimeType && mimeType.startsWith('audio/')) return mimeType;
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.mp3':
      return 'audio/mpeg';
    case '.wav':
      return 'audio/wav';
    case '.m4a':
      return 'audio/mp4';
    case '.ogg':
      return 'audio/ogg';
    case '.flac':
      return 'audio/flac';
    default:
      return 'audio/webm';
  }
}

// Broadcast helper for connected dashboard clients
const updateClients = new Set<WebSocket>();

function broadcastEvent(event: WsBroadcastEvent): void {
  const payload = JSON.stringify(event);
  for (const client of updateClients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

// --- REST API Routes ---

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    mode: 'local-demo',
    openAiReady: Boolean(process.env.OPENAI_API_KEY),
    geminiReady: Boolean(process.env.GEMINI_API_KEY),
    hasApiKey: Boolean(process.env.GEMINI_API_KEY),
  });
});

app.get('/api/meetings', (_req: Request, res: Response) => {
  res.json({ meetings: listMeetings() });
});

app.post('/api/meetings/demo', (_req: Request, res: Response) => {
  const demo = seedDemoMeetingIfNeeded(true);
  if (demo) {
    broadcastEvent({ type: 'meeting:created', meetingId: demo.id, payload: demo });
  }
  res.json({ meeting: demo });
});

app.get('/api/meetings/:id', (req: Request, res: Response) => {
  const detail = getMeetingDetail(String(req.params.id));
  if (!detail) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }
  res.json(detail);
});

app.get('/api/meetings/:id/audio', (req: Request, res: Response) => {
  const meeting = getMeeting(String(req.params.id));
  if (!meeting || !meeting.audioFilename) {
    res.status(404).json({ error: 'No audio recording found for this meeting.' });
    return;
  }
  const filePath = resolveSafeUploadPath(meeting.audioFilename);
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Audio file no longer exists on disk.' });
    return;
  }
  res.setHeader('Content-Type', meeting.audioMimeType || 'audio/webm');
  res.sendFile(filePath);
});

app.post('/api/meetings/upload', upload.single('audio'), async (req: Request, res: Response) => {
  const file = req.file;
  const title = String(req.body?.title || '').trim() || 'Uploaded Meeting Recording';
  const consentAccepted = req.body?.consentAccepted === 'true' || req.body?.consentAccepted === true;

  if (!consentAccepted) {
    res.status(400).json({ error: 'Recording & processing consent must be confirmed before uploading.' });
    return;
  }
  if (!file) {
    res.status(400).json({ error: 'Please select an audio file to upload.' });
    return;
  }

  let savedFilename: string | null = null;
  let meetingId: string | null = null;

  try {
    const normalizedMime = normalizeAudioMimeType(file.mimetype, file.originalname);
    const saved = saveAudioToDisk(file.buffer, file.originalname, normalizedMime);
    savedFilename = saved.filename;

    const meeting = createMeetingRecord({
      title,
      sourceType: 'upload',
      status: 'processing',
      audioFilename: saved.filename,
      audioMimeType: saved.mimeType,
      consentAcceptedAt: new Date().toISOString(),
    });
    meetingId = meeting.id;
    broadcastEvent({ type: 'meeting:created', meetingId: meeting.id, payload: meeting });

    // 1. Speech-to-text transcription with timestamps & speaker labels
    const transcription = await transcribeAudioBuffer(file.buffer, normalizedMime, (['auto','en','hi'].includes(String(req.body?.language)) ? String(req.body.language) : 'auto') as 'auto' | 'en' | 'hi');

    const insertedSegments = insertTranscriptSegments(
      meeting.id,
      transcription.segments.map((seg, idx) => ({
        speaker: seg.speaker,
        timestamp: seg.timestamp,
        seconds: seg.seconds,
        text: seg.text,
        seq: idx + 1,
      }))
    );

    // 2. Grounded LLM analysis (summary, decisions, tasks, unresolved questions)
    const insights = await analyzeMeetingTranscript(
      insertedSegments.map((s) => ({
        speaker: s.speaker,
        timestamp: s.timestamp,
        seconds: s.seconds,
        text: s.text,
      })),
      title
    );

    replaceMeetingInsights(meeting.id, insights);

    // 3. Generate semantic embeddings for every transcript segment
    try {
      const vectors = await embedTexts(
        insertedSegments.map((s) => `[${title}] ${s.speaker}: ${s.text}`)
      );
      insertedSegments.forEach((seg, idx) => {
        if (vectors[idx] && vectors[idx].length > 0) {
          updateSegmentEmbedding(seg.id, vectors[idx]);
        }
      });
    } catch (embedErr) {
      console.warn('Initial embedding indexing deferred:', embedErr);
    }

    const deleteAudioAfterProcessing = req.body?.deleteAudioAfterProcessing === 'true';
    if (deleteAudioAfterProcessing && savedFilename) {
      deleteAudioFromDisk(savedFilename);
      updateMeetingMeta(meeting.id, { audioFilename: null, audioMimeType: null });
    }
    updateMeetingMeta(meeting.id, {
      status: 'ready',
      durationSeconds: transcription.durationEstimate,
      errorMessage: null,
    });

    const detail = getMeetingDetail(meeting.id);
    broadcastEvent({ type: 'meeting:updated', meetingId: meeting.id, payload: detail?.meeting });
    res.status(201).json(detail);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Audio processing failed.';
    if (meetingId) {
      updateMeetingMeta(meetingId, { status: 'error', errorMessage: message });
      broadcastEvent({ type: 'meeting:updated', meetingId });
    } else if (savedFilename) {
      deleteAudioFromDisk(savedFilename);
    }
    res.status(500).json({ error: message });
  }
});

app.post('/api/meetings/live/start', (req: Request, res: Response) => {
  const title = String(req.body?.title || '').trim() || 'Live Meeting Session';
  const consentAccepted = Boolean(req.body?.consentAccepted);

  if (!consentAccepted) {
    res.status(400).json({ error: 'Participant recording consent is required before starting live capture.' });
    return;
  }

  const meeting = createMeetingRecord({
    title,
    sourceType: 'live',
    status: 'recording',
    consentAcceptedAt: new Date().toISOString(),
  });
  broadcastEvent({ type: 'meeting:created', meetingId: meeting.id, payload: meeting });
  res.status(201).json({ meeting });
});

app.post('/api/meetings/:id/live/finalize', upload.single('audio'), async (req: Request, res: Response) => {
  const meetingId = String(req.params.id);
  const existing = getMeetingDetail(meetingId);
  if (!existing) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }

  const durationSeconds = Number.parseInt(String(req.body?.durationSeconds || '0'), 10) || existing.meeting.durationSeconds;
  const titleOverride = String(req.body?.title || '').trim();

  try {
    let audioFilename = existing.meeting.audioFilename;
    let audioMimeType = existing.meeting.audioMimeType;

    if (req.file) {
      const normalizedMime = normalizeAudioMimeType(req.file.mimetype, req.file.originalname);
      const saved = saveAudioToDisk(req.file.buffer, req.file.originalname, normalizedMime);
      audioFilename = saved.filename;
      audioMimeType = saved.mimeType;
    }

    updateMeetingMeta(meetingId, {
      title: titleOverride || existing.meeting.title,
      status: 'processing',
      durationSeconds,
      audioFilename,
      audioMimeType,
    });
    broadcastEvent({ type: 'meeting:updated', meetingId });

    let segments = getMeetingDetail(meetingId)?.segments ?? [];

    // If live streaming transcription yielded no finalized segments but we have audio, run fallback transcription
    if (segments.length === 0 && req.file) {
      const normalizedMime = normalizeAudioMimeType(req.file.mimetype, req.file.originalname);
      const transcription = await transcribeAudioBuffer(req.file.buffer, normalizedMime, 'auto');
      segments = insertTranscriptSegments(
        meetingId,
        transcription.segments.map((seg, idx) => ({
          speaker: seg.speaker,
          timestamp: seg.timestamp,
          seconds: seg.seconds,
          text: seg.text,
          seq: idx + 1,
        }))
      );
    }

    if (segments.length > 0) {
      const finalTitle = titleOverride || existing.meeting.title;
      const insights = await analyzeMeetingTranscript(
        segments.map((s) => ({
          speaker: s.speaker,
          timestamp: s.timestamp,
          seconds: s.seconds,
          text: s.text,
        })),
        finalTitle
      );
      replaceMeetingInsights(meetingId, insights);

      try {
        const vectors = await embedTexts(
          segments.map((s) => `[${finalTitle}] ${s.speaker}: ${s.text}`)
        );
        segments.forEach((seg, idx) => {
          if (vectors[idx] && vectors[idx].length > 0) {
            updateSegmentEmbedding(seg.id, vectors[idx]);
          }
        });
      } catch (embedErr) {
        console.warn('Live finalization embedding warning:', embedErr);
      }
    }

    updateMeetingMeta(meetingId, { status: 'ready', errorMessage: null });
    const detail = getMeetingDetail(meetingId);
    broadcastEvent({ type: 'meeting:updated', meetingId, payload: detail?.meeting });
    res.json(detail);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to finalize live meeting.';
    updateMeetingMeta(meetingId, { status: 'error', errorMessage: message });
    broadcastEvent({ type: 'meeting:updated', meetingId });
    res.status(500).json({ error: message });
  }
});

app.post('/api/meetings/:id/reanalyze', async (req: Request, res: Response) => {
  const meetingId = String(req.params.id);
  const detail = getMeetingDetail(meetingId);
  if (!detail) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }

  try {
    const insights = await analyzeMeetingTranscript(
      detail.segments.map((s) => ({
        speaker: s.speaker,
        timestamp: s.timestamp,
        seconds: s.seconds,
        text: s.text,
      })),
      detail.meeting.title
    );
    replaceMeetingInsights(meetingId, insights);
    const updated = getMeetingDetail(meetingId);
    broadcastEvent({ type: 'insights:updated', meetingId, payload: updated });
    res.json(updated);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Re-analysis failed.';
    res.status(500).json({ error: message });
  }
});

app.delete('/api/meetings/:id', (req: Request, res: Response) => {
  const meetingId = String(req.params.id);
  const { deleted, audioFilename } = deleteMeetingRecord(meetingId);
  if (!deleted) {
    res.status(404).json({ error: 'Meeting not found.' });
    return;
  }
  deleteAudioFromDisk(audioFilename);
  broadcastEvent({ type: 'meeting:deleted', meetingId });
  res.json({ deleted: true, id: meetingId });
});

// --- Action Items API ---

app.get('/api/tasks', (_req: Request, res: Response) => {
  res.json({ tasks: listAllTasks() });
});

app.post('/api/tasks', (req: Request, res: Response) => {
  const { meetingId, title, owner, deadline, deadlineStatus, priority, status } = req.body ?? {};
  if (!meetingId || !String(title || '').trim()) {
    res.status(400).json({ error: 'meetingId and task title are required.' });
    return;
  }

  const task = createTaskRecord({
    meetingId: String(meetingId),
    title: String(title).trim(),
    owner: String(owner || 'Unassigned').trim() || 'Unassigned',
    deadline: deadline ? String(deadline).trim() : null,
    deadlineStatus: (deadlineStatus as DeadlineStatus) || (deadline ? 'explicit' : 'none'),
    priority: (priority as TaskPriority) || 'Medium',
    status: (status as TaskStatus) || 'Pending',
  });

  if (!task) {
    res.status(404).json({ error: 'Target meeting not found.' });
    return;
  }

  broadcastEvent({ type: 'task:created', meetingId: task.meetingId, payload: task });
  res.status(201).json({ task });
});

app.patch('/api/tasks/:id', (req: Request, res: Response) => {
  const taskId = String(req.params.id);
  const { title, owner, deadline, deadlineStatus, priority, status, uncertaintyNote } = req.body ?? {};

  const validStatuses = new Set(['Pending', 'In Progress', 'Completed']);
  const validPriorities = new Set(['Low', 'Medium', 'High', 'Urgent']);
  const validDeadlineStatuses = new Set(['explicit', 'uncertain', 'none']);

  if (status !== undefined && !validStatuses.has(status)) {
    res.status(400).json({ error: 'Invalid task status.' });
    return;
  }
  if (priority !== undefined && !validPriorities.has(priority)) {
    res.status(400).json({ error: 'Invalid priority.' });
    return;
  }
  if (deadlineStatus !== undefined && !validDeadlineStatuses.has(deadlineStatus)) {
    res.status(400).json({ error: 'Invalid deadlineStatus.' });
    return;
  }

  const updated = updateTaskRecord(taskId, {
    title: title !== undefined ? String(title).trim() : undefined,
    owner: owner !== undefined ? String(owner).trim() || 'Unassigned' : undefined,
    deadline: deadline !== undefined ? (deadline ? String(deadline).trim() : null) : undefined,
    deadlineStatus: deadlineStatus as DeadlineStatus | undefined,
    priority: priority as TaskPriority | undefined,
    status: status as TaskStatus | undefined,
    uncertaintyNote: uncertaintyNote !== undefined ? String(uncertaintyNote) : undefined,
  });

  if (!updated) {
    res.status(404).json({ error: 'Action item not found.' });
    return;
  }

  broadcastEvent({ type: 'task:updated', meetingId: updated.meetingId, payload: updated });
  res.json({ task: updated });
});

app.delete('/api/tasks/:id', (req: Request, res: Response) => {
  const taskId = String(req.params.id);
  const deleted = deleteTaskRecord(taskId);
  if (!deleted) {
    res.status(404).json({ error: 'Action item not found.' });
    return;
  }
  broadcastEvent({ type: 'task:deleted', payload: { id: taskId } });
  res.json({ deleted: true, id: taskId });
});

app.patch('/api/questions/:id', (req: Request, res: Response) => {
  const qId = String(req.params.id);
  const resolved = Boolean(req.body?.resolved);
  const updated = updateQuestionResolved(qId, resolved);
  if (!updated) {
    res.status(404).json({ error: 'Question not found.' });
    return;
  }
  broadcastEvent({ type: 'question:updated', meetingId: updated.meetingId, payload: updated });
  res.json({ question: updated });
});

// --- Natural-Language Semantic Search API ---

app.post('/api/search', async (req: Request, res: Response) => {
  const query = String(req.body?.query || '').trim();
  const meetingId = req.body?.meetingId ? String(req.body.meetingId) : undefined;

  if (!query) {
    res.status(400).json({ error: 'Search query is required.' });
    return;
  }

  try {
    const candidates = getSearchableSegments(meetingId);
    const result = await semanticSearchMeetings(query, candidates, (segId, vec) => {
      updateSegmentEmbedding(segId, vec);
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Semantic search failed.';
    res.status(500).json({ error: message });
  }
});

// --- Multer / Express Error Handler ---
app.use((err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
  res.status(400).json({ error: err.message || 'Invalid request.' });
});

// --- HTTP + WebSocket Server Setup ---

const server = http.createServer(app);
const updatesWss = new WebSocketServer({ noServer: true });
const liveMeetingWss = new WebSocketServer({ noServer: true });

updatesWss.on('connection', (ws) => {
  updateClients.add(ws);
  ws.on('close', () => {
    updateClients.delete(ws);
  });
});

liveMeetingWss.on('connection', async (clientWs, req) => {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    clientWs.send(JSON.stringify({ type: 'live_notice', message: 'Secure capture mode: your browser records locally and sends the recording to Whisper when you stop.' }));
    clientWs.on('message', () => {});
    return;
  }
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const meetingId = url.searchParams.get('meetingId') || '';

  if (!meetingId || !getMeeting(meetingId)) {
    clientWs.send(JSON.stringify({ type: 'error', message: 'Valid meetingId is required.' }));
    clientWs.close();
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    clientWs.send(
      JSON.stringify({
        type: 'error',
        message: 'GEMINI_API_KEY is missing. Configure it in Settings > Secrets.',
      })
    );
    clientWs.close();
    return;
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const startedAt = Date.now();
  let currentSpeaker = 'Speaker 1';
  let seqCounter = (getMeetingDetail(meetingId)?.segments.length ?? 0) + 1;
  let unanalyzedCount = 0;
  let analyzingNow = false;
  let liveSession: Awaited<ReturnType<typeof ai.live.connect>> | null = null;
  let closed = false;

  const runLiveAnalysis = async () => {
    if (analyzingNow || closed) return;
    analyzingNow = true;
    try {
      const detail = getMeetingDetail(meetingId);
      if (!detail || detail.segments.length === 0) return;
      const elapsed = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
      updateMeetingMeta(meetingId, { durationSeconds: elapsed });

      const insights = await analyzeMeetingTranscript(
        detail.segments.map((s) => ({
          speaker: s.speaker,
          timestamp: s.timestamp,
          seconds: s.seconds,
          text: s.text,
        })),
        detail.meeting.title
      );
      replaceMeetingInsights(meetingId, insights);
      const updated = getMeetingDetail(meetingId);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ type: 'insights', detail: updated }));
      }
      broadcastEvent({ type: 'insights:updated', meetingId, payload: updated });
    } catch (err) {
      console.warn('Live incremental analysis error:', err);
    } finally {
      analyzingNow = false;
    }
  };

  const commitFinalSegment = async (speaker: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const timestamp = formatSecondsToTimestamp(elapsedSec);
    const [inserted] = insertTranscriptSegments(meetingId, [
      {
        speaker,
        timestamp,
        seconds: elapsedSec,
        text: trimmed,
        seq: seqCounter++,
      },
    ]);
    updateMeetingMeta(meetingId, { durationSeconds: elapsedSec });

    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify({ type: 'transcript:final', segment: inserted }));
    }
    broadcastEvent({ type: 'transcript:segment', meetingId, payload: inserted });

    // Trigger incremental AI insights update every 2 finalized turns
    unanalyzedCount += 1;
    if (unanalyzedCount >= 2) {
      unanalyzedCount = 0;
      void runLiveAnalysis();
    }
  };

  try {
    liveSession = await ai.live.connect({
      model: 'gemini-3.5-transcribe-live',
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {},
      },
      callbacks: {
        onopen: () => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: 'ready' }));
          }
        },
        onmessage: (message: LiveServerMessage) => {
          const content = message.serverContent;
          if (content?.interimInputTranscription?.text) {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  type: 'transcript:interim',
                  speaker: currentSpeaker,
                  text: content.interimInputTranscription.text,
                })
              );
            }
          }
          if (content?.inputTranscription?.text) {
            void commitFinalSegment(currentSpeaker, content.inputTranscription.text);
          }
        },
        onerror: (err: unknown) => {
          console.error('Gemini Live transcription error:', err);
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(
              JSON.stringify({
                type: 'live_notice',
                message:
                  'Live streaming transcription paused; audio recording continues locally and will transcribe on stop.',
              })
            );
          }
        },
      },
    });
  } catch (err) {
    console.warn('Could not open gemini-3.5-transcribe-live session:', err);
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          type: 'live_notice',
          message:
            'Live streaming connection unavailable; recording locally and will transcribe upon stopping.',
        })
      );
    }
  }

  clientWs.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as {
        type: string;
        data?: string;
        speaker?: string;
        text?: string;
      };
      if (msg.type === 'speaker' && msg.speaker?.trim()) {
        currentSpeaker = msg.speaker.trim();
      } else if (msg.type === 'audio' && msg.data && liveSession) {
        liveSession.sendRealtimeInput({
          audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
        });
      } else if (msg.type === 'manual_note' && msg.text?.trim()) {
        void commitFinalSegment(msg.speaker?.trim() || currentSpeaker, msg.text);
      } else if (msg.type === 'analyze_now') {
        void runLiveAnalysis();
      }
    } catch {
      // Ignore malformed client message
    }
  });

  clientWs.on('close', () => {
    closed = true;
    try {
      liveSession?.close();
    } catch {
      // Ignore close error
    }
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (url.pathname === '/ws/updates') {
        updatesWss.handleUpgrade(request, socket, head, (ws) => {
          updatesWss.emit('connection', ws, request);
        });
      } else if (url.pathname === '/ws/live-meeting') {
        liveMeetingWss.handleUpgrade(request, socket, head, (ws) => {
          liveMeetingWss.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });

    server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (url.pathname === '/ws/updates') {
        updatesWss.handleUpgrade(request, socket, head, (ws) => {
          updatesWss.emit('connection', ws, request);
        });
      } else if (url.pathname === '/ws/live-meeting') {
        liveMeetingWss.handleUpgrade(request, socket, head, (ws) => {
          liveMeetingWss.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`EchoMind server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start EchoMind server:', err);
  process.exit(1);
});
