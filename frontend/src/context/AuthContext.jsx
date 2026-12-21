import React, { createContext, useContext, useState, useEffect } from 'react';
import api from '../api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Purge any legacy localStorage token/user entries from earlier builds
    localStorage.removeItem('bf_token');
    localStorage.removeItem('bf_user');

    let active = true;
    api
      .get('/auth/me')
      .then((res) => {
        if (active) setUser(res.data?.user || null);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const handleUnauthorized = () => {
      setUser(null);
    };
    window.addEventListener('bf:unauthorized', handleUnauthorized);
    return () => {
      active = false;
      window.removeEventListener('bf:unauthorized', handleUnauthorized);
    };
  }, []);

  const login = async (username, password) => {
    const res = await api.post('/auth/login', { username, password });
    setUser(res.data.user);
    return res.data.user;
  };

  const logout = async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Ignore network errors on logout; still clear client state
    }
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
