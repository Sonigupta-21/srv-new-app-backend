import { UserStatus } from '../enums';
import { getElectricianActivityStatus } from './electrician-activity.util';

const base = {
  accountStatus: UserStatus.ACTIVE,
  firstAppLoginAt: new Date('2026-08-01T00:00:00Z'),
  scanDaysLast30Days: 1,
  scanDaysLast60Days: 1,
};

describe('electrician activity', () => {
  it('marks uninstalled accounts inactive', () => {
    expect(getElectricianActivityStatus({ ...base, firstAppLoginAt: null })).toBe('inactive');
  });
  it('marks zero scan days in 60 days inactive', () => {
    expect(getElectricianActivityStatus({ ...base, scanDaysLast30Days: 0, scanDaysLast60Days: 0 })).toBe('inactive');
  });
  it('keeps scans between 31 and 60 days active', () => {
    expect(getElectricianActivityStatus({ ...base, scanDaysLast30Days: 0 })).toBe('active');
  });
  it.each([1, 7, 15])('marks %i scan days active', days => {
    expect(getElectricianActivityStatus({ ...base, scanDaysLast30Days: days })).toBe('active');
  });
  it.each([16, 30])('marks %i scan days proactive', days => {
    expect(getElectricianActivityStatus({ ...base, scanDaysLast30Days: days })).toBe('proactive');
  });
  it.each([UserStatus.INACTIVE, UserStatus.SUSPENDED])('keeps %s accounts inactive', accountStatus => {
    expect(getElectricianActivityStatus({ ...base, accountStatus, scanDaysLast30Days: 20 })).toBe('inactive');
  });
});
