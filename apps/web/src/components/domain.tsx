import type {
  EventType,
  ItemStatus,
  OrgType,
  ProductCategory,
  ReportCategory,
  ReportStatus,
  Verdict,
} from '@authentrace/core';
import {
  Apple,
  Ban,
  Boxes,
  Building2,
  CalendarX,
  ClipboardCheck,
  HeartPulse,
  MessageCircleQuestion,
  PackageOpen,
  Factory,
  Package,
  PackageCheck,
  PackagePlus,
  PackageX,
  Pill,
  Recycle,
  RotateCcw,
  Shirt,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  ShoppingBag,
  Siren,
  Store,
  Truck,
  TriangleAlert,
  Undo2,
  UserCheck,
  Users,
  Warehouse,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { UserRole } from '../lib/types';
import { Badge, type Tone } from './ui';

/** Visual language for the platform's domain values, shared by the public pages and the portal. */

export const VERDICT_STYLE: Record<Verdict, { tone: Tone; icon: LucideIcon; panel: string; label: string }> =
  {
    authentic: { tone: 'emerald', icon: ShieldCheck, panel: 'bg-emerald-700', label: 'Authentic' },
    caution: { tone: 'amber', icon: TriangleAlert, panel: 'bg-amber-600', label: 'Caution' },
    suspicious: { tone: 'orange', icon: ShieldAlert, panel: 'bg-orange-700', label: 'Suspicious' },
    recalled: { tone: 'violet', icon: Ban, panel: 'bg-violet-800', label: 'Recalled' },
    counterfeit: { tone: 'rose', icon: ShieldX, panel: 'bg-rose-700', label: 'Counterfeit' },
  };

export function VerdictBadge({ verdict, label }: { verdict: Verdict; label?: string }) {
  const style = VERDICT_STYLE[verdict];
  return (
    <Badge tone={style.tone} icon={style.icon}>
      {label ?? style.label}
    </Badge>
  );
}

export const EVENT_ICON: Record<EventType, LucideIcon> = {
  commissioned: Factory,
  shipped: Truck,
  received: PackageCheck,
  stored: Warehouse,
  inspected: ClipboardCheck,
  sold: ShoppingBag,
  decommissioned: PackageX,
  recalled: Siren,
  packed: PackagePlus,
  unpacked: PackageOpen,
  shipment_cancelled: Undo2,
  returned: RotateCcw,
  owner_registered: UserCheck,
  ownership_transferred: Users,
  repaired: Wrench,
  recycled: Recycle,
};

export const CATEGORY_STYLE: Record<ProductCategory, { icon: LucideIcon; label: string }> = {
  pharmaceutical: { icon: Pill, label: 'Pharmaceutical' },
  garment: { icon: Shirt, label: 'Garment' },
  food: { icon: Apple, label: 'Food' },
  other: { icon: Package, label: 'Other' },
};

export const ORG_STYLE: Record<OrgType, { icon: LucideIcon; label: string }> = {
  platform: { icon: ShieldCheck, label: 'Platform operator' },
  manufacturer: { icon: Factory, label: 'Manufacturer' },
  distributor: { icon: Warehouse, label: 'Distributor' },
  logistics: { icon: Truck, label: 'Logistics' },
  retailer: { icon: Store, label: 'Retailer' },
  regulator: { icon: Building2, label: 'Regulator' },
  service: { icon: Wrench, label: 'Repair & recycling' },
};

export const ROLE_LABEL: Record<UserRole, string> = {
  admin: 'Administrator',
  operator: 'Operator',
  viewer: 'Viewer (read-only)',
};

export const REPORT_CATEGORY_STYLE: Record<ReportCategory, { icon: LucideIcon; label: string }> = {
  suspected_counterfeit: { icon: ShieldX, label: 'Suspected counterfeit' },
  damaged_packaging: { icon: PackageOpen, label: 'Damaged packaging' },
  quality_defect: { icon: TriangleAlert, label: 'Quality defect' },
  adverse_reaction: { icon: HeartPulse, label: 'Adverse reaction' },
  expired: { icon: CalendarX, label: 'Sold after expiry' },
  other: { icon: MessageCircleQuestion, label: 'Other' },
};

export const REPORT_STATUS_STYLE: Record<ReportStatus, { tone: Tone; label: string }> = {
  new: { tone: 'sky', label: 'New' },
  investigating: { tone: 'amber', label: 'Investigating' },
  resolved: { tone: 'emerald', label: 'Resolved' },
  dismissed: { tone: 'slate', label: 'Dismissed' },
};

export const ITEM_STATUS_STYLE: Record<ItemStatus, { tone: Tone; label: string }> = {
  commissioned: { tone: 'slate', label: 'At manufacturer' },
  in_transit: { tone: 'sky', label: 'In transit' },
  in_stock: { tone: 'teal', label: 'In stock' },
  sold: { tone: 'emerald', label: 'Sold' },
  decommissioned: { tone: 'rose', label: 'Decommissioned' },
};

export function ItemStatusBadge({ status }: { status: ItemStatus }) {
  const style = ITEM_STATUS_STYLE[status];
  return <Badge tone={style.tone}>{style.label}</Badge>;
}

export function LotStatusBadge({ status }: { status: 'active' | 'recalled' }) {
  return status === 'recalled' ? (
    <Badge tone="violet" icon={Ban}>
      Recalled
    </Badge>
  ) : (
    <Badge tone="emerald" icon={Boxes}>
      Active
    </Badge>
  );
}
