<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import { t } from '../../../../packages/ui/src/i18n';
  import { resolveActiveTab, type ActiveTab } from './active-tab';
  import { uniquePopupDocument } from '../../media/foreground-popup-proof';
  import { FOREGROUND_POPUP, FOREGROUND_PERMISSION as permission, type ForegroundStartStage } from '../../media/foreground-protocol';
  import { parseSessionReply, sameForegroundSessionTarget, type SessionReply } from './foreground-session-state';

  let { tab = null, eligible = false }: { tab?: ActiveTab | null; eligible?: boolean } = $props();

  // The section element itself keeps its stable id on every browser; the
  // bounded-session control only exists on Chromium builds.
  const chromium = import.meta.env.BROWSER === 'chrome' || import.meta.env.BROWSER === 'edge';

  // scope/active must be reactive: startDisabled and the hint message derive
  // from them inside $effect updates, and plain variables would leave the
  // grant button permanently disabled after mount (T-36B gate regression).
  let scope: ActiveTab | null = $state(null);
  let active: ActiveTab | null = $state(null);
  let snapshot = $state<SessionReply | null>(null);
  let operation: 'grant' | 'start' | 'stop' | null = $state(null);
  let granted: boolean | null = $state(null);
  let notice = $state('');
  let generation = 0;
  let polling = false;
  let disposed = false;
  let attempt: ForegroundStartStage | undefined = $state(undefined);

  $effect(() => {
    if (tab && active && !sameForegroundSessionTarget(active, tab)) notice = '';
    active = tab ?? null;
    scope = eligible ? tab ?? null : null;
  });

  const knownRunning = $derived(snapshot?.status === 'running');
  const canStop = $derived(operation === 'start' || knownRunning || snapshot?.status === 'starting' || snapshot?.status === 'stopping' || !snapshot);
  const retryOnNewTab = $derived(snapshot?.status === 'off' && snapshot.reason === 'fresh-toolbar-tab' && granted === true);
  const startLabel = $derived(granted === true ? t('popup_session_start') : t('popup_session_grant'));
  const startDisabled = $derived(!scope || !!operation || granted === null);
  const stopLabel = $derived(retryOnNewTab ? t('popup_session_revoke') : t('popup_session_stop'));
  const stopDisabled = $derived(operation === 'stop' || snapshot?.status === 'stopping');
  const message = $derived.by(() => {
    let value = notice || t('popup_session_no_tab');
    if (operation === 'stop' || snapshot?.status === 'stopping') value = t('popup_session_stopping');
    else if (knownRunning && snapshot) {
      const seconds = Math.max(0, Math.ceil(((snapshot.expiresAt ?? 0) - Date.now()) / 1000));
      const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      value = t('popup_session_recording', snapshot.frames ?? 0, time);
    } else if (operation === 'start' || snapshot?.status === 'starting') value = t('popup_session_starting');
    else if (!snapshot) value = notice || t('popup_session_unverified');
    else if (scope && !notice) value = granted === false ? t('popup_session_grant_hint') : t('popup_session_off');
    if (retryOnNewTab && !operation) value = t('popup_session_fresh_grant');
    return value;
  });
  const announcement = $derived(knownRunning ? t('popup_session_recording_a11y') : message);

  const isOwnPopup = () => browser.extension?.getViews?.({type:'popup'})?.some(view=>view===window)===true;
  async function documentProof() {
    if(!isOwnPopup())return undefined;
    const runtime=(globalThis as unknown as {chrome?:{runtime:Parameters<typeof uniquePopupDocument>[0]}}).chrome?.runtime;
    if(!runtime?.getContexts)return undefined;
    const id=await uniquePopupDocument(runtime,browser.runtime.getURL(`/${FOREGROUND_POPUP}`));
    return isOwnPopup() ? id : undefined;
  }
  async function refresh() {
    if (polling || disposed) return;
    const current = generation;
    polling = true;
    try {
      const visible = document.visibilityState === 'visible' && document.hasFocus();
      const currentTab = visible ? await resolveActiveTab(true) : null;
      const focused = currentTab && document.visibilityState === 'visible' && document.hasFocus();
      const permissionNow = await browser.permissions.contains(permission);
      const popupDocumentId = await documentProof();
      if (!popupDocumentId) throw new Error('popup-sender-context');
      const reply = parseSessionReply(await browser.runtime.sendMessage({kind:'foreground-session/status', popupDocumentId,
        ...(focused ? {tabId:currentTab.tabId, windowId:currentTab.windowId, popupFocused:true} : {}),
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
    }
  }

  function onStart(event: MouseEvent) {
    if (!event.isTrusted || !navigator.userActivation?.isActive || !isOwnPopup() || startDisabled || !scope || operation || snapshot?.status !== 'off') return;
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
          if (allowed) notice = t('popup_session_granted');
          if (!allowed) notice = t('popup_session_denied');
        }, () => {
          if (current === generation && !disposed) notice = t('popup_session_denied');
        }).finally(() => {
          if (current === generation && !disposed) { operation = null; void refresh(); }
        });
      } catch {
        operation = null;
        notice = t('popup_session_denied');
      }
      return;
    }
    const intended = scope;
    operation = 'start';
    attempt = 'popup-active-tab';
    void (async () => {
      const after = await resolveActiveTab(true);
      if (disposed || current !== generation || !sameForegroundSessionTarget(intended, after) ||
          !sameForegroundSessionTarget(intended, active) || !sameForegroundSessionTarget(intended, scope)) {
        if (current === generation && !disposed) {
          notice = t('popup_session_tab_changed');
        }
        return;
      }
      attempt='popup-sender-context';
      const popupDocumentId=await documentProof();
      if(!popupDocumentId||disposed||current!==generation||!document.hasFocus()||document.visibilityState!=='visible'){
        notice=t('popup_session_no_proof');
        return;
      }
      attempt='popup-transport';
      const reply = parseSessionReply(await browser.runtime.sendMessage({kind:'foreground-session/start',
        popupDocumentId,tabId:intended.tabId,windowId:intended.windowId}));
      if (current === generation && !disposed) {
        snapshot = reply;
        if (!reply) notice = t('popup_session_failed');
        if(reply?.startStage)attempt=reply.startStage;
        if(reply?.status==='off'||reply?.status==='stopping')notice=t('popup_session_failed');
      }
    })().catch(() => {
      if (current === generation && !disposed) {
        snapshot = null;
        notice = t('popup_session_failed');
      }
    }).finally(() => {
      if (current === generation && !disposed) { operation = null; void refresh(); }
    });
  }

  function onStop(event: MouseEvent) {
    if (!event.isTrusted || stopDisabled) return;
    const current = ++generation;
    operation = 'stop';
    notice = '';
    void (async () => {
      const popupDocumentId=await documentProof();
      if(!popupDocumentId)throw new Error('popup-sender-context');
      const reply = parseSessionReply(await browser.runtime.sendMessage({kind:'foreground-session/stop',popupDocumentId}));
      if (current === generation && !disposed) snapshot = reply;
    })().catch(() => {
      if (current === generation && !disposed) snapshot = null;
    }).finally(() => {
      if (current === generation && !disposed) { operation = null; void refresh(); }
    });
  }

  onMount(() => {
    const timer = window.setInterval(() => { void refresh(); }, 200);
    void refresh();
    return () => {
      disposed = true;
      generation++;
      window.clearInterval(timer);
    };
  });
  onDestroy(() => { disposed = true; generation++; });
</script>

<section id="popup-foreground-session" class="foreground-session" aria-label={t('popup_session_section_aria')}
  data-start-stage={attempt} hidden={!chromium}>
  {#if chromium}
    <h2>{t('popup_session_title')}</h2>
    <p>{t('popup_session_desc')}</p>
    <p>{message}</p>
    <span class="foreground-session-announcement" role="status">{announcement}</span>
    <button type="button" hidden={canStop} disabled={startDisabled} onclick={onStart}>{startLabel}</button>
    <button type="button" hidden={!(canStop || retryOnNewTab)} disabled={stopDisabled} onclick={onStop}>{stopLabel}</button>
  {/if}
</section>

<style>
  .foreground-session { border: 1px solid var(--border); background: var(--surface-subtle); color: var(--ink); border-radius: .65rem; padding: .7rem; margin-block: .75rem; }
  .foreground-session[hidden] { display: none; }
  .foreground-session h2 { font-size: .92rem; margin: 0 0 .3rem; }
  .foreground-session p { font-size: .83rem; margin: .3rem 0; }
  .foreground-session button { margin-top: .3rem; }
  .foreground-session button[hidden] { display: none; }
  .foreground-session .foreground-session-announcement { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>