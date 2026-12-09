import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSelectedPhoneTasks, phoneSearchGroups } from '../phone-search-batch.ts';

function task(id, searchUrl, phoneSearch = true) {
  return { id, keyword: '同一个关键词', searchUrl, phoneSearch };
}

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
