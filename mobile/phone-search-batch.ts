import type { SearchTask, Site, SiteTasks } from './api';
import type { PhoneSearchReceipt } from './phone-search-receipt';

export type PhoneSearchCheck = 'ready' | 'login' | 'verification' | 'access-denied' | 'rate-limited' |
  'auth-unconfirmed' | 'network-error' | 'timeout' | 'wrong-page' | 'redirected-home' | 'not-ready' | 'invalid-url' |
  'invalid-cards' | 'invalid-prices' | 'too-many-cards' | 'too-large' | 'script-error' | 'unreadable-results';

type BlockedPhoneSearch = { status: Exclude<PhoneSearchCheck, 'ready'> };
type PhoneSearchCapture = { status: 'ready'; pageUrl: string; items: string; diagnosticReport?: string } | BlockedPhoneSearch;
export type PhoneSearchSync = { status: 'done'; receipt: PhoneSearchReceipt } | BlockedPhoneSearch;

type PhoneSearchPage = { url: string; requiresYahooLogin: boolean };

export type PhoneSearchBrowser = {
  check(pages: PhoneSearchPage[]): Promise<PhoneSearchCheck[] | null>;
  prepare(url: string): Promise<true | null>;
  extract(url: string, requiresYahooLogin: boolean): Promise<PhoneSearchCapture | null>;
};

export type PhoneSearchChoice = PhoneSearchPage & {
  key: string;
  site: Site;
  id: string;
  keyword: string;
  adultLabel: string;
};

export type PhoneSearchGroup = { site: Site; tasks: PhoneSearchChoice[] };

export function taskAdultLabel(task: SearchTask) {
  if (task.adultMode) return task.adultOnly ? '仅成人' : '成人模式';
  return task.includesAdultCategory ? '含成人分类' : '';
}

export function phoneSearchGroups(groups: SiteTasks[]): PhoneSearchGroup[] {
  return groups.flatMap(({ site, tasks }) => {
    const supported = tasks.flatMap(task => task.phoneSearch && task.searchUrl && /^https:\/\/[^\s]+$/i.test(task.searchUrl)
      ? [{
        key: JSON.stringify([site, task.id]), site, id: task.id, url: task.searchUrl,
        keyword: task.keyword || '任务关键词不可用', adultLabel: taskAdultLabel(task),
        requiresYahooLogin: site === 'Yahoo' && !!(task.adultOnly || task.adultMode || task.includesAdultCategory),
      }] : []);
    return supported.length ? [{ site, tasks: supported }] : [];
  });
}

export async function checkSelectedPhoneTasks(tasks: PhoneSearchChoice[], check: PhoneSearchBrowser['check']) {
  // Keep the search URLs below the Android activity transaction size limit.
  const pagesPerCheck = 32;
  const results: Record<string, PhoneSearchCheck> = {};
  for (let offset = 0; offset < tasks.length; offset += pagesPerCheck) {
    const batch = tasks.slice(offset, offset + pagesPerCheck);
    const statuses = await check(batch.map(({ url, requiresYahooLogin }) => ({ url, requiresYahooLogin })));
    if (statuses === null) return null;
    if (statuses.length !== batch.length) throw new Error('网页检查结果不完整，请重新检查。');
    batch.forEach((task, index) => { results[task.key] = statuses[index]; });
  }
  return results;
}
