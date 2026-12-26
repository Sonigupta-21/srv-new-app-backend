import { UserStatus } from '../enums';
import { getElectricianActivityStatus } from './electrician-activity.util';

const base = {
  accountStatus: UserStatus.ACTIVE,
  firstAppLoginAt: new Date('2026-08-01T00:00:00Z'),
  scanDaysLast30Days: 5,
  scanDaysLast60Days: 1,
  scanWeeksLast28Days: 2,
};

describe('electrician activity', () => {
  it('marks uninstalled accounts inactive', () => {
    expect(getElectricianActivityStatus({ ...base, firstAppLoginAt: null })).toBe('inactive');
  });
  it('marks zero scan days in 30 days inactive', () => {
    expect(getElectricianActivityStatus({ ...base, scanDaysLast30Days: 0, scanWeeksLast28Days: 0 })).toBe('inactive');
  });
  it.each([1, 2, 3, 4])('marks %i distinct monthly scan days active', days => {
    expect(getElectricianActivityStatus({ ...base, scanDaysLast30Days: days, scanWeeksLast28Days: 2 })).toBe('active');
  });
  it.each([5, 6, 10])('marks %i distinct monthly scan days proactive', days => {
    expect(getElectricianActivityStatus({ ...base, scanDaysLast30Days: days, scanWeeksLast28Days: 1 })).toBe('proactive');
  });
  it.each([UserStatus.INACTIVE, UserStatus.SUSPENDED])('keeps %s accounts inactive', accountStatus => {
    expect(getElectricianActivityStatus({ ...base, accountStatus, scanDaysLast30Days: 20, scanWeeksLast28Days: 4 })).toBe('inactive');
  });
});
