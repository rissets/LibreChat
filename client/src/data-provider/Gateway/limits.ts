import type { GatewayWindow } from 'librechat-data-provider';

/** Native available already subtracts used tokens/cost and outstanding reservations. */
export function remainingPercentage(
  window: Pick<GatewayWindow, 'limit' | 'available' | 'limit_nano_usd' | 'available_nano_usd'>,
): number {
  const useNano =
    window.limit_nano_usd != null &&
    window.available_nano_usd != null &&
    Number.isFinite(window.limit_nano_usd) &&
    Number.isFinite(window.available_nano_usd);
  const limit = useNano ? Number(window.limit_nano_usd) : Number(window.limit);
  const available = useNano ? Number(window.available_nano_usd) : Number(window.available);
  if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(available)) return 0;
  return Math.max(0, Math.min(100, (available / limit) * 100));
}

export function formatUsd(value: string | number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const abs = Math.abs(num);
  const precision = abs > 0 && abs < 0.01 ? Math.max(digits, 4) : digits;
  return (
    '$' +
    new Intl.NumberFormat('en-US', {
      minimumFractionDigits: Math.min(2, precision),
      maximumFractionDigits: precision,
    }).format(num)
  );
}

export function formatIdrFromUsd(
  usd: string | number | null | undefined,
  rate?: number | null,
): string | null {
  if (usd === null || usd === undefined || usd === '' || !rate || !Number.isFinite(rate) || rate <= 0) {
    return null;
  }
  const num = Number(usd);
  if (!Number.isFinite(num)) return null;
  return 'Rp ' + Math.round(num * rate).toLocaleString('id-ID');
}

export function formatWindowLabel(
  w: Pick<GatewayWindow, 'window' | 'duration_seconds'>,
  t: (key: any) => string,
): string {
  if (w.window === '5h' || w.window === '1d' || w.window === '7d' || w.window === '30d') {
    const key = `com_gateway_${w.window}`;
    const localized = t(key);
    if (localized && localized !== key) return localized;
  }
  const secs = w.duration_seconds;
  if (typeof secs === 'number' && Number.isFinite(secs) && secs > 0) {
    if (secs % 86400 === 0) return `${secs / 86400}d`;
    if (secs % 3600 === 0) return `${secs / 3600}h`;
    return `${Math.round(secs / 60)}m`;
  }
  return w.window;
}

export function formatWindowReset(value: string | null | undefined): string | null {
  if (!value) return null;
  const ts = Date.parse(value);
  if (Number.isNaN(ts)) return null;
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
