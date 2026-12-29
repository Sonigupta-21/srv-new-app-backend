import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { CreateElectricianDto } from './dto/create-electrician.dto';
import { UpdateElectricianDto } from './dto/update-electrician.dto';
import { Electrician } from '../../database/entities/electrician.entity';
import { Dealer } from '../../database/entities/dealer.entity';
import { Scan } from '../../database/entities/scan.entity';
import { Wallet } from '../../database/entities/wallet.entity';
import { ProductCartItem } from '../../database/entities/product-cart-item.entity';
import { ProductOrder } from '../../database/entities/product-order.entity';
import { AppActivityEvent, AppActivityEventType } from '../../database/entities/app-activity-event.entity';
import { UserStatus, MemberTier, UserRole, ElectricianSubCategory, KYCStatus } from '../../common/enums';
import { TierService } from '../../common/services/tier.service';
import { CrossRolePhoneService } from '../../common/services/cross-role-phone.service';
import {
  ElectricianActivityStatus,
  getElectricianActivityStatus,
} from '../../common/utils/electrician-activity.util';
import { electricianKycStatus } from '../../common/utils/electrician-kyc.util';
import { dealerAssociationSql } from '../../common/utils/dealer-association.util';
import { applyKycSubmission, filterKycReview } from '../../common/utils/kyc-submission.util';
import { hasRecordedAppInstall } from '../../common/utils/app-install.util';

function parseLeaderboardDate(value: string): Date {
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('Dates must be valid calendar dates in YYYY-MM-DD format');
  }
  return new Date(`${value}T00:00:00+05:30`);
}

@Injectable()
export class ElectricianService {
  constructor(
    @InjectRepository(Electrician)
    private electricianRepository: Repository<Electrician>,
    @InjectRepository(Dealer)
    private dealerRepository: Repository<Dealer>,
    @InjectRepository(Scan)
    private scanRepository: Repository<Scan>,
    @InjectRepository(Wallet)
    private walletRepository: Repository<Wallet>,
    @InjectRepository(ProductCartItem)
    private cartRepository: Repository<ProductCartItem>,
    @InjectRepository(ProductOrder)
    private orderRepository: Repository<ProductOrder>,
    @InjectRepository(AppActivityEvent)
    private appActivityRepository: Repository<AppActivityEvent>,
    private readonly tierService: TierService,
    private readonly crossRolePhoneService: CrossRolePhoneService,
  ) {}

  private async hashPassword(password?: string) {
    const trimmed = password?.trim();
    if (!trimmed) return null;
    const salt = await bcrypt.genSalt(10);
    return bcrypt.hash(trimmed, salt);
  }

  private parsePoints(value: unknown): number {
    const points = Number(value);
    if (!Number.isFinite(points) || points < 0) {
      throw new BadRequestException('Points must be a non-negative number');
    }
    return points;
  }

  private async normalizeIndependentPointFields(data: Record<string, any>) {
    const totalProvided = data.totalPoints !== undefined;
    const walletProvided = data.walletBalance !== undefined;
    if (!totalProvided && !walletProvided) return;

    const totalPoints = totalProvided ? this.parsePoints(data.totalPoints) : undefined;
    const walletBalance = walletProvided ? this.parsePoints(data.walletBalance) : undefined;
    const synchronizedBalance = totalProvided ? totalPoints! : walletBalance!;

    // Redemption spends walletBalance. Keep an explicit admin points/wallet
    // edit aligned so the new balance is immediately usable on iOS/Android.
    data.totalPoints = synchronizedBalance;
    data.walletBalance = synchronizedBalance;
    data.tier = await this.tierService.calculateElectricianTier(synchronizedBalance);
  }

  private async getRedeemedActivity(ids?: string[], period?: { from: Date; to: Date }): Promise<Map<string, { count: number; points: number }>> {
    if (ids?.length === 0) return new Map();
    const rows = await this.electricianRepository.query(
      `WITH gift_requests AS (
         SELECT id, "userId", giftproductid, points, status, "requestedAt", "processedAt"
         FROM redemptions
         WHERE role = 'electrician' AND type = 'gift'
           AND ($1::text[] IS NULL OR "userId" = ANY($1))
       ), matched_gift_orders AS (
         SELECT g.*, linked.id AS "linkedId", linked.status AS "linkedStatus",
                linked.points AS "linkedPoints", linked."processedAt" AS "linkedProcessedAt"
         FROM gift_orders g
         LEFT JOIN LATERAL (
           SELECT r.id, r.status, r.points, r."processedAt"
           FROM gift_requests r
           WHERE r."userId" = g."userId" AND (
             r.id::text = g."redemptionId"::text OR (
               g."redemptionId" IS NULL AND r.points = g."pointsUsed"
               AND (r.giftproductid IS NULL OR r.giftproductid = g."giftProductId")
               AND r."requestedAt" > g."orderedAt" - interval '5 minutes'
               AND r."requestedAt" < g."orderedAt" + interval '5 minutes'
               AND NOT EXISTS (SELECT 1 FROM gift_orders explicit WHERE explicit."redemptionId"::text = r.id::text)
             )
           )
           ORDER BY ABS(EXTRACT(EPOCH FROM (r."requestedAt" - g."orderedAt"))), r.id
           LIMIT 1
         ) linked ON true
         WHERE g.role = 'electrician' AND ($1::text[] IS NULL OR g."userId" = ANY($1))
       ), redeemed_activity AS (
         SELECT "userId", points, COALESCE("processedAt", "requestedAt") AS "redeemedAt"
         FROM redemptions
         WHERE role = 'electrician' AND type = 'bank_transfer'
           AND status IN ('approved', 'completed') AND ($1::text[] IS NULL OR "userId" = ANY($1))
         UNION ALL
         SELECT "userId", COALESCE(NULLIF("pointsUsed", 0), "linkedPoints", 0),
                COALESCE("processedAt", "linkedProcessedAt", "dispatchedAt", "deliveredAt", "orderedAt")
         FROM matched_gift_orders
         WHERE status IN ('approved', 'shipped', 'delivered')
           AND "linkedStatus" IS DISTINCT FROM 'rejected'
         UNION ALL
         SELECT r."userId", r.points, COALESCE(r."processedAt", r."requestedAt")
         FROM gift_requests r
         WHERE r.status IN ('approved', 'processing', 'completed')
           AND NOT EXISTS (SELECT 1 FROM matched_gift_orders g WHERE g."linkedId" = r.id)
       )
       SELECT "userId", COUNT(*)::int AS count, SUM(points) AS points
       FROM redeemed_activity
       WHERE points > 0 AND ($2::timestamptz IS NULL OR "redeemedAt" >= $2)
         AND ($3::timestamptz IS NULL OR "redeemedAt" < $3)
       GROUP BY "userId"`,
      [ids ?? null, period?.from ?? null, period?.to ?? null],
    );
    return new Map(rows.map((row: { userId: string; count: number; points: string }) => [
      row.userId, { count: Number(row.count), points: Number(row.points) },
    ]));
  }

