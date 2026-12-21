import type { SearchTask, Site, SiteTasks } from './api';
import type { PhoneSearchReceipt } from './phone-search-receipt';

export type PhoneSearchCheck = 'ready' | 'login' | 'verification' | 'access-denied' | 'rate-limited' |
  'auth-unconfirmed' | 'network-error' | 'timeout' | 'wrong-page' | 'redirected-home' | 'not-ready' | 'invalid-url' |
  'invalid-cards' | 'invalid-prices' | 'too-many-cards' | 'too-large' | 'script-error' | 'unreadable-results';

type BlockedPhoneSearch = { status: Exclude<PhoneSearchCheck, 'ready'> };
export type PhoneSearchSync = { status: 'done'; receipt: PhoneSearchReceipt } | BlockedPhoneSearch |
  { status: 'failed'; detail?: string };

export type PhoneSearchOutcome = (BlockedPhoneSearch | { status: 'expired' | 'failed'; detail?: string } |
  { status: 'done'; extracted: number; skipped?: number; found: number | null; receivedAt: number; requestId?: string }) &
  { diagnosticReport?: string };

type PhoneSearchPage = { url: string; requiresYahooLogin: boolean };

export type PhoneSearchBrowser = {
  check(pages: PhoneSearchPage[]): Promise<PhoneSearchCheck[] | null>;
  prepare(url: string): Promise<true | null>;
  prepareVerification?(url: string): Promise<true | null>;
  runBatch(pages: (PhoneSearchPage & { site: Site; id: string })[], server: string, token: string):
    Promise<PhoneSearchOutcome[] | null>;
};

export type PhoneSearchChoice = PhoneSearchPage & {
  key: string;
  site: Site;
  id: string;
  keyword: string;
  adultLabel: string;
};

export type PhoneSearchGroup = { site: Site; tasks: PhoneSearchChoice[] };
export type PhoneTaskState = { status: PhoneSearchCheck | 'done' | 'paused' | 'failed'; detail?: string };

// A stopped native batch returns just the completed prefix, in selection order.
export function batchUpdates(tasks: PhoneSearchChoice[], outcomes: PhoneSearchSync[]) {
  const updates: Record<string, PhoneTaskState> = {};
  tasks.forEach((task, index) => {
    const result = outcomes[index];
    if (!result) updates[task.key] = { status: 'paused' };
    else if (result.status === 'done') {
      const { extracted, skipped } = result.receipt;
      updates[task.key] = { status: 'done', detail: `提取 ${extracted} 件` + (skipped ? `，跳过 ${skipped} 件` : '') };
    } else updates[task.key] = result;
  });
  return updates;
}

export function pendingPhoneTasks(selected: PhoneSearchChoice[], results: Record<string, PhoneTaskState> | null) {
  const unfinished = results ? selected.filter(task => results[task.key]?.status !== 'done') : [];
  const ready = unfinished.filter(task => results?.[task.key]?.status === 'ready');
  return { unfinished, ready, completed: results ? selected.length - unfinished.length : 0 };
}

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

export async function recheckSite(task: PhoneSearchChoice, unfinished: PhoneSearchChoice[], browser: PhoneSearchBrowser,
  status?: PhoneTaskState['status']) {
  const prepared = task.site === 'Surugaya' && status === 'verification' && browser.prepareVerification
    ? await browser.prepareVerification(task.url)
    : await browser.prepare(task.url);
  if (!prepared) return null;
  return checkSelectedPhoneTasks(unfinished.filter(other => other.site === task.site), pages => browser.check(pages));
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
