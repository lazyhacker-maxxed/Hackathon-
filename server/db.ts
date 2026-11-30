import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActionItem,
  DeadlineStatus,
  Decision,
  DecisionConfidence,
  Meeting,
  MeetingDetail,
  MeetingSourceType,
  MeetingStatus,
  TaskPriority,
  TaskStatus,
  TranscriptSegment,
  UnresolvedQuestion,
} from '../src/types.ts';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const DB_PATH = path.resolve(DATA_DIR, 'echomind.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS meetings (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source_type TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    participants_json TEXT NOT NULL DEFAULT '[]',
    summary TEXT NOT NULL DEFAULT '',
    audio_filename TEXT,
    audio_mime_type TEXT,
    consent_accepted_at TEXT NOT NULL,
    is_demo INTEGER NOT NULL DEFAULT 0,
    error_message TEXT
  );

  CREATE TABLE IF NOT EXISTS transcript_segments (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    speaker TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    seconds INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    embedding_json TEXT,
    seq INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_segments_meeting_seq
    ON transcript_segments(meeting_id, seq);

  CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    seconds INTEGER NOT NULL DEFAULT 0,
    confidence TEXT NOT NULL DEFAULT 'confirmed',
    source_quote TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    owner TEXT NOT NULL DEFAULT 'Unassigned',
    deadline TEXT,
    deadline_status TEXT NOT NULL DEFAULT 'none',
    priority TEXT NOT NULL DEFAULT 'Medium',
    status TEXT NOT NULL DEFAULT 'Pending',
    timestamp TEXT NOT NULL DEFAULT '00:00',
    seconds INTEGER NOT NULL DEFAULT 0,
    source_quote TEXT NOT NULL DEFAULT '',
    uncertainty_note TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS unresolved_questions (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    asked_by TEXT NOT NULL DEFAULT 'Unknown',
    timestamp TEXT NOT NULL DEFAULT '00:00',
    seconds INTEGER NOT NULL DEFAULT 0,
    context TEXT NOT NULL DEFAULT '',
    resolved INTEGER NOT NULL DEFAULT 0
  );
`);

interface MeetingRow {
  id: string;
  title: string;
  source_type: string;
  status: string;
  created_at: string;
  duration_seconds: number;
  participants_json: string;
  summary: string;
  audio_filename: string | null;
  audio_mime_type: string | null;
  consent_accepted_at: string;
  is_demo: number;
  error_message: string | null;
}

interface SegmentRow {
  id: string;
  meeting_id: string;
  speaker: string;
  timestamp: string;
  seconds: number;
  text: string;
  embedding_json: string | null;
  seq: number;
}

interface DecisionRow {
  id: string;
  meeting_id: string;
  text: string;
  timestamp: string;
  seconds: number;
  confidence: string;
  source_quote: string;
}

interface TaskRow {
  id: string;
  meeting_id: string;
  meeting_title?: string;
  title: string;
  owner: string;
  deadline: string | null;
  deadline_status: string;
  priority: string;
  status: string;
  timestamp: string;
  seconds: number;
  source_quote: string;
  uncertainty_note: string;
}

interface QuestionRow {
  id: string;
  meeting_id: string;
  question: string;
  asked_by: string;
  timestamp: string;
  seconds: number;
  context: string;
  resolved: number;
}

function safeParseArray(jsonStr: string): string[] {
  try {
    const parsed = JSON.parse(jsonStr);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function mapMeetingRow(row: MeetingRow): Meeting {
  const counts = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'In Progress' THEN 1 ELSE 0 END) AS in_progress,
        SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) AS completed
       FROM tasks WHERE meeting_id = ?`
    )
    .get(row.id) as {
    total: number;
    pending: number | null;
    in_progress: number | null;
    completed: number | null;
  };

  const decisionCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM decisions WHERE meeting_id = ?`)
    .get(row.id) as { cnt: number };

  const questionCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM unresolved_questions WHERE meeting_id = ?`)
    .get(row.id) as { cnt: number };

  return {
    id: row.id,
    title: row.title,
    sourceType: row.source_type as MeetingSourceType,
    status: row.status as MeetingStatus,
    createdAt: row.created_at,
    durationSeconds: row.duration_seconds,
    participants: safeParseArray(row.participants_json),
    summary: row.summary,
    audioFilename: row.audio_filename,
    audioMimeType: row.audio_mime_type,
    consentAcceptedAt: row.consent_accepted_at,
    isDemo: row.is_demo === 1,
    errorMessage: row.error_message,
    taskCounts: {
      total: counts.total ?? 0,
      pending: counts.pending ?? 0,
      inProgress: counts.in_progress ?? 0,
      completed: counts.completed ?? 0,
    },
    decisionCount: decisionCountRow.cnt ?? 0,
    questionCount: questionCountRow.cnt ?? 0,
  };
}

