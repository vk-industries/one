import React, { lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import MainLayout from './Layout/MainLayout';

// Route-level code splitting: each page downloads only when visited.
const Home = lazy(() => import('./pages/home'));
const Tools = lazy(() => import('./pages/tools'));
const ToolPage = lazy(() => import('./pages/tool'));
const Community = lazy(() => import('./pages/community'));
const Privacy = lazy(() => import('./pages/privacy'));
const Terms = lazy(() => import('./pages/terms'));
const NotFound = lazy(() => import('./pages/notfound'));

// Old URLs people may have bookmarked or that Google already indexed.
function LegacyRedirect({ to }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route element={<MainLayout />}>
        <Route index element={<Home />} />
        <Route path="tools" element={<Tools />} />
        <Route path="tools/:slug" element={<ToolPage />} />
        <Route path="community" element={<Community />} />
        <Route path="privacy" element={<Privacy />} />
        <Route path="terms" element={<Terms />} />

        <Route path="user" element={<LegacyRedirect to="/" />} />
        <Route path="user/model" element={<LegacyRedirect to="/tools" />} />
        <Route path="user/community" element={<LegacyRedirect to="/community" />} />
        <Route path="model" element={<LegacyRedirect to="/tools" />} />
        <Route path="about" element={<Navigate to="/community#about" replace />} />
        <Route path="contact" element={<Navigate to="/community#contact" replace />} />
        <Route path="search" element={<LegacyRedirect to="/tools" />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
