/** Reception freshness is an operational warning, never a guarantee of provider inventory. */
export function isMirrorStale(finishedAt: string | null, ok: boolean, now = new Date().getTime()) {
  const instant = finishedAt ? Date.parse(finishedAt) : NaN;
  return !ok || !Number.isFinite(instant) || instant > now + 60_000 || now - instant > 15 * 60_000;
}
