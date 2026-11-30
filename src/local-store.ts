import type { ActionItem, Decision, Meeting, MeetingDetail, SearchResponse, TaskPriority, TranscriptSegment, UnresolvedQuestion } from './types';

interface LocalDatabase { meetings: MeetingDetail[]; tasks: ActionItem[] }
const STORAGE_KEY = 'echomind.local.v1';

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'local-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}
function nowIso(): string { return new Date().toISOString(); }

function makeDemo(): MeetingDetail {
  const meetingId = 'echomind-hinglish-demo';
  const stamp = nowIso();
  const raw: Array<[string, number, string]> = [
    ['Aisha', 0, 'Good morning everyone. Aaj hum product launch ke pending items review karenge.'],
    ['Rahul', 13, 'Website ka landing page main Friday tak ready kar dunga.'],
    ['Priya', 25, 'Main customer presentation deck Wednesday tak prepare karungi.'],
    ['Aisha', 39, 'Great. Final budget numbers Rahul add karega after finance confirms the revised estimate.'],
    ['Rahul', 54, 'I will share the revised budget on Monday, once finance sends the final numbers.'],
    ['Dev', 68, 'Analytics dashboard ke liye event tracking implement karunga.'],
    ['Priya', 78, 'Should we launch on the 15th?'],
    ['Aisha', 85, 'Date abhi final nahi hai. QA sign-off ke baad confirm karenge.'],
  ];
  const segments: TranscriptSegment[] = raw.map(([speaker, seconds, text], index) => ({
    id: meetingId + '-seg-' + index, meetingId, speaker, seconds,
    timestamp: String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0'),
    text, seq: index + 1,
  }));
  const decisions: Decision[] = [{
    id: meetingId + '-decision-1', meetingId,
    text: 'The launch date will be confirmed only after QA sign-off.',
    timestamp: '01:25', seconds: 85, confidence: 'confirmed',
    sourceQuote: 'Date abhi final nahi hai. QA sign-off ke baad confirm karenge.',
  }];
  const tasks: ActionItem[] = [
    { id: meetingId + '-task-1', meetingId, meetingTitle: 'Product Launch Planning · Hinglish Demo', title: 'Prepare customer presentation deck', owner: 'Priya', deadline: 'Wednesday', deadlineStatus: 'explicit', priority: 'High', status: 'Pending', timestamp: '00:25', seconds: 25, sourceQuote: 'Main customer presentation deck Wednesday tak prepare karungi.', uncertaintyNote: '' },
    { id: meetingId + '-task-2', meetingId, meetingTitle: 'Product Launch Planning · Hinglish Demo', title: 'Finish website landing page', owner: 'Rahul', deadline: 'Friday', deadlineStatus: 'explicit', priority: 'High', status: 'Pending', timestamp: '00:13', seconds: 13, sourceQuote: 'Website ka landing page main Friday tak ready kar dunga.', uncertaintyNote: '' },
    { id: meetingId + '-task-3', meetingId, meetingTitle: 'Product Launch Planning · Hinglish Demo', title: 'Share revised budget after Finance confirms', owner: 'Rahul', deadline: 'Monday', deadlineStatus: 'explicit', priority: 'Medium', status: 'In Progress', timestamp: '00:54', seconds: 54, sourceQuote: 'I will share the revised budget on Monday, once finance sends the final numbers.', uncertaintyNote: 'This depends on Finance providing the final numbers.' },
    { id: meetingId + '-task-4', meetingId, meetingTitle: 'Product Launch Planning · Hinglish Demo', title: 'Implement analytics event tracking', owner: 'Dev', deadline: null, deadlineStatus: 'none', priority: 'Medium', status: 'Pending', timestamp: '01:08', seconds: 68, sourceQuote: 'Analytics dashboard ke liye event tracking implement karunga.', uncertaintyNote: 'No deadline was stated.' },
  ];
  const questions: UnresolvedQuestion[] = [{
    id: meetingId + '-question-1', meetingId,
    question: 'What is the final product launch date?', askedBy: 'Priya',
    timestamp: '01:18', seconds: 78,
    context: 'The proposed 15th was not confirmed; the team deferred the date until QA sign-off.',
    resolved: false,
  }];
  const meeting: Meeting = {
    id: meetingId, title: 'Product Launch Planning · Hinglish Demo',
    sourceType: 'demo', status: 'ready', createdAt: stamp, durationSeconds: 90,
    participants: ['Aisha', 'Rahul', 'Priya', 'Dev'],
    summary: 'The team reviewed launch readiness in a Hinglish discussion. Priya will prepare the customer presentation by Wednesday, Rahul owns the landing page by Friday and will share revised budget figures after Finance responds. The launch date remains unconfirmed pending QA sign-off.',
    audioFilename: null, audioMimeType: null, consentAcceptedAt: stamp,
    isDemo: true, errorMessage: null, languagePreference: 'auto',
    detectedLanguage: 'Hindi + English (Hinglish)', deleteAudioAfterProcessing: false,
    taskCounts: { total: 4, pending: 3, inProgress: 1, completed: 0 },
    decisionCount: 1, questionCount: 1,
  };
  return { meeting, segments, decisions, tasks, questions };
}

