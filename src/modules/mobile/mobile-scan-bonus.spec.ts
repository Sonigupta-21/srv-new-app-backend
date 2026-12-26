import { MobileService } from './mobile.service';
import { Dealer } from '../../database/entities/dealer.entity';
import { Scan } from '../../database/entities/scan.entity';
import { QrCode } from '../../database/entities/qr-code.entity';
import { Wallet } from '../../database/entities/wallet.entity';
import { Product } from '../../database/entities/product.entity';
import { UserRole } from '../../common/enums';

describe('QR scan and dealer bonus', () => {
  function setup() {
    const service: any = Object.create(MobileService.prototype);
    const qr = { id: 'qr', code: 'SRV-SCAN-BONUS-TEST-001', isActive: true, isScanned: false,
      legacyId: null as string | null, rewardPoints: 3, product: { id: 'product', name: 'Archived SRV product', isActive: false } };
    const electrician = { id: 'electrician', name: 'Electrician', dealerId: 'dealer', walletBalance: 10, totalPoints: 10, totalScans: 2 };
    const dealer = { id: 'dealer', bonusPoints: 5, walletBalance: 99 };
    const query: any = {};
    for (const method of ['setLock', 'where']) query[method] = jest.fn(() => query);
    query.getOne = jest.fn(async () => dealer);
    const dealerRepo = { createQueryBuilder: () => query, update: jest.fn() };
    const scans = { create: (v: any) => ({ id: 'scan', ...v }), save: jest.fn(), findOne: jest.fn().mockResolvedValue(null) };
    const wallet = { create: (v: any) => v, save: jest.fn(), findOne: jest.fn().mockResolvedValue(null) };
    const qrRepo = { update: jest.fn() };
    const productRepo = { increment: jest.fn() };
    const manager = { getRepository: (type: any) => new Map<any, any>([
      [Dealer, dealerRepo], [Scan, scans], [Wallet, wallet], [QrCode, qrRepo], [Product, productRepo],
    ]).get(type), query: jest.fn().mockResolvedValue([]) };
    service.dataSource = { transaction: (fn: any) => fn(manager) };
    service.getAppSettings = jest.fn().mockResolvedValue({ scanEnabled: true, maxPointsPerDay: 0, dealerBonusRate: 10 });
    service.findQrForScan = jest.fn().mockResolvedValue(qr);
    service.getUserByRoleForUpdate = jest.fn().mockResolvedValue(electrician);
    service.updateUserByRole = jest.fn();
    service.configService = { get: jest.fn() };
    service.tierService = { calculateElectricianTier: jest.fn().mockResolvedValue('Silver') };
    return { service, qr, electrician, dealerRepo, scans, wallet, manager };
  }
  it('credits a 0.30 dealer bonus for a 3-point scan of a hidden product', async () => {
    const { service, dealerRepo, wallet } = setup();
    await expect(service.submitScan('electrician', 'electrician', 'SRV-SCAN-BONUS-TEST-001', 'single')).resolves.toMatchObject({ pointsEarned: 3, wallet: 13 });
    expect(dealerRepo.update).toHaveBeenCalledWith('dealer', { bonusPoints: 5.3, bonusStatus: 'pending' });
    expect(wallet.save).toHaveBeenCalledWith(expect.objectContaining({ userRole: UserRole.DEALER, amount: 0.3, referenceType: 'scan', referenceId: 'scan', balanceBefore: 5, balanceAfter: 5.3 }));
  });
  it.each(['electrician', 'dealer', 'counterboy', 'user'].flatMap(role =>
    [true, false].flatMap(visible => [null, '123'].map(legacyId => ({ role, visible, legacyId }))),
  ))('accepts registered product QR: role=$role, catalogueVisible=$visible, legacyId=$legacyId', async ({ role, visible, legacyId }) => {
    const { service, qr } = setup();
    qr.code = 'ANOTHER-ISSUED-SRV-CODE';
    qr.legacyId = legacyId;
    qr.product.isActive = visible;
    const preview = await service.previewQrCode(qr.code);
    expect(preview).toMatchObject({ success: true, points: 3 });
    await expect(service.submitScan('account', role, qr.code, 'single')).resolves.toMatchObject({ success: true, pointsEarned: 3 });
  });
  it('still blocks explicitly disabled codes without calling them unregistered', async () => {
    const { service, qr, scans, wallet } = setup(); qr.isActive = false;
    await expect(service.previewQrCode(qr.code)).rejects.toMatchObject({ response: { code: 'QR_DISABLED' } });
    await expect(service.submitScan('account', 'electrician', qr.code, 'single')).rejects.toMatchObject({ response: { code: 'QR_DISABLED' } });
    expect(scans.save).not.toHaveBeenCalled(); expect(wallet.save).not.toHaveBeenCalled();
  });
  it('rejects used QR codes before issuing another scan or bonus', async () => {
    const { service, qr, scans, dealerRepo, wallet } = setup(); qr.isScanned = true;
    service.throwQrAlreadyRedeemed = jest.fn().mockRejectedValue(new Error('already redeemed'));
    await expect(service.submitScan('electrician', 'electrician', qr.code, 'single')).rejects.toThrow('already redeemed');
    expect(scans.save).not.toHaveBeenCalled(); expect(dealerRepo.update).not.toHaveBeenCalled(); expect(wallet.save).not.toHaveBeenCalled();
  });
  it('does not credit a dealer for unassociated electricians or other roles', async () => {
    const { service, electrician, dealerRepo } = setup(); electrician.dealerId = null;
    await service.submitScan('electrician', 'electrician', 'qr', 'single');
    expect(dealerRepo.update).not.toHaveBeenCalled();
    electrician.dealerId = 'dealer';
    await service.submitScan('counterboy', 'counterboy', 'qr', 'single');
    expect(dealerRepo.update).not.toHaveBeenCalled();
  });
  it('skips a scan commission already recorded in the ledger', async () => {
    const { service, manager, wallet, dealerRepo } = setup(); wallet.findOne.mockResolvedValue({ id: 'existing' });
    await service.creditDealerScanBonus(manager, { dealerId: 'dealer' }, { id: 'scan' }, 3, 10);
    expect(dealerRepo.update).not.toHaveBeenCalled(); expect(wallet.save).not.toHaveBeenCalled();
  });
  it('propagates ledger failures so the enclosing database transaction rolls back', async () => {
    const { service, wallet } = setup(); wallet.save.mockRejectedValue(new Error('ledger unavailable'));
    await expect(service.submitScan('electrician', 'electrician', 'qr', 'single')).rejects.toThrow('ledger unavailable');
  });
});