  private async getScanActivity(
    electricianIds: string[],
  ): Promise<Map<string, { lastScanAt: Date | null; scansLast7Days: number; scansLast30Days: number; scanDaysLast30Days: number; scanDaysLast60Days: number; scanWeeksLast28Days: number; totalScans: number }>> {
    if (electricianIds.length === 0) return new Map();

    const rows = await this.scanRepository.query(
      `SELECT "userId",
              MAX("scannedAt") AS "lastScanAt",
              COUNT(*)::int AS "totalScans",
              COUNT(*) FILTER (WHERE "scannedAt" >= now() - interval '7 days')::int AS "scansLast7Days",
              COUNT(*) FILTER (WHERE "scannedAt" >= now() - interval '30 days' AND "scannedAt" <= now())::int AS "scansLast30Days",
              COUNT(DISTINCT ("scannedAt" AT TIME ZONE 'Asia/Kolkata')::date)
                FILTER (WHERE "scannedAt" >= ((((now() AT TIME ZONE 'Asia/Kolkata')::date - 29)::timestamp) AT TIME ZONE 'Asia/Kolkata')
                  AND "scannedAt" <= now())::int AS "scanDaysLast30Days",
              COUNT(DISTINCT ("scannedAt" AT TIME ZONE 'Asia/Kolkata')::date)
                FILTER (WHERE "scannedAt" >= ((((now() AT TIME ZONE 'Asia/Kolkata')::date - 59)::timestamp) AT TIME ZONE 'Asia/Kolkata')
                  AND "scannedAt" <= now())::int AS "scanDaysLast60Days",
              COUNT(DISTINCT (((now() AT TIME ZONE 'Asia/Kolkata')::date -
                ("scannedAt" AT TIME ZONE 'Asia/Kolkata')::date) / 7))
                FILTER (WHERE "scannedAt" >= ((((now() AT TIME ZONE 'Asia/Kolkata')::date - 27)::timestamp) AT TIME ZONE 'Asia/Kolkata')
                  AND "scannedAt" <= now())::int AS "scanWeeksLast28Days"
       FROM "scans"
       WHERE "role" = $1 AND "userId" = ANY($2::text[])
       GROUP BY "userId"`,
      [UserRole.ELECTRICIAN, electricianIds],
    );

    return new Map(rows.map((row: any) => [row.userId, {
      lastScanAt: row.lastScanAt ? new Date(row.lastScanAt) : null,
      scansLast7Days: Number(row.scansLast7Days ?? 0),
      scansLast30Days: Number(row.scansLast30Days ?? 0),
      scanDaysLast30Days: Number(row.scanDaysLast30Days ?? 0),
      scanDaysLast60Days: Number(row.scanDaysLast60Days ?? 0),
      scanWeeksLast28Days: Number(row.scanWeeksLast28Days ?? 0),
      totalScans: Number(row.totalScans ?? 0),
    }]));
  }

  private withScanActivity(electrician: Electrician, activity?: { lastScanAt: Date | null; scansLast7Days: number; scansLast30Days: number; scanDaysLast30Days: number; scanDaysLast60Days: number; scanWeeksLast28Days: number; totalScans: number }) {
    const lastScanAt = activity?.lastScanAt ?? null;
    return {
      ...this.serialize(electrician),
      totalScans: activity?.totalScans ?? 0,
      lastScanAt,
      scansLast7Days: activity?.scansLast7Days ?? 0,
      scansLast30Days: activity?.scansLast30Days ?? 0,
      scanDaysLast30Days: activity?.scanDaysLast30Days ?? 0,
      scanDaysLast60Days: activity?.scanDaysLast60Days ?? 0,
      scanWeeksLast28Days: activity?.scanWeeksLast28Days ?? 0,
      activityStatus: getElectricianActivityStatus({
        accountStatus: electrician.status,
        appInstalled: Boolean((electrician as any).appInstalled),
        scanDaysLast30Days: activity?.scanDaysLast30Days ?? 0,
        scanDaysLast60Days: activity?.scanDaysLast60Days ?? 0,
        scanWeeksLast28Days: activity?.scanWeeksLast28Days ?? 0,
        firstAppLoginAt: electrician.firstAppLoginAt,
      }),
    };
  }

  private serialize(electrician: Electrician) {
    const {
      passwordHash,
      dealer,
      ...rest
    } = electrician as Electrician & { dealer?: Dealer | null };
    return {
      ...rest,
      ...(dealer
        ? {
            dealer: (() => {
              const { passwordHash: dealerPasswordHash, ...dealerRest } = dealer;
              return {
                ...dealerRest,
                hasPassword: Boolean(dealerPasswordHash),
              };
            })(),
          }
        : {}),
      hasPassword: Boolean(passwordHash),
      appInstalled: hasRecordedAppInstall((electrician as any).firstAppLoginAt, (electrician as any).appInstalled),
      firstAppLoginAt: (electrician as any).firstAppLoginAt ?? null,
    };
  }

  private normalizeElectricianCode(code?: string | null): string | null {
    const trimmed = code?.trim();
    if (!trimmed || trimmed.includes('###')) {
      return null;
    }

    return trimmed.toUpperCase();
  }

  private buildFallbackElectricianCode(phone?: string | null): string {
    const phoneSuffix = String(phone ?? '').replace(/\D/g, '').slice(-4) || '0000';
    return `ELC-${phoneSuffix}-${Date.now().toString().slice(-6)}`;
  }

  private async tableExists(tableName: string): Promise<boolean> {
    const rows = await this.electricianRepository.query('SELECT to_regclass($1) AS name', [`public.${tableName}`]);
    return Boolean(rows?.[0]?.name);
  }

  private async generateNextElectricianCodeForDealer(dealerId: string): Promise<string> {
    const dealer = await this.dealerRepository.findOne({
      where: { id: dealerId },
      select: ['id', 'dealerCode'],
    });

    if (!dealer) {
      throw new NotFoundException('Dealer not found');
    }

    if (!dealer.dealerCode?.trim()) {
      throw new BadRequestException('Selected dealer does not have a dealer code');
    }

    const prefix = `${dealer.dealerCode.trim().toUpperCase()}-`;
    const linkedElectricians = await this.electricianRepository.find({
      where: { dealerId },
      select: ['electricianCode'],
    });

    let maxSerial = 0;
    for (const linkedElectrician of linkedElectricians) {
      const code = linkedElectrician.electricianCode?.trim().toUpperCase();
      if (!code?.startsWith(prefix)) continue;

      const suffix = code.slice(prefix.length);
      if (!/^\d+$/.test(suffix)) continue;

      maxSerial = Math.max(maxSerial, Number.parseInt(suffix, 10) || 0);
    }

    return `${prefix}${String(maxSerial + 1).padStart(3, '0')}`;
  }

  private async resolveElectricianCode(params: {
    electricianCode?: string | null;
    dealerId?: string | null;
    phone?: string | null;
  }): Promise<string> {
    const manualCode = this.normalizeElectricianCode(params.electricianCode);
    if (manualCode) {
      return manualCode;
    }

    if (params.dealerId) {
      return this.generateNextElectricianCodeForDealer(params.dealerId);
    }

    return this.buildFallbackElectricianCode(params.phone);
  }

  async create(createElectricianDto: CreateElectricianDto) {
    await this.crossRolePhoneService.assertPhoneAvailableForRole(
      createElectricianDto.phone,
      'electrician',
    );

    const data: any = { ...createElectricianDto };
    if (!data.dealerId || data.dealerId.trim() === '') {
      data.dealerId = null;
      if (!data.fallbackDealerName?.trim()) {
        throw new BadRequestException('Dealer is required to add an electrician');
      }
      data.fallbackDealerName = data.fallbackDealerName.trim();
    } else {
      data.dealerId = data.dealerId.trim();
    }
    if (!data.status) data.status = UserStatus.ACTIVE;
    data.electricianCode = await this.resolveElectricianCode({
      electricianCode: data.electricianCode,
      dealerId: data.dealerId,
      phone: data.phone,
    });

    const existingCode = await this.electricianRepository.findOne({
      where: { electricianCode: data.electricianCode },
    });
    if (existingCode) {
      throw new ConflictException('Electrician with this code already exists');
    }

    // Ranking and spendable points are synchronized for admin-created users.
    if (data.kycStatus === KYCStatus.REJECTED && !data.kycRejectionReason?.trim()) {
      data.kycRejectionReason = 'Rejected by admin';
    }
    applyKycSubmission(data);
    data.kycStatus = electricianKycStatus(data);
    await this.normalizeIndependentPointFields(data);
    if (data.totalPoints === undefined) {
      data.totalPoints = 0;
      data.tier = await this.tierService.calculateElectricianTier(0);
    }
    if (data.walletBalance === undefined) data.walletBalance = 0;

    const electrician = this.electricianRepository.create(data);
    const saved = (await this.electricianRepository.save(electrician as any)) as unknown as Electrician;

    // Admin-created electricians follow the same fallback tracking path as
    // mobile signups when the supplied dealer is not registered.
    if (!data.dealerId && data.fallbackDealerPhone) {
      await this.electricianRepository.query(
        `INSERT INTO "sub_dealers"
          ("phone", "name", "district", "pincode", "electricianCount")
         VALUES ($1, $2, $3, $4, 1)
         ON CONFLICT ("phone") DO UPDATE SET
          "name" = COALESCE(NULLIF(EXCLUDED."name", ''), "sub_dealers"."name"),
          "district" = COALESCE(EXCLUDED."district", "sub_dealers"."district"),
          "pincode" = COALESCE(EXCLUDED."pincode", "sub_dealers"."pincode"),
          "electricianCount" = "sub_dealers"."electricianCount" + 1,
          "lastSeenAt" = now()`,
        [
          data.fallbackDealerPhone,
          data.fallbackDealerName || 'SRV Sub Dealer',
          data.district || null,
          data.pincode || null,
        ],
      );
    }

    // If linked to a dealer, sync dealer's tier
    if (saved.dealerId) {
      await this.tierService.syncDealerTier(saved.dealerId);
    }

    return saved;
  }

