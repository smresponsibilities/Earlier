import type { HistoryMoment, Retention } from './history';

export interface OnboardingRecord {
  onboardingCompleted: true;
  captureEnabled: false;
  retentionDays: Retention;
  excludedDomains: string[];
  history: HistoryMoment[];
}
const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const request = indexedDB.open('earlier-onboarding', 1);
  request.onupgradeneeded = () => { request.result.createObjectStore('settings'); };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
export async function loadOnboarding(): Promise<OnboardingRecord | undefined> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('settings').objectStore('settings').get('earlier-privacy-v1');
      request.onsuccess = () => resolve(request.result as OnboardingRecord | undefined);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function historyEpoch(): Promise<number> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('settings').objectStore('settings').get('history-epoch');
      request.onsuccess = () => resolve(Number(request.result ?? 0));
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

// A single read/write transaction advances the epoch and deletes all imported
// origins. Browser deletion has no safe path-level mapping after minimization.
export async function clearImportedHistory(): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite', { durability: 'strict' });
      const store = tx.objectStore('settings');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('Could not clear imported visits'));
      const epoch = store.get('history-epoch');
      epoch.onsuccess = () => store.put(Number(epoch.result ?? 0) + 1, 'history-epoch');
      const record = store.get('earlier-privacy-v1');
      record.onsuccess = () => {
        if (record.result?.history?.length) store.put({ ...record.result, history: [] }, 'earlier-privacy-v1');
      };
    });
  } finally { db.close(); }
}

export async function saveOnboarding(record: OnboardingRecord, accept: () => boolean = () => true, expectedEpoch?: number) {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite', { durability: 'strict' });
      const store = tx.objectStore('settings');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('History changed; run the preview again'));
      const epoch = store.get('history-epoch');
      epoch.onsuccess = () => {
        if (!accept() || (record.history.length > 0 && expectedEpoch !== Number(epoch.result ?? 0))) { tx.abort(); return; }
        store.put(record, 'earlier-privacy-v1');
      };
    });
  } finally { db.close(); }
}
