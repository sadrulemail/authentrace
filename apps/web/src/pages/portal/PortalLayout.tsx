import {
  Bell,
  Blocks,
  Boxes,
  Building2,
  ChartColumn,
  Container,
  Inbox,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Plug,
  ScanSearch,
  Truck,
  UserRound,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { Link, NavLink, Outlet, ScrollRestoration } from 'react-router';
import { ORG_STYLE, ROLE_LABEL } from '../../components/domain';
import { Logo } from '../../components/Logo';
import { cx } from '../../components/ui';
import { useAuth, useUser } from '../../lib/auth';

const NAV: Array<{
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  adminOnly?: boolean;
  /** Pages about stock and its scans: a repair and recycling partner holds no stock. */
  supplyChain?: boolean;
}> = [
  { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/app/units', label: 'Unit lookup', icon: ScanSearch },
  { to: '/app/products', label: 'Products', icon: Package, supplyChain: true },
  { to: '/app/lots', label: 'Lots', icon: Boxes, supplyChain: true },
  { to: '/app/containers', label: 'Cases and pallets', icon: Container, supplyChain: true },
  { to: '/app/shipments', label: 'Shipments', icon: Truck, supplyChain: true },
  { to: '/app/analytics', label: 'Scan analytics', icon: ChartColumn, supplyChain: true },
  { to: '/app/alerts', label: 'Counterfeit alerts', icon: Bell, supplyChain: true },
  { to: '/app/reports', label: 'Consumer reports', icon: Inbox, supplyChain: true },
  { to: '/app/anchors', label: 'Blockchain anchors', icon: Blocks },
  { to: '/app/partners', label: 'Partners', icon: Building2 },
  { to: '/app/team', label: 'Team', icon: Users },
  { to: '/app/integrations', label: 'Integrations', icon: Plug, adminOnly: true },
];

export default function PortalLayout() {
  const user = useUser();
  const { logout } = useAuth();
  const [open, setOpen] = useState(false);
  const OrgIcon = ORG_STYLE[user.organization.type].icon;

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center px-5">
        <Link to="/app" onClick={() => setOpen(false)}>
          <Logo />
        </Link>
      </div>
      <nav className="flex-1 space-y-0.5 px-3 py-2" aria-label="Portal">
        {NAV.filter(
          (item) =>
            (!item.adminOnly || user.role === 'admin') &&
            !(item.supplyChain && user.organization.type === 'service'),
        ).map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={() => setOpen(false)}
            className={({ isActive }) =>
              cx(
                'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'bg-teal-50 text-teal-800'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )
            }
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </NavLink>
        ))}
      </nav>
      <div className="border-t border-slate-200 p-4">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600">
            <OrgIcon className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-slate-900">{user.organization.name}</p>
            <p className="truncate text-xs text-slate-500" title={user.email}>
              {user.name} · {ROLE_LABEL[user.role]}
            </p>
          </div>
        </div>
        <div className="mt-3 space-y-0.5">
          <NavLink
            to="/app/account"
            onClick={() => setOpen(false)}
            className={({ isActive }) =>
              cx(
                'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm',
                isActive
                  ? 'bg-teal-50 font-medium text-teal-800'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )
            }
          >
            <UserRound className="size-4" aria-hidden /> Your account
          </NavLink>
          <button
            type="button"
            onClick={logout}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <LogOut className="size-4" aria-hidden /> Sign out
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh lg:pl-64">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-slate-200 bg-white lg:block">
        {sidebar}
      </aside>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-slate-900/40" onClick={() => setOpen(false)} aria-hidden />
          <aside className="absolute inset-y-0 left-0 w-72 bg-white shadow-xl">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="absolute top-4 right-3 inline-flex size-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              aria-label="Close menu"
            >
              <X className="size-5" aria-hidden />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur lg:hidden">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex size-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
          aria-label="Open menu"
        >
          <Menu className="size-5" aria-hidden />
        </button>
        <Logo />
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <Outlet />
      </main>
      <ScrollRestoration />
    </div>
  );
}
