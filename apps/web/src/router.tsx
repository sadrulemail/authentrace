import { lazy, Suspense, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, useParams } from 'react-router';
import { Spinner } from './components/ui';
import { RequireAuth } from './lib/auth';
import { PasswordGate } from './pages/ForcedPasswordChange';
import Home from './pages/public/Home';
import PublicLayout from './pages/public/PublicLayout';
import NotFound from './pages/NotFound';

// The consumer pages load first and fast; the partner portal is split into its own chunks.
const Verify = lazy(() => import('./pages/public/Verify'));
const SafetyAlerts = lazy(() => import('./pages/public/SafetyAlerts'));
const Login = lazy(() => import('./pages/Login'));
const PortalLayout = lazy(() => import('./pages/portal/PortalLayout'));
const Dashboard = lazy(() => import('./pages/portal/Dashboard'));
const Products = lazy(() => import('./pages/portal/Products'));
const Lots = lazy(() => import('./pages/portal/Lots'));
const LotNew = lazy(() => import('./pages/portal/LotNew'));
const LotDetail = lazy(() => import('./pages/portal/LotDetail'));
const Labels = lazy(() => import('./pages/portal/Labels'));
const Alerts = lazy(() => import('./pages/portal/Alerts'));
const Reports = lazy(() => import('./pages/portal/Reports'));
const Anchors = lazy(() => import('./pages/portal/Anchors'));
const Partners = lazy(() => import('./pages/portal/Partners'));
const Team = lazy(() => import('./pages/portal/Team'));
const Integrations = lazy(() => import('./pages/portal/Integrations'));
const Containers = lazy(() => import('./pages/portal/Containers'));
const ContainerDetail = lazy(() => import('./pages/portal/ContainerDetail'));
const ContainerLabel = lazy(() => import('./pages/portal/ContainerLabel'));
const Account = lazy(() => import('./pages/portal/Account'));
const Shipments = lazy(() => import('./pages/portal/Shipments'));
const Analytics = lazy(() => import('./pages/portal/Analytics'));
const Units = lazy(() => import('./pages/portal/Units'));
const ForgotPassword = lazy(() =>
  import('./pages/PasswordReset').then((module) => ({ default: module.ForgotPassword })),
);
const ResetPassword = lazy(() =>
  import('./pages/PasswordReset').then((module) => ({ default: module.ResetPassword })),
);

/** Signed in, with a password of their own. */
function portal(children: ReactNode) {
  return (
    <RequireAuth>
      <PasswordGate>{children}</PasswordGate>
    </RequireAuth>
  );
}

function page(Component: LazyExoticComponent<ComponentType>) {
  return (
    <Suspense fallback={<Spinner className="py-24" />}>
      <Component />
    </Suspense>
  );
}

/** A scanned SSCC label (GS1 Digital Link /00/{sscc}) opens the case in the portal. */
function ScannedSscc() {
  const { sscc = '' } = useParams();
  return <Navigate replace to={`/app/containers?sscc=${encodeURIComponent(sscc)}`} />;
}

export const router = createBrowserRouter([
  {
    element: <PublicLayout />,
    children: [
      { index: true, element: <Home /> },
      // The GS1 Digital Link path printed in every QR code.
      { path: '01/:gtin/10/:lot/21/:serial', element: page(Verify) },
      { path: 'alerts', element: page(SafetyAlerts) },
    ],
  },
  { path: 'login', element: page(Login) },
  { path: 'forgot-password', element: page(ForgotPassword) },
  { path: 'reset-password', element: page(ResetPassword) },
  {
    path: 'app',
    element: portal(page(PortalLayout)),
    children: [
      { index: true, element: page(Dashboard) },
      { path: 'products', element: page(Products) },
      { path: 'lots', element: page(Lots) },
      { path: 'lots/new', element: page(LotNew) },
      { path: 'lots/:id', element: page(LotDetail) },
      { path: 'containers', element: page(Containers) },
      { path: 'containers/:id', element: page(ContainerDetail) },
      { path: 'shipments', element: page(Shipments) },
      { path: 'units', element: page(Units) },
      { path: 'analytics', element: page(Analytics) },
      { path: 'alerts', element: page(Alerts) },
      { path: 'reports', element: page(Reports) },
      { path: 'anchors', element: page(Anchors) },
      { path: 'partners', element: page(Partners) },
      { path: 'team', element: page(Team) },
      { path: 'integrations', element: page(Integrations) },
      { path: 'account', element: page(Account) },
    ],
  },
  // Full-page and print-friendly, outside the portal chrome.
  { path: 'app/lots/:id/labels', element: portal(page(Labels)) },
  { path: 'app/containers/:id/label', element: portal(page(ContainerLabel)) },
  // The GS1 Digital Link path printed on case and pallet labels.
  { path: '00/:sscc', element: <ScannedSscc /> },
  { path: '*', element: <NotFound /> },
]);
