import type {browser} from 'wxt/browser';
export const FOREGROUND_PERMISSION: Parameters<typeof browser.permissions.contains>[0] = {permissions:['tabCapture']};
export const FOREGROUND_POPUP = 'popup.html';
export const FOREGROUND_OFFSCREEN = 'image-offscreen.html';
export const FOREGROUND_LEASE_MS = 2500;
export const PRIVACY_KEY = 'earlier-privacy-v1';

export const FOREGROUND_REASONS = ['unavailable','permission-required','not-foreground','restricted',
  'fresh-toolbar-tab','context-changed','expired','limit','explicit','worker-lost','capture-error'] as const;
export const FOREGROUND_START_STAGES = ['popup-active-tab','popup-sender-context','popup-request','popup-transport',
  'foreground','permission-check','policy','recovery-marker','offscreen','recheck','stream-id','stream-recheck','badge','media','ready'] as const;
export type ForegroundReason = typeof FOREGROUND_REASONS[number];
export type ForegroundStartStage = typeof FOREGROUND_START_STAGES[number];
export type ForegroundStatus = {
  status: 'off' | 'starting' | 'running' | 'stopping';
  reason?: ForegroundReason;
  startStage?: ForegroundStartStage;
  expiresAt?: number;
  frames?: number;
  /** Cumulative app-side draw authorizations in this worker lifetime, not browser buffers. */
  sampled?: number;
};
