import { browser } from 'wxt/browser';
import { parseCaptureUrl } from '@earlier/core';

export type ActiveTab = { url: string; tabId: number; windowId: number };
const visibleFocus = () => document.visibilityState === 'visible' && document.hasFocus();
// getContexts can list another native popup with the same document URL, so its
// context type/URL alone is not proof that this particular JS window is the popup.
const isThisActionPopup = () => browser.extension?.getViews?.({type:'popup'})?.some(view => view === window) === true;
type BrowserWindow = {id?: number; type?: string; state?: string; incognito: boolean; focused: boolean; width?: number; height?: number};
// Browser window bounds, not page viewport or device pixels (T-16): skip tiny
// or unknown-size windows alongside popups, private and minimized windows.
const normal = (w: BrowserWindow) => w.type === 'normal' && w.incognito === false &&
  w.id !== undefined && typeof w.state === 'string' && w.state !== 'minimized' &&
  typeof w.width === 'number' && Number.isFinite(w.width) && w.width >= 320 &&
  typeof w.height === 'number' && Number.isFinite(w.height) && w.height >= 200;

export async function resolveActiveTab(requirePopup = false): Promise<ActiveTab | null> {
  const popup = isThisActionPopup();
  if ((requirePopup && !popup) || (popup && !visibleFocus())) return null;
  const current = await browser.windows.getCurrent();
  const id = current.id;
  if (!normal(current) || id === undefined) return null;
  async function owns(w: BrowserWindow): Promise<boolean> {
    if (!normal(w) || w.id !== id || (popup && (!visibleFocus() || !isThisActionPopup()))) return false;
    if (w.focused) return true;
    if (!popup) return false;
    const last = await browser.windows.getLastFocused({windowTypes:['normal']});
    return normal(last) && last.id === id && visibleFocus() && isThisActionPopup();
  }
  if (!await owns(current)) return null;
  const [tab] = await browser.tabs.query({active:true,windowId:id});
  if (!tab?.url || !parseCaptureUrl(tab.url) || tab.id === undefined ||
      tab.windowId !== id || tab.active !== true || tab.incognito !== false || tab.discarded === true) return null;
  if (!await owns(await browser.windows.getCurrent())) return null;
  return {url:tab.url,tabId:tab.id,windowId:id};
}
