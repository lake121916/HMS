import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios';
import {
  clearAuthSession,
  getAuthToken,
  getRefreshToken,
  setAuthNotice,
  setAuthToken,
} from '../utils/authStorage';

const getApiBaseUrl = (): string => {
  const envUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (!envUrl) return '/api';
  return envUrl.endsWith('/api') ? envUrl : `${envUrl.replace(/\/$/, '')}/api`;
};

const API_BASE_URL = getApiBaseUrl();

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 60000, // 60 second timeout for mobile connections & serverless DB cold starts
});

// Request interceptor — attach JWT token
api.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const token = getAuthToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
      config.headers.delete('Content-Type');
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Track if we're already refreshing to avoid infinite loops
let isRefreshing = false;
let failedQueue: Array<{resolve: (v: string) => void; reject: (e: unknown) => void}> = [];

const processQueue = (error: unknown, token: string | null = null) => {
  failedQueue.forEach(p => {
    if (error) p.reject(error);
    else p.resolve(token as string);
  });
  failedQueue = [];
};

// Response interceptor — handle 401 with token refresh
api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean; _netRetry?: boolean };
    const reqUrl = originalRequest?.url || '';
    const isAuthEndpoint =
      reqUrl.includes('/auth/login') ||
      reqUrl.includes('/auth/refresh');

    // Retry idempotent GET requests once on transient dropped sockets / proxy blips (no HTTP response)
    if (
      !error.response &&
      originalRequest &&
      !originalRequest._netRetry &&
      String(originalRequest.method || 'get').toLowerCase() === 'get' &&
      (error.code === 'ERR_NETWORK' || error.code === 'ECONNABORTED' || String(error.message || '').includes('Network Error'))
    ) {
      originalRequest._netRetry = true;
      await new Promise((resolve) => setTimeout(resolve, 600));
      return api(originalRequest);
    }

    // Never hijack auth endpoint 401s (invalid credentials, etc.)
    if (isAuthEndpoint) {
      return Promise.reject(error);
    }

    // Handle 401 — try to refresh token once
    if (error.response?.status === 401 && originalRequest && !originalRequest._retry) {
      const refreshToken = getRefreshToken();

      if (!refreshToken || refreshToken === 'demo-refresh-token') {
        const wasDemo = getAuthToken() === 'demo-token' || refreshToken === 'demo-refresh-token';
        // No valid refresh token — log out cleanly and preserve a user-visible reason
        clearAuthSession();
        setAuthNotice(
          wasDemo
            ? 'Offline demo session was rejected by the live backend API. Please sign in with a live database account or verify backend database configuration.'
            : 'Your session has expired. Please sign in again.'
        );
        if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
          window.location.href = '/login';
        }
        return Promise.reject(error);
      }

      if (isRefreshing) {
        // Queue this request until refresh completes
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then(token => {
          originalRequest.headers.Authorization = `Bearer ${token}`;
          return api(originalRequest);
        }).catch(err => Promise.reject(err));
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        const res = await axios.post(`${API_BASE_URL}/auth/refresh`, { refreshToken });
        const { token } = res.data.data;
        setAuthToken(token);
        api.defaults.headers.common['Authorization'] = `Bearer ${token}`;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('hms:authz-refresh'));
        }
        processQueue(null, token);
        originalRequest.headers.Authorization = `Bearer ${token}`;
        return api(originalRequest);
      } catch (refreshError) {
        processQueue(refreshError, null);
        clearAuthSession();
        setAuthNotice('Your session has expired or could not be renewed. Please sign in again.');
        if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
          window.location.href = '/login';
        }
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    // Immediate frontend permission sync whenever backend revokes/denies a permission
    if (
      error.response?.status === 403 &&
      (error.response?.data as any)?.code === 'PERMISSION_REVOKED' &&
      typeof window !== 'undefined'
    ) {
      window.dispatchEvent(new Event('hms:authz-refresh'));
    }

    return Promise.reject(error);
  }
);

export default api;
