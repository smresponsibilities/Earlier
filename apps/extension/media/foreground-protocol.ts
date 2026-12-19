import type {browser} from 'wxt/browser';
export const FOREGROUND_PERMISSION: Parameters<typeof browser.permissions.contains>[0] = {permissions:['tabCapture']};
export const FOREGROUND_POPUP = 'popup.html';
export const FOREGROUND_OFFSCREEN = 'image-offscreen.html';
export const FOREGROUND_LEASE_MS = 2500;
export const PRIVACY_KEY = 'earlier-privacy-v1';

export type ForegroundReason = 'unavailable' | 'permission-required' | 'not-foreground' |
  'restricted' | 'context-changed' | 'expired' | 'limit' | 'explicit' | 'worker-lost' | 'capture-error';
export type ForegroundStartStage = 'popup' | 'foreground' | 'policy' | 'offscreen' | 'recheck' | 'stream-id' | 'badge' | 'media' | 'ready';
export type ForegroundStatus = {
  status: 'off' | 'starting' | 'running' | 'stopping';
  reason?: ForegroundReason;
  startStage?: ForegroundStartStage;
  expiresAt?: number;
  frames?: number;
  /** Cumulative app-side draw authorizations in this worker lifetime, not browser buffers. */
  sampled?: number;
};
