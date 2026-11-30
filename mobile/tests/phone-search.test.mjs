import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../plugins/phone-search/surugaya-results.js', import.meta.url), 'utf8');
const pageURL = 'https://www.suruga-ya.jp/search?search_word=private-example';

function node(textContent, shown = true) {
  return {
    textContent,
    getClientRects: () => shown ? [{}] : [],
    closest: () => null,
  };
}

function card(name, href = '/product/detail/603012345', shown = true) {
  const fields = new Map([
    ['.item_detail .product-name', node(name)],
    ['.item_detail .title > a', { getAttribute: () => href }],
  ]);
  return { ...node('', shown), querySelector: selector => fields.get(selector) ?? null, querySelectorAll: () => [] };
}

function extract({ cards = [], mobileCards = [], markers = [], notices = [], title = 'Sample listings', limit = 150_000 } = {}) {
  const document = {
    title,
    querySelector: () => node(''),
    querySelectorAll(selector) {
      if (selector.startsWith('#challenge-form')) return markers;
      if (selector.startsWith('#search_header')) return notices;
      if (selector === '#search_result .item_box .item') return cards;
      if (selector === '#content .container.main_container > .container > .wrapper > .boxB') return mobileCards;
      return [];
    },
  };
  const result = runInNewContext(script.trim() + '(' + limit + ')', {
    document, location: { href: pageURL }, URL, getComputedStyle: () => ({ visibility: 'visible' }),
  });
  return JSON.parse(result);
}

test('verification titles and hidden verification markers still stop extraction', () => {
  const cards = [card('Private product')];
  const title = extract({ title: 'Just a moment...', cards });
  assert.equal(title.status, 'verification');
  assert.equal(title.report.verificationTitle, true);
  assert.equal(title.payload, undefined);

  const marker = extract({ markers: [node('', false)], cards });
  assert.equal(marker.status, 'verification');
  assert.equal(marker.report.verificationMarkers, 1);
  assert.equal(marker.report.visibleVerificationMarkers, 0);
  assert.equal(marker.report.candidates, undefined);
  assert.equal(marker.payload, undefined);
});

test('empty results, hidden cards and excess cards are distinct', () => {
  const empty = extract({ notices: [node('該当件数：０件')] });
  assert.equal(empty.status, 'ready');
  assert.deepEqual(JSON.parse(empty.payload).items, []);
  const hidden = extract({ cards: [card('Private product', undefined, false)] });
  assert.equal(hidden.status, 'no-cards');
  assert.equal(hidden.report.candidates, 1);
  assert.equal(hidden.report.visibleCards, 0);
  const many = extract({ cards: Array.from({ length: 121 }, () => card('Private product')) });
  assert.equal(many.status, 'too-many-cards');
  assert.equal(many.report.visibleCards, 121);
  assert.equal(many.payload, undefined);
});

test('one invalid card still blocks the page and invalid fields are counted individually', () => {
  const result = extract({ cards: [card('Private product'), card(' '), card('another product', '/not-a-product')] });
  assert.equal(result.status, 'invalid-cards');
  assert.equal(result.report.visibleCards, 3);
  assert.equal(result.report.invalidNames, 1);
  assert.equal(result.report.invalidLinks, 1);
  assert.equal(result.payload, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private-example|Private product|not-a-product/);
});

test('script exceptions and oversized results report only diagnostics', () => {
  const broken = card('Private product');
  broken.querySelector = () => { throw new Error('private exception details'); };
  const result = extract({ cards: [broken] });
  assert.equal(result.status, 'script-error');
  assert.equal(result.report.visibleCards, 1);
  assert.equal(result.payload, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private exception details/);

  const large = extract({ cards: [card('Private product')], limit: 10 });
  assert.equal(large.status, 'too-large');
  assert.ok(large.report.payloadChars > 10);
  assert.equal(large.payload, undefined);
  assert.doesNotMatch(JSON.stringify(large), /Private product|private-example/);
});

test('valid product payload keeps its original fields and respects the exact size limit', () => {
  const cards = [card('商品名')];
  const result = extract({ cards });
  assert.equal(result.status, 'ready');
  assert.equal(result.report.invalidNames, 0);
  assert.equal(result.report.invalidLinks, 0);
  assert.equal(result.report.payloadChars, result.payload.length);
  assert.deepEqual(JSON.parse(result.payload), {
    pageUrl: pageURL,
    items: [{ href: '/product/detail/603012345', name: '商品名', image: '', price: '', marketPrice: '' }],
  });
  assert.equal(extract({ cards, limit: result.payload.length }).status, 'ready');
  assert.equal(extract({ cards, limit: result.payload.length - 1 }).status, 'too-large');
});

