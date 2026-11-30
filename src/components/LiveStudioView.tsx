import {
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  Loader2,
  Mic,
  RefreshCw,
  Send,
  Square,
  UserCheck,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { finalizeLiveMeeting } from '../api';
import type { Meeting, MeetingDetail, TranscriptSegment } from '../types';


type BrowserSpeechResult = { isFinal: boolean; 0: { transcript: string } };
type BrowserSpeechEvent = Event & { resultIndex: number; results: ArrayLike<BrowserSpeechResult> };
type BrowserSpeechRecognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((event: BrowserSpeechEvent) => void) | null;
  onerror: ((event: Event) => void) | null; onend: (() => void) | null;
  start(): void; stop(): void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => BrowserSpeechRecognition;
  webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
};

interface LiveStudioViewProps {
  meeting: Meeting;
  onFinalized: (detail: MeetingDetail) => void;
  onCancelError: (meetingId: string) => void;
}

function downsampleAndEncodePcm16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000
): string {
  let samples = input;
  if (inputSampleRate !== targetSampleRate) {
    const ratio = inputSampleRate / targetSampleRate;
    const newLength = Math.floor(input.length / ratio);
    const downsampled = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += input[j];
        count++;
      }
      downsampled[i] = count > 0 ? sum / count : 0;
    }
    samples = downsampled;
  }

  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function LiveStudioView({
  meeting,
  onFinalized,
  onCancelError,
}: LiveStudioViewProps) {
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [interimText, setInterimText] = useState('');
  const [liveDetail, setLiveDetail] = useState<MeetingDetail | null>(null);
  const [activeSpeaker, setActiveSpeaker] = useState('Speaker 1');
  const [customSpeakers, setCustomSpeakers] = useState<string[]>([
    'Speaker 1',
    'Speaker 2',
    'Speaker 3',
  ]);
  const [newSpeakerName, setNewSpeakerName] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [micStatus, setMicStatus] = useState<'connecting' | 'recording' | 'fallback' | 'error'>('connecting');
  const [notice, setNotice] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const speechRef = useRef<BrowserSpeechRecognition | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    elapsedRef.current = elapsedSeconds;
  }, [elapsedSeconds]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [segments, interimText]);

  useEffect(() => {
    let mounted = true;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = import.meta.env.VITE_SUPABASE_URL
      ? new WebSocket(`${proto}//${window.location.host}/ws/live-meeting?meetingId=${encodeURIComponent(meeting.id)}`)
      : null;
    wsRef.current = ws;

    if (ws) ws.onmessage = (event) => {
      if (!mounted) return;
      try {
        const msg = JSON.parse(event.data) as {
          type: string;
          segment?: TranscriptSegment;
          text?: string;
          detail?: MeetingDetail;
          message?: string;
        };
        if (msg.type === 'transcript:interim' && msg.text !== undefined) {
          setInterimText(msg.text);
        } else if (msg.type === 'transcript:final' && msg.segment) {
          setInterimText('');
          setSegments((prev) =>
            prev.some((s) => s.id === msg.segment!.id) ? prev : [...prev, msg.segment!]
          );
        } else if (msg.type === 'insights' && msg.detail) {
          setLiveDetail(msg.detail);
        } else if (msg.type === 'live_notice' && msg.message) {
          setNotice(msg.message);
        } else if (msg.type === 'error' && msg.message) {
          setNotice(msg.message);
        }
      } catch {
        // Ignore malformed socket message
      }
    };

    const startAudioCapture = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!mounted) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        // MediaRecorder backup for permanent audio storage & fallback transcription
        try {
          const recorder = new MediaRecorder(stream);
          recorder.ondataavailable = (e) => {
            if (e.data.size > 0) chunksRef.current.push(e.data);
          };
          recorder.start(1000);
          mediaRecorderRef.current = recorder;
        } catch {
          // MediaRecorder optional if unsupported
        }

        const audioCtx = new AudioContext({ sampleRate: 16000 });
        audioCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);

        source.connect(analyser);
        source.connect(processor);
        processor.connect(audioCtx.destination);

        processor.onaudioprocess = (e) => {
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          const channelData = e.inputBuffer.getChannelData(0);
          const encoded = downsampleAndEncodePcm16(channelData, audioCtx.sampleRate, 16000);
          ws.send(JSON.stringify({ type: 'audio', data: encoded }));
        };

        if (!import.meta.env.VITE_SUPABASE_URL) {
          const Speech = (window as SpeechWindow).SpeechRecognition || (window as SpeechWindow).webkitSpeechRecognition;
          if (Speech) {
            try {
              const recognition = new Speech();
              recognition.lang = meeting.languagePreference === 'hi' ? 'hi-IN' : 'en-IN';
              recognition.continuous = true;
              recognition.interimResults = true;
              recognition.onresult = (event) => {
                let interim = '';
                const finals: string[] = [];
                for (let index = event.resultIndex; index < event.results.length; index++) {
                  const result = event.results[index];
                  const transcript = result?.[0]?.transcript?.trim() || '';
                  if (!transcript) continue;
                  if (result.isFinal) finals.push(transcript);
                  else interim += transcript + ' ';
                }
                setInterimText(interim.trim());
                if (finals.length) {
                  const at = Math.max(0, elapsedRef.current);
                  setSegments((previous) => [
                    ...previous,
                    ...finals.map((text, index) => ({
                      id: 'local-live-' + Date.now() + '-' + index,
                      meetingId: meeting.id,
                      speaker: activeSpeaker,
                      timestamp: formatTimer(at),
                      seconds: at,
                      text,
                      seq: previous.length + index + 1,
                    })),
                  ]);
                  setInterimText('');
                }
              };
              recognition.onerror = () => setNotice('Browser speech recognition paused. Check microphone permissions, or enter transcript turns manually.');
              recognition.start();
              speechRef.current = recognition;
              setNotice(meeting.languagePreference === 'hi'
                ? 'Hindi recognition active. Your browser will return Hindi in Devanagari when supported.'
                : 'Browser speech recognition active. Auto Detect uses English (India) in this browser; choose Hindi before recording Hindi audio.');
            } catch {
              setNotice('This browser could not start speech recognition. You can enter transcript turns manually.');
            }
          } else {
            setNotice('Live speech recognition is not supported in this browser. Use Chrome or enter transcript turns manually.');
          }
        }
        setMicStatus('recording');

        // Real audio spectrum visualization
        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const drawMeter = () => {
          if (!mounted) return;
          const canvas = canvasRef.current;
          if (canvas) {
            const ctx = canvas.getContext('2d');
            if (ctx) {
              analyser.getByteFrequencyData(freqData);
              ctx.clearRect(0, 0, canvas.width, canvas.height);
              const barCount = 28;
              const gap = 3;
              const barWidth = (canvas.width - gap * (barCount - 1)) / barCount;
              for (let i = 0; i < barCount; i++) {
                const val = freqData[i] ?? 0;
                const h = Math.max(3, (val / 255) * canvas.height);
                const y = (canvas.height - h) / 2;
                ctx.fillStyle = val > 120 ? '#818CF8' : '#4F46E5';
                ctx.fillRect(i * (barWidth + gap), y, barWidth, h);
              }
            }
          }
          animFrameRef.current = requestAnimationFrame(drawMeter);
        };
        drawMeter();
      } catch (err) {
        if (!mounted) return;
        setMicStatus('fallback');
        setNotice(
          err instanceof Error
            ? `Microphone access unavailable (${err.message}). You can still log spoken turns manually below to test real-time AI extraction.`
            : 'Microphone access unavailable. You can still log spoken turns manually.'
        );
      }
    };

    void startAudioCapture();

    return () => {
      mounted = false;
      window.clearInterval(timer);
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // Ignore
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      audioCtxRef.current?.close().catch(() => {});
      speechRef.current?.stop();
      speechRef.current = null;
      ws?.close();
    };
  }, [meeting.id]);

  const selectSpeaker = (speaker: string) => {
    setActiveSpeaker(speaker);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'speaker', speaker }));
    }
  };

  const handleAddSpeaker = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSpeakerName.trim();
    if (!trimmed) return;
    if (!customSpeakers.includes(trimmed)) {
      setCustomSpeakers((prev) => [...prev, trimmed]);
    }
    selectSpeaker(trimmed);
    setNewSpeakerName('');
  };

  const handleSendManualTurn = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualNote.trim();
    if (!trimmed) return;
    if (!import.meta.env.VITE_SUPABASE_URL) {
      const at = Math.max(0, elapsedRef.current);
      setSegments((previous) => [...previous, {
        id: 'local-note-' + Date.now(), meetingId: meeting.id, speaker: activeSpeaker,
        timestamp: formatTimer(at), seconds: at, text: trimmed, seq: previous.length + 1,
      }]);
      setManualNote('');
      return;
    }
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'manual_note',
        speaker: activeSpeaker,
        text: trimmed,
      })
    );
    setManualNote('');
  };

  const handleAnalyzeNow = () => {
    if (!import.meta.env.VITE_SUPABASE_URL) {
      setNotice('Transcript notes are saved locally. AI analysis requires the secure server integration.');
      return;
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'analyze_now' }));
    }
  };

  const handleStopAndFinalize = async () => {
    setFinalizing(true);
    try {
      const recorder = mediaRecorderRef.current;
      let audioBlob: Blob | null = null;
      if (recorder && recorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          recorder.onstop = () => resolve();
          recorder.stop();
          window.setTimeout(resolve, 500);
        });
      }
      if (chunksRef.current.length > 0) {
        audioBlob = new Blob(chunksRef.current, { type: 'audio/webm' });
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      speechRef.current?.stop();
      speechRef.current = null;
      wsRef.current?.close();

      const detail = await finalizeLiveMeeting({
        meetingId: meeting.id,
        durationSeconds: elapsedRef.current,
        audioBlob,
        segments,
      });
      onFinalized(detail);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to finalize live meeting.');
      setFinalizing(false);
    }
  };

  const decisions = liveDetail?.decisions ?? [];
  const tasks = liveDetail?.tasks ?? [];
  const questions = liveDetail?.questions ?? [];

  return (
    <div className="space-y-6">
      {/* Live Control Header */}
      <div className="rounded-xl border border-indigo-500/25 bg-[#101420] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2.5 text-xs text-slate-400">
              {micStatus === 'recording' ? (
                <span className="inline-flex items-center gap-1.5 text-rose-300 font-medium">
                  <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
                  Live Microphone Active
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-amber-300 font-medium">
                  <Mic className="h-3.5 w-3.5" />
                  {micStatus === 'connecting' ? 'Connecting Audio...' : 'Manual / Backup Capture'}
                </span>
              )}
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-200">
                {formatTimer(elapsedSeconds)}
              </span>
              <span aria-hidden="true">·</span>
              <span>{segments.length} turns captured</span>
            </div>
            <h1 className="text-xl font-semibold text-slate-100 truncate">
              {meeting.title}
            </h1>
          </div>

          <div className="flex items-center gap-3">
            <canvas
              ref={canvasRef}
              width={160}
              height={32}
              className="hidden sm:block rounded border border-white/8 bg-[#090B11] px-2"
            />
            <button
              type="button"
              onClick={handleAnalyzeNow}
              disabled={finalizing || segments.length === 0}
              className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#161B2A] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#1C2336] transition-colors disabled:opacity-40 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh AI Insights
            </button>
            <button
              type="button"
              onClick={handleStopAndFinalize}
              disabled={finalizing}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {finalizing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Finalizing...
                </>
              ) : (
                <>
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Stop &amp; Save Meeting
                </>
              )}
            </button>
          </div>
        </div>

        {notice && (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
            <span>{notice}</span>
            {segments.length === 0 && micStatus === 'error' && (
              <button
                type="button"
                onClick={() => onCancelError(meeting.id)}
                className="underline text-amber-100 shrink-0"
              >
                Discard
              </button>
            )}
          </div>
        )}

        {/* Active Speaker Tagging Bar */}
        <div className="mt-4 pt-4 border-t border-white/8 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-400 mr-1">Active Speaker:</span>
            {customSpeakers.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => selectSpeaker(sp)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeSpeaker === sp
                    ? 'bg-indigo-600 text-white'
                    : 'border border-white/10 bg-[#0A0D15] text-slate-300 hover:border-white/20'
                }`}
              >
                {sp}
              </button>
            ))}
          </div>
          <form onSubmit={handleAddSpeaker} className="flex items-center gap-2">
            <input
              type="text"
              value={newSpeakerName}
              onChange={(e) => setNewSpeakerName(e.target.value)}
              placeholder="Add participant name..."
              className="w-44 rounded-md border border-white/10 bg-[#0A0D15] px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-md border border-white/10 bg-[#161B2A] px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-[#1E2538] whitespace-nowrap"
            >
              Set Speaker
            </button>
          </form>
        </div>
      </div>

      {/* Live Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Live Verbatim Transcript */}
        <section className="lg:col-span-6 rounded-xl border border-white/8 bg-[#101420] flex flex-col min-h-[460px]">
          <div className="border-b border-white/8 px-5 py-3.5 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Live Verbatim Transcript
              </h2>
              <p className="text-xs text-slate-400">
                Original spoken record · Real-time stream
              </p>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4 max-h-[420px]">
            {segments.length === 0 && !interimText ? (
              <div className="py-12 text-center text-sm text-slate-400">
                Listening for speech... Speak into your microphone or enter a spoken turn below.
              </div>
            ) : (
              <>
                {segments.map((seg) => (
                  <div key={seg.id} className="flex gap-3 text-sm">
                    <span className="font-mono text-xs tabular-nums text-indigo-400 pt-0.5 shrink-0">
                      {seg.timestamp}
                    </span>
                    <div className="space-y-0.5 min-w-0">
                      <div className="text-xs font-semibold text-slate-200">
                        {seg.speaker}
                      </div>
                      <p className="text-slate-300 leading-relaxed">{seg.text}</p>
                    </div>
                  </div>
                ))}
                {interimText && (
                  <div className="flex gap-3 text-sm opacity-75">
                    <span className="font-mono text-xs tabular-nums text-blue-400 pt-0.5 shrink-0">
                      Live
                    </span>
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-blue-300">
                        {activeSpeaker}
                      </div>
                      <p className="text-slate-300 italic">{interimText}</p>
                    </div>
                  </div>
                )}
                <div ref={transcriptEndRef} />
              </>
            )}
          </div>

          <form
            onSubmit={handleSendManualTurn}
            className="border-t border-white/8 p-3.5 flex items-center gap-2 bg-[#0B0E17] rounded-b-xl"
          >
            <input
              type="text"
              value={manualNote}
              onChange={(e) => setManualNote(e.target.value)}
              placeholder={`Log spoken statement as ${activeSpeaker}...`}
              className="flex-1 rounded-lg border border-white/10 bg-[#111521] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!manualNote.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
            >
              <Send className="h-3.5 w-3.5" />
              Add Turn
            </button>
          </form>
        </section>

        {/* Real-Time AI-Extracted Insights */}
        <section className="lg:col-span-6 rounded-xl border border-white/8 bg-[#101420] flex flex-col min-h-[460px]">
          <div className="border-b border-white/8 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-100">
              Real-Time AI Insights
            </h2>
            <p className="text-xs text-slate-400">
              AI-Synthesized · Grounded strictly in captured turns
            </p>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-6 max-h-[480px]">
            {!liveDetail ? (
              <div className="py-12 text-center text-sm text-slate-400">
                Live summary, decisions, action items, and open questions appear automatically as turns are captured.
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <h3 className="text-xs font-semibold text-slate-300">
                    Emerging Summary
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    {liveDetail.meeting.summary}
                  </p>
                </div>

                <div className="border-t border-white/8 pt-4 space-y-2.5">
                  <h3 className="text-xs font-semibold text-slate-300">
                    Decisions ({decisions.length})
                  </h3>
                  {decisions.length === 0 ? (
                    <p className="text-xs text-slate-500">No decisions detected yet.</p>
                  ) : (
                    <ul className="space-y-2.5">
                      {decisions.map((d) => (
                        <li key={d.id} className="text-sm text-slate-200 space-y-0.5">
                          <div className="flex items-start gap-2">
                            <CheckCircle2 className="h-4 w-4 text-emerald-400 mt-0.5 shrink-0" />
                            <span>{d.text}</span>
                          </div>
                          <div className="pl-6 text-xs text-slate-400 font-mono tabular-nums">
                            {d.timestamp} · {d.confidence === 'uncertain' ? 'Tentative / Uncertain' : 'Confirmed'}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="border-t border-white/8 pt-4 space-y-2.5">
                  <h3 className="text-xs font-semibold text-slate-300">
                    Action Items ({tasks.length})
                  </h3>
                  {tasks.length === 0 ? (
                    <p className="text-xs text-slate-500">No action items detected yet.</p>
                  ) : (
                    <ul className="space-y-3">
                      {tasks.map((t) => (
                        <li
                          key={t.id}
                          className="rounded-lg border border-white/8 bg-[#0B0E17] p-3 space-y-1"
                        >
                          <div className="text-sm font-medium text-slate-100">
                            {t.title}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                            <span className="inline-flex items-center gap-1 text-slate-200">
                              <UserCheck className="h-3.5 w-3.5 text-indigo-400" />
                              {t.owner}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {t.deadline ? t.deadline : 'No deadline stated'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{t.timestamp}</span>
                          </div>
                          {t.owner === 'Unassigned' && (
                            <div className="flex items-center gap-1.5 text-xs text-amber-300 pt-0.5">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              <span>Owner not confirmed in transcript</span>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="border-t border-white/8 pt-4 space-y-2.5">
                  <h3 className="text-xs font-semibold text-slate-300">
                    Unresolved Questions ({questions.length})
                  </h3>
                  {questions.length === 0 ? (
                    <p className="text-xs text-slate-500">No unresolved questions detected yet.</p>
                  ) : (
                    <ul className="space-y-2">
                      {questions.map((q) => (
                        <li key={q.id} className="flex items-start gap-2 text-sm text-slate-300">
                          <HelpCircle className="h-4 w-4 text-amber-400 mt-0.5 shrink-0" />
                          <div>
                            <p>{q.question}</p>
                            <p className="text-xs text-slate-500 font-mono tabular-nums">
                              Asked by {q.askedBy} · {q.timestamp}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