  async findAll(
    page: number = 1,
    limit: number = 20,
    search?: string,
    status?: UserStatus,
    tier?: MemberTier,
    state?: string,
    city?: string,
    dealerId?: string,
    subCategory?: string,
    bankLinked?: boolean,
    appInstalled?: boolean,
    welcomeBonus?: boolean,
    dateFrom?: string,
    dateTo?: string,
    kycStatus?: KYCStatus,
    dateField?: 'joined' | 'installed',
    activityStatus?: ElectricianActivityStatus,
    includeMedia: boolean = false,
    kycReview = false,
  ) {
    const skip = (page - 1) * limit;
    const queryBuilder = this.electricianRepository
      .createQueryBuilder('electrician')
      .select([
        'electrician.id', 'electrician.name', 'electrician.phone', 'electrician.electricianCode',
        'electrician.email', 'electrician.city', 'electrician.state', 'electrician.district',
        'electrician.pincode', 'electrician.address', 'electrician.subCategory', 'electrician.tier',
        'electrician.totalPoints', 'electrician.totalScans', 'electrician.walletBalance',
        'electrician.totalRedemptions', 'electrician.status', 'electrician.bankLinked',
        'electrician.upiId', 'electrician.bankAccount', 'electrician.ifsc', 'electrician.bankName',
        'electrician.accountHolderName', 'electrician.kycStatus', 'electrician.dealerId',
        'electrician.fallbackDealerName', 'electrician.fallbackDealerPhone',
        'electrician.fallbackDealerCode', 'electrician.lastActivityAt', 'electrician.appInstalled',
        'electrician.firstAppLoginAt', 'electrician.joinedDate', 'electrician.updatedAt',
      ])
      .leftJoin('electrician.dealer', 'dealer')
      .addSelect(['dealer.id', 'dealer.name', 'dealer.phone', 'dealer.dealerCode']);

    if (kycReview) filterKycReview(queryBuilder);

    if (includeMedia || kycReview) {
      queryBuilder.addSelect([
        'electrician.profileImage', 'electrician.upiQrCodeImage', 'electrician.aadharNumber',
        'electrician.panNumber', 'electrician.aadharFrontImage', 'electrician.panDocument',
        'electrician.gstDocument', 'electrician.kycRejectionReason', 'electrician.kycSubmittedAt',
      ]);
    }

    if (search?.trim()) {
      queryBuilder.andWhere(
        '(electrician.name ILIKE :search OR electrician.phone ILIKE :search OR electrician.city ILIKE :search OR electrician.electricianCode ILIKE :search OR dealer.name ILIKE :search OR dealer.phone ILIKE :search OR dealer.dealerCode ILIKE :search OR electrician.fallbackDealerName ILIKE :search OR electrician.fallbackDealerPhone ILIKE :search OR electrician.fallbackDealerCode ILIKE :search)',
        { search: `%${search.trim()}%` }
      );
    }

    if (status) {
      queryBuilder.andWhere('electrician.status = :status', { status });
    }

    if (activityStatus && !['proactive', 'active', 'inactive'].includes(activityStatus)) {
      throw new BadRequestException('Invalid electrician activity status');
    }

      const monthStart = `((((now() AT TIME ZONE 'Asia/Kolkata')::date - 29)::timestamp) AT TIME ZONE 'Asia/Kolkata')`;
      const recentScan = `EXISTS (SELECT 1 FROM "scans" s
        WHERE s."userId" = electrician.id::text AND s."role" = :activityRole
          AND s."scannedAt" >= ${monthStart} AND s."scannedAt" <= now())`;
      const frequentScans = `(SELECT COUNT(DISTINCT (s."scannedAt" AT TIME ZONE 'Asia/Kolkata')::date) FROM "scans" s
        WHERE s."userId" = electrician.id::text AND s."role" = :activityRole
          AND s."scannedAt" >= ${monthStart} AND s."scannedAt" <= now()) >= 5`;
      const installedCondition = '(electrician.appInstalled = true OR electrician.firstAppLoginAt IS NOT NULL)';
      const eligible = `electrician.status NOT IN (:...inactiveAccountStatuses) AND ${installedCondition}`;
      const conditions = {
        proactive: `(${eligible}) AND ${recentScan} AND ${frequentScans}`,
        active: `(${eligible}) AND ${recentScan} AND NOT (${frequentScans})`,
        inactive: `(electrician.status IN (:...inactiveAccountStatuses) OR NOT ${installedCondition} OR NOT ${recentScan})`,
      };

    if (kycStatus) {
      queryBuilder.andWhere('electrician.kycStatus = :kycStatus', { kycStatus });
    }

    if (tier) {
      queryBuilder.andWhere('electrician.tier = :tier', { tier });
    }

    if (state) {
      queryBuilder.andWhere('LOWER(TRIM(electrician.state)) = LOWER(TRIM(:state))', { state });
    }

    if (city) {
      queryBuilder.andWhere('LOWER(TRIM(electrician.city)) = LOWER(TRIM(:city))', { city });
    }

    if (dealerId) {
      queryBuilder.andWhere(`EXISTS (SELECT 1 FROM dealers association_dealer WHERE association_dealer.id = :dealerId AND ${dealerAssociationSql('electrician', 'association_dealer')})`, { dealerId });
    }

    if (subCategory) {
      queryBuilder.andWhere('LOWER(TRIM("electrician"."subCategory"::text)) = LOWER(TRIM(:subCategory))', { subCategory });
    }

    if (bankLinked !== undefined) {
      queryBuilder.andWhere('electrician.bankLinked = :bankLinked', { bankLinked });
    }

    if (welcomeBonus) {
      queryBuilder.andWhere((subQuery) => {
        const welcomeScan = subQuery
          .subQuery()
          .select('1')
          .from(Scan, 'welcomeScan')
          .innerJoin('products', 'welcomeProduct', 'welcomeProduct.id = welcomeScan.productId')
          .where('welcomeScan.userId = electrician.id::text')
          .andWhere('welcomeScan.role = :welcomeRole')
          .andWhere('UPPER(welcomeProduct.sku) = :welcomeSku')
          .getQuery();
        return `EXISTS ${welcomeScan}`;
      });
      queryBuilder.setParameters({
        welcomeRole: UserRole.ELECTRICIAN,
        welcomeSku: 'SRV-WELCOME',
      });
    }

    // The UI sends dateField=installed for app-install shortcuts. Keep this
    // explicit so an "All App Status" selection cannot silently switch the
    // same date picker back to account registration date.
    const filterByInstallDate = dateField === 'installed' || (dateField == null && appInstalled === true);
    if (filterByInstallDate) {
      queryBuilder.andWhere('electrician.firstAppLoginAt IS NOT NULL');
    }
    const filteredDateColumn = filterByInstallDate
      ? 'electrician.firstAppLoginAt'
      : 'electrician.joinedDate';
    if (dateFrom) {
      queryBuilder.andWhere(
        `(${filteredDateColumn} AT TIME ZONE 'Asia/Kolkata')::date >= CAST(:dateFrom AS date)`,
        { dateFrom },
      );
    }

    if (dateTo) {
      queryBuilder.andWhere(
        `(${filteredDateColumn} AT TIME ZONE 'Asia/Kolkata')::date <= CAST(:dateTo AS date)`,
        { dateTo },
      );
    }

    // Summaries share the list predicates, except for the two summary filters.
    const activityParameters = {
      activityRole: UserRole.ELECTRICIAN,
      inactiveAccountStatuses: [UserStatus.INACTIVE, UserStatus.SUSPENDED],
    };
    const summaryRow = await queryBuilder.clone()
      .select('COUNT(DISTINCT electrician.id)::int', 'total')
      .addSelect('COUNT(DISTINCT electrician.id) FILTER (WHERE electrician.appInstalled = true OR electrician.firstAppLoginAt IS NOT NULL)::int', 'installed')
      .addSelect('COUNT(DISTINCT electrician.id) FILTER (WHERE electrician.appInstalled = false AND electrician.firstAppLoginAt IS NULL)::int', 'notInstalled')
      .addSelect(`COUNT(DISTINCT electrician.id) FILTER (WHERE ${conditions.inactive})::int`, 'inactive')
      .setParameters(activityParameters)
      .getRawOne<{ total: number; installed: number; notInstalled: number; inactive: number }>();
    if (activityStatus) queryBuilder.andWhere(conditions[activityStatus], activityParameters);
    if (appInstalled === true) queryBuilder.andWhere('(electrician.appInstalled = true OR electrician.firstAppLoginAt IS NOT NULL)');
    if (appInstalled === false) queryBuilder.andWhere('(electrician.appInstalled = false AND electrician.firstAppLoginAt IS NULL)');

    queryBuilder
      .orderBy(kycReview ? 'electrician.kycSubmittedAt' : filteredDateColumn, 'DESC')
      .addOrderBy('electrician.id', 'ASC')
      .skip(skip)
      .take(limit);

    const [rawData, total] = await queryBuilder.getManyAndCount();

    const ids = rawData.map(e => e.id);
    const [scanActivity, redeemedActivity] = await Promise.all([
      this.getScanActivity(ids), this.getRedeemedActivity(ids),
    ]);
    const data = rawData.map(e => this.withScanActivity({
      ...e,
      // Total Points is the currently available points balance. Keep it
      // aligned with walletBalance so the admin metrics cannot diverge.
      totalPoints: e.walletBalance ?? e.totalPoints ?? 0,
      walletBalance: e.walletBalance ?? e.totalPoints ?? 0,
      totalRedemptions: redeemedActivity.get(e.id)?.count ?? 0,
      totalRedeemedPoints: redeemedActivity.get(e.id)?.points ?? 0,
      dealerName: (e as any).dealer?.name ?? e.fallbackDealerName ?? 'SRV Dealer',
      dealerPhone: (e as any).dealer?.phone ?? e.fallbackDealerPhone ?? null,
      dealerCode: (e as any).dealer?.dealerCode ?? e.fallbackDealerCode ?? null,
    } as Electrician & { dealerName?: string | null; dealerPhone?: string | null; dealerCode?: string | null }, scanActivity.get(e.id)));

    return { data, total, page, limit, totalPages: Math.ceil(total / limit), summary: summaryRow };
  }

