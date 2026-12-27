import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Settings as SettingsIcon,
  User,
  Lock,
  Palette,
  Bell,
  ChevronRight,
  Sun,
  Moon,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';

interface NotifPrefs {
  soundEnabled: boolean;
  desktopToasts: boolean;
  criticalOnly: boolean;
}

const NOTIF_PREFS_KEY = 'hms-notification-prefs';

const loadNotifPrefs = (): NotifPrefs => {
  try {
    const raw = localStorage.getItem(NOTIF_PREFS_KEY);
    if (raw) return { soundEnabled: true, desktopToasts: true, criticalOnly: false, ...JSON.parse(raw) };
  } catch {
    // ignore invalid localStorage
  }
  return { soundEnabled: true, desktopToasts: true, criticalOnly: false };
};

const SettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const { isDark, setIsDark, hue, saturation, setHue, setSaturation, resetTheme } = useTheme();

  const [expandedPanel, setExpandedPanel] = useState<'appearance' | 'notifications' | null>(null);
  const [notifPrefs, setNotifPrefs] = useState<NotifPrefs>(loadNotifPrefs);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const updateNotifPref = (key: keyof NotifPrefs, value: boolean) => {
    const next = { ...notifPrefs, [key]: value };
    setNotifPrefs(next);
    try {
      localStorage.setItem(NOTIF_PREFS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
    setSavedNotice('Notification preferences updated');
    setTimeout(() => setSavedNotice(null), 2500);
  };

  return (
    <div className="max-w-6xl mx-auto py-2 sm:py-4 space-y-6">
      {/* Page Header */}
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 mt-0.5">
          <SettingsIcon className="w-6 h-6" />
        </div>
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Settings
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Manage your account and workspace preferences.
          </p>
        </div>
      </div>

      {/* Main 2-Column Content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        {/* Left Column: 4 Clean Settings Cards */}
        <div className="lg:col-span-7 space-y-4">
          {/* 1. My Profile */}
          <button
            type="button"
            onClick={() => navigate('/my-profile')}
            className="w-full text-left bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl px-5 py-4 shadow-xs hover:shadow-md hover:border-blue-300 dark:hover:border-blue-700 transition flex items-center justify-between gap-4 cursor-pointer group"
          >
            <div className="flex items-center gap-4 min-w-0">
              <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 border border-blue-100 dark:border-blue-900/60">
                <User className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <div className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white group-hover:text-blue-700 dark:group-hover:text-blue-300 transition-colors">
                  My Profile
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  View your personal information.
                </p>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 text-blue-600 dark:text-blue-400 group-hover:translate-x-0.5 transition-transform shrink-0" />
          </button>

          {/* 2. Change Password */}
          <button
            type="button"
            onClick={() => navigate('/change-password')}
            className="w-full text-left bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl px-5 py-4 shadow-xs hover:shadow-md hover:border-blue-300 dark:hover:border-blue-700 transition flex items-center justify-between gap-4 cursor-pointer group"
          >
            <div className="flex items-center gap-4 min-w-0">
              <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 border border-blue-100 dark:border-blue-900/60">
                <Lock className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <div className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white group-hover:text-blue-700 dark:group-hover:text-blue-300 transition-colors">
                  Change Password
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Update your account password securely.
                </p>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 text-blue-600 dark:text-blue-400 group-hover:translate-x-0.5 transition-transform shrink-0" />
          </button>

          {/* 3. Appearance */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden transition">
            <button
              type="button"
              onClick={() => setExpandedPanel((prev) => (prev === 'appearance' ? null : 'appearance'))}
              className="w-full text-left px-5 py-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition flex items-center justify-between gap-4 cursor-pointer group"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 border border-blue-100 dark:border-blue-900/60">
                  <Palette className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white group-hover:text-blue-700 dark:group-hover:text-blue-300 transition-colors">
                    Appearance
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Light mode, dark mode and theme preferences.
                  </p>
                </div>
              </div>
              <ChevronRight
                className={`w-5 h-5 text-blue-600 dark:text-blue-400 transition-transform shrink-0 ${
                  expandedPanel === 'appearance' ? 'rotate-90' : 'group-hover:translate-x-0.5'
                }`}
              />
            </button>

            {expandedPanel === 'appearance' && (
              <div className="px-5 pb-5 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Display Mode
                  </span>
                  <button
                    type="button"
                    onClick={resetTheme}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" /> Reset Theme
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setIsDark(false)}
                    className={`py-2.5 px-3 rounded-xl text-xs font-bold border flex items-center justify-center gap-2 transition cursor-pointer ${
                      !isDark
                        ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <Sun className="w-4 h-4" /> Light Mode
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsDark(true)}
                    className={`py-2.5 px-3 rounded-xl text-xs font-bold border flex items-center justify-center gap-2 transition cursor-pointer ${
                      isDark
                        ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <Moon className="w-4 h-4" /> Dark Mode
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="font-medium text-slate-600 dark:text-slate-300">Theme Hue</span>
                      <span className="font-mono font-bold text-blue-600">{Math.round(hue)}°</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="360"
                      value={hue}
                      onChange={(e) => setHue(parseInt(e.target.value, 10))}
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="font-medium text-slate-600 dark:text-slate-300">Saturation</span>
                      <span className="font-mono font-bold text-blue-600">{Math.round(saturation)}%</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={saturation}
                      onChange={(e) => setSaturation(parseInt(e.target.value, 10))}
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 4. Notifications */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden transition">
            <button
              type="button"
              onClick={() =>
                setExpandedPanel((prev) => (prev === 'notifications' ? null : 'notifications'))
              }
              className="w-full text-left px-5 py-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition flex items-center justify-between gap-4 cursor-pointer group"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 border border-blue-100 dark:border-blue-900/60">
                  <Bell className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white group-hover:text-blue-700 dark:group-hover:text-blue-300 transition-colors">
                    Notifications
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Manage alerts and notification preferences.
                  </p>
                </div>
              </div>
              <ChevronRight
                className={`w-5 h-5 text-blue-600 dark:text-blue-400 transition-transform shrink-0 ${
                  expandedPanel === 'notifications' ? 'rotate-90' : 'group-hover:translate-x-0.5'
                }`}
              />
            </button>

            {expandedPanel === 'notifications' && (
              <div className="px-5 pb-5 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
                {[
                  {
                    key: 'soundEnabled' as const,
                    label: 'Clinical Alert Chimes',
                    desc: 'Play audible alert chimes for urgent lab, radiology, and emergency handoffs.',
                  },
                  {
                    key: 'desktopToasts' as const,
                    label: 'In-App Toast Banners',
                    desc: 'Display live pop-up notifications when new assignments or results arrive.',
                  },
                  {
                    key: 'criticalOnly' as const,
                    label: 'High Priority Alerts Only',
                    desc: 'Suppress routine notification popups during active clinical shifts.',
                  },
                ].map((item) => (
                  <label
                    key={item.key}
                    className="flex items-center justify-between gap-4 p-3 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                        {item.label}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {item.desc}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={notifPrefs[item.key]}
                      onChange={(e) => updateNotifPref(item.key, e.target.checked)}
                      className="w-4 h-4 rounded accent-blue-600 cursor-pointer"
                    />
                  </label>
                ))}

                {savedNotice && (
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-4 h-4" /> {savedNotice}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Hospital Brand Medical Shield + Laptop Card Matching Screenshot */}
        <div className="lg:col-span-5 flex flex-col items-center justify-center text-center py-4">
          <div className="relative w-64 h-56 flex items-center justify-center">
            {/* Soft blue circular backdrop */}
            <svg viewBox="0 0 260 220" className="w-full h-full" aria-hidden="true">
              <circle cx="130" cy="110" r="95" fill="#e6f0fd" />
              {/* Soft foliage leaves */}
              <path d="M55 155 C35 125, 45 90, 72 80 C82 110, 75 140, 55 155 Z" fill="#cde1fb" />
              <path d="M40 168 C24 148, 28 122, 52 116 C62 135, 58 158, 40 168 Z" fill="#dbeafe" />
              <path d="M205 155 C225 125, 215 90, 188 80 C178 110, 185 140, 205 155 Z" fill="#cde1fb" />
              <path d="M220 168 C236 148, 232 122, 208 116 C198 135, 202 158, 220 168 Z" fill="#dbeafe" />

              {/* Blue Medical Shield */}
              <path
                d="M130 28 L182 48 V100 C182 136 156 164 130 176 C104 164 78 136 78 100 V48 L130 28 Z"
                fill="#1d6ce0"
              />
              <path
                d="M130 36 L174 53 V99 C174 130 152 155 130 166 V36 Z"
                fill="#2679ed"
              />
              {/* White Cross on Shield */}
              <rect x="120" y="64" width="20" height="58" rx="4" fill="#ffffff" />
              <rect x="101" y="83" width="58" height="20" rx="4" fill="#ffffff" />

              {/* Sleek Workstation Laptop Overlay */}
              <rect x="138" y="108" width="84" height="56" rx="6" fill="#0f47a1" />
              <rect x="144" y="114" width="72" height="44" rx="3" fill="#1e6ee5" />
              <path d="M122 166 H234 L224 174 H132 L122 166 Z" fill="#15499d" />
            </svg>
          </div>

          <div className="mt-2 bg-white/95 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl px-8 py-4 shadow-xs w-full max-w-xs">
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
              Alem Ketema Enat Hospital
            </h2>
            <div className="h-px bg-slate-200 dark:bg-slate-800 my-2.5" />
            <p className="text-xs italic font-medium text-blue-700 dark:text-blue-400">
              Reliable Care. Better Health.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SettingsPage;
