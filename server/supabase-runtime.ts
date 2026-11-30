import { GoogleGenAI } from '@google/genai';
import { createClient } from '@supabase/supabase-js';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import path from 'node:path';
import {
  analyzeMeetingTranscript,
  embedTexts,
  semanticSearchMeetings,
} from './gemini.ts';
import type {
  ActionItem,
  Decision,
  Meeting,
  MeetingDetail,
  SearchResponse,
  TranscriptSegment,
  UnresolvedQuestion,
} from '../src/types.ts';

type LanguageChoice = 'auto' | 'en' | 'hi';
type AuthedRequest = Request & { userId?: string };

const supabaseUrl = process.env.SUPABASE_URL || '';
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || '';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const openAiKey = process.env.OPENAI_API_KEY || '';
const geminiKey = process.env.GEMINI_API_KEY || '';

const supabaseReady = Boolean(supabaseUrl && supabaseAnonKey && serviceRoleKey);
const admin = supabaseReady
  ? createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
  : null;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const allowed = new Set(['.mp3', '.wav', '.webm', '.m4a', '.ogg', '.aac', '.flac', '.mp4']);
    if (file.mimetype.startsWith('audio/') || file.mimetype === 'video/webm' || allowed.has(ext)) {
      callback(null, true);
    } else {
      callback(new Error('Unsupported audio format. Use MP3, WAV, WebM, M4A, OGG or FLAC.'));
    }
  },
});

function requireAdmin(): NonNullable<typeof admin> {
  if (!admin) throw new Error('Supabase server configuration is incomplete.');
  return admin;
}

function formatTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0));
  return String(Math.floor(safe / 60)).padStart(2, '0') + ':' + String(safe % 60).padStart(2, '0');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function authenticate(req: Request, res: Response, next: NextFunction) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    res.status(401).json({ error: 'Sign in to access your private EchoMind workspace.' });
    return;
  }
  try {
    const { data, error } = await requireAdmin().auth.getUser(token);
    if (error || !data.user) {
      res.status(401).json({ error: 'Your session is invalid or expired. Please sign in again.' });
      return;
    }
    (req as AuthedRequest).userId = data.user.id;
    next();
  } catch (error) {
    res.status(503).json({ error: 'Authentication service unavailable: ' + errorMessage(error) });
  }
}

function userId(req: Request): string {
  const id = (req as AuthedRequest).userId;
  if (!id) throw new Error('Authenticated user context is missing.');
  return id;
}

function mapMeeting(row: any): Meeting {
  return {
    id: row.id,
    title: row.title,
    sourceType: row.source_type,
    status: row.status,
    createdAt: row.created_at,
    durationSeconds: row.duration_seconds || 0,
    participants: Array.isArray(row.participants) ? row.participants : [],
    summary: row.summary || '',
    audioFilename: row.audio_path || null,
    audioMimeType: row.audio_mime_type || null,
    consentAcceptedAt: row.consent_accepted_at,
    isDemo: Boolean(row.is_demo),
    errorMessage: row.error_message || null,
    languagePreference: row.language_preference || 'auto',
    detectedLanguage: row.detected_language || null,
    deleteAudioAfterProcessing: Boolean(row.delete_audio_after_processing),
  } as Meeting;
}

function mapSegment(row: any, meetingId: string): TranscriptSegment {
  return {
    id: row.id,
    meetingId,
    speaker: row.speaker || 'Speaker 1',
    timestamp: row.timestamp || '00:00',
    seconds: row.seconds || 0,
    text: row.text || '',
    seq: row.seq || 0,
    hasEmbedding: Array.isArray(row.embedding) && row.embedding.length > 0,
  };
}

function mapDecision(row: any, meetingId: string): Decision {
  return {
    id: row.id,
    meetingId,
    text: row.text,
    timestamp: row.timestamp || '00:00',
    seconds: row.seconds || 0,
    confidence: row.confidence || 'confirmed',
    sourceQuote: row.source_quote || '',
  };
}

function mapTask(row: any, meetingId?: string, meetingTitle?: string): ActionItem {
  return {
    id: row.id,
    meetingId: meetingId || row.meeting_id,
    meetingTitle: meetingTitle || row.meeting_title,
    title: row.title,
    owner: row.owner || 'Unassigned',
    deadline: row.deadline || null,
    deadlineStatus: row.deadline_status || 'none',
    priority: row.priority || 'Medium',
    status: row.status || 'Pending',
    timestamp: row.timestamp || '00:00',
    seconds: row.seconds || 0,
    sourceQuote: row.source_quote || '',
    uncertaintyNote: row.uncertainty_note || '',
  } as ActionItem;
}

