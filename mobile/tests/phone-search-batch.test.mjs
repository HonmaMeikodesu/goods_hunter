import assert from 'node:assert/strict';
import test from 'node:test';
import { batchUpdates, checkSelectedPhoneTasks, pendingPhoneTasks, phoneSearchGroups, recheckSite } from '../phone-search-batch.ts';

function task(id, searchUrl, phoneSearch = true) {
  return { id, keyword: '同一个关键词', searchUrl, phoneSearch };
}

test('partially readable searches report skipped items and do not require retries', () => {
  const tasks = phoneSearchGroups([{ site: 'Xianyu', tasks: [task('a', 'https://www.goofish.com/search?q=a')] }])[0].tasks;
  const results = batchUpdates(tasks, [{ status: 'done', receipt: { extracted: 29, skipped: 1 } }]);
  assert.equal(results[tasks[0].key].detail, '提取 29 件，跳过 1 件');
  assert.deepEqual(pendingPhoneTasks(tasks, results), { completed: 1, unfinished: [], ready: [] });
});

test('stopping preserves uploads, separates verified tasks and retries only pending tasks', () => {
  const selected = phoneSearchGroups([{ site: 'Xianyu', tasks: ['a', 'b', 'c', 'd'].map(id =>
    task(id, 'https://www.goofish.com/search?q=' + id)) }])[0].tasks;
  const done = { status: 'done', receipt: { extracted: 3 } };
  const results = batchUpdates(selected, [done, { status: 'login' }, { status: 'failed', detail: '网络错误' }]);
  const [a, b, c, d] = selected;
  assert.equal(results[d.key].status, 'paused');
  assert.equal(results[c.key].detail, '网络错误');
  results[b.key] = { status: 'ready' };
  const pending = pendingPhoneTasks(selected, results);
  assert.deepEqual(pending.ready, [b]);
  assert.deepEqual(pending.unfinished, [b, c, d]);
  Object.assign(results, batchUpdates(pending.ready, [done]));
  assert.equal(results[a.key].status, 'done');
  assert.deepEqual(pendingPhoneTasks(selected, results), { completed: 2, ready: [], unfinished: [c, d] });
});

test('the batch sends only selected task URLs and preserves separate results for the same site', async () => {
  const groups = phoneSearchGroups([
    { site: 'Yahoo', tasks: [
      task('standard', 'https://auctions.yahoo.co.jp/search/search?p=figure'),
      { ...task('adult', 'https://auctions.yahoo.co.jp/search/search?p=figure&auccat=26146'), adultOnly: true, adultMode: true },
      task('disabled', 'https://auctions.yahoo.co.jp/search/search?p=unsupported', false),
    ] },
    { site: 'Surugaya', tasks: [task('standard', 'https://www.suruga-ya.jp/search?search_word=figure')] },
    { site: 'Xianyu', tasks: [task('unselected', 'https://www.goofish.com/search?q=figure')] },
  ]);
  const [regular, adult] = groups[0].tasks;
  assert.equal(groups[0].tasks.length, 2);
  assert.equal(adult.adultLabel, '仅成人');
  const selected = [adult, ...groups[1].tasks];
  const checks = await checkSelectedPhoneTasks(selected, async pages => {
    assert.deepEqual(pages, [
      { url: adult.url, requiresYahooLogin: true },
      { url: groups[1].tasks[0].url, requiresYahooLogin: false },
    ]);
    return ['login', 'verification'];
  });
  assert.equal(checks[regular.key], undefined);
  assert.equal(checks[adult.key], 'login');
  assert.equal(checks[groups[1].tasks[0].key], 'verification');
});

test('cancelling or receiving a partial native response cannot make any remaining tasks ready', async () => {
  const groups = phoneSearchGroups([{ site: 'Yahoo', tasks:
    Array.from({ length: 33 }, (_, i) => task(String(i), 'https://auctions.yahoo.co.jp/search/search?p=' + i)) }]);
  const batches = [];
  const checks = await checkSelectedPhoneTasks(groups[0].tasks, async urls => {
    batches.push(urls.length);
    return batches.length === 1 ? urls.map(() => 'ready') : null;
  });
  assert.deepEqual(batches, [32, 1]);
  assert.equal(checks, null);
  await assert.rejects(() => checkSelectedPhoneTasks(groups[0].tasks, async () => ['ready']), /检查结果不完整/);
});

test('only an explicit Surugaya verification opens the plain manual page, with no recheck on cancel', async () => {
  const choices = phoneSearchGroups([
    { site: 'Surugaya', tasks: [task('s', 'https://www.suruga-ya.jp/search?category=1')] },
    { site: 'Xianyu', tasks: [task('x', 'https://www.goofish.com/search?q=figure')] },
  ]).flatMap(group => group.tasks);
  const [s, x] = choices;
  const opened = [];
  const browser = {
    prepare: async url => { opened.push(['normal', url]); return null; },
    prepareVerification: async url => { opened.push(['manual', url]); return null; },
    check: () => assert.fail('cancel must not start another navigation'),
    runBatch: () => assert.fail('manual verification must never trigger an upload'),
  };
  await recheckSite(s, choices, browser, 'verification');
  await recheckSite(s, choices, browser, 'invalid-cards');
  await recheckSite(x, choices, browser, 'login');
  await recheckSite(x, choices, browser, 'verification');
  assert.deepEqual(opened, [['manual', s.url], ['normal', s.url], ['normal', x.url], ['normal', x.url]]);
});

test('manual verification rechecks just that site and leaves extraction for the batch button', async () => {
  const [surugaya, xianyu] = phoneSearchGroups([
    { site: 'Surugaya', tasks: [task('a', 'https://www.suruga-ya.jp/search?category=1'),
      task('b', 'https://www.suruga-ya.jp/search?category=2')] },
    { site: 'Xianyu', tasks: [task('c', 'https://www.goofish.com/search?q=figure')] },
  ]);
  const pending = [...surugaya.tasks, ...xianyu.tasks];
  const checks = [];
  const browser = {
    prepare: async () => true,
    prepareVerification: async url => {
      assert.equal(url, surugaya.tasks[0].url);
      return true;
    },
    check: async pages => {
      checks.push(pages.map(page => page.url));
      return pages.map(() => 'ready');
    },
    runBatch: () => assert.fail('verification must not extract or sync'),
  };
  const verified = {
    ...await recheckSite(surugaya.tasks[0], pending, browser, 'verification'),
    ...await recheckSite(xianyu.tasks[0], pending, browser),
  };
  assert.deepEqual(checks, [surugaya.tasks.map(t => t.url), xianyu.tasks.map(t => t.url)]);
  assert.deepEqual(pending.map(t => verified[t.key]), ['ready', 'ready', 'ready']);
  browser.prepare = async () => null;
  delete browser.prepareVerification;
  assert.equal(await recheckSite(surugaya.tasks[0], pending, browser, 'verification'), null);
  assert.equal(checks.length, 2);
});
