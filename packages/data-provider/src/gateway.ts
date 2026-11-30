export interface GatewayWindow {
  window: string;
  duration_seconds?: number;
  limit: string;
  used: string;
  reserved: string;
  available: string;
  limit_nano_usd?: number;
  used_nano_usd?: number;
  reserved_nano_usd?: number;
  available_nano_usd?: number;
  reset_at: string;
}
export interface GatewayAccount {
  endpoint: string;
  api_base_url: string | null;
  billing_mode?: 'token_based' | 'cost_based';
  usd_idr_rate?: number;
  wallet: {
    balance: string;
    reserved: string;
    available: string;
    balance_nano_usd?: number;
    reserved_nano_usd?: number;
    available_nano_usd?: number;
    used_usd?: string;
    used_nano_usd?: number;
  };
  limits: { revision: number; windows: GatewayWindow[] };
  totals: {
    requests: number;
    tokens: number;
    settled: number | null;
    uncertain: number | null;
    pending: number | null;
    cost_nano_usd?: number;
    cost_usd?: string;
  };
  models: {
    model: string;
    requests: number;
    tokens: number;
    cost_nano_usd?: number;
    cost_usd?: string;
  }[];
  offers: { id: string; capabilities: string[] }[];
}
export interface GatewayKey {
  key_id: string;
  name: string;
  created_at: string;
  key_prefix: string | null;
  requests: number;
  tokens: number;
}

export interface GatewayTokenRequest {
  id: string;
  amount: number | string;
  status: string;
  reason: string;
  created_at: string;
}
export interface GatewayTokenRequestInput {
  amount: number;
  reason: string;
  request_id: string;
}
