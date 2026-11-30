import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  HelpCircle,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  Volume2,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import {
  createTask,
  deleteMeeting,
  reanalyzeMeeting,
  translateMeetingSegments,
  toggleQuestionResolved,
  updateTask,
} from '../api';
import type {
  ActionItem,
  DeadlineStatus,
  MeetingDetail,
  TaskPriority,
  TaskStatus,
} from '../types';

interface MeetingWorkspaceViewProps {
  detail: MeetingDetail;
  highlightSeconds: number | null;
  onDetailUpdated: (updated: MeetingDetail) => void;
  onMeetingDeleted: (meetingId: string) => void;
  onAskAboutMeeting: (meetingId: string) => void;
}

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function MeetingWorkspaceView({
  detail,
  highlightSeconds,
  onDetailUpdated,
  onMeetingDeleted,
  onAskAboutMeeting,
}: MeetingWorkspaceViewProps) {
  const { meeting, segments, decisions, tasks, questions } = detail;

  const [mobilePane, setMobilePane] = useState<'insights' | 'transcript'>('insights');
  const [transcriptFilter, setTranscriptFilter] = useState('');
  const [translationLanguage, setTranslationLanguage] = useState<'original' | 'en' | 'hi'>('original');
  const [translatedSegments, setTranslatedSegments] = useState<{ en: Record<string, string>; hi: Record<string, string> }>({ en: {}, hi: {} });
  const [translationBusy, setTranslationBusy] = useState(false);
  const [activeTimestampSec, setActiveTimestampSec] = useState<number | null>(
    highlightSeconds
  );
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<{
    title: string;
    owner: string;
    deadline: string;
    deadlineStatus: DeadlineStatus;
    priority: TaskPriority;
  }>({
    title: '',
    owner: '',
    deadline: '',
    deadlineStatus: 'none',
    priority: 'Medium',
  });

  const [showAddTask, setShowAddTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskOwner, setNewTaskOwner] = useState('');
  const [newTaskDeadline, setNewTaskDeadline] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<TaskPriority>('Medium');

  const [reanalyzing, setReanalyzing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const segmentRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (highlightSeconds !== null) {
      jumpToTimestamp(highlightSeconds);
    }
  }, [highlightSeconds, meeting.id]);

  const jumpToTimestamp = (seconds: number) => {
    setActiveTimestampSec(seconds);
    setMobilePane('transcript');

    // Find closest segment
    const closest = segments.reduce<(typeof segments)[number] | null>((best, seg) => {
      if (!best) return seg;
      return Math.abs(seg.seconds - seconds) < Math.abs(best.seconds - seconds)
        ? seg
        : best;
    }, null);

    if (closest && segmentRefs.current[closest.id]) {
      segmentRefs.current[closest.id]?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }

    if (audioRef.current && meeting.audioFilename) {
      audioRef.current.currentTime = seconds;
      audioRef.current.play().catch(() => {});
    }
  };

  const handleStatusChange = async (task: ActionItem, nextStatus: TaskStatus) => {
    setActionError(null);
    try {
      const updatedTask = await updateTask(task.id, { status: nextStatus });
      onDetailUpdated({
        ...detail,
        tasks: tasks.map((t) => (t.id === task.id ? updatedTask : t)),
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update task.');
    }
  };

  const startEditingTask = (task: ActionItem) => {
    setEditingTaskId(task.id);
    setEditForm({
      title: task.title,
      owner: task.owner,
      deadline: task.deadline ?? '',
      deadlineStatus: task.deadlineStatus,
      priority: task.priority,
    });
  };

  const saveTaskEdit = async (taskId: string) => {
    setActionError(null);
    try {
      const cleanDeadline = editForm.deadline.trim();
      const nextDeadlineStatus: DeadlineStatus = cleanDeadline
        ? editForm.deadlineStatus === 'none'
          ? 'explicit'
          : editForm.deadlineStatus
        : 'none';
      const updated = await updateTask(taskId, {
        title: editForm.title.trim(),
        owner: editForm.owner.trim() || 'Unassigned',
        deadline: cleanDeadline || null,
        deadlineStatus: nextDeadlineStatus,
        priority: editForm.priority,
      });
      onDetailUpdated({
        ...detail,
        tasks: tasks.map((t) => (t.id === taskId ? updated : t)),
      });
      setEditingTaskId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save task changes.');
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    setActionError(null);
    try {
      const created = await createTask({
        meetingId: meeting.id,
        title: newTaskTitle.trim(),
        owner: newTaskOwner.trim() || 'Unassigned',
        deadline: newTaskDeadline.trim() || null,
        deadlineStatus: newTaskDeadline.trim() ? 'explicit' : 'none',
        priority: newTaskPriority,
      });
      onDetailUpdated({
        ...detail,
        tasks: [...tasks, created],
      });
      setNewTaskTitle('');
      setNewTaskOwner('');
      setNewTaskDeadline('');
      setShowAddTask(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to add task.');
    }
  };

  const handleToggleQuestion = async (qId: string, resolved: boolean) => {
    setActionError(null);
    try {
      const updated = await toggleQuestionResolved(qId, resolved);
      onDetailUpdated({
        ...detail,
        questions: questions.map((q) => (q.id === qId ? updated : q)),
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update question.');
    }
  };

  const handleReanalyze = async () => {
    setReanalyzing(true);
    setActionError(null);
    try {
      const updated = await reanalyzeMeeting(meeting.id);
      onDetailUpdated(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Re-analysis failed.');
    } finally {
      setReanalyzing(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setActionError(null);
    try {
      await deleteMeeting(meeting.id);
      onMeetingDeleted(meeting.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete meeting.');
      setDeleting(false);
    }
  };

  const handleTranslationChange = async (target: 'original' | 'en' | 'hi') => {
    setTranslationLanguage(target);
    if (target === 'original' || segments.every((segment) => translatedSegments[target][segment.id])) return;
    setTranslationBusy(true);
    setActionError(null);
    try {
      const translated = await translateMeetingSegments(meeting.id, target);
      setTranslatedSegments((current) => ({
        ...current,
        [target]: { ...current[target], ...Object.fromEntries(translated.map((segment) => [segment.id, segment.text])) },
      }));
    } catch (error) {
      setTranslationLanguage('original');
      setActionError(error instanceof Error ? error.message : 'Transcript translation failed.');
    } finally {
      setTranslationBusy(false);
    }
  };

  const filteredSegments = transcriptFilter.trim()
    ? segments.filter((s) => {
        const q = transcriptFilter.toLowerCase();
        return (
          s.text.toLowerCase().includes(q) || s.speaker.toLowerCase().includes(q)
        );
      })
    : segments;

  const sourceLabel =
    meeting.isDemo
      ? 'Sample Demo Meeting'
      : meeting.sourceType === 'live'
        ? 'Live Recording'
        : 'Uploaded Audio';

  return (
    <div className="space-y-6">
      {/* Meeting Header & Audio Playback */}
      <div className="rounded-xl border border-white/8 bg-[#101420] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span className="font-medium text-indigo-300">{sourceLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{formatDate(meeting.createdAt)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {formatDuration(meeting.durationSeconds)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {meeting.participants.length} participants
              </span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-50 text-balance">
              {meeting.title}
            </h1>
            {meeting.participants.length > 0 && (
              <p className="text-xs text-slate-400">
                Participants: {meeting.participants.join(', ')}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onAskAboutMeeting(meeting.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#161B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#1E2538] transition-colors whitespace-nowrap"
            >
              <Search className="h-3.5 w-3.5 text-blue-400" />
              Search Meeting
            </button>

            <button
              type="button"
              onClick={handleReanalyze}
              disabled={reanalyzing || segments.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#161B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#1E2538] transition-colors disabled:opacity-40 whitespace-nowrap"
            >
              {reanalyzing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Re-analyze
            </button>

            {confirmDelete ? (
              <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5">
                <span className="text-xs text-rose-200 whitespace-nowrap">
                  Delete permanently?
                </span>
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting}
                  className="rounded bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-500 whitespace-nowrap"
                >
                  {deleting ? 'Deleting...' : 'Confirm'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="text-xs text-slate-300 hover:text-white px-1.5"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#161B2A] px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10 hover:border-rose-500/30 transition-colors whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            )}
          </div>
        </div>

        {meeting.audioFilename && (
          <div className="pt-3 border-t border-white/8 flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-400 shrink-0">
              <Volume2 className="h-4 w-4 text-indigo-400" />
              <span>Original Recording</span>
            </div>
            <audio
              ref={audioRef}
              controls
              preload="metadata"
              src={`/api/meetings/${encodeURIComponent(meeting.id)}/audio`}
              className="h-9 flex-1 min-w-[240px]"
            />
          </div>
        )}

        {meeting.status === 'error' && meeting.errorMessage && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            Processing error: {meeting.errorMessage}
          </div>
        )}

        {actionError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
            {actionError}
          </div>
        )}
      </div>

      {/* Mobile Pane Toggle */}
      <div className="lg:hidden grid grid-cols-2 gap-1 rounded-lg border border-white/8 bg-[#101420] p-1">
        <button
          type="button"
          onClick={() => setMobilePane('insights')}
          className={`rounded-md py-2 text-xs font-medium transition-colors ${
            mobilePane === 'insights'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          AI Insights ({tasks.length + decisions.length})
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('transcript')}
          className={`rounded-md py-2 text-xs font-medium transition-colors ${
            mobilePane === 'transcript'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Original Transcript ({segments.length})
        </button>
      </div>

      {/* Two-Column Clear Separation: AI Insights vs Original Transcript */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* AI-GENERATED INSIGHTS COLUMN */}
        <div
          className={`lg:col-span-7 space-y-6 ${
            mobilePane === 'insights' ? 'block' : 'hidden lg:block'
          }`}
        >
          {/* Executive Summary */}
          <section className="rounded-xl border border-indigo-500/20 bg-[#101420] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  Meeting Summary
                </h2>
              </div>
              <span className="text-xs text-indigo-300/90">
                AI-Synthesized · Grounded in transcript
              </span>
            </div>
            <p className="text-sm text-slate-300 leading-relaxed">
              {meeting.summary || 'No summary generated yet.'}
            </p>
          </section>

          {/* Action Items */}
          <section className="rounded-xl border border-white/8 bg-[#101420] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Action Items ({tasks.length})
                </h2>
                <p className="text-xs text-slate-400">
                  AI-Extracted · Unclear owners or deadlines are explicitly flagged
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddTask((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#161B2A] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#1E2538] whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Task
              </button>
            </div>

            {showAddTask && (
              <form
                onSubmit={handleCreateTask}
                className="rounded-lg border border-indigo-500/25 bg-[#0A0D15] p-4 space-y-3"
              >
                <input
                  type="text"
                  required
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder="Task description..."
                  className="w-full rounded-md border border-white/10 bg-[#111521] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    value={newTaskOwner}
                    onChange={(e) => setNewTaskOwner(e.target.value)}
                    placeholder="Owner (or Unassigned)"
                    className="rounded-md border border-white/10 bg-[#111521] px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                  />
                  <input
                    type="date"
                    value={newTaskDeadline}
                    onChange={(e) => setNewTaskDeadline(e.target.value)}
                    className="rounded-md border border-white/10 bg-[#111521] px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                  <select
                    value={newTaskPriority}
                    onChange={(e) =>
                      setNewTaskPriority(e.target.value as TaskPriority)
                    }
                    className="rounded-md border border-white/10 bg-[#111521] px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="Low">Low Priority</option>
                    <option value="Medium">Medium Priority</option>
                    <option value="High">High Priority</option>
                    <option value="Urgent">Urgent Priority</option>
                  </select>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddTask(false)}
                    className="rounded-md px-3 py-1.5 text-xs text-slate-400 hover:text-slate-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-md bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                  >
                    Save Task
                  </button>
                </div>
              </form>
            )}

            {tasks.length === 0 ? (
              <p className="text-sm text-slate-400 py-4">
                No action items were detected in this transcript.
              </p>
            ) : (
              <div className="divide-y divide-white/8">
                {tasks.map((task) => {
                  const isEditing = editingTaskId === task.id;
                  return (
                    <div key={task.id} className="py-4 first:pt-1 last:pb-1 space-y-2">
                      {isEditing ? (
                        <div className="space-y-3 rounded-lg border border-indigo-500/30 bg-[#0A0D15] p-3.5">
                          <input
                            type="text"
                            value={editForm.title}
                            onChange={(e) =>
                              setEditForm((f) => ({ ...f, title: e.target.value }))
                            }
                            className="w-full rounded-md border border-white/10 bg-[#111521] px-3 py-1.5 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
                          />
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={editForm.owner}
                              onChange={(e) =>
                                setEditForm((f) => ({ ...f, owner: e.target.value }))
                              }
                              placeholder="Owner (or Unassigned)"
                              className="rounded-md border border-white/10 bg-[#111521] px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                            />
                            <input
                              type="text"
                              value={editForm.deadline}
                              onChange={(e) =>
                                setEditForm((f) => ({
                                  ...f,
                                  deadline: e.target.value,
                                  deadlineStatus: e.target.value.trim()
                                    ? 'explicit'
                                    : 'none',
                                }))
                              }
                              placeholder="YYYY-MM-DD or clear"
                              className="rounded-md border border-white/10 bg-[#111521] px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                            />
                            <select
                              value={editForm.priority}
                              onChange={(e) =>
                                setEditForm((f) => ({
                                  ...f,
                                  priority: e.target.value as TaskPriority,
                                }))
                              }
                              className="rounded-md border border-white/10 bg-[#111521] px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                            >
                              <option value="Low">Low</option>
                              <option value="Medium">Medium</option>
                              <option value="High">High</option>
                              <option value="Urgent">Urgent</option>
                            </select>
                          </div>
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingTaskId(null)}
                              className="px-3 py-1 text-xs text-slate-400 hover:text-slate-200"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => saveTaskEdit(task.id)}
                              className="rounded-md bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500"
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <button
                                type="button"
                                onClick={() =>
                                  handleStatusChange(
                                    task,
                                    task.status === 'Completed'
                                      ? 'Pending'
                                      : task.status === 'Pending'
                                        ? 'In Progress'
                                        : 'Completed'
                                  )
                                }
                                title="Cycle task status"
                                className="mt-0.5 text-slate-400 hover:text-indigo-400 transition-colors shrink-0"
                              >
                                {task.status === 'Completed' ? (
                                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                                ) : task.status === 'In Progress' ? (
                                  <Clock className="h-4 w-4 text-blue-400" />
                                ) : (
                                  <Circle className="h-4 w-4 text-slate-500" />
                                )}
                              </button>
                              <div className="space-y-1 min-w-0">
                                <p
                                  className={`text-sm font-medium ${
                                    task.status === 'Completed'
                                      ? 'line-through text-slate-500'
                                      : 'text-slate-100'
                                  }`}
                                >
                                  {task.title}
                                </p>
                                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                                  <span
                                    className={`inline-flex items-center gap-1 ${
                                      task.owner === 'Unassigned'
                                        ? 'text-amber-300 font-medium'
                                        : 'text-slate-200'
                                    }`}
                                  >
                                    <UserCheck className="h-3.5 w-3.5" />
                                    {task.owner}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span
                                    className={`inline-flex items-center gap-1 ${
                                      task.deadlineStatus === 'uncertain'
                                        ? 'text-amber-300'
                                        : ''
                                    }`}
                                  >
                                    <Calendar className="h-3.5 w-3.5" />
                                    {task.deadline
                                      ? task.deadline
                                      : 'No deadline stated'}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span
                                    className={
                                      task.priority === 'Urgent'
                                        ? 'text-rose-300 font-medium'
                                        : task.priority === 'High'
                                          ? 'text-amber-300'
                                          : 'text-slate-400'
                                    }
                                  >
                                    {task.priority} priority
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span
                                    className={
                                      task.status === 'Completed'
                                        ? 'text-emerald-300'
                                        : task.status === 'In Progress'
                                          ? 'text-blue-300'
                                          : 'text-slate-400'
                                    }
                                  >
                                    {task.status}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => jumpToTimestamp(task.seconds)}
                                className="font-mono text-xs tabular-nums text-indigo-400 hover:text-indigo-300 hover:underline whitespace-nowrap"
                              >
                                {task.timestamp}
                              </button>
                              <button
                                type="button"
                                onClick={() => startEditingTask(task)}
                                className="text-xs text-slate-400 hover:text-slate-200 whitespace-nowrap"
                              >
                                Edit
                              </button>
                            </div>
                          </div>

                          {(task.uncertaintyNote || task.sourceQuote) && (
                            <div className="pl-6 space-y-1">
                              {task.uncertaintyNote && (
                                <p className="inline-flex items-center gap-1.5 text-xs text-amber-300">
                                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                  <span>{task.uncertaintyNote}</span>
                                </p>
                              )}
                              {task.sourceQuote && (
                                <p className="text-xs text-slate-500 italic">
                                  “{task.sourceQuote}”
                                </p>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Key Decisions */}
          <section className="rounded-xl border border-white/8 bg-[#101420] p-5 space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Key Decisions ({decisions.length})
              </h2>
              <p className="text-xs text-slate-400">
                AI-Identified · Cited directly from speaker turns
              </p>
            </div>
            {decisions.length === 0 ? (
              <p className="text-sm text-slate-400">No explicit decisions detected.</p>
            ) : (
              <ul className="divide-y divide-white/8">
                {decisions.map((d) => (
                  <li key={d.id} className="py-3 first:pt-1 last:pb-1 space-y-1">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <CheckCircle2
                          className={`h-4 w-4 mt-0.5 shrink-0 ${
                            d.confidence === 'uncertain'
                              ? 'text-amber-400'
                              : 'text-emerald-400'
                          }`}
                        />
                        <span className="text-sm text-slate-200">{d.text}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => jumpToTimestamp(d.seconds)}
                        className="font-mono text-xs tabular-nums text-indigo-400 hover:text-indigo-300 hover:underline shrink-0"
                      >
                        {d.timestamp}
                      </button>
                    </div>
                    <div className="pl-6 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span
                        className={
                          d.confidence === 'uncertain'
                            ? 'text-amber-300 font-medium'
                            : 'text-emerald-300'
                        }
                      >
                        {d.confidence === 'uncertain'
                          ? 'Tentative / Uncertain'
                          : 'Confirmed Decision'}
                      </span>
                      {d.sourceQuote && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-500 italic">
                            “{d.sourceQuote}”
                          </span>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Unresolved Questions */}
          <section className="rounded-xl border border-white/8 bg-[#101420] p-5 space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Unresolved Questions ({questions.length})
              </h2>
              <p className="text-xs text-slate-400">
                Open blockers or questions left unanswered in the meeting
              </p>
            </div>
            {questions.length === 0 ? (
              <p className="text-sm text-slate-400">
                No unresolved questions flagged.
              </p>
            ) : (
              <ul className="divide-y divide-white/8">
                {questions.map((q) => (
                  <li key={q.id} className="py-3 first:pt-1 last:pb-1 space-y-1.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <HelpCircle
                          className={`h-4 w-4 mt-0.5 shrink-0 ${
                            q.resolved ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        />
                        <span
                          className={`text-sm ${
                            q.resolved ? 'line-through text-slate-500' : 'text-slate-200'
                          }`}
                        >
                          {q.question}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => jumpToTimestamp(q.seconds)}
                        className="font-mono text-xs tabular-nums text-indigo-400 hover:text-indigo-300 hover:underline shrink-0"
                      >
                        {q.timestamp}
                      </button>
                    </div>
                    <div className="pl-6 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                      <span>
                        Raised by {q.askedBy}
                        {q.context ? ` · ${q.context}` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleToggleQuestion(q.id, !q.resolved)}
                        className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 whitespace-nowrap"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {q.resolved ? 'Reopen' : 'Mark Resolved'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* ORIGINAL VERBATIM TRANSCRIPT COLUMN */}
        <section
          className={`lg:col-span-5 rounded-xl border border-white/8 bg-[#0D101A] flex flex-col lg:sticky lg:top-6 max-h-[780px] ${
            mobilePane === 'transcript' ? 'block' : 'hidden lg:flex'
          }`}
        >
          <div className="border-b border-white/8 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  {translationLanguage === 'original' ? 'Original Verbatim Transcript' : translationLanguage === 'hi' ? 'Hindi Translation' : 'English Translation'}
                </h2>
                <p className="text-xs text-slate-400">
                  Word-for-word speech record · Click timestamp to sync
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select aria-label="Transcript language" value={translationLanguage} disabled={translationBusy} onChange={(e) => void handleTranslationChange(e.target.value as 'original' | 'en' | 'hi')} className="rounded-md border border-white/10 bg-[#090B11] px-2 py-1.5 text-[11px] text-slate-300 focus:border-indigo-500 focus:outline-none">
                  <option value="original">Original</option>
                  <option value="en">Translate to English</option>
                  <option value="hi">Translate to Hindi</option>
                </select>
                {translationBusy ? <span className="text-[10px] text-indigo-300">Translating…</span> : <span className="font-mono text-xs tabular-nums text-slate-500">{segments.length} turns</span>}
              </div>
            </div>

            <input
              type="text"
              value={transcriptFilter}
              onChange={(e) => setTranscriptFilter(e.target.value)}
              placeholder="Filter transcript by speaker or keyword..."
              className="w-full rounded-lg border border-white/10 bg-[#090B11] px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {filteredSegments.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500">
                No matching transcript turns found.
              </p>
            ) : (
              filteredSegments.map((seg) => {
                const isHighlighted =
                  activeTimestampSec !== null &&
                  Math.abs(seg.seconds - activeTimestampSec) <= 5;
                return (
                  <div
                    key={seg.id}
                    ref={(el) => {
                      segmentRefs.current[seg.id] = el;
                    }}
                    className={`rounded-lg p-3 transition-colors ${
                      isHighlighted
                        ? 'bg-indigo-500/12 border border-indigo-500/35'
                        : 'hover:bg-white/[0.02] border border-transparent'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-xs font-semibold text-slate-200">
                        {seg.speaker}
                      </span>
                      <button
                        type="button"
                        onClick={() => jumpToTimestamp(seg.seconds)}
                        className="font-mono text-xs tabular-nums text-indigo-400 hover:text-indigo-300"
                      >
                        {seg.timestamp}
                      </button>
                    </div>
                    <p className="text-sm text-slate-300 leading-relaxed">
                      {translationLanguage === 'original' ? seg.text : (translatedSegments[translationLanguage][seg.id] || seg.text)}
                    </p>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
