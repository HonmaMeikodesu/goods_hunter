import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../plugins/phone-search/detail-result.js', import.meta.url), 'utf8');
const element = (textContent, extra) => ({
  textContent, closest: () => null, getAttribute: () => '', querySelector: () => null, ...extra,
});
function extract(site, one = {}, groups = {}) {
  const location = { href: 'https://example.invalid/item/123' };
  const document = {
    title: 'Fixture',
    querySelector: key => key === 'meta[property="og:title"]' ? { content: 'Fixture' } : one[key],
    querySelectorAll: key => groups[key] ?? [],
  };
  return JSON.parse(runInNewContext(script, { document, location })(site));
}

test('Yahoo reports current bid, never buy-now or shipping alone', () => {
  const field = (name, price) => element(name, { nextElementSibling: element(price, { tagName: 'DD' }) });
  const dt = [field('即決', '5000円'), field('送料', '200円')];
  assert.equal(extract('YAHOO', {}, { dt }), null);
  dt.push(field('現在の価格：', '１，３００円'));
  assert.equal(extract('YAHOO', {}, { dt }).detail.price, '１，３００円');
  const ended = extract('YAHOO', {}, { 'h1,h2,[role=status],[role=alert]': [element('オークションは終了しました。')] });
  assert.equal(ended.detail.sold, true);
});

test('Surugaya availability uses explicit visible controls', () => {
  const key = 'button,input,[role=button]';
  const item = extract('SURUGAYA', {}, { [key]: [element('入荷待ちリストに追加')] });
  assert.equal(item.detail.sold, true);
  assert.equal(extract('SURUGAYA', {}, { [key]: [element('入荷待ちリストに追加', { closest: () => ({}) })] }), null);
  const cart = ':is(#price_group,.price_group) :is(button,input,a,[role=button])';
  assert.equal(extract('SURUGAYA', {}, { [cart]: [element('カートに入れる')] }).detail.canBuy, true);
});

test('Mercari and Mandarake return public fields only, reject incomplete pages', () => {
  for (const [site, price, sold] of [
    ['MERCARI', '[data-testid="price"]', '[role=img][data-testid="thumbnail-sticker"][aria-label="売り切れ"]'],
    ['MANDARAKE', '.shohin_price.__price+p', '.operate .soldout'],
  ]) {
    assert.equal(extract(site), null);
    const result = extract(site, { [price]: element('¥1200') });
    assert.deepEqual(result.detail, { name: 'Fixture', price: '¥1200', sold: false, canBuy: false, image: '' });
    assert.equal(extract(site, { [sold]: element('') }).detail.sold, true);
  }
});
