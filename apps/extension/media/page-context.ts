/**
 * Opt-in page-context extraction (T-33). The extractor is a self-contained
 * function injected with browser.scripting.executeScript — its source must
 * stay under 4 KiB and reference nothing outside its own scope. It never runs
 * unless "Index visible page text & scroll position" is enabled and the
 * PolicyEngine accepted the capture.
 */
export const PAGE_CONTEXT_COOLDOWN_MS = 4000;
export const PAGE_CONTEXT_MAX_CHARS = 1200;
export const PAGE_CONTEXT_MIN_CHARS = 600;

export function pageContextScript() {
  try {
    const excludedTags = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON', 'SCRIPT', 'STYLE',
      'NOSCRIPT', 'TEMPLATE', 'NAV', 'FOOTER', 'FORM', 'SVG', 'CANVAS']);
    const hidden = (el: Element) => {
      for (let node: Element | null = el; node; node = node.parentElement) {
        if (excludedTags.has(node.tagName)) return true;
        const value = node.getAttribute && node.getAttribute('contenteditable');
        if (value === 'true' || value === '') return true;
        if (node.getAttribute && (node.getAttribute('type') === 'password' || node.getAttribute('autocomplete') === 'cc-number')) return true;
      }
      return false;
    };
    const visible = (parent: Element) => {
      const box = parent.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight &&
        box.right > 0 && box.left < innerWidth;
    };
    const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode: (node: Text) => {
        const parent = node.parentElement;
        // Viewport scoping (T-33/T-36B): only text intersecting the current
        // viewport is indexed, so a scrolled page does not store top-of-DOM
        // text the user cannot see.
        if (!parent || hidden(parent) || !visible(parent)) return NodeFilter.FILTER_REJECT;
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        return text.length > 2 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    let text = '';
    while (text.length < 1200) {
      const node = walker.nextNode() as Text | null;
      if (!node) break;
      const piece = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text.length + piece.length > 1200) { text += piece.slice(0, 1200 - text.length); break; }
      text += (text ? ' ' : '') + piece;
    }
    const headings: string[] = [];
    for (const heading of document.querySelectorAll('h1,h2,h3')) {
      const value = (heading.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (value && headings.length < 12) headings.push(value.slice(0, 200));
    }
    const doc = document.documentElement;
    const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
    const scrollRatio = maxScroll > 0 ? Math.min(1, Math.max(0, window.scrollY / maxScroll)) : 0;
    let anchor: string | undefined;
    for (const heading of document.querySelectorAll('h1[id],h2[id],h3[id]')) {
      if (heading.getBoundingClientRect().top <= 1 && heading.id) anchor = String(heading.id).slice(0, 120);
    }
    return {
      title: (document.title ?? '').slice(0, 512),
      headings, text, scrollRatio,
      ...(anchor ? { anchor } : {}),
    };
  } catch { return null; }
}

export interface PageContext {
  title?: string;
  headings: string[];
  text?: string;
  scrollRatio: number;
  anchor?: string;
}

/** Validates and bounds an injected-extractor result; anything odd is dropped. */
export function parsePageContextResult(value: unknown): PageContext | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.scrollRatio !== 'number' || !Number.isFinite(raw.scrollRatio) ||
      raw.scrollRatio < 0 || raw.scrollRatio > 1) return undefined;
  const clean = (input: unknown, max: number) =>
    typeof input === 'string' && input.trim() ? input.replace(/\s+/g, ' ').trim().slice(0, max) : undefined;
  const headings = Array.isArray(raw.headings)
    ? raw.headings.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
      .map(h => h.replace(/\s+/g, ' ').trim().slice(0, 200)).slice(0, 12)
    : [];
  const text = clean(raw.text, PAGE_CONTEXT_MAX_CHARS);
  const anchor = clean(raw.anchor, 120);
  return {
    ...(clean(raw.title, 512) ? { title: clean(raw.title, 512) } : {}),
    headings,
    ...(text ? { text } : {}),
    scrollRatio: raw.scrollRatio,
    ...(anchor ? { anchor } : {}),
  };
}
