interface OffscreenRuntime {
  getURL(path: string): string;
  getContexts?: (filter: { contextTypes: string[]; documentUrls: string[] }) => Promise<unknown[]>;
}
interface OffscreenApi {
  hasDocument?: () => Promise<boolean>;
  closeDocument?:()=>Promise<void>;
  createDocument(options: { url: string; reasons: string[]; justification: string }): Promise<void>;
}
export function singleFlightOffscreen(runtime: OffscreenRuntime, api: OffscreenApi) {
  const path = 'image-offscreen.html';
  const url = runtime.getURL(path);
  let queue = Promise.resolve();
  let mode: 'workers' | 'media' | undefined;
  const exists = async () => {
    if (runtime.getContexts) return (await runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })).length > 0;
    if (api.hasDocument) return api.hasDocument();
    throw new Error('No offscreen context detection available');
  };
  return (media = false) => {
    const task = queue.then(async () => {
      if (await exists()) {
        if (!media || mode === 'media') return;
        // Adoption after worker restart is restricted to the image bridge.
        // A fresh media session always replaces an unknown/WORKERS-only world.
        if (!api.closeDocument) throw new Error('Offscreen replacement unavailable');
        await api.closeDocument();
        if (await exists()) throw new Error('Existing offscreen document still active');
      }
      mode = undefined;
      try {
        await api.createDocument({
          url:path,
          reasons:media ? ['WORKERS','USER_MEDIA'] : ['WORKERS'],
          justification:media ? 'Process local images and consume a tab stream during an explicit foreground session only.' :
            'Process local images with a dedicated worker.',
        });
        mode = media ? 'media' : 'workers';
      } catch (error) {
        if (media || !await exists()) throw error;
      }
    });
    queue = task.catch(() => {});
    return task;
  };
}