function mapQuestion(row: any, meetingId: string): UnresolvedQuestion {
  return {
    id: row.id,
    meetingId,
    question: row.question,
    askedBy: row.asked_by || 'Unknown',
    timestamp: row.timestamp || '00:00',
    seconds: row.seconds || 0,
    context: row.context || '',
    resolved: Boolean(row.resolved),
  };
}

async function getMeetingDetail(uid: string, id: string): Promise<MeetingDetail | null> {
  const db = requireAdmin();
  const { data: meeting, error } = await db.from('meetings')
    .select('*').eq('id', id).eq('user_id', uid).maybeSingle();
  if (error) throw error;
  if (!meeting) return null;

  const [transcriptResult, segmentResult, decisionResult, taskResult, questionResult] = await Promise.all([
    db.from('transcripts').select('*').eq('meeting_id', id).eq('user_id', uid).maybeSingle(),
    db.from('transcript_segments').select('*').eq('meeting_id', id).eq('user_id', uid).order('seq'),
    db.from('decisions').select('*').eq('meeting_id', id).eq('user_id', uid).order('seconds'),
    db.from('action_items').select('*').eq('meeting_id', id).eq('user_id', uid).order('created_at'),
    db.from('unresolved_questions').select('*').eq('meeting_id', id).eq('user_id', uid).order('seconds'),
  ]);
  for (const result of [transcriptResult, segmentResult, decisionResult, taskResult, questionResult]) {
    if (result.error) throw result.error;
  }

  const tasks = taskResult.data || [];
  const decisions = decisionResult.data || [];
  const questions = questionResult.data || [];
  const segments = (segmentResult.data || []).map((row: any) => mapSegment(row, id));
  const mappedMeeting = mapMeeting(meeting);
  mappedMeeting.taskCounts = {
    total: tasks.length,
    pending: tasks.filter((task: any) => task.status === 'Pending').length,
    inProgress: tasks.filter((task: any) => task.status === 'In Progress').length,
    completed: tasks.filter((task: any) => task.status === 'Completed').length,
  };
  mappedMeeting.decisionCount = decisions.length;
  mappedMeeting.questionCount = questions.filter((q: any) => !q.resolved).length;

  return {
    meeting: mappedMeeting,
    segments,
    decisions: decisions.map((row: any) => mapDecision(row, id)),
    tasks: tasks.map((row: any) => mapTask(row, id)),
    questions: questions.map((row: any) => mapQuestion(row, id)),
  };
}

async function insertInsights(uid: string, meetingId: string, insights: Awaited<ReturnType<typeof analyzeMeetingTranscript>>) {
  const db = requireAdmin();
  const tables = ['decisions', 'action_items', 'unresolved_questions'];
  for (const table of tables) {
    const { error } = await db.from(table).delete().eq('meeting_id', meetingId).eq('user_id', uid);
    if (error) throw error;
  }
  const decisions = insights.decisions.map((item) => ({
    user_id: uid, meeting_id: meetingId, text: item.text, timestamp: item.timestamp,
    seconds: item.seconds, confidence: item.confidence, source_quote: item.sourceQuote,
  }));
  const tasks = insights.tasks.map((item) => ({
    user_id: uid, meeting_id: meetingId, title: item.title, owner: item.owner,
    deadline: item.deadline, deadline_status: item.deadlineStatus, priority: item.priority,
    status: 'Pending', timestamp: item.timestamp, seconds: item.seconds,
    source_quote: item.sourceQuote, uncertainty_note: item.uncertaintyNote,
  }));
  const questions = insights.questions.map((item) => ({
    user_id: uid, meeting_id: meetingId, question: item.question, asked_by: item.askedBy,
    timestamp: item.timestamp, seconds: item.seconds, context: item.context, resolved: false,
  }));
  const inserts = [
    decisions.length ? db.from('decisions').insert(decisions) : Promise.resolve({ error: null }),
    tasks.length ? db.from('action_items').insert(tasks) : Promise.resolve({ error: null }),
    questions.length ? db.from('unresolved_questions').insert(questions) : Promise.resolve({ error: null }),
  ];
  const results = await Promise.all(inserts);
  for (const result of results) if (result.error) throw result.error;
  const { error } = await db.from('meetings').update({
    summary: insights.summary,
    participants: insights.participants,
  }).eq('id', meetingId).eq('user_id', uid);
  if (error) throw error;
}

