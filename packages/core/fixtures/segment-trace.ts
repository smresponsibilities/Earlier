import type { Visit } from '../src/chaptering.ts';

export function visit(id: string, at: number, overrides: Partial<Visit> = {}): Visit {
  return { id, at, day: '2026-12-17', dwellMs: 20_000, tabId: 1,
    url: 'https://github.com/example/docs', title: 'Earlier renderer docs', ...overrides };
}
export function sampleTrace(): Visit[] {
  const frames: Visit[] = [];
  for (let i = 0; i < 499; i++) {
    const slot = i % 20;
    const overrides: Partial<Visit> = slot === 3
      ? { tabId: 2, url: 'https://app.slack.com/channel', title: 'Slack chat', dwellMs: 20_000 }
      : slot === 5
      ? { tabId: 3, openerTabId: 1, url: 'https://developer.mozilla.org/en-US/', title: 'Renderer canvas docs', dwellMs: 110_000 }
      : slot === 12
      ? { tabId: 4, url: 'https://www.youtube.com/watch', title: 'YouTube', dwellMs: 30_000 }
      : {};
    frames.push(visit('evt-' + String(i).padStart(4, '0'), i * 4000, overrides));
  }
  frames.push(visit('evt-0499', 499 * 4000, {
    tabId: 7, url: 'https://flight.example/routes', title: 'Holiday flight search', dwellMs: 12 * 60_000,
  }));
  return frames;
}