function mapTaskRow(row: TaskRow): ActionItem {
  return {
    id: row.id,
    meetingId: row.meeting_id,
    meetingTitle: row.meeting_title,
    title: row.title,
    owner: row.owner,
    deadline: row.deadline,
    deadlineStatus: row.deadline_status as DeadlineStatus,
    priority: row.priority as TaskPriority,
    status: row.status as TaskStatus,
    timestamp: row.timestamp,
    seconds: row.seconds,
    sourceQuote: row.source_quote,
    uncertaintyNote: row.uncertainty_note,
  };
}

export function listMeetings(): Meeting[] {
  const rows = db
    .prepare(`SELECT * FROM meetings ORDER BY datetime(created_at) DESC`)
    .all() as MeetingRow[];
  return rows.map(mapMeetingRow);
}

export function getMeeting(id: string): Meeting | null {
  const row = db
    .prepare(`SELECT * FROM meetings WHERE id = ?`)
    .get(id) as MeetingRow | undefined;
  return row ? mapMeetingRow(row) : null;
}

export function getMeetingDetail(id: string): MeetingDetail | null {
  const meeting = getMeeting(id);
  if (!meeting) return null;

  const segments = (
    db
      .prepare(
        `SELECT * FROM transcript_segments WHERE meeting_id = ? ORDER BY seq ASC, seconds ASC`
      )
      .all(id) as SegmentRow[]
  ).map<TranscriptSegment>((r) => ({
    id: r.id,
    meetingId: r.meeting_id,
    speaker: r.speaker,
    timestamp: r.timestamp,
    seconds: r.seconds,
    text: r.text,
    seq: r.seq,
    hasEmbedding: Boolean(r.embedding_json),
  }));

  const decisions = (
    db
      .prepare(`SELECT * FROM decisions WHERE meeting_id = ? ORDER BY seconds ASC`)
      .all(id) as DecisionRow[]
  ).map<Decision>((r) => ({
    id: r.id,
    meetingId: r.meeting_id,
    text: r.text,
    timestamp: r.timestamp,
    seconds: r.seconds,
    confidence: r.confidence as DecisionConfidence,
    sourceQuote: r.source_quote,
  }));

  const tasks = (
    db
      .prepare(`SELECT * FROM tasks WHERE meeting_id = ? ORDER BY seconds ASC`)
      .all(id) as TaskRow[]
  ).map(mapTaskRow);

  const questions = (
    db
      .prepare(
        `SELECT * FROM unresolved_questions WHERE meeting_id = ? ORDER BY seconds ASC`
      )
      .all(id) as QuestionRow[]
  ).map<UnresolvedQuestion>((r) => ({
    id: r.id,
    meetingId: r.meeting_id,
    question: r.question,
    askedBy: r.asked_by,
    timestamp: r.timestamp,
    seconds: r.seconds,
    context: r.context,
    resolved: r.resolved === 1,
  }));

  return { meeting, segments, decisions, tasks, questions };
}