function saveDatabase(db: LocalDatabase): void {
  if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}
function loadDatabase(): LocalDatabase {
  if (typeof window === 'undefined') return { meetings: [], tasks: [] };
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null') as LocalDatabase | null;
    if (parsed && Array.isArray(parsed.meetings) && Array.isArray(parsed.tasks)) return parsed;
  } catch { /* rebuild corrupted browser data */ }
  const demo = makeDemo();
  const initial = { meetings: [demo], tasks: demo.tasks };
  saveDatabase(initial);
  return initial;
}
function updateCounts(detail: MeetingDetail): MeetingDetail {
  return {
    ...detail,
    meeting: {
      ...detail.meeting,
      taskCounts: {
        total: detail.tasks.length,
        pending: detail.tasks.filter((task) => task.status === 'Pending').length,
        inProgress: detail.tasks.filter((task) => task.status === 'In Progress').length,
        completed: detail.tasks.filter((task) => task.status === 'Completed').length,
      },
      decisionCount: detail.decisions.length,
      questionCount: detail.questions.filter((question) => !question.resolved).length,
    },
  };
}
function persistDetail(detail: MeetingDetail): MeetingDetail {
  const db = loadDatabase();
  const normalized = updateCounts(detail);
  db.meetings = [normalized, ...db.meetings.filter((item) => item.meeting.id !== detail.meeting.id)];
  db.tasks = [...db.tasks.filter((task) => task.meetingId !== detail.meeting.id), ...normalized.tasks];
  saveDatabase(db);
  return normalized;
}

