interface OffscreenRuntime {
  getURL(path: string): string;
  getContexts?: (filter: { contextTypes: string[]; documentUrls: string[] }) => Promise<unknown[]>;
}
interface OffscreenApi {
  hasDocument?: () => Promise<boolean>;
  createDocument(options: { url: string; reasons: string[]; justification: string }): Promise<void>;
}
export function singleFlightOffscreen(runtime: OffscreenRuntime, api: OffscreenApi) {
  const path = 'image-offscreen.html';
  const url = runtime.getURL(path);
  let current: Promise<void> | undefined;
  const exists = async () => {
    if (runtime.getContexts) return (await runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })).length > 0;
    if (api.hasDocument) return api.hasDocument();
    throw new Error('No offscreen context detection available');
  };
  return () => {
    if (!current) current = (async () => {
      if (await exists()) return;
      try { await api.createDocument({ url: path, reasons: ['WORKERS'], justification: 'Process local images with a dedicated worker.' }); }
      catch (error) { if (!await exists()) throw error; }
    })().finally(() => { current = undefined; });
    return current;
  };
}
