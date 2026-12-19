export function manualCaptureThrottle(last: unknown, now: number): { allowed: boolean; record: boolean } {
  if (!Number.isFinite(now) || now < 0) return {allowed:false,record:false};
  if (typeof last !== 'number' || !Number.isFinite(last) || last < 0) return {allowed:true,record:true};
  // Decline this attempt and rebase immediately. The old wall clock cannot
  // permanently stall saves, and a clock jump cannot add a native capture.
  if (now < last) return {allowed:false,record:true};
  return now - last < 1500 ? {allowed:false,record:false} : {allowed:true,record:true};
}
