import React, { createContext, useContext, useState, useEffect } from 'react';
import api from '../services/api';
import {
  clearAuthSession,
  clearLegacyLocalAuth,
  getAuthToken,
  getStoredUser,
  setAuthSession,
  setStoredUser,
} from '../utils/authStorage';

export interface User {
  id: number;
  email: string;
  role: string;
  firstName?: string;
  lastName?: string;
  mustChangePassword?: boolean;
  profilePhotoUpdatedAt?: string | null;
  permissions?: string[];
  authzVersion?: number;
}

export const DEMO_USERS: Record<string, User> = {
  'admin@hospital.com': { id: 37, email: 'admin@hospital.com', role: 'super_admin', firstName: 'Yonas', lastName: 'Girma' },
  'superadmin@hospital.com': { id: 1, email: 'superadmin@hospital.com', role: 'super_admin', firstName: 'Yonas', lastName: 'Girma' },
  'manager@hospital.com': { id: 38, email: 'manager@hospital.com', role: 'hospital_manager', firstName: 'Meron', lastName: 'Bekele' },
  'opd.coordinator@hospital.com': { id: 882, email: 'opd.coordinator@hospital.com', role: 'opd_coordinator', firstName: 'Tigist', lastName: 'Alemu' },
  'doctor@hospital.com': { id: 4, email: 'doctor@hospital.com', role: 'doctor', firstName: 'Dawit', lastName: 'Mekonnen' },
  'nurse@hospital.com': { id: 18, email: 'nurse@hospital.com', role: 'nurse', firstName: 'Selamawit', lastName: 'Tadesse' },
  'wardnurse@hospital.com': { id: 81, email: 'wardnurse@hospital.com', role: 'nurse', firstName: 'Birtukan', lastName: 'Girma' },
  'nurse@gmail.com': { id: 7, email: 'nurse@gmail.com', role: 'nurse', firstName: 'Nurse', lastName: 'Bethlehem' },
  'reception@hospital.com': { id: 5, email: 'reception@hospital.com', role: 'receptionist', firstName: 'Tigist', lastName: 'Hailu' },
  'receptionist@hospital.com': { id: 40, email: 'receptionist@hospital.com', role: 'receptionist', firstName: 'Tigist', lastName: 'Hailu' },
  'cashier@hospital.com': { id: 3, email: 'cashier@hospital.com', role: 'cashier', firstName: 'Abebe', lastName: 'Kebede' },
  'labtech@hospital.com': { id: 41, email: 'labtech@hospital.com', role: 'lab_technician', firstName: 'Hanna', lastName: 'Tesfaye' },
  'lab@hospital.com': { id: 42, email: 'lab@hospital.com', role: 'lab_technician', firstName: 'Hanna', lastName: 'Tesfaye' },
  'radtech@hospital.com': { id: 46, email: 'radtech@hospital.com', role: 'radiology_technician', firstName: 'Bereket', lastName: 'Teshome' },
  'radiology@hospital.com': { id: 993, email: 'radiology@hospital.com', role: 'radiology_technician', firstName: 'Bereket', lastName: 'Teshome' },
  'radiologytech@hospital.com': { id: 47, email: 'radiologytech@hospital.com', role: 'radiology_technician', firstName: 'Bereket', lastName: 'Teshome' },
  'pharmacist@hospital.com': { id: 43, email: 'pharmacist@hospital.com', role: 'pharmacist', firstName: 'Biniyam', lastName: 'Alemu' },
};

const DEMO_PASSWORD_STORAGE_KEY = 'hms-demo-passwords';
const DEMO_LOCKOUT_STORAGE_KEY = 'hms-demo-lockout';
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const demoPasswordMemoryCache: Record<string, string> = {};
const demoLockoutMemoryCache: Record<string, { attempts: number; lockedUntil: number | null }> = {};

const getDemoPasswordOverrides = (): Record<string, string> => {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      const raw = localStorage.getItem(DEMO_PASSWORD_STORAGE_KEY);
      if (raw) {
        return { ...demoPasswordMemoryCache, ...JSON.parse(raw) };
      }
    }
  } catch {
    // ignore storage errors and use memory cache
  }
  return { ...demoPasswordMemoryCache };
};