  async findOne(id: string) {
    const electrician = await this.electricianRepository
      .createQueryBuilder('electrician')
      .leftJoinAndMapOne(
        'electrician.dealer',
        Dealer,
        'dealer',
        'dealer.id::text = electrician."dealerId"::text',
      )
      .where('electrician.id = :id', { id })
      .getOne();

    if (!electrician) {
      throw new NotFoundException('Electrician not found');
    }

    const ids = [electrician.id];
    const [scanActivity, redeemedActivity] = await Promise.all([
      this.getScanActivity(ids), this.getRedeemedActivity(ids),
    ]);
    return this.withScanActivity({
      ...electrician,
      // Use one source of truth for the available balance in detail views.
      totalPoints: electrician.walletBalance ?? electrician.totalPoints ?? 0,
      walletBalance: electrician.walletBalance ?? electrician.totalPoints ?? 0,
      totalRedemptions: redeemedActivity.get(electrician.id)?.count ?? 0,
      totalRedeemedPoints: redeemedActivity.get(electrician.id)?.points ?? 0,
      dealerName: (electrician as any).dealer?.name ?? electrician.fallbackDealerName ?? 'SRV Dealer',
      dealerPhone: (electrician as any).dealer?.phone ?? electrician.fallbackDealerPhone ?? null,
      dealerCode: (electrician as any).dealer?.dealerCode ?? electrician.fallbackDealerCode ?? null,
    } as Electrician & { dealerName?: string | null; dealerPhone?: string | null; dealerCode?: string | null }, scanActivity.get(electrician.id));
  }

  async approveAllKyc() {
    const result = await this.electricianRepository.createQueryBuilder()
      .update()
      .set({ kycStatus: KYCStatus.VERIFIED, kycRejectionReason: null, kycSubmittedAt: null })
      .where('"kycStatus" = :status', { status: 'pending' })
      .andWhere(`(
        NULLIF(BTRIM(COALESCE("aadharFrontImage", '')), '') IS NOT NULL
        OR NULLIF(BTRIM(COALESCE("panDocument", '')), '') IS NOT NULL
        OR NULLIF(BTRIM(COALESCE("gstDocument", '')), '') IS NOT NULL
      )`)
      .execute();
    return { approved: result.affected ?? 0 };
  }

  async update(id: string, updateElectricianDto: UpdateElectricianDto) {
    const electrician = await this.findOne(id);

    if (updateElectricianDto.phone && updateElectricianDto.phone !== electrician.phone) {
      await this.crossRolePhoneService.assertPhoneAvailableForRole(
        updateElectricianDto.phone,
        'electrician',
        { role: 'electrician', id },
      );
    }

    const passwordHash = await this.hashPassword(updateElectricianDto.password);
    const data: any = { ...updateElectricianDto };
    applyKycSubmission(data, electrician);
    delete data.password;
    // Admin point edits must keep the spendable wallet in sync with the
    // displayed reward total. Total points is the source of truth when both
    // fields are submitted by the admin form.
    if (data.totalPoints !== undefined) {
      data.walletBalance = data.totalPoints;
    } else if (data.walletBalance !== undefined) {
      data.totalPoints = data.walletBalance;
    }
    if (data.dealerId !== undefined && (!data.dealerId || data.dealerId.trim() === '')) {
      data.dealerId = null;
    }
    if (data.electricianCode !== undefined) {
      const normalizedCode = this.normalizeElectricianCode(data.electricianCode);
      if (!normalizedCode) {
        delete data.electricianCode;
      } else {
        if (normalizedCode !== electrician.electricianCode) {
          const existingCode = await this.electricianRepository.findOne({
            where: { electricianCode: normalizedCode },
          });
          if (existingCode && existingCode.id !== electrician.id) {
            throw new ConflictException('Electrician with this code already exists');
          }
        }
        data.electricianCode = normalizedCode;
      }
    }

    if (data.kycStatus === KYCStatus.REJECTED && !data.kycRejectionReason?.trim()) {
      data.kycRejectionReason = 'Rejected by admin';
    }
    // An explicit admin decision must survive unrelated profile edits.
    if (data.kycStatus && data.kycStatus !== KYCStatus.REJECTED) {
      data.kycRejectionReason = null;
    }
    await this.normalizeIndependentPointFields(data);

    if (passwordHash) {
      data.passwordHash = passwordHash;
    }

    const oldDealerId = electrician.dealerId;
    await this.electricianRepository.update(id, data);
    if (passwordHash) {
      await this.electricianRepository.increment({ id }, 'tokenVersion', 1);
    }

    // Sync dealer tier if dealer assignment changed
    const newDealerId = data.dealerId !== undefined ? data.dealerId : oldDealerId;
    if (oldDealerId !== newDealerId) {
      if (oldDealerId) await this.tierService.syncDealerTier(oldDealerId);
      if (newDealerId) await this.tierService.syncDealerTier(newDealerId);
    } else if (newDealerId) {
      await this.tierService.syncDealerTier(newDealerId);
    }

    return this.findOne(id);
  }

