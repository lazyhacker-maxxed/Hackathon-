import { FileAudio, Loader2, Mic, ShieldCheck, Upload, X } from 'lucide-react';
import { motion } from 'motion/react';
import React, { useRef, useState } from 'react';
import { startLiveMeeting, uploadMeetingAudio } from '../api';
import type { Meeting, MeetingDetail } from '../types';

interface ConsentCaptureModalProps {
  initialMode: 'upload' | 'live';
  onClose: () => void;
  onUploaded: (detail: MeetingDetail) => void;
  onLiveStarted: (meeting: Meeting) => void;
}

export function ConsentCaptureModal({
  initialMode,
  onClose,
  onUploaded,
  onLiveStarted,
}: ConsentCaptureModalProps) {
  const [mode, setMode] = useState<'upload' | 'live'>(initialMode);
  const [title, setTitle] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [language, setLanguage] = useState<'auto' | 'en' | 'hi'>('auto');
  const [deleteAudioAfterProcessing, setDeleteAudioAfterProcessing] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [stageMessage, setStageMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFilePick = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setSelectedFile(file);
    if (!title.trim()) {
      const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      setTitle(baseName);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!consentAccepted) {
      setError('Please confirm participant recording & AI processing consent to continue.');
      return;
    }

    if (mode === 'upload') {
      if (!selectedFile) {
        setError('Please choose an audio file to transcribe and analyze.');
        return;
      }
      setSubmitting(true);
      setStageMessage('Uploading audio, transcribing speakers, and extracting grounded insights...');
      try {
        const detail = await uploadMeetingAudio({
          file: selectedFile,
          title: title.trim() || 'Uploaded Meeting Recording',
          consentAccepted,
          language,
          deleteAudioAfterProcessing,
        });
        onUploaded(detail);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to process audio file.');
        setSubmitting(false);
        setStageMessage('');
      }
    } else {
      setSubmitting(true);
      setStageMessage('Initializing secure live meeting session...');
      try {
        const meeting = await startLiveMeeting({
          title: title.trim() || `Live Meeting — ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
          consentAccepted,
          language,
          deleteAudioAfterProcessing,
        });
        onLiveStarted(meeting);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to start live meeting.');
        setSubmitting(false);
        setStageMessage('');
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="capture-modal-title"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.98, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-xl rounded-xl border border-white/10 bg-[#111521] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-white/8 px-6 py-4">
          <h2
            id="capture-modal-title"
            className="text-lg font-semibold text-slate-100"
          >
            New Meeting Capture
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-slate-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-40"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {/* Segmented Mode Switch */}
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-white/8 bg-[#0B0E17] p-1">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setMode('upload');
                setError(null);
              }}
              className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                mode === 'upload'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Upload className="h-4 w-4" />
              Upload Audio
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setMode('live');
                setError(null);
              }}
              className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                mode === 'live'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Mic className="h-4 w-4" />
              Live Microphone
            </button>
          </div>

          <div>
            <label
              htmlFor="meeting-title-input"
              className="block text-sm font-medium text-slate-300 mb-1.5"
            >
              Meeting Title
            </label>
            <input
              id="meeting-title-input"
              type="text"
              value={title}
              disabled={submitting}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                mode === 'upload'
                  ? 'e.g., Weekly Product Roadmap Review'
                  : 'e.g., Design Crit & Sprint Planning'
              }
              className="w-full rounded-lg border border-white/10 bg-[#0A0D15] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="meeting-language" className="mb-1.5 block text-sm font-medium text-slate-300">Spoken language</label>
              <select id="meeting-language" value={language} disabled={submitting} onChange={(e) => setLanguage(e.target.value as 'auto' | 'en' | 'hi')} className="w-full rounded-lg border border-white/10 bg-[#0A0D15] px-3 py-2.5 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none">
                <option value="auto">Auto Detect (English / Hindi / Hinglish)</option>
                <option value="en">English</option>
                <option value="hi">Hindi (Devanagari)</option>
              </select>
            </div>
            <label className="flex items-center gap-2.5 self-end rounded-lg border border-white/8 bg-[#0B0E17] p-3 text-xs text-slate-300">
              <input type="checkbox" checked={deleteAudioAfterProcessing} disabled={submitting} onChange={(e) => setDeleteAudioAfterProcessing(e.target.checked)} className="h-4 w-4 rounded border-white/20 bg-[#0A0D15] text-indigo-600 focus:ring-indigo-500" />
              Delete original audio after processing
            </label>
          </div>

          {mode === 'upload' ? (
            <div>
              <span className="block text-sm font-medium text-slate-300 mb-1.5">
                Audio File
              </span>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  handleFilePick(e.dataTransfer.files?.[0]);
                }}
                onClick={() => !submitting && fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`cursor-pointer rounded-lg border border-dashed p-6 text-center transition-colors ${
                  dragOver
                    ? 'border-indigo-400 bg-indigo-500/10'
                    : 'border-white/15 bg-[#0A0D15] hover:border-indigo-500/50'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.webm,.m4a,.ogg,.flac,.aac,.mp4,.txt,.md"
                  className="hidden"
                  onChange={(e) => handleFilePick(e.target.files?.[0])}
                />
                {selectedFile ? (
                  <div className="flex items-center justify-center gap-3 text-left">
                    <FileAudio className="h-8 w-8 text-indigo-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100 truncate">
                        {selectedFile.name}
                      </p>
                      <p className="text-xs text-slate-400 font-mono tabular-nums">
                        {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB · Click to change
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Upload className="h-6 w-6 text-slate-400 mx-auto" />
                    <p className="text-sm text-slate-300">
                      Drop meeting audio or transcript here, or <span className="text-indigo-400 font-medium">browse files</span>
                    </p>
                    <p className="text-xs text-slate-500">
                      Supports MP3, WAV, WebM, M4A, OGG, AAC, MP4, or a .txt/.md transcript
                    </p>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-white/8 bg-[#0A0D15] p-4 space-y-1.5">
              <p className="text-sm font-medium text-slate-200">
                Real-Time Microphone Capture
              </p>
              <p className="text-xs text-slate-400 leading-relaxed">
                EchoMind records microphone audio in your browser. When you stop, the recording is uploaded for timestamped transcription and meeting analysis. You can label speakers during the session.
              </p>
            </div>
          )}

          {/* Mandatory Consent Notice */}
          <label className="flex items-start gap-3 rounded-lg border border-white/8 bg-[#0B0E17] p-3.5 cursor-pointer hover:border-white/15 transition-colors">
            <input
              type="checkbox"
              checked={consentAccepted}
              disabled={submitting}
              onChange={(e) => setConsentAccepted(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-white/20 bg-[#0A0D15] text-indigo-600 focus:ring-indigo-500"
            />
            <span className="text-xs text-slate-300 leading-relaxed">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-100 mr-1">
                <ShieldCheck className="h-3.5 w-3.5 text-indigo-400" />
                Recording &amp; Processing Consent:
              </span>
              I confirm all meeting participants have been notified and consent to audio capture, AI transcription, and action extraction. In production, audio is kept in private storage unless I choose deletion after processing; meeting data can be permanently deleted anytime.
            </span>
          </label>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          {submitting && stageMessage && (
            <div className="flex items-center gap-2.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-2.5 text-xs text-indigo-200">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400 shrink-0" />
              <span>{stageMessage}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5 transition-colors whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {mode === 'upload' ? 'Processing...' : 'Starting...'}
                </>
              ) : mode === 'upload' ? (
                'Transcribe & Analyze'
              ) : (
                'Start Recording'
              )}
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );
}