interface WhisperResult {
  text: string;
  language?: string;
  duration?: number;
  segments?: Array<{ start: number; end: number; text: string }>;
}

async function transcribeWithWhisper(file: Express.Multer.File, language: LanguageChoice) {
  if (!openAiKey) throw new Error('OPENAI_API_KEY is missing. Add it to the server environment to enable Whisper transcription.');
  const form = new FormData();
  const bytes = new Uint8Array(file.buffer);
  form.append('file', new Blob([bytes], { type: file.mimetype || 'audio/webm' }), file.originalname || 'meeting-audio.webm');
  form.append('model', process.env.WHISPER_MODEL || 'whisper-1');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  if (language === 'en' || language === 'hi') form.append('language', language);

  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + openAiKey },
    body: form,
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error('Whisper transcription failed (' + response.status + '): ' + body.slice(0, 800));
  }
  const result = await response.json() as WhisperResult;
  if (!result.text?.trim()) throw new Error('The transcription service returned an empty transcript.');
  const segments = (result.segments || []).map((segment, index) => {
    const seconds = Math.max(0, Math.floor(segment.start || 0));
    return {
      id: crypto.randomUUID(),
      speaker: 'Speaker 1',
      timestamp: formatTimestamp(seconds),
      seconds,
      text: String(segment.text || '').trim(),
      seq: index + 1,
      embedding: null,
    };
  }).filter((segment) => segment.text);
  if (segments.length === 0) {
    segments.push({
      id: crypto.randomUUID(), speaker: 'Speaker 1', timestamp: '00:00', seconds: 0,
      text: result.text.trim(), seq: 1, embedding: null,
    });
  }
  return {
    text: result.text.trim(),
    detectedLanguage: result.language || 'unknown',
    duration: result.duration || segments[segments.length - 1].seconds,
    segments,
  };
}

async function processAudio(
  uid: string,
  meetingId: string,
  file: Express.Multer.File,
  language: LanguageChoice,
  deleteAfter: boolean,
) {
  const db = requireAdmin();
  const { data: meeting, error: meetingError } = await db.from('meetings')
    .select('*').eq('id', meetingId).eq('user_id', uid).single();
  if (meetingError || !meeting) throw meetingError || new Error('Meeting not found.');

  const extension = path.extname(file.originalname || '').toLowerCase();
  const ext = ['.mp3', '.wav', '.webm', '.m4a', '.ogg', '.aac', '.flac', '.mp4'].includes(extension) ? extension : '.webm';
  const audioPath = uid + '/' + meetingId + '/' + crypto.randomUUID() + ext;
  const { error: storageError } = await db.storage.from('meeting-audio').upload(audioPath, file.buffer, {
    contentType: file.mimetype || 'audio/webm',
    upsert: false,
  });
  if (storageError) {
    await db.from('meetings').update({ status: 'error', error_message: 'Audio storage failed: ' + storageError.message })
      .eq('id', meetingId).eq('user_id', uid);
    throw new Error('Audio storage failed: ' + storageError.message);
  }

  await db.from('meetings').update({
    audio_path: audioPath,
    audio_mime_type: file.mimetype || 'audio/webm',
    status: 'processing',
  }).eq('id', meetingId).eq('user_id', uid);

  try {
    const transcript = await transcribeWithWhisper(file, language);
    const { error: transcriptError } = await db.from('transcripts').upsert({
      user_id: uid,
      meeting_id: meetingId,
      language: transcript.detectedLanguage,
      source_text: transcript.text,
      translation_en: null,
      translation_hi: null,
    }, { onConflict: 'meeting_id' });
    if (transcriptError) throw transcriptError;

    const { error: segmentError } = await db.from('transcript_segments').delete()
      .eq('meeting_id', meetingId).eq('user_id', uid);
    if (segmentError) throw segmentError;
    const insertRows = transcript.segments.map((segment) => ({
      ...segment,
      user_id: uid,
      meeting_id: meetingId,
    }));
    const { error: insertError } = await db.from('transcript_segments').insert(insertRows);
    if (insertError) throw insertError;

    const insights = await analyzeMeetingTranscript(
      transcript.segments.map((segment) => ({
        speaker: segment.speaker,
        timestamp: segment.timestamp,
        seconds: segment.seconds,
        text: segment.text,
      })),
      meeting.title,
    );
    await insertInsights(uid, meetingId, insights);

    try {
      const vectors = await embedTexts(transcript.segments.map((segment) => '[' + meeting.title + '] ' + segment.speaker + ': ' + segment.text));
      for (let index = 0; index < transcript.segments.length; index++) {
        if (vectors[index]?.length) {
          await db.from('transcript_segments').update({ embedding: vectors[index] })
            .eq('id', transcript.segments[index].id).eq('user_id', uid);
        }
      }
    } catch (embeddingError) {
      console.warn('EchoMind: embeddings will be generated on first search.', embeddingError);
    }

    let retainedPath: string | null = audioPath;
    if (deleteAfter) {
      const { error: deleteStorageError } = await db.storage.from('meeting-audio').remove([audioPath]);
      if (deleteStorageError) throw new Error('Audio was processed but could not be deleted: ' + deleteStorageError.message);
      retainedPath = null;
    }
    const { error: updateError } = await db.from('meetings').update({
      status: 'ready',
      duration_seconds: Math.round(transcript.duration || 0),
      detected_language: transcript.detectedLanguage,
      language_preference: language,
      audio_path: retainedPath,
      audio_mime_type: retainedPath ? (file.mimetype || 'audio/webm') : null,
      delete_audio_after_processing: deleteAfter,
      error_message: null,
    }).eq('id', meetingId).eq('user_id', uid);
    if (updateError) throw updateError;
    const detail = await getMeetingDetail(uid, meetingId);
    if (!detail) throw new Error('Meeting completed but could not be loaded.');
    return detail;
  } catch (error) {
    await db.from('meetings').update({ status: 'error', error_message: errorMessage(error) })
      .eq('id', meetingId).eq('user_id', uid);
    throw error;
  }
}