function mobileCard(name, rawHref, shown = true, photoHref = rawHref) {
  const productPhoto = { ...node(''), currentSrc: 'https://cdn.suruga-ya.jp/product.jpg', getAttribute: () => null };
  const title = rawHref === undefined ? null : { ...node(''), getAttribute: () => rawHref,
    href: rawHref === null ? '' : new URL(rawHref, pageURL).href, querySelector: () => null };
  const photo = photoHref ? new URL(photoHref, pageURL).href + '?photo=1' : '';
  const photoLink = photo ? { ...node(''), href: photo, getAttribute: () => photo,
    querySelector: selector => selector === 'img' ? productPhoto : null } : null;
  const titleLinks = rawHref == null ? [] : [title];
  const prices = new Map([
    ['.item_price .price_teika strong', node('1200円')],
    ['.item_price .mgnB5.mgnT5 strong', node('1400円')],
  ]);
  const row = {
    querySelector: selector => prices.get(selector) ?? null,
    querySelectorAll: () => photoLink ? [...titleLinks, photoLink] : titleLinks,
  };
  const fields = new Map([
    ['.itemTitle > h3.product-name > a', title],
    ['.itemTitle > h3.product-name', node(name)],
  ]);
  return { ...node('', shown), parentElement: { parentElement: row },
    querySelector: selector => fields.get(selector) ?? null, querySelectorAll: () => titleLinks };
}

test('the mobile layout captures all 24 cards including three other shop offers', () => {
  const paths = Array.from({ length: 24 }, (_, i) => '/product/detail/' + (603012345 + i));
  paths[5] = '/product/other/603012345';
  paths[14] = 'https://www.suruga-ya.jp/product/other/603012359';
  paths[17] = '/product/other/603012362/?ref=fixture';
  const mobileCards = paths.map((href, i) => mobileCard('商品 ' + i, href));
  mobileCards.push(mobileCard('hidden', '/product/detail/999999999', false));
  const result = extract({ mobileCards });
  assert.equal(result.status, 'ready');
  assert.equal(result.report.candidates, 25);
  assert.equal(result.report.visibleCards, 24);
  const items = JSON.parse(result.payload).items;
  assert.deepEqual(items.map(item => item.href), paths);
  assert.deepEqual(items[0], { href: '/product/detail/603012345', name: '商品 0',
    image: 'https://cdn.suruga-ya.jp/product.jpg', price: '1200円', marketPrice: '1400円' });
});

test('mobile title links keep the same detail restrictions and legacy cards take precedence', () => {
  const mobile = mobileCard('mobile', '//www.suruga-ya.jp/product/other/12345');
  const legacy = card('legacy');
  assert.equal(JSON.parse(extract({ cards: [legacy], mobileCards: [mobile] }).payload).items[0].name, 'legacy');
  assert.equal(JSON.parse(extract({ cards: [card('hidden', undefined, false)], mobileCards: [mobile] }).payload).items[0].href,
    'https://www.suruga-ya.jp/product/other/12345');
  for (const href of ['https://example.test/product/other/12345', '/product/cart/12345', '/product/other/12345/extra']) {
    const invalid = extract({ mobileCards: [mobileCard('mobile', href)] });
    assert.equal(invalid.status, 'invalid-cards');
    assert.equal(invalid.report.invalidLinks, 1);
  }
  assert.equal(extract({ mobileCards: [mobile], markers: [node('', false)] }).status, 'verification');
});

test('legacy cards preserve detail and other shop offer URLs for the same product', () => {
  const links = ['/product/detail/12345', '/product/other/12345'];
  const result = extract({ cards: links.map(link => card('legacy', link)) });
  assert.equal(result.status, 'ready');
  assert.deepEqual(JSON.parse(result.payload).items.map(item => item.href), links);
});

test('three rejected mobile links block all 24 products and report each reason with a masked shape', () => {
  const mobileCards = Array.from({ length: 24 }, (_, i) =>
    mobileCard('Unshared product', '/product/detail/t0p' + i));
  mobileCards[2] = mobileCard('Unshared product', undefined, true, '/product/detail/Alternate213');
  mobileCards[10] = mobileCard('Unshared product', 'https://unshared.example/product/HiddenLabel?code=HiddenQuery#HiddenCopy');
  mobileCards[23] = mobileCard('Unshared product', '/product/detail/Hidden-Label_%7E.html?code=HiddenQuery#HiddenCopy');
  const result = extract({ mobileCards });
  assert.equal(result.status, 'invalid-cards');
  assert.equal(result.report.visibleCards, 24);
  assert.equal(result.report.invalidNames, 0);
  assert.equal(result.report.invalidLinks, 3);
  assert.equal(result.payload, undefined);
  const [missing, external, malformed] = result.report.linkFailures;
  assert.deepEqual(missing, {
    card: 3, reason: 'title-anchor-missing', form: 'missing', checkedForm: 'empty', titleMatches: 0, rowMatches: 1,
  });
  assert.equal(external.card, 11);
  assert.equal(external.reason, 'external-host');
  assert.equal(external.path, '/product/{ID}');
  assert.equal(external.query, true);
  assert.equal(external.fragment, true);
  assert.equal(malformed.card, 24);
  assert.equal(malformed.reason, 'id-chars');
  assert.equal(malformed.form, 'root-relative');
  assert.equal(malformed.checkedForm, 'absolute');
  assert.equal(malformed.path, '/product/detail/{ID}.html');
  assert.deepEqual(malformed.idMarks, ['dash', 'underscore', 'dot', 'escape']);
  assert.doesNotMatch(JSON.stringify(result), /Hidden|unshared|private-example|Alternate213|%7E|t0p/i);
});

