import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Circle,
  Clock,
  Search,
  Trash2,
  UserCheck,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { deleteTask, updateTask } from '../api';
import type {
  ActionItem,
  DeadlineStatus,
  TaskPriority,
  TaskStatus,
} from '../types';

interface ActionItemsDashboardProps {
  tasks: ActionItem[];
  onTasksChanged: () => void;
  onJumpToMeetingTimestamp: (meetingId: string, seconds: number) => void;
}

export function ActionItemsDashboard({
  tasks,
  onTasksChanged,
  onJumpToMeetingTimestamp,
}: ActionItemsDashboardProps) {
  const [statusFilter, setStatusFilter] = useState<'All' | TaskStatus>('All');
  const [priorityFilter, setPriorityFilter] = useState<'All' | TaskPriority>('All');
  const [ownerFilter, setOwnerFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    title: string;
    owner: string;
    deadline: string;
    priority: TaskPriority;
    status: TaskStatus;
  }>({
    title: '',
    owner: '',
    deadline: '',
    priority: 'Medium',
    status: 'Pending',
  });
  const [error, setError] = useState<string | null>(null);

  const owners = useMemo(() => {
    const set = new Set<string>();
    tasks.forEach((t) => set.add(t.owner || 'Unassigned'));
    return ['All', ...Array.from(set).sort()];
  }, [tasks]);

  const counts = useMemo(() => {
    return {
      total: tasks.length,
      pending: tasks.filter((t) => t.status === 'Pending').length,
      inProgress: tasks.filter((t) => t.status === 'In Progress').length,
      completed: tasks.filter((t) => t.status === 'Completed').length,
    };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      if (statusFilter !== 'All' && t.status !== statusFilter) return false;
      if (priorityFilter !== 'All' && t.priority !== priorityFilter) return false;
      if (ownerFilter !== 'All' && t.owner !== ownerFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${t.title} ${t.owner} ${t.meetingTitle ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, statusFilter, priorityFilter, ownerFilter, searchQuery]);

  const handleQuickUpdate = async (
    taskId: string,
    updates: { status?: TaskStatus; priority?: TaskPriority }
  ) => {
    setError(null);
    try {
      await updateTask(taskId, updates);
      onTasksChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update task.');
    }
  };

  const startEdit = (task: ActionItem) => {
    setEditingId(task.id);
    setEditDraft({
      title: task.title,
      owner: task.owner,
      deadline: task.deadline ?? '',
      priority: task.priority,
      status: task.status,
    });
  };

  const saveEdit = async (taskId: string) => {
    setError(null);
    try {
      const cleanDeadline = editDraft.deadline.trim();
      const deadlineStatus: DeadlineStatus = cleanDeadline ? 'explicit' : 'none';
      await updateTask(taskId, {
        title: editDraft.title.trim(),
        owner: editDraft.owner.trim() || 'Unassigned',
        deadline: cleanDeadline || null,
        deadlineStatus,
        priority: editDraft.priority,
        status: editDraft.status,
      });
      setEditingId(null);
      onTasksChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save changes.');
    }
  };

  const handleDelete = async (taskId: string) => {
    setError(null);
    try {
      await deleteTask(taskId);
      onTasksChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete task.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-50">
          Action Items Workspace
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Track accountability, adjust owners and deadlines, and jump directly to the spoken transcript moment.
        </p>
      </div>

      {/* 4-Column Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-white/8 rounded-xl border border-white/8 bg-[#101420]">
        <div className="p-4">
          <div className="text-xs text-slate-400">Total Action Items</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-50 mt-1">
            {counts.total}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-400">Pending</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-200 mt-1">
            {counts.pending}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-blue-300">In Progress</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-blue-300 mt-1">
            {counts.inProgress}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-emerald-300">Completed</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-300 mt-1">
            {counts.completed}
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#101420] p-3.5">
        <div className="flex items-center gap-1 rounded-lg border border-white/8 bg-[#0A0D15] p-1">
          {(['All', 'Pending', 'In Progress', 'Completed'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                statusFilter === st
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 flex-1 justify-end min-w-[260px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter tasks or owners..."
              className="w-full rounded-lg border border-white/10 bg-[#0A0D15] pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value as 'All' | TaskPriority)}
            className="rounded-lg border border-white/10 bg-[#0A0D15] px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="All">All Priorities</option>
            <option value="Urgent">Urgent</option>
            <option value="High">High</option>
            <option value="Medium">Medium</option>
            <option value="Low">Low</option>
          </select>

          <select
            value={ownerFilter}
            onChange={(e) => setOwnerFilter(e.target.value)}
            className="rounded-lg border border-white/10 bg-[#0A0D15] px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            {owners.map((owner) => (
              <option key={owner} value={owner}>
                {owner === 'All' ? 'All Owners' : owner}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* High-Density Task Table */}
      <div className="rounded-xl border border-white/8 bg-[#101420] overflow-hidden">
        {filteredTasks.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-400">
            No action items match your current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/8 text-xs font-medium text-slate-400 bg-[#0D101A]">
                  <th className="py-3 px-4">Task</th>
                  <th className="py-3 px-4">Owner</th>
                  <th className="py-3 px-4">Deadline</th>
                  <th className="py-3 px-4">Priority</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8 text-sm">
                {filteredTasks.map((task) => {
                  const isEditing = editingId === task.id;
                  return (
                    <tr
                      key={task.id}
                      className="hover:bg-white/[0.02] transition-colors align-top"
                    >
                      <td className="py-3.5 px-4 max-w-md">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editDraft.title}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, title: e.target.value }))
                            }
                            className="w-full rounded border border-white/15 bg-[#090B11] px-2.5 py-1.5 text-xs text-slate-100"
                          />
                        ) : (
                          <div className="space-y-1">
                            <div
                              className={`font-medium ${
                                task.status === 'Completed'
                                  ? 'line-through text-slate-500'
                                  : 'text-slate-100'
                              }`}
                            >
                              {task.title}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                              <span className="truncate max-w-[220px]">
                                {task.meetingTitle || 'Meeting'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <button
                                type="button"
                                onClick={() =>
                                  onJumpToMeetingTimestamp(task.meetingId, task.seconds)
                                }
                                className="font-mono tabular-nums text-indigo-400 hover:underline"
                              >
                                {task.timestamp}
                              </button>
                            </div>
                            {task.uncertaintyNote && (
                              <div className="flex items-center gap-1 text-xs text-amber-300">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>{task.uncertaintyNote}</span>
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editDraft.owner}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, owner: e.target.value }))
                            }
                            className="w-32 rounded border border-white/15 bg-[#090B11] px-2 py-1 text-xs text-slate-100"
                          />
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1.5 text-xs ${
                              task.owner === 'Unassigned'
                                ? 'text-amber-300 font-medium'
                                : 'text-slate-200'
                            }`}
                          >
                            <UserCheck className="h-3.5 w-3.5 text-slate-400" />
                            {task.owner}
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editDraft.deadline}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, deadline: e.target.value }))
                            }
                            placeholder="YYYY-MM-DD"
                            className="w-32 rounded border border-white/15 bg-[#090B11] px-2 py-1 text-xs text-slate-100"
                          />
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1.5 text-xs font-mono tabular-nums ${
                              task.deadlineStatus === 'uncertain'
                                ? 'text-amber-300'
                                : task.deadline
                                  ? 'text-slate-200'
                                  : 'text-slate-500'
                            }`}
                          >
                            <Calendar className="h-3.5 w-3.5" />
                            {task.deadline || 'None stated'}
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <select
                          value={isEditing ? editDraft.priority : task.priority}
                          onChange={(e) => {
                            const val = e.target.value as TaskPriority;
                            if (isEditing) {
                              setEditDraft((d) => ({ ...d, priority: val }));
                            } else {
                              void handleQuickUpdate(task.id, { priority: val });
                            }
                          }}
                          className={`rounded-md border border-white/10 bg-[#0A0D15] px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none ${
                            (isEditing ? editDraft.priority : task.priority) === 'Urgent'
                              ? 'text-rose-300'
                              : (isEditing ? editDraft.priority : task.priority) === 'High'
                                ? 'text-amber-300'
                                : 'text-slate-200'
                          }`}
                        >
                          <option value="Low">Low</option>
                          <option value="Medium">Medium</option>
                          <option value="High">High</option>
                          <option value="Urgent">Urgent</option>
                        </select>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {(isEditing ? editDraft.status : task.status) === 'Completed' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (isEditing ? editDraft.status : task.status) === 'In Progress' ? (
                            <Clock className="h-3.5 w-3.5 text-blue-400" />
                          ) : (
                            <Circle className="h-3.5 w-3.5 text-slate-400" />
                          )}
                          <select
                            value={isEditing ? editDraft.status : task.status}
                            onChange={(e) => {
                              const val = e.target.value as TaskStatus;
                              if (isEditing) {
                                setEditDraft((d) => ({ ...d, status: val }));
                              } else {
                                void handleQuickUpdate(task.id, { status: val });
                              }
                            }}
                            className="rounded-md border border-white/10 bg-[#0A0D15] px-2 py-1 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                          >
                            <option value="Pending">Pending</option>
                            <option value="In Progress">In Progress</option>
                            <option value="Completed">Completed</option>
                          </select>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => saveEdit(task.id)}
                              className="rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="text-xs text-slate-400 hover:text-slate-200"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => startEdit(task)}
                              className="text-xs text-indigo-300 hover:text-indigo-200"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(task.id)}
                              aria-label={`Delete task ${task.title}`}
                              className="text-slate-500 hover:text-rose-400 transition-colors"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
