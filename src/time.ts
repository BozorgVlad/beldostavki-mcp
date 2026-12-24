/**
 * The signal, or the end of the time, whichever comes first.
 * Not AbortSignal.timeout inside AbortSignal.any: Node.js 22 may collect that signal as garbage, and the limit never comes.
 */
export function within(ms: number, signal: AbortSignal): AbortSignal {
  const limit = new AbortController();
  setTimeout(() => limit.abort(), ms).unref();
  return AbortSignal.any([signal, limit.signal]);
}
