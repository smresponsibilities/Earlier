import { describe, expect, it } from 'vitest';
import { TIER2_LEDGER_KEY, createTier2Sampler, type Tier2Ports } from '../media/tier2-capture';

const JPEG = 'data:image/jpeg;base64,AAAA';
const URL_A = 'https://fixture.example/article';
const URL_B = 'https://fixture.example/other';

function ports(options: { enabled?: boolean; idle?: 'active' | 'idle' | 'locked'; pauseUntil?: number;
  excluded?: string[]; focused?: boolean } = {}) {
  const session = new Map<string, unknown>();
  const badges: string[] = [];
  const puts: { frame: Record<string, unknown>; webp: string }[] = [];
  const hashes = new Map<string, string>();
  let sequence = 0;
  let captures = 0;
  let tab = { id: 5, url: URL_A, incognito: false, title: 'Fixture page' };
  const notes: string[] = [];
  const ports: Tier2Ports = {
    now: () => 1_000_000 + sequence * 1000,
    autoCapture: {
      load: async () => ({ enabled: options.enabled !== false, cadenceSeconds: 10, allowlistOnly: false, allow: [] }),
      enable: async () => { throw new Error('not used here'); },
      disable: async () => ({ enabled: false, cadenceSeconds: 10, allowlistOnly: false, allow: [] }),
      enforce: async () => ({ enabled: options.enabled !== false, cadenceSeconds: 10, allowlistOnly: false, allow: [], enabledAt: 5 }),
      revoke: async () => undefined,
    },
    privacy: async () => ({ ...(options.pauseUntil ? { pauseUntil: options.pauseUntil } : {}), ...(options.excluded ? { excludedDomains: options.excluded } : {}) }),
    window: async () => ({ windowId: 1, focused: options.focused !== false }),
    activeTab: async () => tab,
    zoom: async () => 1,
    idle: async () => options.idle ?? 'active',
    captureVisibleTab: async () => { captures += 1; return JPEG; },
    process: async (_navigation, _jpeg, previousHash) => {
      sequence += 1;
      const hash = previousHash ?? 'aaaaaaaaaaaaaaaa';
      if (previousHash === hash && previousHash !== undefined) {
        // The pipeline deduplicates identical views by their stored dHash.
        if (hashes.get('seen') === previousHash) return { metadata: { hash, duplicate: true } };
      }
      hashes.set('seen', hash);
      const digest = hash === undefined ? 'bbbbbbbbbbbbbbbb' : hash;
      return { metadata: { hash: digest, duplicate: false, width: 64, height: 64, bytes: 128, mime: 'image/webp' }, webp: 'QUFB' };
    },
    put: async (frame, webp) => { puts.push({ frame: frame as unknown as Record<string, unknown>, webp }); },
    sessionGet: async key => session.get(key),
    sessionSet: async (key, value) => { session.set(key, value); },
    badge: async text => { badges.push(text); },
  };
  return { ports, badges, puts, session, notes: notes, setTab: (next: typeof tab) => { tab = next; }, captures: () => captures };
}

describe('Tier 2 scheduled sampling', () => {
  it('blocks and clears the badge when Tier 2 is off, idle or paused', async () => {
    const off = ports({ enabled: false });
    expect(await createTier2Sampler(off.ports).sample('alarm')).toBe('blocked');
    expect(off.badges.at(-1)).toBe('');
    expect(off.captures()).toBe(0);

    const idle = ports({ idle: 'locked' });
    expect(await createTier2Sampler(idle.ports).sample('alarm')).toBe('blocked');
    expect(idle.badges.at(-1)).toBe('PAUSED');

    const paused = ports({ pauseUntil: 2_000_000 });
    expect(await createTier2Sampler(paused.ports).sample('alarm')).toBe('blocked');
    expect(paused.badges.at(-1)).toBe('PAUSED');
  });

  it('stores a scheduled frame with policy-driven dedup, origin-only URL and badge REC', async () => {
    const fake = ports();
    const sampler = createTier2Sampler(fake.ports);
    expect(await sampler.sample('alarm')).toBe('stored');
    expect(fake.captures()).toBe(1);
    expect(fake.puts).toHaveLength(1);
    const frame = fake.puts[0]!.frame;
    expect(frame.url).toBe('https://fixture.example/');
    expect(frame.domain).toBe('fixture.example');
    expect(frame.title).toBe('Fixture page');
    expect(fake.badges.at(-1)).toBe('REC');
    const ledger = (fake.session.get(TIER2_LEDGER_KEY) as Record<string, { generation: number; url: string } | undefined>)['5'];
    expect(ledger?.url).toBe(URL_A);
    // An unchanged view deduplicates and writes nothing.
    expect(await sampler.sample('alarm')).toBe('duplicate');
    expect(fake.puts).toHaveLength(1);
    // A URL transition starts a new generation and stores again.
    fake.setTab({ id: 5, url: URL_B, incognito: false, title: 'Fixture page' });
    expect(await sampler.sample('settled')).toBe('stored');
    expect(fake.puts).toHaveLength(2);
    const nextLedger = (fake.session.get(TIER2_LEDGER_KEY) as Record<string, { generation: number; url: string; dwellMs?: number } | undefined>)['5'];
    expect(nextLedger?.generation).toBe(2);
    expect(nextLedger?.url).toBe(URL_B);
    expect(nextLedger?.dwellMs).toBeGreaterThan(0);
  });

  it('reports failure, saves no dHash and recovers when the vault write fails (T-32B regression)', async () => {
    const fake = ports();
    let failing = true;
    // Mirrors the real relay: the vault write itself throws ('Unknown segment'
    // before T-36B, quota or relay failure after).
    fake.ports.put = async (frame, webp) => {
      if (failing) throw new Error('Unknown segment');
      fake.puts.push({ frame: frame as unknown as Record<string, unknown>, webp });
    };
    const sampler = createTier2Sampler(fake.ports);
    expect(await sampler.sample('alarm')).toBe('unavailable');
    expect(fake.puts).toHaveLength(0);
    // Zero bytes written means zero fingerprint: the session must not hold the
    // image dHash, or every retry would deduplicate against a phantom frame.
    expect(fake.session.get('earlier-image-cache-v1')).toBeUndefined();
    // Once storage works again the same view is reprocessed and stored.
    failing = false;
    expect(await sampler.sample('settled')).toBe('stored');
    expect(fake.puts).toHaveLength(1);
    expect(fake.session.get('earlier-image-cache-v1')).toBeDefined();
  });

  it('never captures excluded or non-focused contexts', async () => {
    const excluded = ports({ excluded: ['fixture.example'] });
    expect(await createTier2Sampler(excluded.ports).sample('focus')).toBe('blocked');
    expect(excluded.captures()).toBe(0);
    const unfocused = ports({ focused: false });
    expect(await createTier2Sampler(unfocused.ports).sample('focus')).toBe('blocked');
    expect(unfocused.puts).toHaveLength(0);
  });
});