export function localFetchMeetings(): Meeting[] {
  return loadDatabase().meetings.map((item) => item.meeting).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function localFetchMeetingDetail(id: string): MeetingDetail {
  const found = loadDatabase().meetings.find((item) => item.meeting.id === id);
  if (!found) throw new Error('Meeting not found in this browser workspace.');
  return structuredClone(found);
}
export function localRestoreDemoMeeting(): Meeting {
  const db = loadDatabase();
  const found = db.meetings.find((item) => item.meeting.isDemo);
  if (found) return found.meeting;
  const demo = makeDemo();
  persistDetail(demo);
  return demo.meeting;
}
export function localStartLiveMeeting(params: { title: string; consentAccepted: boolean; language?: 'auto' | 'en' | 'hi'; deleteAudioAfterProcessing?: boolean }): Meeting {
  if (!params.consentAccepted) throw new Error('Participant consent is required before recording.');
  const stamp = nowIso();
  const meeting: Meeting = {
    id: newId(), title: params.title || 'Live Meeting', sourceType: 'live',
    status: 'recording', createdAt: stamp, durationSeconds: 0, participants: [],
    summary: 'Recording in this browser. The transcript will be saved when you finish.',
    audioFilename: null, audioMimeType: null, consentAcceptedAt: stamp, isDemo: false,
    errorMessage: null, languagePreference: params.language || 'auto',
    detectedLanguage: null, deleteAudioAfterProcessing: Boolean(params.deleteAudioAfterProcessing),
  };
  persistDetail({ meeting, segments: [], decisions: [], tasks: [], questions: [] });
  return meeting;
}
export function localFinalizeLiveMeeting(params: { meetingId: string; title?: string; durationSeconds: number; segments?: TranscriptSegment[] }): MeetingDetail {
  const existing = localFetchMeetingDetail(params.meetingId);
  const segments = (params.segments || []).map((segment, index) => ({
    ...segment, id: segment.id || newId(), meetingId: existing.meeting.id, seq: index + 1,
  }));
  const meeting: Meeting = {
    ...existing.meeting, title: params.title?.trim() || existing.meeting.title,
    status: 'ready',
    durationSeconds: Math.max(params.durationSeconds || 0, segments.at(-1)?.seconds || 0),
    participants: Array.from(new Set(segments.map((segment) => segment.speaker))),
    summary: segments.length
      ? 'Transcript saved locally. Automatic AI summaries, decisions and task extraction require connecting server-side AI providers.'
      : 'No speech was captured. You can add a transcript manually or connect an AI transcription provider.',
    detectedLanguage: existing.meeting.languagePreference === 'hi' ? 'Hindi' : existing.meeting.languagePreference === 'en' ? 'English' : 'Browser speech recognition',
    errorMessage: null,
  };
  return persistDetail({ ...existing, meeting, segments });
}
export function localDeleteMeeting(id: string): void {
  const db = loadDatabase();
  db.meetings = db.meetings.filter((item) => item.meeting.id !== id);
  db.tasks = db.tasks.filter((item) => item.meetingId !== id);
  saveDatabase(db);
}
export function localFetchAllTasks(): ActionItem[] {
  const db = loadDatabase();
  return db.tasks.map((task) => ({
    ...task,
    meetingTitle: db.meetings.find((item) => item.meeting.id === task.meetingId)?.meeting.title || task.meetingTitle,
  }));
}
export function localCreateTask(params: { meetingId: string; title: string; owner: string; deadline: string | null; deadlineStatus: ActionItem['deadlineStatus']; priority: TaskPriority }): ActionItem {
  const detail = localFetchMeetingDetail(params.meetingId);
  const task: ActionItem = {
    id: newId(), meetingId: params.meetingId, meetingTitle: detail.meeting.title,
    title: params.title.trim(), owner: params.owner.trim() || 'Unassigned',
    deadline: params.deadline, deadlineStatus: params.deadlineStatus,
    priority: params.priority, status: 'Pending', timestamp: '00:00',
    seconds: 0, sourceQuote: '', uncertaintyNote: '',
  };
  persistDetail({ ...detail, tasks: [...detail.tasks, task] });
  return task;
}
export function localUpdateTask(id: string, updates: Partial<Pick<ActionItem, 'title' | 'owner' | 'deadline' | 'deadlineStatus' | 'priority' | 'status' | 'uncertaintyNote'>>): ActionItem {
  const db = loadDatabase();
  const task = db.tasks.find((item) => item.id === id);
  if (!task) throw new Error('Task not found.');
  const updated = { ...task, ...updates };
  const meeting = db.meetings.find((item) => item.meeting.id === task.meetingId);
  if (meeting) persistDetail({ ...meeting, tasks: meeting.tasks.map((item) => item.id === id ? updated : item) });
  else { db.tasks = db.tasks.map((item) => item.id === id ? updated : item); saveDatabase(db); }
  return updated;
}
export function localDeleteTask(id: string): void {
  const db = loadDatabase();
  const task = db.tasks.find((item) => item.id === id);
  if (!task) return;
  const meeting = db.meetings.find((item) => item.meeting.id === task.meetingId);
  if (meeting) persistDetail({ ...meeting, tasks: meeting.tasks.filter((item) => item.id !== id) });
}
export function localToggleQuestion(id: string, resolved: boolean): UnresolvedQuestion {
  const db = loadDatabase();
  for (const detail of db.meetings) {
    const question = detail.questions.find((item) => item.id === id);
    if (question) {
      const updated = { ...question, resolved };
      persistDetail({ ...detail, questions: detail.questions.map((item) => item.id === id ? updated : item) });
      return updated;
    }
  }
  throw new Error('Question not found.');
}

const ALIASES: Record<string, string[]> = {
  'प्रेजेंटेशन': ['presentation', 'deck', 'प्रस्तुति'],
  'बुधवार': ['wednesday', 'wed'], 'सोमवार': ['monday', 'mon'], 'शुक्रवार': ['friday', 'fri'],
  'काम': ['task', 'work'], 'पूरा': ['complete', 'finish', 'ready', 'deliver'],
  'बनानी': ['prepare', 'make', 'create'], 'किसे': ['who', 'owner', 'responsible', 'assigned'],
  'कौन': ['who', 'owner', 'responsible', 'assigned'], 'करेगा': ['who', 'owner', 'responsible', 'assigned'],
  'जिम्मेदारी': ['owner', 'responsible', 'assigned'], 'डेडलाइन': ['deadline', 'due'],
  'निर्णय': ['decision', 'decided'],
};
function tokenize(value: string): string[] {
  return (value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((word) => word.length > 1);
}
export function localSearch(params: { query: string; meetingId?: string; answerLanguage?: 'auto' | 'en' | 'hi' }): SearchResponse {
  const queryTokens = tokenize(params.query);
  const expanded = Array.from(new Set(queryTokens.flatMap((word) => [word, ...(ALIASES[word] || [])])));
  const db = loadDatabase();
  const details = db.meetings.filter((detail) => !params.meetingId || detail.meeting.id === params.meetingId);
  const rows = details.flatMap((detail) => detail.segments.map((segment) => ({
    segment, detail, haystack: (detail.meeting.title + ' ' + segment.speaker + ' ' + segment.text).toLocaleLowerCase(),
  })));
  const scored = rows.map(({ segment, detail, haystack }) => {
    const hits = expanded.filter((word) => haystack.includes(word));
    return {
      segmentId: segment.id, meetingId: detail.meeting.id, meetingTitle: detail.meeting.title,
      speaker: segment.speaker, timestamp: segment.timestamp, seconds: segment.seconds,
      text: segment.text, similarity: expanded.length ? hits.length / expanded.length : 0,
    };
  }).filter((item) => item.similarity > 0).sort((a, b) => b.similarity - a.similarity).slice(0, 6);
  const taskHits = db.tasks.filter((task) => {
    const text = (task.title + ' ' + task.owner + ' ' + (task.deadline || '')).toLocaleLowerCase();
    return (!params.meetingId || task.meetingId === params.meetingId) && expanded.some((word) => text.includes(word));
  });
  const isHindi = params.answerLanguage === 'hi' || (params.answerLanguage === 'auto' && /[\u0900-\u097F]/.test(params.query));
  let answer: string;
  if (taskHits.length) {
    answer = taskHits.slice(0, 3).map((task) => isHindi
      ? task.owner + ' को “' + task.title + '” सौंपा गया है' + (task.deadline ? '; समयसीमा ' + task.deadline + ' है' : '; समयसीमा नहीं बताई गई') + ' (' + task.meetingTitle + ', ' + task.timestamp + ')'
      : task.owner + ' is assigned “' + task.title + '”' + (task.deadline ? ', due ' + task.deadline : '; no deadline was stated') + ' (' + task.meetingTitle + ', ' + task.timestamp + ').'
    ).join('\n');
  } else if (scored.length) {
    answer = (isHindi ? 'मिलान किए गए transcript प्रमाण:\n' : 'Matching transcript evidence:\n') +
      scored.slice(0, 3).map((item) => item.meetingTitle + ' · ' + item.timestamp + ' · ' + item.speaker + ': “' + item.text + '”').join('\n');
  } else {
    answer = isHindi ? 'सहेजी गई मीटिंग्स में इसका स्पष्ट उत्तर नहीं मिला।' : 'I could not find a clear answer in your saved meetings.';
  }
  return {
    query: params.query, answer,
    uncertaintyNote: scored.length || taskHits.length
      ? 'Local search uses saved transcript text and task records. Check the cited source before relying on a match.'
      : 'No matching source was found. No owner or deadline has been invented.',
    citations: scored, searchedSegmentsCount: rows.length,
  };
}
export function localCreateMeetingFromTranscript(title: string, text: string): MeetingDetail {
  const meetingId = newId();
  const stamp = nowIso();
  const segments: TranscriptSegment[] = text.split(/\n+/).map((line, index) => {
    const match = line.match(/^\[(\d{1,2}:\d{2})\]\s*([^:]+):\s*(.*)$/);
    const timestamp = match?.[1] || '00:00';
    const parts = timestamp.split(':').map(Number);
    return {
      id: newId(), meetingId, speaker: match?.[2]?.trim() || 'Speaker 1',
      timestamp, seconds: (parts[0] || 0) * 60 + (parts[1] || 0),
      text: match?.[3]?.trim() || line.trim(), seq: index + 1,
    };
  }).filter((segment) => segment.text);
  const meeting: Meeting = {
    id: meetingId, title: title || 'Imported Transcript', sourceType: 'upload',
    status: 'ready', createdAt: stamp, durationSeconds: segments.at(-1)?.seconds || 0,
    participants: Array.from(new Set(segments.map((segment) => segment.speaker))),
    summary: 'Transcript imported locally. Connect an AI provider to generate summaries, decisions and action items.',
    audioFilename: null, audioMimeType: null, consentAcceptedAt: stamp,
    isDemo: false, errorMessage: null, languagePreference: 'auto',
    detectedLanguage: /[\u0900-\u097F]/.test(text) ? 'Hindi / Hinglish' : 'English',
  };
  return persistDetail({ meeting, segments, decisions: [], tasks: [], questions: [] });
}
export function localReanalyzeMeeting(id: string): MeetingDetail {
  const detail = localFetchMeetingDetail(id);
  return persistDetail({
    ...detail,
    meeting: {
      ...detail.meeting,
      summary: detail.segments.length
        ? 'Transcript is saved locally. AI re-analysis requires connecting a Gemini API key to the server.'
        : 'No transcript content is available to analyze.',
    },
  });
}
