import { UserStatus } from '../enums';
import { hasRecordedAppInstall } from './app-install.util';

export type ElectricianActivityStatus = 'proactive' | 'active' | 'inactive';

export function getElectricianActivityStatus(input: {
  accountStatus: UserStatus | string;
  firstAppLoginAt?: Date | string | null;
  appInstalled?: boolean | null;
  scanDaysLast30Days: number;
  scanDaysLast60Days?: number;
  scanWeeksLast28Days: number;
}): ElectricianActivityStatus {
  if (input.accountStatus === UserStatus.INACTIVE || input.accountStatus === UserStatus.SUSPENDED ||
      !hasRecordedAppInstall(input.firstAppLoginAt, input.appInstalled) || input.scanDaysLast30Days <= 0) {
    return 'inactive';
  }
  if (input.scanDaysLast30Days >= 5) return 'proactive';
  return 'active';
}