export function createMeetingRecord(params: {
  id?: string;
  title: string;
  sourceType: MeetingSourceType;
  status: MeetingStatus;
  durationSeconds?: number;
  participants?: string[];
  summary?: string;
  audioFilename?: string | null;
  audioMimeType?: string | null;
  consentAcceptedAt: string;
  isDemo?: boolean;
}): Meeting {
  const id = params.id ?? crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO meetings (
      id, title, source_type, status, created_at, duration_seconds,
      participants_json, summary, audio_filename, audio_mime_type,
      consent_accepted_at, is_demo, error_message
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(
    id,
    params.title,
    params.sourceType,
    params.status,
    createdAt,
    params.durationSeconds ?? 0,
    JSON.stringify(params.participants ?? []),
    params.summary ?? '',
    params.audioFilename ?? null,
    params.audioMimeType ?? null,
    params.consentAcceptedAt,
    params.isDemo ? 1 : 0
  );
  return getMeeting(id)!;
}

export function updateMeetingMeta(
  id: string,
  updates: {
    title?: string;
    status?: MeetingStatus;
    durationSeconds?: number;
    participants?: string[];
    summary?: string;
    audioFilename?: string | null;
    audioMimeType?: string | null;
    errorMessage?: string | null;
  }
): Meeting | null {
  const current = getMeeting(id);
  if (!current) return null;

  db.prepare(
    `UPDATE meetings SET
      title = ?,
      status = ?,
      duration_seconds = ?,
      participants_json = ?,
      summary = ?,
      audio_filename = ?,
      audio_mime_type = ?,
      error_message = ?
     WHERE id = ?`
  ).run(
    updates.title ?? current.title,
    updates.status ?? current.status,
    updates.durationSeconds ?? current.durationSeconds,
    JSON.stringify(updates.participants ?? current.participants),
    updates.summary ?? current.summary,
    updates.audioFilename !== undefined
      ? updates.audioFilename
      : current.audioFilename,
    updates.audioMimeType !== undefined
      ? updates.audioMimeType
      : current.audioMimeType,
    updates.errorMessage !== undefined
      ? updates.errorMessage
      : current.errorMessage,
    id
  );
  return getMeeting(id);
}

export function insertTranscriptSegments(
  meetingId: string,
  segments: Array<{
    id?: string;
    speaker: string;
    timestamp: string;
    seconds: number;
    text: string;
    embedding?: number[] | null;
    seq: number;
  }>
): TranscriptSegment[] {
  const stmt = db.prepare(
    `INSERT INTO transcript_segments (
      id, meeting_id, speaker, timestamp, seconds, text, embedding_json, seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const created: TranscriptSegment[] = [];
  const tx = db.transaction(() => {
    for (const seg of segments) {
      const id = seg.id ?? crypto.randomUUID();
      stmt.run(
        id,
        meetingId,
        seg.speaker,
        seg.timestamp,
        seg.seconds,
        seg.text,
        seg.embedding ? JSON.stringify(seg.embedding) : null,
        seg.seq
      );
      created.push({
        id,
        meetingId,
        speaker: seg.speaker,
        timestamp: seg.timestamp,
        seconds: seg.seconds,
        text: seg.text,
        seq: seg.seq,
        hasEmbedding: Boolean(seg.embedding),
      });
    }
  });
  tx();
  return created;
}

export function updateSegmentEmbedding(segmentId: string, embedding: number[]): void {
  db.prepare(`UPDATE transcript_segments SET embedding_json = ? WHERE id = ?`).run(
    JSON.stringify(embedding),
    segmentId
  );
}

export function replaceMeetingInsights(
  meetingId: string,
  insights: {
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
): void {
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE meetings SET summary = ?, participants_json = ? WHERE id = ?`
    ).run(insights.summary, JSON.stringify(insights.participants), meetingId);

    db.prepare(`DELETE FROM decisions WHERE meeting_id = ?`).run(meetingId);
    const insertDec = db.prepare(
      `INSERT INTO decisions (id, meeting_id, text, timestamp, seconds, confidence, source_quote)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const d of insights.decisions) {
      insertDec.run(
        crypto.randomUUID(),
        meetingId,
        d.text,
        d.timestamp,
        d.seconds,
        d.confidence,
        d.sourceQuote
      );
    }

    // Preserve user-edited task statuses when re-analyzing if same title matches, otherwise replace
    const existingTasks = db
      .prepare(`SELECT title, status FROM tasks WHERE meeting_id = ?`)
      .all(meetingId) as Array<{ title: string; status: string }>;
    const statusByTitle = new Map(
      existingTasks.map((t) => [t.title.trim().toLowerCase(), t.status])
    );

    db.prepare(`DELETE FROM tasks WHERE meeting_id = ?`).run(meetingId);
    const insertTask = db.prepare(
      `INSERT INTO tasks (
        id, meeting_id, title, owner, deadline, deadline_status,
        priority, status, timestamp, seconds, source_quote, uncertainty_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const t of insights.tasks) {
      const preservedStatus =
        (statusByTitle.get(t.title.trim().toLowerCase()) as TaskStatus | undefined) ??
        'Pending';
      insertTask.run(
        crypto.randomUUID(),
        meetingId,
        t.title,
        t.owner || 'Unassigned',
        t.deadline || null,
        t.deadlineStatus,
        t.priority,
        preservedStatus,
        t.timestamp,
        t.seconds,
        t.sourceQuote,
        t.uncertaintyNote
      );
    }

    db.prepare(`DELETE FROM unresolved_questions WHERE meeting_id = ?`).run(
      meetingId
    );
    const insertQ = db.prepare(
      `INSERT INTO unresolved_questions (
        id, meeting_id, question, asked_by, timestamp, seconds, context, resolved
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
    );
    for (const q of insights.questions) {
      insertQ.run(
        crypto.randomUUID(),
        meetingId,
        q.question,
        q.askedBy || 'Unknown',
        q.timestamp,
        q.seconds,
        q.context
      );
    }
  });
  tx();
}

export function deleteMeetingRecord(id: string): { deleted: boolean; audioFilename: string | null } {
  const row = db
    .prepare(`SELECT audio_filename FROM meetings WHERE id = ?`)
    .get(id) as { audio_filename: string | null } | undefined;
  if (!row) return { deleted: false, audioFilename: null };

  db.prepare(`DELETE FROM meetings WHERE id = ?`).run(id);
  return { deleted: true, audioFilename: row.audio_filename };
}

export function listAllTasks(): ActionItem[] {
  const rows = db
    .prepare(
      `SELECT t.*, m.title AS meeting_title
       FROM tasks t
       JOIN meetings m ON t.meeting_id = m.id
       ORDER BY
         CASE t.status WHEN 'In Progress' THEN 1 WHEN 'Pending' THEN 2 ELSE 3 END,
         CASE t.priority WHEN 'Urgent' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END,
         datetime(m.created_at) DESC`
    )
    .all() as TaskRow[];
  return rows.map(mapTaskRow);
}

export function createTaskRecord(params: {
  meetingId: string;
  title: string;
  owner: string;
  deadline: string | null;
  deadlineStatus: DeadlineStatus;
  priority: TaskPriority;
  status?: TaskStatus;
  timestamp?: string;
  seconds?: number;
  sourceQuote?: string;
  uncertaintyNote?: string;
}): ActionItem | null {
  const meeting = getMeeting(params.meetingId);
  if (!meeting) return null;

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO tasks (
      id, meeting_id, title, owner, deadline, deadline_status,
      priority, status, timestamp, seconds, source_quote, uncertainty_note
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.meetingId,
    params.title,
    params.owner || 'Unassigned',
    params.deadline,
    params.deadlineStatus,
    params.priority,
    params.status ?? 'Pending',
    params.timestamp ?? 'Manual',
    params.seconds ?? 0,
    params.sourceQuote ?? '',
    params.uncertaintyNote ?? ''
  );

  const row = db
    .prepare(
      `SELECT t.*, m.title AS meeting_title FROM tasks t JOIN meetings m ON t.meeting_id = m.id WHERE t.id = ?`
    )
    .get(id) as TaskRow;
  return mapTaskRow(row);
}

export function updateTaskRecord(
  id: string,
  updates: {
    title?: string;
    owner?: string;
    deadline?: string | null;
    deadlineStatus?: DeadlineStatus;
    priority?: TaskPriority;
    status?: TaskStatus;
    uncertaintyNote?: string;
  }
): ActionItem | null {
  const existing = db
    .prepare(
      `SELECT t.*, m.title AS meeting_title FROM tasks t JOIN meetings m ON t.meeting_id = m.id WHERE t.id = ?`
    )
    .get(id) as TaskRow | undefined;
  if (!existing) return null;

  db.prepare(
    `UPDATE tasks SET
      title = ?,
      owner = ?,
      deadline = ?,
      deadline_status = ?,
      priority = ?,
      status = ?,
      uncertainty_note = ?
     WHERE id = ?`
  ).run(
    updates.title ?? existing.title,
    updates.owner ?? existing.owner,
    updates.deadline !== undefined ? updates.deadline : existing.deadline,
    updates.deadlineStatus ?? existing.deadline_status,
    updates.priority ?? existing.priority,
    updates.status ?? existing.status,
    updates.uncertaintyNote ?? existing.uncertainty_note,
    id
  );

  const updated = db
    .prepare(
      `SELECT t.*, m.title AS meeting_title FROM tasks t JOIN meetings m ON t.meeting_id = m.id WHERE t.id = ?`
    )
    .get(id) as TaskRow;
  return mapTaskRow(updated);
}

export function deleteTaskRecord(id: string): boolean {
  const res = db.prepare(`DELETE FROM tasks WHERE id = ?`).run(id);
  return res.changes > 0;
}

export function updateQuestionResolved(
  id: string,
  resolved: boolean
): UnresolvedQuestion | null {
  const existing = db
    .prepare(`SELECT * FROM unresolved_questions WHERE id = ?`)
    .get(id) as QuestionRow | undefined;
  if (!existing) return null;

  db.prepare(`UPDATE unresolved_questions SET resolved = ? WHERE id = ?`).run(
    resolved ? 1 : 0,
    id
  );

  const row = db
    .prepare(`SELECT * FROM unresolved_questions WHERE id = ?`)
    .get(id) as QuestionRow;
  return {
    id: row.id,
    meetingId: row.meeting_id,
    question: row.question,
    askedBy: row.asked_by,
    timestamp: row.timestamp,
    seconds: row.seconds,
    context: row.context,
    resolved: row.resolved === 1,
  };
}

export function getSearchableSegments(meetingId?: string): Array<{
  segmentId: string;
  meetingId: string;
  meetingTitle: string;
  speaker: string;
  timestamp: string;
  seconds: number;
  text: string;
  embedding: number[] | null;
}> {
  const sql = meetingId
    ? `SELECT s.id AS segment_id, s.meeting_id, m.title AS meeting_title, s.speaker, s.timestamp, s.seconds, s.text, s.embedding_json
       FROM transcript_segments s
       JOIN meetings m ON s.meeting_id = m.id
       WHERE s.meeting_id = ?
       ORDER BY s.seq ASC`
    : `SELECT s.id AS segment_id, s.meeting_id, m.title AS meeting_title, s.speaker, s.timestamp, s.seconds, s.text, s.embedding_json
       FROM transcript_segments s
       JOIN meetings m ON s.meeting_id = m.id
       ORDER BY datetime(m.created_at) DESC, s.seq ASC`;

  const rows = (
    meetingId ? db.prepare(sql).all(meetingId) : db.prepare(sql).all()
  ) as Array<{
    segment_id: string;
    meeting_id: string;
    meeting_title: string;
    speaker: string;
    timestamp: string;
    seconds: number;
    text: string;
    embedding_json: string | null;
  }>;

  return rows.map((r) => {
    let embedding: number[] | null = null;
    if (r.embedding_json) {
      try {
        const parsed = JSON.parse(r.embedding_json);
        if (Array.isArray(parsed)) embedding = parsed;
      } catch {
        embedding = null;
      }
    }
    return {
      segmentId: r.segment_id,
      meetingId: r.meeting_id,
      meetingTitle: r.meeting_title,
      speaker: r.speaker,
      timestamp: r.timestamp,
      seconds: r.seconds,
      text: r.text,
      embedding,
    };
  });
}

export function seedDemoMeetingIfNeeded(force = false): Meeting | null {
  if (!force) {
    const existingCount = db
      .prepare(`SELECT COUNT(*) AS cnt FROM meetings`)
      .get() as { cnt: number };
    if (existingCount.cnt > 0) return null;
  } else {
    const existingDemo = db
      .prepare(`SELECT id FROM meetings WHERE is_demo = 1`)
      .get() as { id: string } | undefined;
    if (existingDemo) {
      return getMeeting(existingDemo.id);
    }
  }

  const demoId = 'demo-q4-launch-sync';
  const existingById = getMeeting(demoId);
  if (existingById) return existingById;

  const meeting = createMeetingRecord({
    id: demoId,
    title: 'Q4 Product Launch & Architecture Sync (Sample)',
    sourceType: 'demo',
    status: 'ready',
    durationSeconds: 348,
    participants: ['Maya Chen', 'Devon Brooks', 'Priya Nair', 'Alex Rivera'],
    summary:
      'The team aligned on freezing the v2.4 billing schema before Friday’s release candidate and switching the customer onboarding walkthrough to a modular slide deck. Maya will finalize the executive launch presentation by December 4, Devon is taking ownership of the API rate-limiter migration, and Priya will coordinate the security regression suite. Load-testing ownership for the EU webhook worker remains unassigned, and the regional rollout date is not yet finalized pending latency benchmarks.',
    consentAcceptedAt: new Date().toISOString(),
    isDemo: true,
  });

  const demoSegments = [
    {
      speaker: 'Maya Chen',
      timestamp: '00:12',
      seconds: 12,
      text: 'Thanks everyone for joining the Q4 launch sync. Our goal today is to lock down the release candidate scope, confirm owners for the executive presentation, and resolve any blockers on the billing migration.',
      seq: 1,
    },
    {
      speaker: 'Devon Brooks',
      timestamp: '00:44',
      seconds: 44,
      text: 'On the backend side, we should freeze the v2.4 billing schema before Friday so QA has a stable target. Adding new webhook fields mid-sprint has caused two staging rollbacks already.',
      seq: 2,
    },
    {
      speaker: 'Priya Nair',
      timestamp: '01:18',
      seconds: 78,
      text: 'Agreed. Let’s officially freeze the v2.4 billing schema after today’s merge window. I will run the full security and permission regression suite against staging by Thursday at 5 PM.',
      seq: 3,
    },
    {
      speaker: 'Alex Rivera',
      timestamp: '01:55',
      seconds: 115,
      text: 'Makes sense. What about the customer onboarding walkthrough for the enterprise webinar? Right now it’s a 40-slide monolith that’s hard for sales engineers to customize.',
      seq: 4,
    },
    {
      speaker: 'Maya Chen',
      timestamp: '02:29',
      seconds: 149,
      text: 'Good point, Alex. Let’s split the enterprise deck into a core 12-slide product narrative plus modular industry appendices. I’ll take responsibility for assembling the executive launch presentation and delivering the final deck by December 4.',
      seq: 5,
    },
    {
      speaker: 'Devon Brooks',
      timestamp: '03:06',
      seconds: 186,
      text: 'I’ll handle migrating the API rate-limiter to the new Redis cluster before Wednesday noon so the webinar demo environment doesn’t hit burst throttling.',
      seq: 6,
    },
    {
      speaker: 'Alex Rivera',
      timestamp: '03:42',
      seconds: 222,
      text: 'Also, we noticed elevated latency on the EU webhook worker yesterday. Someone needs to run a sustained 10k-req/min load test on that worker before we commit to the European rollout date.',
      seq: 7,
    },
    {
      speaker: 'Maya Chen',
      timestamp: '04:15',
      seconds: 255,
      text: 'Right — let’s capture that as a high-priority task, though nobody on the call right now has SRE bandwidth confirmed. We’ll need to check with Sam’s infra team offline to see who owns it and when.',
      seq: 8,
    },
    {
      speaker: 'Priya Nair',
      timestamp: '04:50',
      seconds: 290,
      text: 'And for the enterprise rollout date in Europe, are we targeting December 12 or waiting until January?',
      seq: 9,
    },
    {
      speaker: 'Devon Brooks',
      timestamp: '05:18',
      seconds: 318,
      text: 'Let’s hold off on committing to a European rollout date until those latency benchmarks come back. Oh, and Alex, can you draft the customer migration FAQ for the legacy webhook deprecation?',
      seq: 10,
    },
    {
      speaker: 'Alex Rivera',
      timestamp: '05:39',
      seconds: 339,
      text: 'Yes, I can draft the migration FAQ — I don’t have an exact date yet, maybe sometime early next week depending on product marketing review.',
      seq: 11,
    },
  ];

  insertTranscriptSegments(demoId, demoSegments);

  replaceMeetingInsights(demoId, {
    summary: meeting.summary,
    participants: meeting.participants,
    decisions: [
      {
        text: 'Freeze the v2.4 billing schema after today’s merge window to stabilize staging for QA.',
        timestamp: '01:18',
        seconds: 78,
        confidence: 'confirmed',
        sourceQuote:
          'Let’s officially freeze the v2.4 billing schema after today’s merge window.',
      },
      {
        text: 'Restructure the enterprise onboarding walkthrough into a 12-slide core narrative with modular appendices.',
        timestamp: '02:29',
        seconds: 149,
        confidence: 'confirmed',
        sourceQuote:
          'Let’s split the enterprise deck into a core 12-slide product narrative plus modular industry appendices.',
      },
      {
        text: 'Tentatively defer setting a European rollout date until EU webhook latency benchmarks are complete.',
        timestamp: '05:18',
        seconds: 318,
        confidence: 'uncertain',
        sourceQuote:
          'Let’s hold off on committing to a European rollout date until those latency benchmarks come back.',
      },
    ],
    tasks: [
      {
        title: 'Finalize executive launch presentation (12-slide core + appendices)',
        owner: 'Maya Chen',
        deadline: '2026-12-04',
        deadlineStatus: 'explicit',
        priority: 'High',
        timestamp: '02:29',
        seconds: 149,
        sourceQuote:
          'I’ll take responsibility for assembling the executive launch presentation and delivering the final deck by December 4.',
        uncertaintyNote: '',
      },
      {
        title: 'Migrate API rate-limiter to the new Redis cluster',
        owner: 'Devon Brooks',
        deadline: '2026-12-02',
        deadlineStatus: 'explicit',
        priority: 'Urgent',
        timestamp: '03:06',
        seconds: 186,
        sourceQuote:
          'I’ll handle migrating the API rate-limiter to the new Redis cluster before Wednesday noon',
        uncertaintyNote: '',
      },
      {
        title: 'Run full security and permission regression suite against staging',
        owner: 'Priya Nair',
        deadline: '2026-12-03',
        deadlineStatus: 'explicit',
        priority: 'High',
        timestamp: '01:18',
        seconds: 78,
        sourceQuote:
          'I will run the full security and permission regression suite against staging by Thursday at 5 PM.',
        uncertaintyNote: '',
      },
      {
        title: 'Execute sustained 10k-req/min load test on the EU webhook worker',
        owner: 'Unassigned',
        deadline: null,
        deadlineStatus: 'none',
        priority: 'High',
        timestamp: '04:15',
        seconds: 255,
        sourceQuote:
          'nobody on the call right now has SRE bandwidth confirmed. We’ll need to check with Sam’s infra team offline',
        uncertaintyNote:
          'Owner and deadline not confirmed on call; pending SRE availability check.',
      },
      {
        title: 'Draft customer migration FAQ for legacy webhook deprecation',
        owner: 'Alex Rivera',
        deadline: 'Early next week (uncertain)',
        deadlineStatus: 'uncertain',
        priority: 'Medium',
        timestamp: '05:39',
        seconds: 339,
        sourceQuote:
          'I don’t have an exact date yet, maybe sometime early next week depending on product marketing review.',
        uncertaintyNote:
          'Speaker gave an approximate timeframe pending product marketing review.',
      },
    ],
    questions: [
      {
        question: 'Which engineer from Sam’s infrastructure team will own the EU webhook worker load test?',
        askedBy: 'Maya Chen',
        timestamp: '04:15',
        seconds: 255,
        context: 'No SRE representative was present on the call to confirm capacity.',
      },
      {
        question: 'Will the European regional rollout happen on December 12 or shift to January?',
        askedBy: 'Priya Nair',
        timestamp: '04:50',
        seconds: 290,
        context: 'Deferred until latency benchmark results from the EU worker are reviewed.',
      },
      {
        question: 'When will product marketing be available to review the legacy webhook deprecation FAQ?',
        askedBy: 'Alex Rivera',
        timestamp: '05:39',
        seconds: 339,
        context: 'Blocks final publishing timeline for the customer migration FAQ.',
      },
    ],
  });

  return getMeeting(demoId);
}
