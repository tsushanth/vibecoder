import type { BuildNotes, NextStep } from '@/lib/collaborator';

export interface ExtractedFile {
  path: string;
  content: string;
  size: number;
  isText: boolean;
}

export interface FileTreeNode {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: FileTreeNode[];
  size?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  versionSha?: string;
  versionNumber?: number;
  /** Notes about a change, shown under the message that asked for it. */
  notes?: BuildNotes;
  /** Ideas for the next change, shown under the notes while this is the last message of the thread. */
  nextSteps?: NextStep[];
  kind?: 'reply' | 'error';
}
