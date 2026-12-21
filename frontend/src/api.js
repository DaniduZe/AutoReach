import axios from 'axios';

export const API_BASE =
  import.meta.env.VITE_API_BASE !== undefined
    ? import.meta.env.VITE_API_BASE
    : import.meta.env.DEV
      ? 'http://localhost:5000'
      : '';

const api = axios.create({
  baseURL: `${API_BASE}/api`,
  withCredentials: true
});

// Notify AuthContext when a protected API call receives 401
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const url = error.config?.url || '';
    if (error.response?.status === 401 && !url.startsWith('/auth/')) {
      window.dispatchEvent(new Event('bf:unauthorized'));
    }
    return Promise.reject(error);
  }
);

export default api;
