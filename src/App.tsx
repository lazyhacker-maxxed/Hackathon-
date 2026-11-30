import {
  AudioLines,
  CheckSquare,
  FileAudio,
  Loader2,
  Menu,
  Mic,
  RotateCcw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  deleteMeeting,
  fetchAllTasks,
  fetchMeetingDetail,
  fetchMeetings,
  restoreDemoMeeting,
} from './api';
import { AuthGate } from './components/AuthGate';
import { ActionItemsDashboard } from './components/ActionItemsDashboard';
import { ConsentCaptureModal } from './components/ConsentCaptureModal';
import { LiveStudioView } from './components/LiveStudioView';
import { MeetingWorkspaceView } from './components/MeetingWorkspaceView';
import { SemanticSearchView } from './components/SemanticSearchView';
import type {
  ActionItem,
  Meeting,
  MeetingDetail,
  WsBroadcastEvent,
} from './types';

type ActiveTab = 'meeting' | 'tasks' | 'search' | 'live';

function formatShortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

function WorkspaceApp() {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<MeetingDetail | null>(null);
  const [allTasks, setAllTasks] = useState<ActionItem[]>([]);
  const [activeTab, setActiveTab] = useState<ActiveTab>('meeting');
  const [liveMeeting, setLiveMeeting] = useState<Meeting | null>(null);
  const [highlightSeconds, setHighlightSeconds] = useState<number | null>(null);
  const [searchScopeMeetingId, setSearchScopeMeetingId] = useState<string>('');
  const [captureModalMode, setCaptureModalMode] = useState<'upload' | 'live' | null>(
    null
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [appError, setAppError] = useState<string | null>(null);

  const loadMeetingsAndTasks = useCallback(async () => {
    try {
      const [mList, tList] = await Promise.all([fetchMeetings(), fetchAllTasks()]);
      setMeetings(mList);
      setAllTasks(tList);
      return mList;
    } catch (err) {
      setAppError(
        err instanceof Error ? err.message : 'Failed to load workspace data.'
      );
      return [];
    }
  }, []);

  const openMeetingDetail = useCallback(
    async (meetingId: string, jumpSec: number | null = null) => {
      setSelectedMeetingId(meetingId);
      setHighlightSeconds(jumpSec);
      setActiveTab('meeting');
      setMobileMenuOpen(false);
      setLoadingDetail(true);
      try {
        const detail = await fetchMeetingDetail(meetingId);
        setSelectedDetail(detail);
      } catch (err) {
        setAppError(
          err instanceof Error ? err.message : 'Failed to load meeting details.'
        );
      } finally {
        setLoadingDetail(false);
      }
    },
    []
  );

  useEffect(() => {
    let active = true;
    (async () => {
      const list = await loadMeetingsAndTasks();
      if (!active) return;
      if (list.length > 0) {
        await openMeetingDetail(list[0].id);
      }
      setLoadingInitial(false);
    })();
    return () => {
      active = false;
    };
  }, [loadMeetingsAndTasks, openMeetingDetail]);

  // Real-time workspace updates over WebSocket
  useEffect(() => {
    // Browser-local deployments do not have a WebSocket server.
    if (!import.meta.env.VITE_SUPABASE_URL) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/updates`);

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as WsBroadcastEvent;
        void loadMeetingsAndTasks();
        if (
          msg.meetingId &&
          msg.meetingId === selectedMeetingId &&
          (msg.type === 'meeting:updated' ||
            msg.type === 'transcript:segment' ||
            msg.type === 'insights:updated' ||
            msg.type === 'task:created' ||
            msg.type === 'task:updated' ||
            msg.type === 'question:updated')
        ) {
          void fetchMeetingDetail(msg.meetingId).then(setSelectedDetail).catch(() => {});
        }
      } catch {
        // Ignore malformed event
      }
    };

    return () => {
      ws.close();
    };
  }, [loadMeetingsAndTasks, selectedMeetingId]);

  const pendingTaskCount = useMemo(
    () => allTasks.filter((t) => t.status !== 'Completed').length,
    [allTasks]
  );

  const handleUploaded = async (detail: MeetingDetail) => {
    setCaptureModalMode(null);
    await loadMeetingsAndTasks();
    setSelectedMeetingId(detail.meeting.id);
    setSelectedDetail(detail);
    setHighlightSeconds(null);
    setActiveTab('meeting');
  };

  const handleLiveStarted = async (meeting: Meeting) => {
    setCaptureModalMode(null);
    setLiveMeeting(meeting);
    setActiveTab('live');
    await loadMeetingsAndTasks();
  };

  const handleLiveFinalized = async (detail: MeetingDetail) => {
    setLiveMeeting(null);
    await loadMeetingsAndTasks();
    setSelectedMeetingId(detail.meeting.id);
    setSelectedDetail(detail);
    setHighlightSeconds(null);
    setActiveTab('meeting');
  };

  const handleDetailUpdated = async (updated: MeetingDetail) => {
    setSelectedDetail(updated);
    await loadMeetingsAndTasks();
  };

  const handleMeetingDeleted = async (deletedId: string) => {
    const remaining = await loadMeetingsAndTasks();
    if (selectedMeetingId === deletedId) {
      setSelectedDetail(null);
      if (remaining.length > 0) {
        await openMeetingDetail(remaining[0].id);
      } else {
        setSelectedMeetingId(null);
      }
    }
  };

  const handleRestoreDemo = async () => {
    const demo = await restoreDemoMeeting();
    await loadMeetingsAndTasks();
    if (demo) {
      await openMeetingDetail(demo.id);
    }
  };

  const breadcrumbText = useMemo(() => {
    if (activeTab === 'live' && liveMeeting) {
      return `Live Studio / ${liveMeeting.title}`;
    }
    if (activeTab === 'tasks') return 'Action Items';
    if (activeTab === 'search') return 'Ask EchoMind';
    if (selectedDetail) return `Meetings / ${selectedDetail.meeting.title}`;
    return 'Meetings';
  }, [activeTab, liveMeeting, selectedDetail]);

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between">
      <div className="space-y-6">
        {/* Brand */}
        <div className="flex items-center gap-2.5 px-3 pt-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-blue-600 text-white shadow-sm">
            <AudioLines className="h-4 w-4" />
          </div>
          <span className="font-display text-lg font-bold tracking-tight text-slate-50">
            EchoMind
          </span>
        </div>

        {/* Primary Navigation */}
        <nav className="space-y-1" aria-label="Workspace navigation">
          <button
            type="button"
            onClick={() => {
              setActiveTab('meeting');
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === 'meeting'
                ? 'bg-indigo-600/15 text-indigo-300 border border-indigo-500/25'
                : 'text-slate-400 hover:bg-white/5 hover:text-slate-200 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2.5">
              <FileAudio className="h-4 w-4" />
              Meetings
            </span>
            <span className="font-mono text-xs tabular-nums text-slate-500">
              {meetings.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('tasks');
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === 'tasks'
                ? 'bg-indigo-600/15 text-indigo-300 border border-indigo-500/25'
                : 'text-slate-400 hover:bg-white/5 hover:text-slate-200 border border-transparent'
            }`}
          >
            <span className="inline-flex items-center gap-2.5">
              <CheckSquare className="h-4 w-4" />
              Action Items
            </span>
            <span className="font-mono text-xs tabular-nums text-slate-500">
              {pendingTaskCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSearchScopeMeetingId('');
              setActiveTab('search');
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === 'search'
                ? 'bg-indigo-600/15 text-indigo-300 border border-indigo-500/25'
                : 'text-slate-400 hover:bg-white/5 hover:text-slate-200 border border-transparent'
            }`}
          >
            <Search className="h-4 w-4" />
            Ask EchoMind
          </button>

          {liveMeeting && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('live');
                setMobileMenuOpen(false);
              }}
              className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                activeTab === 'live'
                  ? 'bg-rose-500/15 text-rose-200 border border-rose-500/30'
                  : 'text-rose-300 hover:bg-rose-500/10 border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
                Live Session
              </span>
            </button>
          )}
        </nav>

        {/* Meetings List */}
        <div className="space-y-2 pt-2 border-t border-white/8">
          <div className="flex items-center justify-between px-3">
            <span className="text-xs font-medium text-slate-500">
              Recent Meetings
            </span>
            {!meetings.some((m) => m.isDemo) && (
              <button
                type="button"
                onClick={handleRestoreDemo}
                className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300"
              >
                <RotateCcw className="h-3 w-3" />
                Demo
              </button>
            )}
          </div>

          <div className="space-y-1 max-h-[340px] overflow-y-auto pr-1">
            {meetings.length === 0 ? (
              <p className="px-3 py-2 text-xs text-slate-500">
                No meetings recorded yet.
              </p>
            ) : (
              meetings.map((m) => {
                const isSelected =
                  activeTab === 'meeting' && selectedMeetingId === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => void openMeetingDetail(m.id)}
                    className={`w-full text-left rounded-lg px-3 py-2 transition-colors ${
                      isSelected
                        ? 'bg-[#161B2A] text-slate-100 border border-white/10'
                        : 'text-slate-400 hover:bg-white/[0.03] hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    <div className="text-xs font-medium truncate">{m.title}</div>
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                      <span>{formatShortDate(m.createdAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{m.taskCounts?.total ?? 0} tasks</span>
                      {m.isDemo && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-indigo-400 font-sans">Demo</span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      <div className="border-t border-white/8 pt-3 px-3 text-[11px] text-slate-500 space-y-1">
        <div>Grounded AI extraction</div>
        <div>Local SQLite storage · Consent verified</div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#090B11] text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-white/8 bg-[#0C0F18] p-4 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-72 max-w-[85vw] bg-[#0C0F18] border-r border-white/10 p-4 h-full">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="absolute right-3 top-3 rounded-lg p-1.5 text-slate-400 hover:text-slate-100"
              aria-label="Close navigation menu"
            >
              <X className="h-4 w-4" />
            </button>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, 1-2 primary actions on right */}
        <header className="sticky top-0 z-30 border-b border-white/8 bg-[#090B11]/90 backdrop-blur-md px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden rounded-lg border border-white/10 p-2 text-slate-300 hover:bg-white/5"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="text-sm text-slate-400 truncate">
              <span className="text-slate-500">EchoMind</span>
              <span className="mx-2 text-slate-600">/</span>
              <span className="text-slate-200 font-medium">{breadcrumbText}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setCaptureModalMode('upload')}
              className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#121624] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#191F33] transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5 text-blue-400" />
              <span className="hidden sm:inline">Upload Audio</span>
              <span className="sm:hidden">Upload</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (liveMeeting) {
                  setActiveTab('live');
                } else {
                  setCaptureModalMode('live');
                }
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 transition-colors whitespace-nowrap shrink-0"
            >
              <Mic className="h-3.5 w-3.5" />
              {liveMeeting ? 'Return to Live' : 'Record Meeting'}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1320px] w-full mx-auto">
          {appError && (
            <div className="mb-6 flex items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
              <span>{appError}</span>
              <button
                type="button"
                onClick={() => setAppError(null)}
                className="text-rose-100 underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {loadingInitial ? (
            <div className="py-24 flex flex-col items-center justify-center gap-3 text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
              <p className="text-sm">Loading EchoMind workspace...</p>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              {activeTab === 'live' && liveMeeting ? (
                <motion.div
                  key="live"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                >
                  <LiveStudioView
                    meeting={liveMeeting}
                    onFinalized={handleLiveFinalized}
                    onCancelError={async (id) => {
                      await deleteMeeting(id).catch(() => {});
                      setLiveMeeting(null);
                      setActiveTab('meeting');
                      await loadMeetingsAndTasks();
                    }}
                  />
                </motion.div>
              ) : activeTab === 'tasks' ? (
                <motion.div
                  key="tasks"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                >
                  <ActionItemsDashboard
                    tasks={allTasks}
                    onTasksChanged={() => void loadMeetingsAndTasks()}
                    onJumpToMeetingTimestamp={(meetingId, sec) =>
                      void openMeetingDetail(meetingId, sec)
                    }
                  />
                </motion.div>
              ) : activeTab === 'search' ? (
                <motion.div
                  key="search"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                >
                  <SemanticSearchView
                    meetings={meetings}
                    initialMeetingId={searchScopeMeetingId}
                    onJumpToCitation={(meetingId, sec) =>
                      void openMeetingDetail(meetingId, sec)
                    }
                  />
                </motion.div>
              ) : loadingDetail ? (
                <div className="py-24 flex flex-col items-center justify-center gap-3 text-slate-400">
                  <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
                  <p className="text-sm">Loading meeting transcript and insights...</p>
                </div>
              ) : selectedDetail ? (
                <motion.div
                  key={selectedDetail.meeting.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                >
                  <MeetingWorkspaceView
                    detail={selectedDetail}
                    highlightSeconds={highlightSeconds}
                    onDetailUpdated={handleDetailUpdated}
                    onMeetingDeleted={handleMeetingDeleted}
                    onAskAboutMeeting={(mId) => {
                      setSearchScopeMeetingId(mId);
                      setActiveTab('search');
                    }}
                  />
                </motion.div>
              ) : (
                <div className="rounded-xl border border-white/8 bg-[#101420] p-12 text-center max-w-xl mx-auto my-12 space-y-4">
                  <AudioLines className="h-8 w-8 text-indigo-400 mx-auto" />
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-semibold text-slate-100">
                      No Meetings in Workspace
                    </h2>
                    <p className="text-sm text-slate-400">
                      Record a live meeting, upload an audio file, or load the sample demo meeting to explore EchoMind.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setCaptureModalMode('live')}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      <Mic className="h-3.5 w-3.5" />
                      Record Meeting
                    </button>
                    <button
                      type="button"
                      onClick={() => setCaptureModalMode('upload')}
                      className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#161B2A] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#1E2538]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Upload Audio
                    </button>
                    <button
                      type="button"
                      onClick={handleRestoreDemo}
                      className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#161B2A] px-4 py-2 text-xs font-medium text-indigo-300 hover:bg-[#1E2538]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Load Sample Meeting
                    </button>
                  </div>
                </div>
              )}
            </AnimatePresence>
          )}
        </main>
      </div>

      {captureModalMode && (
        <ConsentCaptureModal
          initialMode={captureModalMode}
          onClose={() => setCaptureModalMode(null)}
          onUploaded={handleUploaded}
          onLiveStarted={handleLiveStarted}
        />
      )}
    </div>
  );
}

export default function App() {
  return <AuthGate><WorkspaceApp /></AuthGate>;
}
