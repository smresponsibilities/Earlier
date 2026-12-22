// Browser window bounds, not page viewport or device pixels. Keep this transient.
const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;

type WindowSample = {
  id?: number;
  focused?: boolean;
  incognito?: boolean;
  type?: string;
  state?: string;
  width?: number;
  height?: number;
};
type TabSample = {
  id?: number;
  windowId?: number;
  active?: boolean;
  incognito?: boolean;
  status?: string;
  url?: string;
};
type ForegroundPorts = {
  current(): Promise<WindowSample>;
  activeTabs(windowId: number): Promise<readonly TabSample[]>;
};

function eligibleWindow(win: WindowSample): win is WindowSample & { id: number } {
  return typeof win.id === 'number' && Number.isSafeInteger(win.id) && win.id >= 0 &&
    win.focused === true && win.type === 'normal' && win.incognito === false && win.state !== 'minimized' &&
    typeof win.width === 'number' && Number.isFinite(win.width) && win.width >= MIN_WIDTH &&
    typeof win.height === 'number' && Number.isFinite(win.height) && win.height >= MIN_HEIGHT;
}

export async function readCaptureForeground({current, activeTabs}: ForegroundPorts) {
  const before = await current();
  if (!eligibleWindow(before)) return null;
  const tabs = await activeTabs(before.id);
  const tab = tabs[0];
  if (tabs.length !== 1 || !tab?.url || tab.active !== true || tab.status !== 'complete' ||
      tab.incognito !== false || typeof tab.id !== 'number' || !Number.isSafeInteger(tab.id) ||
      tab.id < 0 || tab.windowId !== before.id) return null;
  let url: URL;
  try { url = new URL(tab.url); } catch { return null; }
  if (url.search || url.hash) return null;
  // The active-tab lookup awaits the browser and can span a window switch.
  const after = await current();
  if (!eligibleWindow(after) || after.id !== before.id) return null;
  return {url: tab.url, tabId: tab.id, windowId: before.id};
}
