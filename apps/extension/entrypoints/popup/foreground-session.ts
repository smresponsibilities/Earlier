import { browser } from 'wxt/browser';
import { resolveActiveTab, type ActiveTab } from './active-tab';
import {uniquePopupDocument} from '../../media/foreground-popup-proof';
import { FOREGROUND_POPUP, FOREGROUND_PERMISSION as permission, type ForegroundStartStage } from '../../media/foreground-protocol';

import { parseSessionReply, sameForegroundSessionTarget, type SessionReply } from './foreground-session-state';

export function mountForegroundSession(target: HTMLElement) {
  if (import.meta.env.BROWSER !== 'chrome' && import.meta.env.BROWSER !== 'edge') return () => {};
  target.hidden = false;
  const heading = document.createElement('h2');
  heading.textContent = 'Bounded tab session';
  const description = document.createElement('p');
  description.textContent = 'This tab only · up to 30 frames, at least 5 seconds apart · stops on switch, navigation or blur · local only, no audio.';
  const status = document.createElement('p');
  const a11yStatus = document.createElement('span');
  a11yStatus.className = 'foreground-session-announcement';
  a11yStatus.setAttribute('role','status');
  const start = document.createElement('button');
  start.type = 'button';
  start.textContent = 'Start 10-minute tab session';
  const stop = document.createElement('button');
  stop.type = 'button';
  stop.textContent = 'Stop session now';
  target.append(heading,description,status,a11yStatus,start,stop);
  let scope: ActiveTab | null = null;
  let active: ActiveTab | null = null;
  let snapshot: SessionReply | null = null;
  let operation: 'grant' | 'start' | 'stop' | null = null;
  let granted: boolean | null = null;
  let notice = '';
  let generation = 0;
  let polling = false;
  let disposed = false;
  let attempt: ForegroundStartStage | undefined;
  const isOwnPopup = () => browser.extension?.getViews?.({type:'popup'})?.some(view=>view===window)===true;
  async function documentProof() {
    if(!isOwnPopup())return undefined;
    const runtime=(globalThis as unknown as {chrome?:{runtime:Parameters<typeof uniquePopupDocument>[0]}}).chrome?.runtime;
    if(!runtime?.getContexts)return undefined;
    const id=await uniquePopupDocument(runtime,browser.runtime.getURL(`/${FOREGROUND_POPUP}`));
    return isOwnPopup() ? id : undefined;
  }

  function render() {
    if(attempt)target.dataset.startStage=attempt;
    else delete target.dataset.startStage;
    const knownRunning = snapshot?.status === 'running';
    const canStop = operation === 'start' || knownRunning || snapshot?.status === 'starting' || snapshot?.status === 'stopping' || !snapshot;
    start.hidden = canStop;
    start.disabled = !scope || !!operation || granted === null;
    start.textContent = granted === true ? 'Start 10-minute tab session' : 'Allow tab capture';
    const retryOnNewTab=snapshot?.status==='off'&&snapshot.reason==='fresh-toolbar-tab'&&granted===true;
    stop.hidden = !canStop&&!retryOnNewTab;
    stop.textContent=retryOnNewTab?'Revoke tab capture permission':'Stop session now';
    stop.disabled = operation === 'stop' || snapshot?.status === 'stopping';
    let message = notice || 'No eligible active tab.';
    if (operation === 'stop' || snapshot?.status === 'stopping') message = 'Stopping session…';
    else if (knownRunning && snapshot) {
      const seconds = Math.max(0, Math.ceil(((snapshot.expiresAt ?? 0) - Date.now()) / 1000));
      const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0');
      message = 'Recording this tab · ' + snapshot.frames + ' / 30 frames · ' + time + ' left';
    } else if (operation === 'start' || snapshot?.status === 'starting') message = 'Starting session…';
    else if (!snapshot) message = notice || 'Could not verify session status.';
    else if (scope && !notice) message = granted === false ? 'Allow tab capture, then open the page in a new tab and choose Start in Earlier. Nothing records until you start.' : 'Session off';
    if(retryOnNewTab&&!operation)message='The browser needs a fresh tab grant. Open the page in a new tab, then reopen Earlier and choose Start.';
    if (status.textContent !== message) status.textContent = message;
    const announcement = knownRunning ? 'Recording this tab.' : message;
    if (a11yStatus.textContent !== announcement) a11yStatus.textContent = announcement;
  }

  async function refresh() {
    if (polling || disposed) return;
    const current = generation;
    polling = true;
    try {
      const visible = document.visibilityState === 'visible' && document.hasFocus();
      const tab = visible ? await resolveActiveTab(true) : null;
      const focused = tab && document.visibilityState === 'visible' && document.hasFocus();
      const permissionNow = await browser.permissions.contains(permission);
      const popupDocumentId=await documentProof();
      if(!popupDocumentId)throw new Error('popup-sender-context');
      const reply = parseSessionReply(await browser.runtime.sendMessage({kind:'foreground-session/status',popupDocumentId,
        ...(focused ? {tabId:tab.tabId,windowId:tab.windowId,popupFocused:true} : {}),
      }));
      if (generation === current && !disposed && !operation) {
        snapshot = reply; granted = permissionNow;
        if(attempt&&reply?.startStage&&attempt!=='popup-active-tab'&&attempt!=='popup-transport'&&attempt!=='popup-sender-context')
          attempt=reply.startStage;
      }
    } catch {
      if (generation === current && !disposed && !operation) { snapshot = null; granted = null; }
    } finally {
      polling = false;
      if (!disposed) render();
    }
  }
  start.addEventListener('click', event => {
    const actionPopup = isOwnPopup();
    if (!event.isTrusted || !navigator.userActivation?.isActive || !actionPopup || start.disabled || !scope || operation || snapshot?.status !== 'off') return;
    const current = ++generation;
    notice = '';
    attempt = undefined;
    if (granted !== true) {
      operation = 'grant';
      // Browser consent commonly destroys the action popup. This handler can
      // request a grant, never record. A fresh Start click is required even if
      // the browser remembered consent and did not show another prompt.
      try {
        void browser.permissions.request(permission).then(allowed => {
          if (current !== generation || disposed) return;
          granted = allowed;
          if (allowed) notice = 'Permission granted. Open the page in a new tab, reopen Earlier, then choose Start.';
          if (!allowed) notice = 'Permission not granted. Session remains off.';
        }, () => {
          if (current === generation && !disposed) notice = 'Permission not granted. Session remains off.';
        }).finally(() => {
          if (current === generation && !disposed) { operation = null; render(); void refresh(); }
        });
      } catch {
        operation = null;
        notice = 'Permission not granted. Session remains off.';
      }
      render();
      return;
    }
    const intended = scope;
    operation = 'start';
    attempt = 'popup-active-tab';
    render();
    void (async () => {
      const after = await resolveActiveTab(true);
      if (disposed || current !== generation || !sameForegroundSessionTarget(intended,after) ||
          !sameForegroundSessionTarget(intended,active) || !sameForegroundSessionTarget(intended,scope)) {
        if (current === generation && !disposed) {
          notice = 'Tab changed. Reopen Earlier on that tab to start.';

        }
        return;
      }
      attempt='popup-sender-context';
      const popupDocumentId=await documentProof();
      if(!popupDocumentId||disposed||current!==generation||!document.hasFocus()||document.visibilityState!=='visible'){
        notice='Could not verify the action popup. Reopen Earlier to retry.';
        return;
      }
      attempt='popup-transport';
      const reply = parseSessionReply(await browser.runtime.sendMessage({kind:'foreground-session/start',
        popupDocumentId,tabId:intended.tabId,windowId:intended.windowId}));
      if (current === generation && !disposed) {
        snapshot = reply;
        if (!reply) notice = 'Could not verify the session. Use Stop session now.';
        if(reply?.startStage)attempt=reply.startStage;
        if(reply?.status==='off'||reply?.status==='stopping')notice='Could not start the session.';
      }
    })().catch(() => {
      if (current === generation && !disposed) {
        snapshot = null;
        notice = 'Could not verify the session. Use Stop session now.';
      }
    }).finally(() => {
      if (current === generation && !disposed) { operation = null; render(); void refresh(); }
    });
  });
  stop.addEventListener('click', event => {
    if (!event.isTrusted || stop.disabled) return;
    const current = ++generation;
    operation = 'stop';
    notice = '';
    render();
    void (async () => {
      const popupDocumentId=await documentProof();
      if(!popupDocumentId)throw new Error('popup-sender-context');
      const reply = parseSessionReply(await browser.runtime.sendMessage({kind:'foreground-session/stop',popupDocumentId}));
      if (current === generation && !disposed) snapshot = reply;
    })().catch(() => {
      if (current === generation && !disposed) snapshot = null;
    }).finally(() => {
      if (current === generation && !disposed) { operation = null; render(); void refresh(); }
    });
  });
  const timer = window.setInterval(() => { render(); void refresh(); },200);
  window.addEventListener('pagehide', () => {
    disposed = true;
    generation++;
    window.clearInterval(timer);
  },{once:true});
  render();
  void refresh();
  return (tab: ActiveTab | null, eligible: boolean) => {
    if (tab && active && !sameForegroundSessionTarget(active,tab)) notice = '';
    active = tab;
    scope = eligible ? tab : null;
    render();
  };
}