  async updateStatus(id: string, status: UserStatus) {
    await this.electricianRepository.update(id, { status });
    return this.findOne(id);
  }

  async remove(id: string) {
    const electrician = await this.electricianRepository.findOne({ where: { id } });
    if (!electrician) {
      throw new NotFoundException('Electrician not found');
    }
    const dealerId = electrician.dealerId;

    await this.electricianRepository.remove(electrician);

    // Sync dealer tier after removal
    if (dealerId) {
      await this.tierService.syncDealerTier(dealerId);
    }

    return { message: 'Electrician deleted successfully' };
  }

  async getElectricianScans(id: string, page: number = 1, limit: number = 20) {
    const skip = (page - 1) * limit;
    const [rawData, total] = await this.scanRepository.findAndCount({
      where: { userId: id },
      skip,
      take: limit,
      order: { scannedAt: 'DESC' },
    });
    const data = rawData.map(s => ({
      ...s,
      scannedAt: s.scannedAt instanceof Date ? s.scannedAt.toISOString() : s.scannedAt,
    }));
    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getElectricianWallet(id: string, page: number = 1, limit: number = 20) {
    const skip = (page - 1) * limit;
    const [data, total] = await this.walletRepository.findAndCount({
      where: { userId: id },
      skip,
      take: limit,
      order: { createdAt: 'DESC' },
    });
    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getElectricianActivity(id: string) {
    const electrician = await this.findOne(id);
    const role = UserRole.ELECTRICIAN;
    const [hasCartTable, hasOrderTable] = await Promise.all([
      this.tableExists('product_cart_items'),
      this.tableExists('product_orders'),
    ]);

    const [scanStats, cartStats, orderStats, walletStats, appEventStats, topScans, topViewedProducts, cartItems, orders, wallets, recentScans, appEvents] = await Promise.all([
      this.scanRepository.count({ where: { userId: id, role } }),
      hasCartTable ? this.cartRepository.count({ where: { userId: id, userRole: role } }) : Promise.resolve(0),
      hasOrderTable ? this.orderRepository.count({ where: { userId: id, userRole: role } }) : Promise.resolve(0),
      this.walletRepository.count({ where: { userId: id, userRole: role } }),
      this.appActivityRepository.count({ where: { userId: id, userRole: role } }),
      this.scanRepository
        .createQueryBuilder('scan')
        .leftJoin('scan.product', 'product')
        .select('scan.productId', 'productId')
        .addSelect('scan.productName', 'productName')
        .addSelect('product.category', 'category')
        .addSelect('COUNT(*)', 'scanCount')
        .addSelect('COALESCE(SUM(scan.points), 0)', 'pointsEarned')
        .where('scan.userId = :id', { id })
        .andWhere('scan.role = :role', { role })
        .groupBy('scan.productId')
        .addGroupBy('scan.productName')
        .addGroupBy('product.category')
        .orderBy('COUNT(*)', 'DESC')
        .limit(8)
        .getRawMany(),
      this.appActivityRepository
        .createQueryBuilder('event')
        .select('event.productId', 'productId')
        .addSelect('event.productName', 'productName')
        .addSelect('event.productCategory', 'category')
        .addSelect('COUNT(*)', 'viewCount')
        .addSelect('COALESCE(SUM(event.durationMs), 0)', 'durationMs')
        .where('event.userId = :id', { id })
        .andWhere('event.userRole = :role', { role })
        .andWhere('event.eventType = :eventType', { eventType: AppActivityEventType.PRODUCT_VIEW })
        .andWhere('event.productId IS NOT NULL')
        .groupBy('event.productId')
        .addGroupBy('event.productName')
        .addGroupBy('event.productCategory')
        .orderBy('COUNT(*)', 'DESC')
        .limit(8)
        .getRawMany(),
      hasCartTable ? this.cartRepository.find({
        where: { userId: id, userRole: role },
        order: { updatedAt: 'DESC' },
        take: 8,
      }) : Promise.resolve([]),
      hasOrderTable ? this.orderRepository.find({
        where: { userId: id, userRole: role },
        order: { orderedAt: 'DESC' },
        take: 8,
      }) : Promise.resolve([]),
      this.walletRepository.find({
        where: { userId: id, userRole: role },
        order: { createdAt: 'DESC' },
        take: 8,
      }),
      this.scanRepository.find({
        where: { userId: id, role },
        order: { scannedAt: 'DESC' },
        take: 8,
      }),
      this.appActivityRepository.find({
        where: { userId: id, userRole: role },
        order: { createdAt: 'DESC' },
        take: 30,
      }),
    ]);

    const cartInterest = new Map<string, any>();
    for (const item of cartItems) {
      cartInterest.set(item.productId, {
        productId: item.productId,
        productName: item.productName,
        productImage: item.productImage,
        cartQuantity: Number(item.quantity ?? 0),
        cartValue: Number(item.price ?? 0) * Number(item.quantity ?? 0),
      });
    }

    const orderInterest = new Map<string, any>();
    for (const order of orders) {
      const current = orderInterest.get(order.productId) ?? {
        productId: order.productId,
        productName: order.productName,
        productImage: order.productImage,
        orderQuantity: 0,
        orderValue: 0,
        lastOrderAt: order.orderedAt,
      };
      current.orderQuantity += Number(order.quantity ?? 0);
      current.orderValue += Number(order.price ?? 0) * Number(order.quantity ?? 0);
      orderInterest.set(order.productId, current);
    }

    const products = topScans.map((row) => ({
      productId: row.productId,
      productName: row.productName,
      category: row.category ?? '—',
      scanCount: Number(row.scanCount ?? 0),
      pointsEarned: Number(row.pointsEarned ?? 0),
      cartQuantity: Number(cartInterest.get(row.productId)?.cartQuantity ?? 0),
      orderQuantity: Number(orderInterest.get(row.productId)?.orderQuantity ?? 0),
      intentScore:
        Number(row.scanCount ?? 0) * 3 +
        Number(cartInterest.get(row.productId)?.cartQuantity ?? 0) * 5 +
        Number(orderInterest.get(row.productId)?.orderQuantity ?? 0) * 8,
    }));

    const productsById = new Map(products.map((product) => [product.productId, product]));

    for (const row of topViewedProducts) {
      const existing = productsById.get(row.productId);
      if (existing) {
        (existing as any).viewCount = Number(row.viewCount ?? 0);
        (existing as any).durationMs = Number(row.durationMs ?? 0);
        existing.intentScore += Number(row.viewCount ?? 0) * 2 + Math.floor(Number(row.durationMs ?? 0) / 30000);
      } else {
        const product = {
          productId: row.productId,
          productName: row.productName,
          category: row.category ?? '—',
          scanCount: 0,
          pointsEarned: 0,
          cartQuantity: 0,
          orderQuantity: 0,
          viewCount: Number(row.viewCount ?? 0),
          durationMs: Number(row.durationMs ?? 0),
          intentScore: Number(row.viewCount ?? 0) * 2 + Math.floor(Number(row.durationMs ?? 0) / 30000),
        } as any;
        products.push(product);
        productsById.set(product.productId, product);
      }
    }

    for (const item of [...cartInterest.values(), ...orderInterest.values()]) {
      if (productsById.has(item.productId)) continue;
      const product = {
        productId: item.productId,
        productName: item.productName,
        category: '—',
        scanCount: 0,
        pointsEarned: 0,
        cartQuantity: Number(item.cartQuantity ?? 0),
        orderQuantity: Number(item.orderQuantity ?? 0),
        intentScore: Number(item.cartQuantity ?? 0) * 5 + Number(item.orderQuantity ?? 0) * 8,
      };
      products.push(product);
      productsById.set(product.productId, product);
    }

    products.sort((a, b) => b.intentScore - a.intentScore);

    const timeline = [
      ...recentScans.map((scan) => ({
        id: scan.id,
        type: 'scan',
        title: `Scanned ${scan.productName}`,
        detail: `${scan.points} points earned${scan.location ? ` · ${scan.location}` : ''}`,
        productName: scan.productName,
        occurredAt: scan.scannedAt,
      })),
      ...cartItems.map((item) => ({
        id: item.id,
        type: 'cart',
        title: `Added ${item.productName} to cart`,
        detail: `${item.quantity} qty · ₹${Number(item.price ?? 0).toLocaleString('en-IN')}`,
        productName: item.productName,
        occurredAt: item.updatedAt,
      })),
      ...orders.map((order) => ({
        id: order.id,
        type: 'order',
        title: `Ordered ${order.productName}`,
        detail: `${order.quantity} qty · ${order.status}`,
        productName: order.productName,
        occurredAt: order.orderedAt,
      })),
      ...wallets.map((wallet) => ({
        id: wallet.id,
        type: 'wallet',
        title: `${wallet.type === 'credit' ? 'Credit' : 'Debit'} ${wallet.source}`,
        detail: `₹${Number(wallet.amount ?? 0).toLocaleString('en-IN')} · ${wallet.description ?? 'Wallet activity'}`,
        occurredAt: wallet.createdAt,
      })),
      ...appEvents.map((event) => ({
        id: event.id,
        type: event.eventType,
        title: event.eventLabel,
        detail: [
          event.screen ? `Screen: ${event.screen}` : '',
          event.productName ? `Product: ${event.productName}` : '',
          event.durationMs ? `Time: ${Math.round(event.durationMs / 1000)}s` : '',
          event.metadata && typeof event.metadata === 'object' && 'action' in event.metadata ? `Action: ${String(event.metadata.action).replace(/_/g, ' ')}` : '',
        ].filter(Boolean).join(' · ') || 'App touch activity',
        productName: event.productName ?? undefined,
        occurredAt: event.createdAt,
      })),
    ]
      .sort((a, b) => new Date(b.occurredAt as any).getTime() - new Date(a.occurredAt as any).getTime())
      .slice(0, 30);

    return {
      user: electrician,
      summary: {
        scans: scanStats,
        cartItems: cartStats,
        productOrders: orderStats,
        walletTransactions: walletStats,
        appEvents: appEventStats,
        favoriteProduct: products[0]?.productName ?? 'No product signal yet',
        lastActivityAt: timeline[0]?.occurredAt ?? null,
      },
      productInterests: products.slice(0, 10),
      recentTimeline: timeline,
      note: 'Product interest is calculated from scans, cart items, orders, wallet activity, catalog downloads, and app touch activity already stored in the database.',
    };
  }

  private normalizeImportKey(key: string) {
    return key
      .toUpperCase()
      .trim()
      .replace(/\s*\/\s*/g, '/')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ');
  }

  private cleanImportString(value: unknown): string | undefined {
    if (value === null || value === undefined) return undefined;
    const text = String(value).trim();
    return text === '' ? undefined : text;
  }

  private cleanImportNumber(value: unknown): number | undefined {
    const text = this.cleanImportString(value);
    if (!text) return undefined;
    const parsed = Number(text.replace(/,/g, '').replace(/[^\d.-]/g, ''));
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  private cleanImportBoolean(value: unknown): boolean | undefined {
    const text = this.cleanImportString(value)?.toLowerCase();
    if (!text) return undefined;
    if (['yes', 'y', 'true', '1', 'linked', 'active'].includes(text)) return true;
    if (['no', 'n', 'false', '0', 'not linked', 'inactive'].includes(text)) return false;
    return undefined;
  }

  private cleanImportStatus(value: unknown): UserStatus | undefined {
    const text = this.cleanImportString(value)?.toLowerCase();
    if (!text) return undefined;
    return Object.values(UserStatus).includes(text as UserStatus) ? text as UserStatus : undefined;
  }

  private cleanImportTier(value: unknown): MemberTier | undefined {
    const text = this.cleanImportString(value);
    if (!text) return undefined;
    return Object.values(MemberTier).find((tier) => tier.toLowerCase() === text.toLowerCase());
  }

  private cleanImportSubCategory(value: unknown): ElectricianSubCategory | undefined {
    const text = this.cleanImportString(value);
    if (!text) return undefined;
    const normalized = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const exact = Object.values(ElectricianSubCategory).find(
      (category) => category.toLowerCase() === text.toLowerCase(),
    );
    if (exact) return exact;

    const aliases: Record<string, ElectricianSubCategory> = {
      'general': ElectricianSubCategory.GENERAL_ELECTRICIAN,
      'general electrician': ElectricianSubCategory.GENERAL_ELECTRICIAN,
      'industrial': ElectricianSubCategory.INDUSTRIAL_ELECTRICIAN,
      'industrial wiring': ElectricianSubCategory.INDUSTRIAL_ELECTRICIAN,
      'commercial wiring': ElectricianSubCategory.CONTRACTOR,
      'residential': ElectricianSubCategory.RESIDENTIAL_WIRING,
      'residential wiring': ElectricianSubCategory.RESIDENTIAL_WIRING,
      'solar': ElectricianSubCategory.SOLAR_INSTALLER,
      'solar installation': ElectricianSubCategory.SOLAR_INSTALLER,
      'solar installer': ElectricianSubCategory.SOLAR_INSTALLER,
      'panel': ElectricianSubCategory.PANEL_BOARD_SPECIALIST,
      'panel upgrades': ElectricianSubCategory.PANEL_BOARD_SPECIALIST,
      'panel board': ElectricianSubCategory.PANEL_BOARD_SPECIALIST,
      'panel board specialist': ElectricianSubCategory.PANEL_BOARD_SPECIALIST,
      'lighting': ElectricianSubCategory.LIGHTING_SPECIALIST,
      'lighting specialist': ElectricianSubCategory.LIGHTING_SPECIALIST,
      'ac appliance': ElectricianSubCategory.AC_APPLIANCE_TECHNICIAN,
      'ac appliance technician': ElectricianSubCategory.AC_APPLIANCE_TECHNICIAN,
      'contractor': ElectricianSubCategory.CONTRACTOR,
    };

    return aliases[normalized] ?? ElectricianSubCategory.GENERAL_ELECTRICIAN;
  }

  private mapImportColumns(record: any) {
    const map: Record<string, string> = {
      NAME: 'name',
      'FULL NAME': 'name',
      ELECTRICIAN: 'name',
      'ELECTRICIAN NAME': 'name',
      PHONE: 'phone',
      MOBILE: 'phone',
      'MOBILE NO': 'phone',
      'MOBILE NO.': 'phone',
      'MOBILE NUMBER': 'phone',
      'PHONE NO': 'phone',
      'PHONE NO.': 'phone',
      'PHONE NUMBER': 'phone',
      EMAIL: 'email',
      'EMAIL ADDRESS': 'email',
      CITY: 'city',
      TOWN: 'city',
      LOCATION: 'location',
      DISTRICT: 'district',
      STATE: 'state',
      PINCODE: 'pincode',
      ADDRESS: 'address',
      CODE: 'electricianCode',
      'ELECTRICIAN CODE': 'electricianCode',
      'DEALER ID': 'dealerId',
      DEALER: 'fallbackDealerName',
      'DEALER NAME': 'fallbackDealerName',
      'DEALER PHONE': 'fallbackDealerPhone',
      'DEALER CODE': 'fallbackDealerCode',
      CATEGORY: 'subCategory',
      'SUB CATEGORY': 'subCategory',
      SUBCATEGORY: 'subCategory',
      TIER: 'tier',
      STATUS: 'status',
      POINTS: 'totalPoints',
      'TOTAL POINTS': 'totalPoints',
      SCANS: 'totalScans',
      'TOTAL SCANS': 'totalScans',
      REDEMPTIONS: 'totalRedemptions',
      'TOTAL REDEMPTIONS': 'totalRedemptions',
      WALLET: 'walletBalance',
      'WALLET BALANCE': 'walletBalance',
      'BANK LINKED': 'bankLinked',
      'APP INSTALLED': 'appInstalled',
      UPI: 'upiId',
      'UPI ID': 'upiId',
      AADHAR: 'aadharNumber',
      AADHAAR: 'aadharNumber',
      'AADHAR NUMBER': 'aadharNumber',
      'AADHAAR NUMBER': 'aadharNumber',
      PAN: 'panNumber',
      'PAN NUMBER': 'panNumber',
    };

    const allowedDirectFields = new Set([
      'name', 'phone', 'email', 'city', 'state', 'district', 'pincode', 'address',
      'electricianCode', 'dealerId', 'fallbackDealerName', 'fallbackDealerPhone',
      'fallbackDealerCode', 'subCategory', 'tier', 'status', 'totalPoints',
      'walletBalance', 'totalScans', 'totalRedemptions', 'bankLinked', 'upiId',
      'aadharNumber', 'panNumber', 'appInstalled',
    ]);

    const mapped: any = {};
    for (const [key, value] of Object.entries(record)) {
      const normalized = this.normalizeImportKey(key);
      const dbField = map[normalized] || (allowedDirectFields.has(key) ? key : null);
      if (dbField) mapped[dbField] = value;
    }

    const location = this.cleanImportString(mapped.location);
    if (location) {
      const parts = location.split(',').map((part) => part.trim()).filter(Boolean);
      if (!mapped.city && parts[0]) mapped.city = parts[0];
      if (!mapped.state && parts.length > 1) mapped.state = parts[parts.length - 1];
    }

    const cleaned: any = {};
    [
      'name', 'phone', 'email', 'city', 'state', 'district', 'pincode', 'address',
      'electricianCode', 'dealerId', 'fallbackDealerName', 'fallbackDealerPhone',
      'fallbackDealerCode', 'upiId', 'aadharNumber', 'panNumber',
    ].forEach((field) => {
      const value = this.cleanImportString(mapped[field]);
      if (value !== undefined) cleaned[field] = value;
    });

    const subCategory = this.cleanImportSubCategory(mapped.subCategory);
    if (subCategory) cleaned.subCategory = subCategory;
    const status = this.cleanImportStatus(mapped.status);
    if (status) cleaned.status = status;
    const tier = this.cleanImportTier(mapped.tier);
    if (tier) cleaned.tier = tier;
    const bankLinked = this.cleanImportBoolean(mapped.bankLinked);
    if (bankLinked !== undefined) cleaned.bankLinked = bankLinked;
    const appInstalled = this.cleanImportBoolean(mapped.appInstalled);
    if (appInstalled !== undefined) cleaned.appInstalled = appInstalled;

    ['totalPoints', 'walletBalance', 'totalScans', 'totalRedemptions'].forEach((field) => {
      const value = this.cleanImportNumber(mapped[field]);
      if (value !== undefined) cleaned[field] = value;
    });

    if (!cleaned.city && cleaned.district) cleaned.city = cleaned.district;
    if (!cleaned.district && cleaned.city) cleaned.district = cleaned.city;
    if (!cleaned.state) cleaned.state = 'Unknown';

    return cleaned;
  }

  async importMany(records: any[]) {
    let created = 0, updated = 0, failed = 0, errors: string[] = [];

    for (const record of records) {
      try {
        const mapped = this.mapImportColumns(record);

        if (!mapped.name?.trim() || !mapped.phone?.trim()) {
          failed++;
          errors.push(`Row missing name or phone: ${JSON.stringify(record)}`);
          continue;
        }

        const rawPhone = String(mapped.phone).trim();
        const phone = rawPhone.replace(/\D/g, '').slice(-10);
        if (!phone || phone.length < 10) {
          failed++;
          errors.push(`Invalid phone number: ${rawPhone}`);
          continue;
        }

        mapped.phone = phone;
        let existing = await this.electricianRepository.findOne({ where: { phone } });

        if (existing) {
          const { id, joinedDate, updatedAt, ...updateData } = mapped;
          if (updateData.totalPoints !== undefined) {
            const points = Number(updateData.totalPoints);
            updateData.tier = await this.tierService.calculateElectricianTier(points);
          }
          await this.electricianRepository.update(existing.id, updateData);
          updated++;
        } else {
          await this.crossRolePhoneService.assertPhoneAvailableForRole(phone, 'electrician');
          const data: any = { ...mapped };
          if (!data.dealerId || data.dealerId.trim() === '') data.dealerId = null;
          data.electricianCode = await this.resolveElectricianCode({
            electricianCode: data.electricianCode,
            dealerId: data.dealerId,
            phone: data.phone,
          });
          const points = Number(data.totalPoints ?? 0);
          data.tier = await this.tierService.calculateElectricianTier(points);
          const entity = this.electricianRepository.create(data);
          await this.electricianRepository.save(entity as any);
          if (data.dealerId) await this.tierService.syncDealerTier(data.dealerId);
          created++;
        }
      } catch (err: any) {
        failed++;
        errors.push(`Row ${record.name ?? record.phone}: ${err.message}`);
      }
    }

    return { created, updated, failed, errors: errors.slice(0, 20), total: records.length };
  }

  async getDistinctStates(): Promise<{ states: string[] }> {
    const rows = await this.electricianRepository
      .createQueryBuilder('electrician')
      .select('DISTINCT electrician.state', 'state')
      .where('electrician.state IS NOT NULL')
      .andWhere(`TRIM(electrician.state) <> ''`)
      .orderBy('electrician.state', 'ASC')
      .getRawMany();
    return {
      states: Array.from(
        new Set(
          rows
            .map((r) => String(r.state ?? '').trim())
            .filter((state) => state !== '' && state !== '?'),
        ),
      ).sort((a, b) => a.localeCompare(b)),
    };
  }

  async getDistinctCities(state?: string): Promise<{ cities: string[] }> {
    const query = this.electricianRepository
      .createQueryBuilder('electrician')
      .select('DISTINCT electrician.city', 'city')
      .where('electrician.city IS NOT NULL')
      .andWhere(`TRIM(electrician.city) <> ''`);
    if (state) {
      query.andWhere('LOWER(TRIM(electrician.state)) = LOWER(TRIM(:state))', { state });
    }
    const rows = await query.orderBy('electrician.city', 'ASC').getRawMany();
    return {
      cities: Array.from(
        new Set(
          rows
            .map((r) => String(r.city ?? '').trim())
            .filter((city) => city !== '' && city !== '?'),
        ),
      ).sort((a, b) => a.localeCompare(b)),
    };
  }

  async getDistinctCategories(): Promise<{ categories: string[] }> {
    const rows = await this.electricianRepository
      .createQueryBuilder('electrician')
      .select('DISTINCT electrician.subCategory', 'subCategory')
      .where('electrician.subCategory IS NOT NULL')
      .orderBy('electrician.subCategory', 'ASC')
      .getRawMany();
    return { categories: rows.map(r => r.subCategory).filter(Boolean) };
  }

  async getTop(
    from: string,
    to: string,
    sortBy: string = 'points',
    limit: number | undefined = undefined,
    dealerId?: string,
    minPoints?: number,
    includeSummary = false,
  ) {
    const now = new Date();
    const fallbackFrom = new Date(now);
    fallbackFrom.setDate(fallbackFrom.getDate() - 30);
    fallbackFrom.setHours(0, 0, 0, 0);

    const allTime = from === 'all';
    const parseDateBoundary = (value: string | undefined, endOfDay: boolean) => {
      if (!value) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`);
      }
      return new Date(value);
    };
    const parsedFrom = allTime ? new Date(0) : parseDateBoundary(from, false);
    const parsedTo = parseDateBoundary(to, true);
    if (from && !allTime && (!parsedFrom || Number.isNaN(parsedFrom.getTime()))) {
      throw new BadRequestException('from must use the YYYY-MM-DD format');
    }
    if (to && (!parsedTo || Number.isNaN(parsedTo.getTime()))) {
      throw new BadRequestException('to must use the YYYY-MM-DD format');
    }
    const fromDate = parsedFrom ?? fallbackFrom;
    const toDate = parsedTo ?? now;
    if (fromDate > toDate) {
      throw new BadRequestException('from cannot be after to');
    }
    if (minPoints !== undefined && (!Number.isFinite(minPoints) || minPoints < 0)) {
      throw new BadRequestException('minPoints must be zero or greater');
    }

    const [scanResults, redeemedActivity] = await Promise.all([
      this.scanRepository
        .createQueryBuilder('scan')
        .select('scan.userId', 'userId')
        .addSelect('COUNT(*)', 'periodScans')
        .addSelect('COALESCE(SUM(scan.points), 0)', 'periodPoints')
        .where('scan.role = :role', { role: 'electrician' })
        .andWhere('scan.scannedAt >= :from', { from: fromDate })
        .andWhere('scan.scannedAt < :to', { to: toDate })
        .groupBy('scan.userId')
        .getRawMany(),
      this.getRedeemedActivity(undefined, { from: fromDate, to: toDate }),
    ]);

    const scanMap = new Map(scanResults.map(r => [r.userId, r]));
    const byRedemption = sortBy === 'redemptions' || sortBy === 'redeemedPoints';
    const activityIds = [...(byRedemption ? redeemedActivity.keys() : scanMap.keys())];
    // All Time must include every active electrician, including those with
    // zero redemptions, so the total-electrician summary stays complete.
    const includeAll = sortBy === 'wallet' || allTime;

    const scope = this.electricianRepository.createQueryBuilder('e').where('1=1');
    if (dealerId) {
      scope.andWhere(
        `EXISTS (SELECT 1 FROM dealers association_dealer WHERE association_dealer.id = :dealerId AND ${dealerAssociationSql('e', 'association_dealer')})`,
        { dealerId },
      );
    }
    // All Time must match the All Electricians count and include every
    // electrician record. Date-scoped leaderboards remain limited to active
    // accounts participating in the selected period.
    const leaderboardQuery = scope.clone();
    if (!allTime) leaderboardQuery.andWhere('e.status = :status', { status: UserStatus.ACTIVE });
    if (!includeAll && activityIds.length) leaderboardQuery.andWhere('e.id IN (:...ids)', { ids: activityIds });

    const [electricians, summaryElectricians] = await Promise.all([
      includeAll || activityIds.length ? leaderboardQuery.getMany() : Promise.resolve([]),
      includeSummary ? scope.select(['e.id', 'e.totalPoints']).getMany() : Promise.resolve([]),
    ]);
    const ids = electricians.map(electrician => electrician.id);
    const totalsIds = includeSummary ? summaryElectricians.map(electrician => electrician.id) : ids;
    const [actualScanCounts, lifetimeRedeemed] = await Promise.all([
      this.getScanActivity(totalsIds),
      this.getRedeemedActivity(totalsIds),
    ]);

    const result = electricians.map(e => {
      const s = scanMap.get(e.id);
      const r = redeemedActivity.get(e.id);
      const availablePoints = Number(e.walletBalance ?? e.totalPoints ?? 0);
      return {
        id: e.id,
        name: e.name,
        phone: e.phone,
        electricianCode: e.electricianCode,
        city: e.city,
        state: e.state,
        tier: e.tier,
        walletBalance: availablePoints,
        totalPoints: availablePoints,
        totalScans: actualScanCounts.get(e.id)?.totalScans ?? 0,
        totalRedemptions: lifetimeRedeemed.get(e.id)?.count ?? 0,
        totalRedeemedPoints: lifetimeRedeemed.get(e.id)?.points ?? 0,
        activityStatus: getElectricianActivityStatus({
          accountStatus: e.status,
          appInstalled: Boolean((e as any).appInstalled),
          firstAppLoginAt: e.firstAppLoginAt,
          scanDaysLast30Days: actualScanCounts.get(e.id)?.scanDaysLast30Days ?? 0,
          scanDaysLast60Days: actualScanCounts.get(e.id)?.scanDaysLast60Days ?? 0,
          scanWeeksLast28Days: actualScanCounts.get(e.id)?.scanWeeksLast28Days ?? 0,
        }),
        periodPoints: s ? Number(s.periodPoints) : 0,
        periodScans: s ? Number(s.periodScans) : 0,
        periodRedemptions: r ? Number(r.count) : 0,
        periodRedeemedPoints: r ? Number(r.points) : 0,
      };
    });

    const visibleResult = allTime
      ? result
      : result.filter(e => e.periodScans > 0);
    const pointsFilteredResult = Number.isFinite(minPoints)
      ? visibleResult.filter(e => Number(allTime ? e.totalPoints : e.periodPoints) >= Number(minPoints))
      : visibleResult;

    pointsFilteredResult.sort((a, b) => {
      if (sortBy === 'wallet') return Number(b.walletBalance) - Number(a.walletBalance);
      if (sortBy === 'scans') return Number(allTime ? b.totalScans : b.periodScans) - Number(allTime ? a.totalScans : a.periodScans);
      if (sortBy === 'redeemedPoints') return Number(allTime ? b.totalRedeemedPoints : b.periodRedeemedPoints) - Number(allTime ? a.totalRedeemedPoints : a.periodRedeemedPoints);
      if (sortBy === 'redemptions') return b.periodRedemptions - a.periodRedemptions;
      return Number(allTime ? b.totalPoints : b.periodPoints) - Number(allTime ? a.totalPoints : a.periodPoints);
    });

    const safeLimit = limit === undefined ? undefined : Number.isFinite(limit) ? Math.max(1, Math.min(limit, 100)) : 10;
    const data = safeLimit === undefined ? pointsFilteredResult : pointsFilteredResult.slice(0, safeLimit);
    // Summary cards must represent every row matching the active filters, not
    // only the visible Top 5/20/100 leaderboard slice.
    const summaryRows = pointsFilteredResult;
    const summary = {
      electricianCount: summaryRows.length,
      totalPoints: summaryRows.reduce((sum, electrician) => sum + Number(allTime ? electrician.totalPoints : electrician.periodPoints ?? 0), 0),
      totalScans: summaryRows.reduce((sum, electrician) => sum + Number(allTime ? electrician.totalScans : electrician.periodScans ?? 0), 0),
      totalRedeemedPoints: summaryRows.reduce((sum, electrician) => sum + Number(allTime ? electrician.totalRedeemedPoints : electrician.periodRedeemedPoints ?? 0), 0),
    };

    if (!includeSummary) return data;
    return { data, summary };
  }

  async getTierCounts() {
    const rows = await this.electricianRepository
      .createQueryBuilder('electrician')
      .select('electrician.tier', 'tier')
      .addSelect('COUNT(*)', 'count')
      .groupBy('electrician.tier')
      .getRawMany();

    const result: Record<string, number> = { Silver: 0, Gold: 0, Platinum: 0, Diamond: 0 };
    for (const row of rows) {
      result[row.tier] = parseInt(row.count, 10);
    }
    return result;
  }

  async getStats() {
    const row = await this.electricianRepository
      .createQueryBuilder('e')
      .select('COUNT(*)::int', 'total')
      .addSelect('COUNT(*) FILTER (WHERE e.appInstalled = true OR e.firstAppLoginAt IS NOT NULL)::int', 'installed')
      .addSelect('COUNT(*) FILTER (WHERE e.appInstalled = false AND e.firstAppLoginAt IS NULL)::int', 'notInstalled')
      .getRawOne();
    return {
      total: Number(row?.total ?? 0),
      installed: Number(row?.installed ?? 0),
      notInstalled: Number(row?.notInstalled ?? 0),
    };
  }
}
