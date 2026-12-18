export function isExactRecord(value: unknown, required: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (!required.every(key => keys.includes(key))) return false;
  return keys.every(key => typeof key === 'string' &&
    (required.includes(key) || optional.includes(key)) &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
}

interface RuntimeSender { id?: string; url?: string; frameId?: number; tab?: unknown }
function isPackageUrl(raw: string, root: string): boolean {
  if (raw.length > 8192) return false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c <= 32 || c === 92 || c === 127) return false;
  }
  try {
    const url = new URL(raw), base = new URL(root);
    return (base.protocol === 'chrome-extension:' || base.protocol === 'moz-extension:') &&
      !!base.hostname && url.protocol === base.protocol && url.host === base.host &&
      !url.username && !url.password;
  } catch { return false; }
}

export function isPackageSender(sender: RuntimeSender, id: string, base: string, surface: 'page' | 'background' | 'package'): boolean {
  if (sender.id !== id || (sender.frameId !== undefined && sender.frameId !== 0)) return false;
  if (surface === 'background' && sender.tab !== undefined) return false;
  // Some runtime-generated notifications have no sender URL. This exception is
  // limited to same-extension, tab-less messages; synthetic UI requests need a URL.
  if (sender.url === undefined) return surface !== 'page' && sender.tab === undefined;
  return typeof sender.url === 'string' && isPackageUrl(sender.url, base);
}

export function isHistoryCleared(value: unknown): boolean {
  return isExactRecord(value, ['route']) && value.route === 'history-import-cleared';
}
