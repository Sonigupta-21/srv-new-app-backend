import { MobileAuthService } from './mobile-auth.service';

describe('SMS OTP automatic verification timing', () => {
  let sequence = 0;
  function setup() {
    const service: any = Object.create(MobileAuthService.prototype);
    const phone = `98900${String(++sequence).padStart(5, '0')}`;
    service.generateOtp = jest.fn().mockReturnValue('2468');
    service.exposeTestOtp = jest.fn().mockReturnValue(false);
    service.crossRolePhoneService = { assertLoginRole: jest.fn(), assertPhoneAvailableForRole: jest.fn() };
    service.findUserByPhone = jest.fn().mockResolvedValue({ id: 'account', phone, name: 'Test', status: 'active' });
    service.touchActivity = jest.fn();
    service.generateTokens = jest.fn().mockResolvedValue({ accessToken: 'verified-token' });
    service.formatUserProfile = jest.fn(user => user);
    service.configService = { get: jest.fn() };
    service.jwtService = { signAsync: jest.fn().mockResolvedValue('verified-signup-proof') };
    return { service, phone, role: 'electrician' };
  }
  it('lets a fast SMS verify login before the SMS provider response completes, without restoring the used OTP', async () => {
    const { service, phone, role } = setup();
    service.sendOtpSms = jest.fn(async () => {
      await expect(service.verifyOtp({ phone, role, otp: '2468' })).resolves.toMatchObject({ accessToken: 'verified-token' });
    });
    await expect(service.sendOtp({ phone, role })).resolves.toMatchObject({ success: true });
    expect(() => service.verifyStoredOtp(phone, role, '2468')).toThrow('OTP not found');
  });
  it('retains signup verification when a fast SMS is verified during provider delivery', async () => {
    const { service, phone, role } = setup();
    service.sendOtpSms = jest.fn(async () => {
      await expect(service.verifySignupOtp(phone, role, '2468')).resolves.toMatchObject({ signupVerificationToken: 'verified-signup-proof' });
    });
    await service.sendSignupOtp(phone, role);
    expect(() => service.ensureSignupOtpVerified(phone, role)).not.toThrow();
  });
  it('registers password-reset OTP before delivery and removes it if delivery fails', async () => {
    const { service, phone, role } = setup();
    service.sendOtpSms = jest.fn(async () => {
      expect(() => service.verifyStoredOtp(phone, role, '2468', service.buildPasswordResetOtpKey(phone, role))).not.toThrow();
      throw new Error('Provider unavailable');
    });
    await expect(service.sendPasswordResetOtp({ phone, role })).rejects.toThrow('Provider unavailable');
    expect(() => service.verifyStoredOtp(phone, role, '2468', service.buildPasswordResetOtpKey(phone, role))).toThrow('OTP not found');
  });
  it('does not erase a newer resend when an older delivery later fails', async () => {
    const { service, phone, role } = setup();
    let failOld!: (error: Error) => void;
    service.generateOtp.mockReturnValueOnce('2468').mockReturnValueOnce('9753');
    service.sendOtpSms = jest.fn().mockImplementationOnce(() => new Promise((_, reject) => { failOld = reject; })).mockResolvedValueOnce(undefined);
    const oldSend = service.sendOtp({ phone, role });
    while (!failOld) await Promise.resolve();
    await service.sendOtp({ phone, role });
    failOld(new Error('Old delivery failed'));
    await expect(oldSend).rejects.toThrow('Old delivery failed');
    expect(() => service.verifyStoredOtp(phone, role, '9753')).not.toThrow();
  });
});