const getDemoLockoutMap = (): Record<string, { attempts: number; lockedUntil: number | null }> => {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      const raw = localStorage.getItem(DEMO_LOCKOUT_STORAGE_KEY);
      if (raw) {
        return { ...demoLockoutMemoryCache, ...JSON.parse(raw) };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { ...demoLockoutMemoryCache };
};

const saveDemoLockoutEntry = (email: string, entry: { attempts: number; lockedUntil: number | null }) => {
  const normalizedEmail = email.trim().toLowerCase();
  demoLockoutMemoryCache[normalizedEmail] = entry;
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      const map = getDemoLockoutMap();
      map[normalizedEmail] = entry;
      localStorage.setItem(DEMO_LOCKOUT_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
};

export const unlockDemoAccount = (email: string): void => {
  saveDemoLockoutEntry(email, { attempts: 0, lockedUntil: null });
};

export const attemptDemoLogin = (email: string, password: string): User => {
  const normalizedEmail = email.trim().toLowerCase();
  const demoUser = DEMO_USERS[normalizedEmail];
  if (!demoUser) {
    const err: any = new Error('Invalid email or password');
    err.response = { status: 401, data: { message: 'Invalid email or password' } };
    throw err;
  }

  const lockoutMap = getDemoLockoutMap();
  const state = lockoutMap[normalizedEmail] || { attempts: 0, lockedUntil: null };
  if (state.lockedUntil && Date.now() < state.lockedUntil) {
    const remainingMins = Math.ceil((state.lockedUntil - Date.now()) / (60 * 1000));
    const msg = `Account is temporarily locked due to multiple failed login attempts. Please try again in ${remainingMins} minute(s).`;
    const err: any = new Error(msg);
    err.response = { status: 423, data: { message: msg } };
    throw err;
  }

  const overrides = getDemoPasswordOverrides();
  const expectedPassword = overrides[normalizedEmail] || 'Hospital@2024';
  if (password !== expectedPassword) {
    const baseAttempts = state.lockedUntil && Date.now() >= state.lockedUntil ? 0 : (state.attempts || 0);
    const attempts = baseAttempts + 1;
    if (attempts >= 5) {
      saveDemoLockoutEntry(normalizedEmail, { attempts, lockedUntil: Date.now() + LOCKOUT_DURATION_MS });
      const msg = 'Account locked for 15 minutes due to 5 consecutive failed login attempts.';
      const err: any = new Error(msg);
      err.response = { status: 423, data: { message: msg } };
      throw err;
    }
    saveDemoLockoutEntry(normalizedEmail, { attempts, lockedUntil: null });
    const err: any = new Error('Invalid email or password');
    err.response = { status: 401, data: { message: 'Invalid email or password' } };
    throw err;
  }

  saveDemoLockoutEntry(normalizedEmail, { attempts: 0, lockedUntil: null });
  return { ...demoUser };
};

export const updateDemoUserPassword = (email: string, newPassword: string): void => {
  const normalizedEmail = email.trim().toLowerCase();
  demoPasswordMemoryCache[normalizedEmail] = newPassword;
  unlockDemoAccount(normalizedEmail);
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      const overrides = getDemoPasswordOverrides();
      overrides[normalizedEmail] = newPassword;
      localStorage.setItem(DEMO_PASSWORD_STORAGE_KEY, JSON.stringify(overrides));
    }
  } catch {
    // ignore storage errors; memory cache retains updated password
  }
};

export const getDemoAuthUser = (email: string, password: string): User | null => {
  const normalizedEmail = email.trim().toLowerCase();
  const overrides = getDemoPasswordOverrides();
  const expectedPassword = overrides[normalizedEmail] || 'Hospital@2024';
  if (password !== expectedPassword) return null;

  const demoUser = DEMO_USERS[normalizedEmail];
  return demoUser ? { ...demoUser } : null;
};

