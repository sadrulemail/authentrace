import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react';
import { createBrowserRouter } from 'react-router';
import { Spinner } from './components/ui';
import { RequireAuth } from './lib/auth';
import Home from './pages/public/Home';
import PublicLayout from './pages/public/PublicLayout';
import NotFound from './pages/NotFound';

// The consumer pages load first and fast; the partner portal is split into its own chunks.
const Verify = lazy(() => import('./pages/public/Verify'));
const Login = lazy(() => import('./pages/Login'));
const PortalLayout = lazy(() => import('./pages/portal/PortalLayout'));
const Dashboard = lazy(() => import('./pages/portal/Dashboard'));
const Products = lazy(() => import('./pages/portal/Products'));
const Lots = lazy(() => import('./pages/portal/Lots'));
const LotNew = lazy(() => import('./pages/portal/LotNew'));
const LotDetail = lazy(() => import('./pages/portal/LotDetail'));
const Labels = lazy(() => import('./pages/portal/Labels'));
const Alerts = lazy(() => import('./pages/portal/Alerts'));
const Anchors = lazy(() => import('./pages/portal/Anchors'));
const Partners = lazy(() => import('./pages/portal/Partners'));

function page(Component: LazyExoticComponent<ComponentType>) {
  return (
    <Suspense fallback={<Spinner className="py-24" />}>
      <Component />
    </Suspense>
  );
}

export const router = createBrowserRouter([
  {
    element: <PublicLayout />,
    children: [
      { index: true, element: <Home /> },
      // The GS1 Digital Link path printed in every QR code.
      { path: '01/:gtin/10/:lot/21/:serial', element: page(Verify) },
    ],
  },
  { path: 'login', element: page(Login) },
  {
    path: 'app',
    element: <RequireAuth>{page(PortalLayout)}</RequireAuth>,
    children: [
      { index: true, element: page(Dashboard) },
      { path: 'products', element: page(Products) },
      { path: 'lots', element: page(Lots) },
      { path: 'lots/new', element: page(LotNew) },
      { path: 'lots/:id', element: page(LotDetail) },
      { path: 'alerts', element: page(Alerts) },
      { path: 'anchors', element: page(Anchors) },
      { path: 'partners', element: page(Partners) },
    ],
  },
  // Full-page and print-friendly, outside the portal chrome.
  { path: 'app/lots/:id/labels', element: <RequireAuth>{page(Labels)}</RequireAuth> },
  { path: '*', element: <NotFound /> },
]);
