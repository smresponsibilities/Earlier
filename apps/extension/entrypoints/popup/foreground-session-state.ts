import {FOREGROUND_REASONS,FOREGROUND_START_STAGES,type ForegroundReason,type ForegroundStartStage} from '../../media/foreground-protocol';
import type { ActiveTab } from './active-tab';

type SessionStatus = 'off' | 'starting' | 'running' | 'stopping';
export type SessionReply = { status: SessionStatus; expiresAt?: number; frames?: number; reason?: ForegroundReason; startStage?: ForegroundStartStage };
const statuses: SessionStatus[] = ['off', 'starting', 'running', 'stopping'];

export function parseSessionReply(raw: unknown): SessionReply | null {
  if (!raw || typeof raw !== 'object' || !('status' in raw) || !statuses.includes(raw.status as SessionStatus)) return null;
  const status = raw.status as SessionStatus;
  const rawReason = 'reason' in raw ? raw.reason : undefined;
  const rawStage = 'startStage' in raw ? raw.startStage : undefined;
  const reason = FOREGROUND_REASONS.find(value=>value===rawReason);
  const startStage = FOREGROUND_START_STAGES.find(value=>value===rawStage);
  const detail = {...(reason?{reason}:{}),...(startStage?{startStage}:{})};
  if (status !== 'running') return {status,...detail};
  if (!('expiresAt' in raw) || typeof raw.expiresAt !== 'number' || !Number.isSafeInteger(raw.expiresAt) ||
      !('frames' in raw) || typeof raw.frames !== 'number' || !Number.isInteger(raw.frames) ||
      raw.frames < 0 || raw.frames > 30) return null;
  return {status,expiresAt:raw.expiresAt,frames:raw.frames,...detail};
}

export function sameForegroundSessionTarget(before: ActiveTab, after: ActiveTab | null): boolean {
  return after !== null && before.tabId === after.tabId && before.windowId === after.windowId && before.url === after.url;
}