async function createMeeting(uid: string, values: Record<string, unknown>) {
  const { data, error } = await requireAdmin().from('meetings')
    .insert({ user_id: uid, ...values })
    .select('*').single();
  if (error) throw error;
  return data;
}

async function ensureDemoMeeting(uid: string): Promise<MeetingDetail> {
  const db = requireAdmin();
  const { data: existing, error: lookupError } = await db.from('meetings')
    .select('id').eq('user_id', uid).eq('is_demo', true).limit(1).maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) {
    const found = await getMeetingDetail(uid, existing.id);
    if (found) return found;
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const rawTranscript = [
    '[00:00] Aisha: Good morning everyone. Aaj hum product launch ke pending items review karenge.',
    '[00:13] Rahul: Website ka landing page main Friday tak ready kar dunga.',
    '[00:25] Priya: Main customer presentation deck Wednesday tak prepare karungi.',
    '[00:39] Aisha: Great. Final budget numbers Rahul add karega after finance confirms the revised estimate.',
    '[00:54] Rahul: I will share the revised budget on Monday, once finance sends the final numbers.',
    '[01:08] Dev: Analytics dashboard ke liye event tracking implement karunga.',
    '[01:18] Priya: Should we launch on the 15th?',
    '[01:25] Aisha: Date abhi final nahi hai. QA sign-off ke baad confirm karenge.',
  ].join('\n');
  const { error: meetingError } = await db.from('meetings').insert({
    id, user_id: uid, title: 'Product Launch Planning · Hinglish Demo', source_type: 'demo',
    status: 'ready', created_at: now, duration_seconds: 90, participants: ['Aisha', 'Rahul', 'Priya', 'Dev'],
    summary: 'The team reviewed launch readiness in a Hinglish discussion. Priya will prepare the customer presentation by Wednesday, Rahul owns the landing page by Friday and will share revised budget figures after Finance responds. The launch date remains unconfirmed pending QA sign-off.',
    consent_accepted_at: now, is_demo: true, detected_language: 'hindi/english',
    language_preference: 'auto', delete_audio_after_processing: false,
  });
  if (meetingError) throw meetingError;

  const segments: Array<[string, number, string]> = [
    ['Aisha', 0, 'Good morning everyone. Aaj hum product launch ke pending items review karenge.'],
    ['Rahul', 13, 'Website ka landing page main Friday tak ready kar dunga.'],
    ['Priya', 25, 'Main customer presentation deck Wednesday tak prepare karungi.'],
    ['Aisha', 39, 'Great. Final budget numbers Rahul add karega after finance confirms the revised estimate.'],
    ['Rahul', 54, 'I will share the revised budget on Monday, once finance sends the final numbers.'],
    ['Dev', 68, 'Analytics dashboard ke liye event tracking implement karunga.'],
    ['Priya', 78, 'Should we launch on the 15th?'],
    ['Aisha', 85, 'Date abhi final nahi hai. QA sign-off ke baad confirm karenge.'],
  ];
  const { error: transcriptError } = await db.from('transcripts').insert({
    user_id: uid, meeting_id: id, language: 'hindi/english', source_text: rawTranscript,
    translation_en: null, translation_hi: null,
  });
  if (transcriptError) throw transcriptError;
  const { error: segmentsError } = await db.from('transcript_segments').insert(segments.map((entry, index) => ({
    id: crypto.randomUUID(), user_id: uid, meeting_id: id, speaker: entry[0],
    seconds: entry[1], timestamp: formatTimestamp(entry[1] as number), text: entry[2],
    seq: index + 1, embedding: null,
  })));
  if (segmentsError) throw segmentsError;

  const demoTasks = [
    { title: 'Prepare customer presentation deck', owner: 'Priya', deadline: 'Wednesday', deadline_status: 'explicit', priority: 'High', timestamp: '00:25', seconds: 25, source_quote: 'Main customer presentation deck Wednesday tak prepare karungi.', uncertainty_note: '' },
    { title: 'Finish website landing page', owner: 'Rahul', deadline: 'Friday', deadline_status: 'explicit', priority: 'High', timestamp: '00:13', seconds: 13, source_quote: 'Website ka landing page main Friday tak ready kar dunga.', uncertainty_note: '' },
    { title: 'Share revised budget after Finance confirms', owner: 'Rahul', deadline: 'Monday', deadline_status: 'explicit', priority: 'Medium', timestamp: '00:54', seconds: 54, source_quote: 'I will share the revised budget on Monday, once finance sends the final numbers.', uncertainty_note: 'The task depends on Finance providing the final numbers.' },
    { title: 'Implement analytics event tracking', owner: 'Dev', deadline: null, deadline_status: 'none', priority: 'Medium', timestamp: '01:08', seconds: 68, source_quote: 'Analytics dashboard ke liye event tracking implement karunga.', uncertainty_note: 'No deadline was stated.' },
  ];
  const { error: taskError } = await db.from('action_items').insert(demoTasks.map((task) => ({
    ...task, user_id: uid, meeting_id: id, status: 'Pending',
  })));
  if (taskError) throw taskError;

  const { error: decisionError } = await db.from('decisions').insert([{
    user_id: uid, meeting_id: id, text: 'The launch date will be confirmed only after QA sign-off.',
    timestamp: '01:25', seconds: 85, confidence: 'confirmed',
    source_quote: 'Date abhi final nahi hai. QA sign-off ke baad confirm karenge.',
  }]);
  if (decisionError) throw decisionError;
  const { error: questionError } = await db.from('unresolved_questions').insert([{
    user_id: uid, meeting_id: id, question: 'What is the final product launch date?',
    asked_by: 'Priya', timestamp: '01:18', seconds: 78,
    context: 'The proposed 15th was not confirmed; the team deferred the date until QA sign-off.',
    resolved: false,
  }]);
  if (questionError) throw questionError;

  const detail = await getMeetingDetail(uid, id);
  if (!detail) throw new Error('Could not load the sample meeting.');
  return detail;
}

