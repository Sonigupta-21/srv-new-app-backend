const DAY_MS = 24 * 60 * 60 * 1000;
const INACTIVE_AFTER_DAYS = 30;

export type ElectricianInactivityMilestone = 'seven_day' | 'inactive';

export function getElectricianInactivityMilestone(
  lastScan: Date | null,
  now: Date,
): { milestone: ElectricianInactivityMilestone; daysRemaining: number } | null {
  if (!lastScan) return { milestone: 'inactive', daysRemaining: 0 };
  const deadline = lastScan.getTime() + INACTIVE_AFTER_DAYS * DAY_MS;
  if (!Number.isFinite(deadline)) return null;

  const daysRemaining = Math.ceil((deadline - now.getTime()) / DAY_MS);
  if (daysRemaining <= 0) return { milestone: 'inactive', daysRemaining: 0 };
  if (daysRemaining <= 7) return { milestone: 'seven_day', daysRemaining };
  return null;
}

// India does not observe daylight saving time. Use the same calendar day on
// every device, regardless of the server's local timezone.
export function getElectricianReminderDate(
  milestone: ElectricianInactivityMilestone,
  cycleStartedAt: Date,
  now: Date,
): string {
  const date = milestone === 'inactive' ? now : cycleStartedAt;
  return new Date(date.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}