test('link diagnostics distinguish missing href, empty href, scripts and non-detail destinations', () => {
  const mobileCards = [null, ' ', 'javascript:UnsharedAction()', '#HiddenCopy', '/product/detail/', '/items/HiddenLabel',
    'http://www.suruga-ya.jp/product/detail/HiddenLabel'].map(href => mobileCard('Unshared product', href));
  const { status, report, payload } = extract({ mobileCards });
  assert.equal(status, 'invalid-cards');
  assert.equal(report.invalidLinks, 7);
  assert.deepEqual(report.linkFailures.map(link => link.reason),
    ['href-missing', 'href-empty', 'script-href', 'path-mismatch', 'id-missing', 'path-mismatch']);
  assert.equal(report.linkFailures[3].form, 'page-reference');
  assert.equal(payload, undefined);
  assert.doesNotMatch(JSON.stringify(report), /Unshared|Hidden/i);
});

function sampleStructure({ href = '/smp/product/detail/X3A.mp4.html?session=private-token#secret-fragment',
  url = pageURL, title = 'Unrelated product and private keyword', marker, depth = 0 } = {}) {
  function element(localName, id, classList, parentElement) {
    return { ...node('private DOM text'), localName, id, classList, parentElement };
  }
  const body = element('body', '', [], null);
  const list = element('ul', 'searchResults', ['product-list'], body);
  let row = element('li', '', ['product-row'], list);
  for (let i = 0; i < depth; i++) row = element('div', '', ['item-inner'], row);
  const link = { ...element('a', 'item-privateSecret98541', ['product-title', 'session-secret'], row),
    getAttribute: () => href };
  const hit = element('span', '', ['title'], link);
  const hitTests = [];
  hit.closest = selector => selector === 'a[href]' ? link : null;
  hit.querySelectorAll = () => [];
  link.querySelectorAll = () => [];
  row.querySelectorAll = () => [];
  list.querySelectorAll = () => [];
  const document = {
    title, body,
    elementFromPoint(x, y) { hitTests.push([x, y]); return hit; },
    querySelectorAll(selector) {
      if (selector.startsWith('#challenge-form')) return marker ? [marker] : [];
      if (selector.startsWith('#search_result')) return [];
      if (selector.startsWith('a[href*=')) return Array.from({ length: 24 }, () => link);
      if (selector === 'li.product-row') return Array.from({ length: 24 }, () => row);
      return [link];
    },
  };
  const options = JSON.stringify({ url, x: 0.5, y: 0.25 });
  const reply = runInNewContext(script.trim() + '(150000,' + options + ')', {
    document, location: { href: pageURL }, URL,
    window: { visualViewport: { width: 320, height: 480, offsetLeft: 8, offsetTop: 20 } },
    CSS: { escape: value => value }, getComputedStyle: () => ({ visibility: 'visible' }),
  });
  return { reply: JSON.parse(reply), hitTests };
}

test('structural sample uses the selected element, reports counts and masks paths and labels', () => {
  const { reply, hitTests } = sampleStructure();
  assert.equal(reply.status, 'structure');
  assert.deepEqual(hitTests, [[168, 140]]);
  assert.equal(reply.payload.path, '/smp/product/detail/{ID}.html');
  assert.equal(reply.payload.legacyCards, 0);
  assert.equal(reply.payload.visibleDetailLinks, 24);
  assert.equal(reply.payload.nodes[0].tag, 'a');
  assert.deepEqual(reply.payload.nodes[1], { tag: 'li', id: '', classes: ['product-row'], matches: 24, visible: 24 });
  assert.equal(reply.payload.nodes[2].id, 'searchResults');
  assert.doesNotMatch(JSON.stringify(reply), /X3A|private|session|secret|98541|search_word/i);
});

test('structural sample stops before hit testing on a changed or verified-blocked page', () => {
  const moved = sampleStructure({ url: 'https://www.suruga-ya.jp/search?search_word=other' });
  assert.equal(moved.reply.status, 'sample-page-changed');
  assert.deepEqual(moved.hitTests, []);
  const blocked = sampleStructure({ marker: node('', false) });
  assert.equal(blocked.reply.status, 'verification');
  assert.equal(blocked.reply.payload, undefined);
  assert.deepEqual(blocked.hitTests, []);
});

test('structural sample limits ancestor depth and omits cross-site links', () => {
  assert.equal(sampleStructure({ depth: 20 }).reply.payload.nodes.length, 12);
  const { reply } = sampleStructure({ href: 'https://example.test/private-product' });
  assert.equal(reply.payload.path, '');
  assert.equal(reply.payload.nodes[0].tag, 'span');
  assert.doesNotMatch(JSON.stringify(reply), /example\.test|private-product/);
});

test('structural sample shows the other shop route and masks its product ID', () => {
  const { reply } = sampleStructure({ href: '/product/other/detail?search=PrivateValue' });
  assert.equal(reply.payload.path, '/product/other/{ID}');
  assert.doesNotMatch(JSON.stringify(reply), /PrivateValue/);
});