export function createSupabaseRouter(): Router | null {
  if (!supabaseReady) return null;
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      mode: 'supabase',
      supabaseReady,
      openAiReady: Boolean(openAiKey),
      geminiReady: Boolean(geminiKey),
      ready: supabaseReady && Boolean(openAiKey) && Boolean(geminiKey),
    });
  });
  router.use(authenticate);

  router.get('/meetings', async (req, res) => {
    try {
      const uid = userId(req);
      const { data, error } = await requireAdmin().from('meetings')
        .select('*').eq('user_id', uid).order('created_at', { ascending: false });
      if (error) throw error;
      const meetings = await Promise.all((data || []).map(async (row: any) => {
        const detail = await getMeetingDetail(uid, row.id);
        return detail?.meeting || mapMeeting(row);
      }));
      res.json({ meetings });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.post('/meetings/demo', async (req, res) => {
    try {
      const detail = await ensureDemoMeeting(userId(req));
      res.json({ meeting: detail.meeting });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.get('/meetings/:id', async (req, res) => {
    try {
      const detail = await getMeetingDetail(userId(req), String(req.params.id));
      if (!detail) { res.status(404).json({ error: 'Meeting not found.' }); return; }
      res.json(detail);
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.get('/meetings/:id/audio', async (req, res) => {
    try {
      const detail = await getMeetingDetail(userId(req), String(req.params.id));
      if (!detail?.meeting.audioFilename) { res.status(404).json({ error: 'This meeting has no retained audio file.' }); return; }
      const { data, error } = await requireAdmin().storage.from('meeting-audio')
        .createSignedUrl(detail.meeting.audioFilename, 60);
      if (error || !data?.signedUrl) throw error || new Error('Could not create an audio playback link.');
      res.redirect(data.signedUrl);
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.post('/meetings/upload', upload.single('audio'), async (req, res) => {
    const uid = userId(req);
    const file = req.file;
    if (!(req.body?.consentAccepted === 'true' || req.body?.consentAccepted === true)) {
      res.status(400).json({ error: 'Participant recording and AI processing consent is required.' });
      return;
    }
    if (!file) { res.status(400).json({ error: 'Please select an audio file.' }); return; }
    if (!openAiKey || !geminiKey) {
      res.status(503).json({ error: 'AI services are not configured. Add OPENAI_API_KEY for Whisper and GEMINI_API_KEY for meeting analysis on the server.' });
      return;
    }
    try {
      const language = (['auto', 'en', 'hi'].includes(req.body?.language) ? req.body.language : 'auto') as LanguageChoice;
      const meeting = await createMeeting(uid, {
        title: String(req.body?.title || '').trim() || 'Uploaded Meeting Recording',
        source_type: 'upload', status: 'processing', created_at: new Date().toISOString(),
        duration_seconds: 0, participants: [], summary: '', consent_accepted_at: new Date().toISOString(),
        is_demo: false, language_preference: language,
        delete_audio_after_processing: req.body?.deleteAudioAfterProcessing === 'true',
      });
      const detail = await processAudio(uid, meeting.id, file, language, req.body?.deleteAudioAfterProcessing === 'true');
      res.status(201).json(detail);
    } catch (error) {
      res.status(500).json({ error: errorMessage(error) });
    }
  });

  router.post('/meetings/live/start', async (req, res) => {
    if (!(req.body?.consentAccepted === true || req.body?.consentAccepted === 'true')) {
      res.status(400).json({ error: 'Participant recording consent is required before microphone capture.' });
      return;
    }
    try {
      const language = (['auto', 'en', 'hi'].includes(req.body?.language) ? req.body.language : 'auto') as LanguageChoice;
      const meeting = await createMeeting(userId(req), {
        title: String(req.body?.title || '').trim() || 'Live Meeting Session',
        source_type: 'live', status: 'recording', created_at: new Date().toISOString(),
        duration_seconds: 0, participants: [], summary: '',
        consent_accepted_at: new Date().toISOString(), is_demo: false,
        language_preference: language,
        delete_audio_after_processing: req.body?.deleteAudioAfterProcessing === true || req.body?.deleteAudioAfterProcessing === 'true',
      });
      res.status(201).json({ meeting: mapMeeting(meeting) });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.post('/meetings/:id/live/finalize', upload.single('audio'), async (req, res) => {
    try {
      const uid = userId(req);
      const detail = await getMeetingDetail(uid, String(req.params.id));
      if (!detail) { res.status(404).json({ error: 'Meeting not found.' }); return; }
      if (!req.file) { res.status(400).json({ error: 'No microphone recording was captured. Check microphone permission and try again.' }); return; }
      const title = String(req.body?.title || '').trim();
      if (title) await requireAdmin().from('meetings').update({ title }).eq('id', detail.meeting.id).eq('user_id', uid);
      const language = (detail.meeting.languagePreference || 'auto') as LanguageChoice;
      const updated = await processAudio(uid, detail.meeting.id, req.file, language, Boolean(detail.meeting.deleteAudioAfterProcessing));
      const seconds = Number(req.body?.durationSeconds || 0);
      if (seconds > 0) {
        await requireAdmin().from('meetings').update({ duration_seconds: Math.round(seconds) })
          .eq('id', detail.meeting.id).eq('user_id', uid);
      }
      res.json(await getMeetingDetail(uid, detail.meeting.id) || updated);
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.post('/meetings/:id/reanalyze', async (req, res) => {
    try {
      const uid = userId(req);
      const detail = await getMeetingDetail(uid, String(req.params.id));
      if (!detail) { res.status(404).json({ error: 'Meeting not found.' }); return; }
      const insights = await analyzeMeetingTranscript(detail.segments.map((segment) => ({
        speaker: segment.speaker, timestamp: segment.timestamp, seconds: segment.seconds, text: segment.text,
      })), detail.meeting.title);
      await insertInsights(uid, detail.meeting.id, insights);
      res.json(await getMeetingDetail(uid, detail.meeting.id));
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.post('/meetings/:id/translate', async (req, res) => {
    try {
      if (!geminiKey) { res.status(503).json({ error: 'GEMINI_API_KEY is required for transcript translation.' }); return; }
      const uid = userId(req);
      const detail = await getMeetingDetail(uid, String(req.params.id));
      if (!detail) { res.status(404).json({ error: 'Meeting not found.' }); return; }
      const target = req.body?.target === 'hi' ? 'Hindi in Devanagari script' : 'English';
      const ai = new GoogleGenAI({ apiKey: geminiKey });
      const result = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
        contents: 'Translate each meeting transcript segment into ' + target + '. Preserve names, product terms, numbers and technical English terms naturally. Return JSON array with id and text; do not summarize or omit. Segments: ' + JSON.stringify(detail.segments.map((segment) => ({ id: segment.id, text: segment.text }))),
        config: { responseMimeType: 'application/json' },
      });
      const parsed = JSON.parse((result.text || '[]').trim()) as Array<{ id: string; text: string }>;
      if (!Array.isArray(parsed)) throw new Error('Translation response was not a JSON array.');
      const translatedText = parsed.map((segment) => segment.text || '').join('\n');
      const translationColumn = req.body?.target === 'hi' ? 'translation_hi' : 'translation_en';
      const { error: saveError } = await requireAdmin().from('transcripts')
        .update({ [translationColumn]: translatedText })
        .eq('meeting_id', detail.meeting.id).eq('user_id', uid);
      if (saveError) throw saveError;
      res.json({ target: req.body?.target, segments: parsed });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.delete('/meetings/:id', async (req, res) => {
    try {
      const uid = userId(req);
      const db = requireAdmin();
      const detail = await getMeetingDetail(uid, String(req.params.id));
      if (!detail) { res.status(404).json({ error: 'Meeting not found.' }); return; }
      if (detail.meeting.audioFilename) {
        const { error } = await db.storage.from('meeting-audio').remove([detail.meeting.audioFilename]);
        if (error) throw error;
      }
      const { error } = await db.from('meetings').delete().eq('id', detail.meeting.id).eq('user_id', uid);
      if (error) throw error;
      res.json({ deleted: true, id: detail.meeting.id });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.get('/tasks', async (req, res) => {
    try {
      const uid = userId(req);
      const db = requireAdmin();
      const [{ data: rows, error }, { data: meetings, error: meetingsError }] = await Promise.all([
        db.from('action_items').select('*').eq('user_id', uid).order('created_at', { ascending: false }),
        db.from('meetings').select('id,title').eq('user_id', uid),
      ]);
      if (error) throw error;
      if (meetingsError) throw meetingsError;
      const titles = new Map((meetings || []).map((meeting: any) => [meeting.id, meeting.title]));
      res.json({ tasks: (rows || []).map((row: any) => mapTask(row, row.meeting_id, titles.get(row.meeting_id))) });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.post('/tasks', async (req, res) => {
    try {
      const uid = userId(req);
      const title = String(req.body?.title || '').trim();
      const meetingId = String(req.body?.meetingId || '');
      if (!meetingId || !title) { res.status(400).json({ error: 'meetingId and task title are required.' }); return; }
      const { data: meeting } = await requireAdmin().from('meetings').select('id,title')
        .eq('id', meetingId).eq('user_id', uid).maybeSingle();
      if (!meeting) { res.status(404).json({ error: 'Meeting not found.' }); return; }
      const { data, error } = await requireAdmin().from('action_items').insert({
        user_id: uid, meeting_id: meetingId, title,
        owner: String(req.body?.owner || '').trim() || 'Unassigned',
        deadline: req.body?.deadline || null, deadline_status: req.body?.deadlineStatus || (req.body?.deadline ? 'explicit' : 'none'),
        priority: req.body?.priority || 'Medium', status: req.body?.status || 'Pending',
        timestamp: '00:00', seconds: 0, source_quote: '', uncertainty_note: '',
      }).select('*').single();
      if (error) throw error;
      res.status(201).json({ task: mapTask(data, meetingId, meeting.title) });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.patch('/tasks/:id', async (req, res) => {
    try {
      const uid = userId(req);
      const body = req.body || {};
      const updates: Record<string, unknown> = {};
      const fields: Record<string, string> = {
        title: 'title', owner: 'owner', deadline: 'deadline', deadlineStatus: 'deadline_status',
        priority: 'priority', status: 'status', uncertaintyNote: 'uncertainty_note',
      };
      for (const [input, column] of Object.entries(fields)) if (body[input] !== undefined) updates[column] = body[input];
      if (updates.status && !['Pending', 'In Progress', 'Completed'].includes(String(updates.status))) {
        res.status(400).json({ error: 'Invalid task status.' }); return;
      }
      if (updates.priority && !['Low', 'Medium', 'High', 'Urgent'].includes(String(updates.priority))) {
        res.status(400).json({ error: 'Invalid task priority.' }); return;
      }
      const { data, error } = await requireAdmin().from('action_items').update(updates)
        .eq('id', String(req.params.id)).eq('user_id', uid).select('*').maybeSingle();
      if (error) throw error;
      if (!data) { res.status(404).json({ error: 'Action item not found.' }); return; }
      res.json({ task: mapTask(data) });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.delete('/tasks/:id', async (req, res) => {
    try {
      const { data, error } = await requireAdmin().from('action_items').delete()
        .eq('id', String(req.params.id)).eq('user_id', userId(req)).select('id').maybeSingle();
      if (error) throw error;
      if (!data) { res.status(404).json({ error: 'Action item not found.' }); return; }
      res.json({ deleted: true, id: data.id });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.patch('/questions/:id', async (req, res) => {
    try {
      const { data, error } = await requireAdmin().from('unresolved_questions').update({ resolved: Boolean(req.body?.resolved) })
        .eq('id', String(req.params.id)).eq('user_id', userId(req)).select('*').maybeSingle();
      if (error) throw error;
      if (!data) { res.status(404).json({ error: 'Question not found.' }); return; }
      res.json({ question: mapQuestion(data, data.meeting_id) });
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  router.post('/search', async (req, res) => {
    try {
      const uid = userId(req);
      if (!geminiKey) { res.status(503).json({ error: 'GEMINI_API_KEY is required for multilingual semantic search and grounded answers.' }); return; }
      const query = String(req.body?.query || '').trim();
      const meetingId = req.body?.meetingId ? String(req.body.meetingId) : null;
      const answerLanguage = ['en', 'hi'].includes(req.body?.answerLanguage) ? req.body.answerLanguage : 'auto';
      if (!query) { res.status(400).json({ error: 'Search query is required.' }); return; }
      const db = requireAdmin();
      let segmentQuery = db.from('transcript_segments').select('*').eq('user_id', uid);
      if (meetingId) segmentQuery = segmentQuery.eq('meeting_id', meetingId);
      const { data: segments, error } = await segmentQuery.order('seq');
      if (error) throw error;
      const ids = Array.from(new Set((segments || []).map((segment: any) => segment.meeting_id)));
      const { data: meetings, error: meetingError } = ids.length
        ? await db.from('meetings').select('id,title').eq('user_id', uid).in('id', ids)
        : { data: [], error: null };
      if (meetingError) throw meetingError;
      const titles = new Map((meetings || []).map((meeting: any) => [meeting.id, meeting.title]));
      const candidates = (segments || []).map((row: any) => ({
        segmentId: row.id, meetingId: row.meeting_id, meetingTitle: titles.get(row.meeting_id) || 'Meeting',
        speaker: row.speaker, timestamp: row.timestamp, seconds: row.seconds, text: row.text,
        embedding: Array.isArray(row.embedding) ? row.embedding : null,
      }));
      const result: SearchResponse = await semanticSearchMeetings(
        query, candidates,
        async (segmentId, embedding) => {
          await db.from('transcript_segments').update({ embedding }).eq('id', segmentId).eq('user_id', uid);
        },
        answerLanguage,
      );
      res.json(result);
    } catch (error) { res.status(500).json({ error: errorMessage(error) }); }
  });

  return router;
}
