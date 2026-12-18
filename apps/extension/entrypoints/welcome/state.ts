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
export async function saveOnboarding(record: OnboardingRecord, accept: () => boolean = () => true) {
  const db = await openDb();
  try {
    if (!accept()) throw new Error('Permission changed');
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.objectStore('settings').put(record, 'earlier-privacy-v1');
    });
  } finally { db.close(); }
}
