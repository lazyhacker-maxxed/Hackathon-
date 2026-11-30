import type {
  ActionItem,
  DeadlineStatus,
  Meeting,
  MeetingDetail,
  SearchResponse,
  TaskPriority,
  TaskStatus,
  UnresolvedQuestion,
} from './types';
import { supabase } from './supabase';
import {
  localCreateTask, localDeleteMeeting, localDeleteTask, localFetchAllTasks,
  localFetchMeetingDetail, localFetchMeetings, localFinalizeLiveMeeting,
  localRestoreDemoMeeting, localReanalyzeMeeting, localSearch, localStartLiveMeeting,
  localToggleQuestion, localUpdateTask, localCreateMeetingFromTranscript,
} from './local-store';
import type { TranscriptSegment } from './types';

async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) headers.set('Authorization', `Bearer ${data.session.access_token}`);
  }
  return fetch(input, { ...init, headers });
}

async function handleJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function fetchMeetings(): Promise<Meeting[]> {
  if (!supabase) return localFetchMeetings();
  const data = await handleJson<{ meetings: Meeting[] }>(await apiFetch('/api/meetings'));
  return data.meetings;
}

export async function fetchMeetingDetail(id: string): Promise<MeetingDetail> {
  if (!supabase) return localFetchMeetingDetail(id);
  return handleJson<MeetingDetail>(await apiFetch(`/api/meetings/${encodeURIComponent(id)}`));
}

export async function restoreDemoMeeting(): Promise<Meeting | null> {
  if (!supabase) return localRestoreDemoMeeting();
  const data = await handleJson<{ meeting: Meeting | null }>(
    await apiFetch('/api/meetings/demo', { method: 'POST' })
  );
  return data.meeting;
}

export async function uploadMeetingAudio(params: {
  file: File;
  title: string;
  consentAccepted: boolean;
  language?: 'auto' | 'en' | 'hi';
  deleteAudioAfterProcessing?: boolean;
}): Promise<MeetingDetail> {
  const formData = new FormData();
  formData.append('audio', params.file);
  formData.append('title', params.title);
  formData.append('consentAccepted', String(params.consentAccepted));
  formData.append('language', params.language || 'auto');
  formData.append('deleteAudioAfterProcessing', String(Boolean(params.deleteAudioAfterProcessing)));
  if (!supabase) {
    if (params.file.type === 'text/plain' || /\.(txt|md)$/i.test(params.file.name)) {
      const text = await params.file.text();
      return localCreateMeetingFromTranscript(params.title, text);
    }
    throw new Error('Audio transcription needs the secure AI server keys. You can use Microphone Capture in a supported browser, import a .txt transcript, or enable Whisper in the deployment settings.');
  }

  return handleJson<MeetingDetail>(
    await apiFetch('/api/meetings/upload', {
      method: 'POST',
      body: formData,
    })
  );
}

export async function startLiveMeeting(params: {
  title: string;
  consentAccepted: boolean;
  language?: 'auto' | 'en' | 'hi';
  deleteAudioAfterProcessing?: boolean;
}): Promise<Meeting> {
  if (!supabase) return localStartLiveMeeting(params);
  const data = await handleJson<{ meeting: Meeting }>(
    await apiFetch('/api/meetings/live/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    })
  );
  return data.meeting;
}

export async function finalizeLiveMeeting(params: {
  meetingId: string;
  title?: string;
  durationSeconds: number;
  audioBlob?: Blob | null;
  segments?: TranscriptSegment[];
}): Promise<MeetingDetail> {
  if (!supabase) return localFinalizeLiveMeeting(params);
  const formData = new FormData();
  if (params.title) formData.append('title', params.title);
  formData.append('durationSeconds', String(params.durationSeconds));
  if (params.audioBlob && params.audioBlob.size > 0) {
    formData.append('audio', params.audioBlob, 'live-recording.webm');
  }

  return handleJson<MeetingDetail>(
    await apiFetch(`/api/meetings/${encodeURIComponent(params.meetingId)}/live/finalize`, {
      method: 'POST',
      body: formData,
    })
  );
}

export async function reanalyzeMeeting(meetingId: string): Promise<MeetingDetail> {
  if (!supabase) return localReanalyzeMeeting(meetingId);
  return handleJson<MeetingDetail>(
    await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}/reanalyze`, {
      method: 'POST',
    })
  );
}

export async function deleteMeeting(meetingId: string): Promise<void> {
  if (!supabase) { localDeleteMeeting(meetingId); return; }
  await handleJson(
    await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}`, {
      method: 'DELETE',
    })
  );
}

export async function fetchAllTasks(): Promise<ActionItem[]> {
  if (!supabase) return localFetchAllTasks();
  const data = await handleJson<{ tasks: ActionItem[] }>(await apiFetch('/api/tasks'));
  return data.tasks;
}

export async function createTask(params: {
  meetingId: string;
  title: string;
  owner: string;
  deadline: string | null;
  deadlineStatus: DeadlineStatus;
  priority: TaskPriority;
}): Promise<ActionItem> {
  if (!supabase) return localCreateTask(params);
  const data = await handleJson<{ task: ActionItem }>(
    await apiFetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    })
  );
  return data.task;
}

export async function updateTask(
  taskId: string,
  updates: {
    title?: string;
    owner?: string;
    deadline?: string | null;
    deadlineStatus?: DeadlineStatus;
    priority?: TaskPriority;
    status?: TaskStatus;
    uncertaintyNote?: string;
  }
): Promise<ActionItem> {
  if (!supabase) return localUpdateTask(taskId, updates);
  const data = await handleJson<{ task: ActionItem }>(
    await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    })
  );
  return data.task;
}

export async function deleteTask(taskId: string): Promise<void> {
  if (!supabase) { localDeleteTask(taskId); return; }
  await handleJson(
    await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE',
    })
  );
}

export async function toggleQuestionResolved(
  questionId: string,
  resolved: boolean
): Promise<UnresolvedQuestion> {
  if (!supabase) return localToggleQuestion(questionId, resolved);
  const data = await handleJson<{ question: UnresolvedQuestion }>(
    await apiFetch(`/api/questions/${encodeURIComponent(questionId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolved }),
    })
  );
  return data.question;
}

export async function searchMeetings(params: {
  query: string;
  meetingId?: string;
  answerLanguage?: 'auto' | 'en' | 'hi';
}): Promise<SearchResponse> {
  if (!supabase) return localSearch(params);
  return handleJson<SearchResponse>(
    await apiFetch('/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    })
  );
}

export async function translateMeetingSegments(meetingId: string, target: 'en' | 'hi'): Promise<Array<{ id: string; text: string }>> {
  if (!supabase) throw new Error('On-demand AI translation requires a configured Gemini API key. The original transcript remains available offline.');
  const data = await handleJson<{ segments: Array<{ id: string; text: string }> }>(
    await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}/translate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target }),
    })
  );
  return data.segments;
}
