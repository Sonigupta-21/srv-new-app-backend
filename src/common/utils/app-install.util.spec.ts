import { hasRecordedAppInstall } from './app-install.util';

describe('hasRecordedAppInstall', () => {
  it('accepts explicit installed evidence without a login timestamp', () => {
    expect(hasRecordedAppInstall(null, true)).toBe(true);
  });

  it('rejects explicit not-installed evidence without a login timestamp', () => {
    expect(hasRecordedAppInstall(null, false)).toBe(false);
  });

  it('accepts a valid login timestamp as installation evidence', () => {
    expect(hasRecordedAppInstall('2026-12-24T00:00:00.000Z', false)).toBe(true);
  });
});
