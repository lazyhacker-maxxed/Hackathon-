export type MeetingSourceType = 'upload' | 'live' | 'demo';
export type MeetingStatus = 'recording' | 'processing' | 'ready' | 'error';
export type TaskStatus = 'Pending' | 'In Progress' | 'Completed';
export type TaskPriority = 'Low' | 'Medium' | 'High' | 'Urgent';
export type DeadlineStatus = 'explicit' | 'uncertain' | 'none';
export type DecisionConfidence = 'confirmed' | 'uncertain';

export interface Meeting {
  id: string;
  title: string;
  sourceType: MeetingSourceType;
  status: MeetingStatus;
  createdAt: string;
  durationSeconds: number;
  participants: string[];
  summary: string;
  audioFilename: string | null;
  audioMimeType: string | null;
  consentAcceptedAt: string;
  isDemo: boolean;
  errorMessage: string | null;
  languagePreference?: 'auto' | 'en' | 'hi';
  detectedLanguage?: string | null;
  deleteAudioAfterProcessing?: boolean;
  taskCounts?: {
    total: number;
    pending: number;
    inProgress: number;
    completed: number;
  };
  decisionCount?: number;
  questionCount?: number;
}

export interface TranscriptSegment {
  id: string;
  meetingId: string;
  speaker: string;
  timestamp: string;
  seconds: number;
  text: string;
  seq: number;
  hasEmbedding?: boolean;
  translatedText?: string;
}

export interface Decision {
  id: string;
  meetingId: string;
  text: string;
  timestamp: string;
  seconds: number;
  confidence: DecisionConfidence;
  sourceQuote: string;
}

export interface ActionItem {
  id: string;
  meetingId: string;
  meetingTitle?: string;
  title: string;
  owner: string;
  deadline: string | null;
  deadlineStatus: DeadlineStatus;
  priority: TaskPriority;
  status: TaskStatus;
  timestamp: string;
  seconds: number;
  sourceQuote: string;
  uncertaintyNote: string;
}

export interface UnresolvedQuestion {
  id: string;
  meetingId: string;
  question: string;
  askedBy: string;
  timestamp: string;
  seconds: number;
  context: string;
  resolved: boolean;
}

export interface MeetingDetail {
  meeting: Meeting;
  segments: TranscriptSegment[];
  decisions: Decision[];
  tasks: ActionItem[];
  questions: UnresolvedQuestion[];
}

export interface SearchCitation {
  segmentId: string;
  meetingId: string;
  meetingTitle: string;
  speaker: string;
  timestamp: string;
  seconds: number;
  text: string;
  similarity: number;
}

export interface SearchResponse {
  query: string;
  answer: string;
  uncertaintyNote: string | null;
  citations: SearchCitation[];
  searchedSegmentsCount: number;
}

export interface WsBroadcastEvent {
  type:
    | 'meeting:created'
    | 'meeting:updated'
    | 'meeting:deleted'
    | 'transcript:segment'
    | 'insights:updated'
    | 'task:created'
    | 'task:updated'
    | 'task:deleted'
    | 'question:updated';
  meetingId?: string;
  payload?: unknown;
}
