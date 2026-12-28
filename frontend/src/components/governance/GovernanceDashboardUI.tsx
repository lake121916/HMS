import React from 'react';
import { RefreshCw, AlertCircle, Clock } from 'lucide-react';

export interface GovKpiProps {
  label: string;
  value: string | number;
  subtitle?: string;
  icon: React.ElementType;
  tone?: 'blue' | 'emerald' | 'amber' | 'rose' | 'indigo' | 'cyan' | 'slate';
}

const TONE_MAP: Record<NonNullable<GovKpiProps['tone']>, string> = {
  blue: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20',
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
  rose: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20',
  indigo: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20',
  cyan: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20',
  slate: 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20',
};

export const GovKpiCard: React.FC<GovKpiProps> = ({
  label,
  value,
  subtitle,
  icon: Icon,
  tone = 'blue',
}) => (
  <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs hover:shadow-xs transition-shadow">
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground truncate">
          {label}
        </div>
        <div className="mt-1.5 text-2xl font-black tracking-tight text-foreground">
          {value}
        </div>
        {subtitle && (
          <div className="mt-1 text-[11px] text-muted-foreground truncate">
            {subtitle}
          </div>
        )}
      </div>
      <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${TONE_MAP[tone]}`}>
        <Icon className="w-4 h-4" />
      </div>
    </div>
  </div>
);

export const GovSectionCard: React.FC<{
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, subtitle, actions, children }) => (
  <section className="rounded-2xl border border-border bg-card shadow-2xs overflow-hidden">
    <div className="px-5 py-3.5 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-sm font-bold text-foreground">{title}</h2>
        {subtitle && <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0 flex-wrap">{actions}</div>}
    </div>
    <div className="p-5">{children}</div>
  </section>
);

export const GovHeaderBar: React.FC<{
  badge: string;
  title: string;
  subtitle: string;
  lastUpdated?: string | null;
  loading?: boolean;
  onRefresh: () => void;
  actions?: React.ReactNode;
}> = ({ badge, title, subtitle, lastUpdated, loading, onRefresh, actions }) => (
  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-border">
    <div className="min-w-0">
      <span className="inline-block text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 mb-1.5">
        {badge}
      </span>
      <h1 className="text-xl sm:text-2xl font-black tracking-tight text-foreground">{title}</h1>
      <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">{subtitle}</p>
    </div>
    <div className="flex items-center gap-2 flex-wrap shrink-0">
      {lastUpdated && (
        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground px-2.5 py-1.5 rounded-xl bg-muted/60">
          <Clock className="w-3.5 h-3.5" />
          Updated {new Date(lastUpdated).toLocaleTimeString()}
        </span>
      )}
      <button
        type="button"
        onClick={onRefresh}
        disabled={loading}
        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border bg-card hover:bg-muted/60 text-xs font-semibold text-foreground transition cursor-pointer disabled:opacity-60"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        Refresh
      </button>
      {actions}
    </div>
  </div>
);

export const GovErrorBanner: React.FC<{ message: string }> = ({ message }) => (
  <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
    <AlertCircle className="w-4 h-4 shrink-0" />
    <span>{message}</span>
  </div>
);

export function formatUptime(seconds: number | null | undefined): string {
  if (!seconds && seconds !== 0) return 'Unavailable';
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

export function formatEtb(value: number | string | null | undefined): string {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return 'ETB 0';
  return `ETB ${num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}
