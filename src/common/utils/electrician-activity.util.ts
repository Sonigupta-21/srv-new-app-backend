import { UserStatus } from '../enums';
import { hasRecordedAppInstall } from './app-install.util';

export type ElectricianActivityStatus = 'proactive' | 'active' | 'inactive';

export function getElectricianActivityStatus(input: {
  accountStatus: UserStatus | string;
  firstAppLoginAt?: Date | string | null;
  scanDaysLast30Days: number;
  scanDaysLast60Days: number;
}): ElectricianActivityStatus {
  if (input.accountStatus === UserStatus.INACTIVE || input.accountStatus === UserStatus.SUSPENDED ||
      !hasRecordedAppInstall(input.firstAppLoginAt) || input.scanDaysLast60Days <= 0) {
    return 'inactive';
  }
  if (input.scanDaysLast30Days > 15) return 'proactive';
  return 'active';
}
