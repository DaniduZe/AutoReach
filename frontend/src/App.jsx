import React from 'react';
import { Routes, Route, NavLink, Link, useNavigate, Navigate } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import UserList from './components/UserList.jsx';
import UserForm from './components/UserForm.jsx';
import Login from './pages/Login.jsx';
import SpecialEvents from './pages/SpecialEvents.jsx';
import EventForm from './pages/EventForm.jsx';
import Customizations from './pages/Customizations.jsx';

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="state-shell">
        <p className="muted-text">Loading…</p>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

function AdminRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="state-shell">
        <p className="muted-text">Loading…</p>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'admin') return <Navigate to="/" replace />;
  return children;
}

function AppShell({ children }) {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const isAdmin = user?.role === 'admin';

  return (
    <div className="platform-shell">
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="sidebar-brand">
            <Link to="/" className="brand-link">
              <span className="brand-mark" aria-hidden="true" />
              <span className="brand-name">AutoReach</span>
            </Link>
          </div>

          <nav className="sidebar-nav" aria-label="Primary">
            <NavLink to="/" end className="sidebar-link">
              <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="nav-icon">
                <path
                  d="M13.5 16v-1.25A2.75 2.75 0 0 0 10.75 12h-5.5A2.75 2.75 0 0 0 2.5 14.75V16M8 9.25a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5ZM17.5 16v-1.25a2.75 2.75 0 0 0-2-2.64M13.25 3.92a2.75 2.75 0 0 1 0 5.33"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Members &amp; Flyers</span>
            </NavLink>

            <NavLink to="/events" className="sidebar-link">
              <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="nav-icon">
                <path
                  d="M6.25 2.5v2.5M13.75 2.5v2.5M3.25 7.5h13.5M4.75 4h10.5A1.5 1.5 0 0 1 16.75 5.5v10a1.5 1.5 0 0 1-1.5 1.5H4.75a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 4.75 4Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Special Events</span>
            </NavLink>

            <NavLink to="/customizations" className="sidebar-link">
              <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="nav-icon">
                <path
                  d="M3.5 5.5h7M14.5 5.5h2M10.5 5.5a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM3.5 10h2M9.5 10h7M5.5 10a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM3.5 14.5h8M15.5 14.5h1M11.5 14.5a2 2 0 1 0 4 0 2 2 0 0 0-4 0Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
              <span>Customizations</span>
            </NavLink>
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="batch-meta">
            <div className="batch-title">Batch 12A</div>
            <div className="batch-sub">BSc (Hons) Electronic Technology</div>
          </div>
          <div className="account-bar">
            <span className="account-user">
              {user.username}
              <span className={`role-tag ${isAdmin ? 'role-admin' : ''}`}>
                {isAdmin ? 'Admin' : 'Viewer'}
              </span>
            </span>
            <button
              type="button"
              className="btn btn-ghost-sm"
              onClick={async () => {
                await logout();
                nav('/login', { replace: true });
              }}
            >
              Logout
            </button>
          </div>
        </div>
      </aside>

      <main className="workspace-main">{children}</main>
    </div>
  );
}

export default function App() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="state-shell">
        <p className="muted-text">Loading…</p>
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <AppShell>
              <UserList />
            </AppShell>
          </ProtectedRoute>
        }
      />
      <Route
        path="/add"
        element={
          <AdminRoute>
            <AppShell>
              <UserForm />
            </AppShell>
          </AdminRoute>
        }
      />
      <Route
        path="/edit/:id"
        element={
          <AdminRoute>
            <AppShell>
              <UserForm />
            </AppShell>
          </AdminRoute>
        }
      />
      <Route
        path="/events"
        element={
          <ProtectedRoute>
            <AppShell>
              <SpecialEvents />
            </AppShell>
          </ProtectedRoute>
        }
      />
      <Route
        path="/events/add"
        element={
          <AdminRoute>
            <AppShell>
              <EventForm />
            </AppShell>
          </AdminRoute>
        }
      />
      <Route
        path="/events/edit/:id"
        element={
          <AdminRoute>
            <AppShell>
              <EventForm />
            </AppShell>
          </AdminRoute>
        }
      />
      <Route
        path="/customizations"
        element={
          <ProtectedRoute>
            <AppShell>
              <Customizations />
            </AppShell>
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<Navigate to={user ? '/' : '/login'} replace />} />
    </Routes>
  );
}
