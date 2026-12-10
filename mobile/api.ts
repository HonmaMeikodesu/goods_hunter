import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { phoneSearchReceipt, type PhoneSearchReceipt } from './phone-search-receipt';
import { createSessionStorage, type Session } from './session-storage';

export type { Session } from './session-storage';

export const sites = {
  Mercari: 'Mercari',
  Yahoo: 'Yahoo! オークション',
  Surugaya: '骏河屋',
  Mandarake: 'Mandarake',
  YahooFleamarket: 'Yahoo! フリマ',
  Xianyu: '闲鱼',
};

export type Site = keyof typeof sites;

export type SiteStatus = {
  site: Site;
  running: boolean;
  total: number;
  succeeded: number;
  failed: number;
  error?: string;
};

export type ActiveState = { active: boolean; sites: SiteStatus[]; remoteBrowser?: boolean };

export type SearchTask = {
  id: string;
  keyword: string;
  yesterdaySuccessRate?: number | null;
  lastPhoneSearchAt?: string;
  searchUrl?: string;
  adultMode?: boolean;
  adultOnly?: boolean;
  includesAdultCategory?: boolean;
  phoneSearch?: boolean;
};

export type SiteTasks = {
  site: Site;
  adultModeSupported: boolean;
  yesterdaySuccessRate?: number | null;
  lastPhoneSearchAt?: string;
  tasks: SearchTask[];
};

export type Product = {
  id: string;
  site: Site;
  name: string;
  price: string;
  url: string;
  image: string;
  sold: boolean;
  foundAt: string;
  trackable?: boolean;
  priceChange?: boolean;
  availabilityChange?: 'sold_out' | 'restocked';
};

export type PriceTrack = {
  id: string;
  site: Site;
  url: string;
  name: string;
  price: string;
  status: string;
  intervalMinutes?: number;
  checkedAt?: string;
  readError?: string;
};

const sessions = createSessionStorage(SecureStore);

export async function readSession(): Promise<Session | null> {
  if (Platform.OS === 'web') return null;
  const session = await sessions.read();
  if (!session) return null;
  if (!/^[A-Za-z0-9_-]{43}$/.test(session.token)) {
    await saveSession(null);
    return null;
  }
  return { ...session, server: serverAddress(session.server) };
}

export async function saveSession(session: Session | null) {
  if (Platform.OS === 'web') return;
  await sessions.save(session);
}

export const savePhoneSearchReceipt = sessions.savePhoneSearchReceipt;

export class ExpiredSession extends Error {}

function serverAddress(value: string) {
  const input = value.trim();
  if (!input) throw new Error('请输入谷子猎手的 HTTPS 服务地址。');
  let address: URL;
  try {
    address = new URL(input.includes('://') ? input : `https://${input}`);
  } catch {
    throw new Error('请输入有效的服务地址。');
  }
  const local = ['localhost', '127.0.0.1', '10.0.2.2'].includes(address.hostname);
  if (address.protocol !== 'https:' && !(__DEV__ && local && address.protocol === 'http:')) {
    throw new Error('公网服务地址需要 HTTPS。');
  }
  if (!address.hostname || address.username || address.password || address.search || address.hash ||
      (address.pathname !== '/' && address.pathname !== '')) {
    throw new Error('服务地址只需要主机名和端口。');
  }
  return address.origin;
}

export async function login(address: string, email: string, password: string, connectionCode: string): Promise<Session> {
  const server = serverAddress(address);
  const { token } = await request<{ token: string }>({ server, token: '' }, 'login', { email, password, connectionCode });
  return { server, token };
}

export async function request<T>(session: Session, route: string, body?: object): Promise<T> {
  return (await requestResponse<T>(session, route, body)).reply.data;
}

export async function waitForDiscoveries(session: Session, after: string | undefined, signal: AbortSignal): Promise<string> {
  const route = after === undefined ? 'discoveries' : `discoveries?after=${encodeURIComponent(after)}`;
  const { reply } = await requestResponse<{ cursor: string }>(session, route, undefined, { signal, timeoutMs: 30_000 });
  const cursor = reply.data?.cursor;
  if (typeof cursor !== 'string' || !/^\d{1,20}$/.test(cursor)) throw new Error('暂时无法读取商品动态。');
  return cursor;
}

export async function submitPhoneSearch(
  session: Session, site: Site, body: { taskId: string; pageUrl: string; items: unknown[] },
): Promise<PhoneSearchReceipt> {
  const { response, reply } = await requestResponse<unknown>(
    session, 'phone-search', site === 'Surugaya' ? body : { site, ...body },
  );
  return phoneSearchReceipt(site, body.items.length, reply, response.headers);
}

async function requestResponse<T>(session: Session, route: string, body?: object,
  { signal, timeoutMs = 15_000 }: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, timeoutMs);
  let response: Response;
  let reply: { code: string; data: T; msg?: unknown; requestId?: unknown };
  try {
    response = await fetch(`${session.server}/api/mobile/${route}`, {
      method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
      signal: controller.signal, redirect: 'error',
    });
    reply = await response.json();
  } catch {
    throw new Error('服务连接失败，请检查网络和服务地址。');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
  if (response.status === 401) throw new ExpiredSession('登录已过期，请重新登录。');
  if (reply.code === '030301') throw new Error('邮箱或密码错误。');
  if (reply.code === '040002') throw new Error('请先开启主动模式。');
  if (reply.code === '040003') throw new Error('连接验证失败，请核对连接码和服务地址。');
  if (reply.code === '040005') throw new Error('请粘贴支持站点的 HTTPS 商品详情链接。');
  if (reply.code === '040006') throw new Error('请输入有效的整数分钟数，最短 1 分钟。');
  if (reply.code === '040007') throw new Error('当前帐号还没有配置容器浏览器。');
  if (reply.code === '040004') {
    const detail = route === 'phone-search' && typeof reply.msg === 'string' ? reply.msg.trim() : '';
    throw new Error(detail || '手机搜索结果与当前任务的条件不匹配，请下拉刷新后重试。');
  }
  if (route === 'phone-search' && ['030502', '030503'].includes(reply.code)) throw new Error('该定时任务已不可用，请下拉刷新。');
  if (route.startsWith('price-tracks') && ['030502', '030503'].includes(reply.code)) throw new Error('这条追踪已不可用，请刷新列表。');
  if (!response.ok || reply.code !== '200') throw new Error('操作失败，请稍后重试。');
  return { response, reply };
}
