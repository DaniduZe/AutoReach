import React, { createContext, useContext, useState, useEffect } from 'react';
import api from '../api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        // Restore session from localStorage on mount
        const token = localStorage.getItem('bf_token');
        const storedUser = localStorage.getItem('bf_user');
        if (token && storedUser) {
            try {
                setUser(JSON.parse(storedUser));
            } catch {
                localStorage.removeItem('bf_token');
                localStorage.removeItem('bf_user');
            }
        }
        setLoading(false);
    }, []);

    const login = async (username, password) => {
        const res = await api.post('/auth/login', { username, password });
        localStorage.setItem('bf_token', res.data.token);
        localStorage.setItem('bf_user', JSON.stringify(res.data.user));
        setUser(res.data.user);
        return res.data.user;
    };

    const register = async (username, email, password) => {
        const res = await api.post('/auth/register', { username, email, password });
        // After register, don't auto-login — redirect to login
        return res.data;
    };

    const logout = () => {
        localStorage.removeItem('bf_token');
        localStorage.removeItem('bf_user');
        setUser(null);
    };

    return (
        <AuthContext.Provider value={{ user, loading, login, register, logout }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    return useContext(AuthContext);
}
