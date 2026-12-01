import * as SecureStore from 'expo-secure-store';

declare const process: { env: { EXPO_PUBLIC_API_URL?: string } };

const TOKEN_KEY = 'coldchain_mobile_token';
const API_KEY = 'coldchain_mobile_api_url';

export type Role = 'admin' | 'owner' | 'truckUser';
export type MobileUser = { sub: string; email: string; role: Role; name: string; truckId?: string | null; ownerId?: string | null };

export async function getApiBaseUrl() {
  const saved = await SecureStore.getItemAsync(API_KEY);
  return (saved || process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/+$/, '');
}

export async function saveApiBaseUrl(value: string) {
  const normalized = value.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(normalized)) throw new Error('Enter a full API URL beginning with http:// or https://');
  await SecureStore.setItemAsync(API_KEY, normalized);
}

export async function api<T = any>(path: string, options: RequestInit = {}, token?: string | null): Promise<T> {
  const base = await getApiBaseUrl();
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    });
  } catch {
    throw new Error(`Cannot reach ${base}. Check the API URL and that the backend is running.`);
  }
  const text = await response.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    if (response.status === 401) await SecureStore.deleteItemAsync(TOKEN_KEY);
    const message = typeof data?.message === 'string' ? data.message : Array.isArray(data?.message) ? data.message.join(', ') : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return data as T;
}

export async function storeSession(token: string, user: MobileUser) {
  await SecureStore.setItemAsync(TOKEN_KEY, token);
  await SecureStore.setItemAsync('coldchain_mobile_user', JSON.stringify(user));
}

export async function readSession(): Promise<{ token: string; user: MobileUser } | null> {
  const [token, rawUser] = await Promise.all([
    SecureStore.getItemAsync(TOKEN_KEY),
    SecureStore.getItemAsync('coldchain_mobile_user'),
  ]);
  if (!token || !rawUser) return null;
  try { return { token, user: JSON.parse(rawUser) as MobileUser }; }
  catch { await clearSession(); return null; }
}

export async function clearSession() {
  await Promise.all([SecureStore.deleteItemAsync(TOKEN_KEY), SecureStore.deleteItemAsync('coldchain_mobile_user')]);
}
