export type PopupSender = {id?: string; url?: string; frameId?: number; documentId?: string; tab?: unknown};
type PopupContext = {documentId?: string; documentUrl?: string; tabId?: number; windowId?: number; incognito?: boolean};
type PopupRuntime = {getContexts(filter: {contextTypes: ['POPUP']; documentUrls: string[]}): Promise<PopupContext[]>};

export async function uniquePopupDocument(runtime: PopupRuntime, url: string): Promise<string | undefined> {
  const rows = await runtime.getContexts({contextTypes:['POPUP'],documentUrls:[url]});
  const row = rows[0];
  return rows.length===1 && row && row.documentUrl===url && row.tabId===-1 && row.windowId===-1 &&
    row.incognito===false && typeof row.documentId==='string' && row.documentId.length>0 ? row.documentId : undefined;
}

export async function verifyPopupDocument(runtime: PopupRuntime, sender: PopupSender, id: string,
  url: string, documentId: unknown): Promise<boolean> {
  if(sender.id!==id || sender.url!==url || sender.tab!==undefined ||
    (sender.frameId!==undefined && sender.frameId!==0) ||
    typeof documentId!=='string' || !documentId || (sender.documentId!==undefined && sender.documentId!==documentId))return false;
  // Chromium's messaging attaches FrameData to tab senders but not native
  // action popups. The packaged popup first verifies its exact JS Window via
  // getViews; the receiver independently verifies the same unique popup document.
  return await uniquePopupDocument(runtime,url)===documentId;
}
