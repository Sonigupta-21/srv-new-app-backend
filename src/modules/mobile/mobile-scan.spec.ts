import { TransactionSource, TransactionType, UserRole } from '../../common/enums';
import { Product } from '../../database/entities/product.entity';
import { QrCode } from '../../database/entities/qr-code.entity';
import { Scan } from '../../database/entities/scan.entity';
import { Wallet } from '../../database/entities/wallet.entity';
import { MobileService } from './mobile.service';

describe('Mobile scan wallet credits', () => {
  const qrCode = 'SRV-SCAN-TEST-001';

  it.each([
    { totalPoints: 10, openingBalance: 10, closingBalance: 13 },
    { totalPoints: 100, openingBalance: 100, closingBalance: 103 },
  ])('credits a 3-point scan from a balance of $openingBalance', async ({
    totalPoints, openingBalance, closingBalance,
  }) => {
    const qr = {
      id: 'qr',
      code: qrCode,
      isActive: true,
      isScanned: false,
      legacyId: '123',
      rewardPoints: 3,
      product: { id: 'product', name: 'Archived product', isActive: false },
    };
    const account = {
      id: 'electrician',
      name: 'Electrician',
      totalPoints,
      walletBalance: 10,
      totalScans: 2,
    };
    const wallet = { create: (entry: Partial<Wallet>) => entry, save: jest.fn() };
    const scans = {
      create: (entry: Partial<Scan>) => ({ id: 'scan', ...entry }),
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn(),
    };
    const repositories = new Map<Function, object>([
      [Scan, scans],
      [Wallet, wallet],
      [QrCode, { update: jest.fn() }],
      [Product, { increment: jest.fn() }],
    ]);
    const manager = {
      getRepository: (entity: Function) => repositories.get(entity),
      query: jest.fn().mockResolvedValue([]),
    };
    const service = Object.assign(Object.create(MobileService.prototype), {
      dataSource: { transaction: (callback: (context: typeof manager) => unknown) => callback(manager) },
      findQrForScan: jest.fn().mockResolvedValue(qr),
      getAppSettings: jest.fn().mockResolvedValue({ scanEnabled: true, maxPointsPerDay: 0 }),
      getUserByRoleForUpdate: jest.fn().mockResolvedValue(account),
      tierService: { calculateElectricianTier: jest.fn().mockResolvedValue('Silver') },
      updateUserByRole: jest.fn(),
    });

    await expect(service.submitScan(account.id, 'electrician', qrCode, 'single'))
      .resolves.toMatchObject({ pointsEarned: 3, wallet: closingBalance });
    expect(service.updateUserByRole).toHaveBeenCalledWith(
      account.id,
      'electrician',
      expect.objectContaining({ walletBalance: closingBalance, totalPoints: closingBalance, totalScans: 3 }),
      manager,
    );
    expect(wallet.save).toHaveBeenCalledWith(expect.objectContaining({
      userId: account.id,
      userRole: UserRole.ELECTRICIAN,
      type: TransactionType.CREDIT,
      source: TransactionSource.SCAN,
      amount: 3,
      balanceBefore: openingBalance,
      balanceAfter: closingBalance,
      referenceId: 'scan',
      referenceType: 'scan',
    }));
  });
});