interface AuthContextType {
  user: User | null;
  login: (email: string, password: string) => Promise<User>;
  demoSwitchRole: (role: string) => Promise<User>;
  refreshPermissions: () => Promise<void>;
  logout: () => void;
  isAuthenticated: boolean;
  loading: boolean;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    clearLegacyLocalAuth();
    const token = getAuthToken();
    const parsed = getStoredUser<User>();
    if (token && parsed && parsed.role !== 'patient') {
      setUser(parsed);
      if (token !== 'demo-token') {
        api.get('/auth/me').then(res => {
          const p = res.data?.data?.profile;
          if (p) {
            setUser(prev => {
              if (!prev) return prev;
              const synced: User = {
                ...prev,
                firstName: p.firstName || prev.firstName,
                lastName: p.lastName || prev.lastName,
                profilePhotoUpdatedAt: p.profilePhotoUpdatedAt ?? prev.profilePhotoUpdatedAt,
                permissions: Array.isArray(p.permissions) ? p.permissions : prev.permissions,
                authzVersion: p.authzVersion ?? prev.authzVersion,
              };
              setStoredUser(synced);
              return synced;
            });
          }
        }).catch(() => {});
      }
    } else if (token || parsed) {
      clearAuthSession();
    }
    setLoading(false);
  }, []);

  const refreshPermissions = async (): Promise<void> => {
    const token = getAuthToken();
    if (!token || token === 'demo-token') return;
    try {
      const res = await api.get('/auth/permissions');
      const d = res.data?.data;
      if (d && Array.isArray(d.permissions)) {
        setUser(prev => {
          if (!prev) return prev;
          const next: User = {
            ...prev,
            role: d.role || prev.role,
            permissions: d.permissions,
            authzVersion: d.authzVersion ?? prev.authzVersion,
          };
          setStoredUser(next);
          return next;
        });
      }
    } catch {
      // Ignore transient network errors during background sync
    }
  };

  // Re-sync live permissions whenever api.ts detects PERMISSION_REVOKED / AUTHZ_VERSION_STALE
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handler = () => {
      refreshPermissions();
    };
    window.addEventListener('hms:authz-refresh', handler);
    return () => window.removeEventListener('hms:authz-refresh', handler);
  }, []);

  // Re-sync live permissions in real time via Socket.IO authz:updated event
  useEffect(() => {
    if (!user || getAuthToken() === 'demo-token') return;
    let mounted = true;
    let cleanup: (() => void) | undefined;
    import('../services/socket').then(({ getHospitalSocket }) => {
      if (!mounted) return;
      try {
        const socket = getHospitalSocket(user);
        if (!socket || typeof socket.on !== 'function') return;
        const onAuthzUpdate = () => {
          refreshPermissions();
        };
        socket.on('authz:updated', onAuthzUpdate);
        cleanup = () => {
          socket?.off('authz:updated', onAuthzUpdate);
        };
      } catch {
        // Non-fatal socket fallback
      }
    }).catch(() => {});
    return () => {
      mounted = false;
      cleanup?.();
    };
  }, [user?.id, user?.role]);

  const login = async (email: string, password: string): Promise<User> => {
    try {
      const response = await api.post('/auth/login', { email: email.trim(), password });
      const { token, refreshToken, user: userData } = response.data.data;
      if (userData?.role === 'patient') {
        throw new Error('Patient login is not supported.');
      }
      setAuthSession(token, refreshToken, userData);
      setUser(userData);
      return userData;
    } catch (error: any) {
      // Only fall back to offline demo auth when backend is genuinely unreachable (network error or gateway 502/503/504/proxy failure without Express JSON).
      // Never mask real backend responses (401/403/423/429 or Express 500 JSON errors such as DB connection errors) with offline demo credentials.
      const status = error?.response?.status;
      const hasBackendJsonError = Boolean(error?.response?.data && typeof error.response.data === 'object' && 'success' in error.response.data);
      if ((status && status < 500) || hasBackendJsonError) {
        throw error;
      }
      const demoUser = attemptDemoLogin(email, password);

      setAuthSession('demo-token', 'demo-refresh-token', demoUser);
      setUser(demoUser);
      return demoUser;
    }
  };

  const demoSwitchRole = async (role: string): Promise<User> => {
    try {
      const response = await api.post('/auth/demo-switch', { role });
      const { token, refreshToken, user: userData } = response.data.data;
      setAuthSession(token, refreshToken, userData);
      setUser(userData);
      return userData;
    } catch (err: any) {
      const hasBackendJsonError = Boolean(err?.response?.data && typeof err.response.data === 'object' && 'success' in err.response.data);
      if (hasBackendJsonError) {
        throw err;
      }
      const targetUser = Object.values(DEMO_USERS).find(u => u.role === role);
      if (targetUser) {
        setAuthSession('demo-token', 'demo-refresh-token', targetUser);
        setUser(targetUser);
        return targetUser;
      }
      throw err;
    }
  };

  const logout = () => {
    clearAuthSession();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, login, demoSwitchRole, refreshPermissions, logout, isAuthenticated: !!user, loading, setUser }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
