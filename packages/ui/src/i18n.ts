// Shared UI string resolver (T-17/T-36). Extension pages resolve through the
// synchronously-returning browser i18n API (zero bundle cost, real locales);
// non-extension hosts such as the demo site register the English catalog as a
// fallback instead. Deliberately dependency-free: importing @earlier/core here
// would pull the policy/chaptering graph into the popup bundle. Never trust
// translated output as markup: callers render it as text only.
export type StringResolver = (key: string, subs: string[] | undefined) => string | undefined;

type I18nApi = { i18n?: { getMessage?: (key: string, substitutions?: string[]) => string } };
type GlobalWithBrowser = { browser?: I18nApi; chrome?: I18nApi };

let fallback: Record<string, string> | undefined;

/** Register the English catalog for hosts without a browser i18n API. */
export function setStringFallback(map: Record<string, string> | undefined): void {
  fallback = map;
}

function platformResolver(): StringResolver | undefined {
  const scope = globalThis as GlobalWithBrowser;
  const getMessage = (scope.browser ?? scope.chrome)?.i18n?.getMessage;
  if (typeof getMessage !== 'function') return undefined;
  return (key, subs) => {
    try {
      const out = getMessage(key, subs);
      return typeof out === 'string' && out.length ? out : undefined;
    } catch { return undefined; }
  };
}

function formatSubstitutions(template: string, subs: readonly string[]): string {
  return template.replace(/\{(\d+)\}/gu, (match, index) => subs[Number(index)] ?? match);
}

/** Resolve a UI string with optional positional substitutions. Returns the key itself when nothing matches. */
export function t(key: string, ...subs: (string | number)[]): string {
  const args = subs.length ? subs.map(String) : undefined;
  const resolved = platformResolver()?.(key, args);
  if (resolved !== undefined) return resolved;
  const template = fallback?.[key];
  if (template !== undefined) return args ? formatSubstitutions(template, args) : template;
  return key;
}