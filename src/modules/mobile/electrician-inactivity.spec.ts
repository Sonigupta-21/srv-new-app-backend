import { getElectricianInactivityMilestone, getElectricianReminderDate } from './electrician-inactivity';

const DAY_MS = 24 * 60 * 60 * 1000;
const start = new Date('2026-01-01T00:00:00.000Z');
const afterDays = (days: number) => new Date(start.getTime() + days * DAY_MS);

describe('electrician inactivity reminders', () => {
  it('does not remind electricians before the last seven days', () => {
    expect(getElectricianInactivityMilestone(start, afterDays(22))).toBeNull();
  });

  it('uses the seven-day window before the 30-day deadline', () => {
    expect(getElectricianInactivityMilestone(start, afterDays(23))).toEqual({ milestone: 'seven_day', daysRemaining: 7 });
  });

  it('marks activity inactive without a scan, or at 30 days and later', () => {
    expect(getElectricianInactivityMilestone(null, start)).toEqual({ milestone: 'inactive', daysRemaining: 0 });
    expect(getElectricianInactivityMilestone(start, afterDays(30))).toEqual({ milestone: 'inactive', daysRemaining: 0 });
    expect(getElectricianInactivityMilestone(start, afterDays(45))).toEqual({ milestone: 'inactive', daysRemaining: 0 });
  });

  it('uses one fixed delivery date for the warning and one India date per inactive day', () => {
    expect(getElectricianReminderDate('seven_day', start, afterDays(53))).toBe('2026-01-01');
    expect(getElectricianReminderDate('seven_day', start, afterDays(54))).toBe('2026-01-01');
    expect(getElectricianReminderDate('inactive', start, new Date('2026-03-01T20:00:00Z'))).toBe('2026-03-02');
  });
});
