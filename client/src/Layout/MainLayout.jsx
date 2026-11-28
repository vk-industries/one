import React, { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import TopBar from '../components/TopBar';
import BottomNav from '../components/BottomNav';
import Footer from '../components/Footer';
import QuickActions from '../components/QuickActions';
import CommandPalette from '../components/CommandPalette';
import InstallDialog from '../components/InstallDialog';
import CookieBanner from '../components/CookieBanner';
import ScrollManager from '../components/ScrollManager';
import ErrorBoundary from '../lib/ErrorBoundary';
import { useSeo } from '../lib/seo';

function PageLoading() {
  return <div className="page-loading" role="status"><span className="spinner big" /><span>Loading…</span></div>;
}

/** App shell: sidebar (desktop) → icon rail (tablet) → tab bar (mobile). */
export default function MainLayout() {
  const { pathname } = useLocation();
  useSeo(pathname);
  return (
    <div className="app">
      <a href="#main" className="skip-link">Skip to content</a>
      <Sidebar />
      <div className="main-col">
        <TopBar />
        <main id="main" className="content" tabIndex={-1}>
          <ErrorBoundary name="route" resetKey={pathname}>
            <Suspense fallback={<PageLoading />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
        <Footer />
      </div>
      <BottomNav />
      <QuickActions />
      <CommandPalette />
      <InstallDialog />
      <CookieBanner />
      <ScrollManager />
    </div>
  );
}
