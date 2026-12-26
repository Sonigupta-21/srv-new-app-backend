/**
 * A true appInstalled flag is valid installation evidence even for legacy rows
 * that do not have firstAppLoginAt. Newer rows keep the timestamp as additional
 * evidence and as the installation date shown in the admin panel.
 */
export function hasRecordedAppInstall(firstAppLoginAt: unknown, appInstalled?: unknown): boolean {
  if (appInstalled === true) return true;
  if (!firstAppLoginAt) return false;
  const timestamp = firstAppLoginAt instanceof Date
    ? firstAppLoginAt.getTime()
    : new Date(String(firstAppLoginAt)).getTime();
  return Number.isFinite(timestamp);
}
