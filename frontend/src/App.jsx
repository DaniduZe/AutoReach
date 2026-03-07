import React from 'react'
import { Routes, Route, Link, useNavigate, Navigate } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import UserList from './components/UserList.jsx'
import UserForm from './components/UserForm.jsx'
import Login from './pages/Login.jsx'
import Register from './pages/Register.jsx'

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="container"><p>Loading…</p></div>;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

export default function App() {
  const { user, logout, loading } = useAuth();
  const nav = useNavigate();

  if (loading) return <div className="container"><p>Loading…</p></div>;

  const isAdmin = user?.role === 'admin';

  return (
    <div className="container">
      {user && (
        <header>
          <h1> AutoReach {isAdmin ? '(Admin)' : ''}</h1>
          <nav>
            <Link to="/">Users</Link>
            {isAdmin && <button onClick={() => nav('/add')}>+ Add User</button>}
            <span className="nav-user">👤 {user.username}</span>
            <button className="logout-btn" onClick={() => { logout(); nav('/login'); }}>
              Logout
            </button>
          </nav>
        </header>
      )}
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
        <Route path="/register" element={user ? <Navigate to="/" replace /> : <Register />} />
        <Route path="/" element={<ProtectedRoute><UserList /></ProtectedRoute>} />
        <Route path="/add" element={<ProtectedRoute><UserForm /></ProtectedRoute>} />
        <Route path="/edit/:id" element={<ProtectedRoute><UserForm /></ProtectedRoute>} />
      </Routes>
    </div>
  );
}
