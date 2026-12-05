import type { OrgType } from '@authentrace/core';

export const USER_ROLES = ['admin', 'operator', 'viewer'] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** The authenticated caller of a request: a user acting for their organisation. */
export interface Actor {
  userId: string;
  orgId: string;
  orgType: OrgType;
  role: UserRole;
}

/** Organisation types that physically hold goods. */
export const CUSTODIAN_TYPES: readonly OrgType[] = ['manufacturer', 'distributor', 'logistics', 'retailer'];
