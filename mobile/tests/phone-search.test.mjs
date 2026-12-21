import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../plugins/phone-search/search-results.js', import.meta.url), 'utf8');
const pageURL = 'https://www.suruga-ya.jp/search?search_word=private-example';
const yahooPageURL = 'https://auctions.yahoo.co.jp/search/search?p=private-example';
const yahooCaptureExpected = { p: 'private-example', s1: 'new', o1: 'd', va: 'private-example' };
const missingYahooApplied = {
  sort: 'unknown', query: 'unknown', mode: 'unknown', association: 'unknown', state: 'unknown', reason: 'missing-state',
};

function yahooListing(rows = ['Sample123']) {
  return {
    items: rows.map(auctionId => ({ auctionId })),
    isFetching: false,
    metadata: { sort: '-FIRST_START_TIME', searchEngineStatus: '200', limit: 50, request: { query: 'private-example' } },
  };
}

function yahooNextState(listing, featuredListing) {
  const data = {
    page: '/search/search/[[...params]]',
    query: yahooCaptureExpected,
    props: { pageProps: { initialState: { search: { items: { listing, featuredListing } } } } },
  };
  return { id: '__NEXT_DATA__', textContent: JSON.stringify(data) };
}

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
    ['.item_detail .title > a', { getAttribute: () => href, href: new URL(href, pageURL).href }],
  ]);
  return { ...node('', shown), querySelector: selector => fields.get(selector) ?? null, querySelectorAll: () => [] };
}

function extract({ cards = [], mobileCards = [], yahooTitles = [], yahooCards = [], markers = [], notices = [],
  title = 'Sample listings', limit = 150_000, site = 'SURUGAYA', yahooState } = {}) {
  const document = {
    title,
    readyState: 'complete',
    querySelector: () => node(''),
    querySelectorAll(selector) {
      if (selector.startsWith('#challenge-form')) return markers;
      if (selector === 'script[type="application/json"]') return yahooState ? [yahooState] : [];
      if (selector.startsWith('#search_header') || selector.startsWith('.Result__body .Products .Notice')) return notices;
      if (selector.endsWith(' [data-grid-item-title]')) return yahooTitles;
      if (selector === '.Result__body .Products__items .Product') return yahooCards;
      if (selector === '#search_result .item_box .item') return cards;
      if (selector === 'div.container.main_container > .container > .wrapper > .boxB') return mobileCards;
      return [];
    },
  };
  const href = site === 'YAHOO' ? yahooPageURL : pageURL;
  const sample = site === 'YAHOO' ? { kind: 'search-readiness', includeResults: true, url: href, expected: yahooCaptureExpected, matchesTask: true } : null;
  const result = runInNewContext(script.trim() + '(' + limit + ',' + JSON.stringify(sample) + ',' + JSON.stringify(site) + ')', {
    document, location: { href }, URL, getComputedStyle: () => ({ visibility: 'visible' }),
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

function layoutDocument() {
  const original = { name: 'viewport', content: 'width=device-width, initial-scale=1' };
  const tags = [original];
  const document = {
    title: 'Mercari search',
    readyState: 'complete',
    markers: [],
    results: [],
    head: {
      appendChild: tag => tags.push(tag),
      querySelector: selector => tags.find(tag => selector === 'meta[data-goods-hunter-viewport]' && tag.appViewport) ?? null,
      querySelectorAll: () => tags,
    },
    querySelectorAll: selector => selector.startsWith('#challenge-form') ? document.markers : document.results,
    createElement() {
      const tag = { setAttribute: name => { tag.appViewport = name === 'data-goods-hunter-viewport'; },
        remove: () => tags.splice(tags.indexOf(tag), 1) };
      return tag;
    },
  };
  const href = 'https://jp.mercari.com/search?keyword=sample';
  const window = {};
  window.top = window;
  const apply = (desktop, url = href) => JSON.parse(runInNewContext(`${script.trim()}(150000,${JSON.stringify({
    url, kind: 'page-layout', desktop,
  })},'MERCARI')`, { document, window, location: { href }, getComputedStyle: () => ({ visibility: 'visible' }) }));
  return { document, tags, original, apply };
}

test('page layout waits for matching rendered results and leaves a same-URL verification page alone', () => {
  const { document, tags, original, apply } = layoutDocument();
  document.results = [node('Previous result still in the document')];
  document.title = 'Just a moment...';
  assert.equal(apply(true).status, 'verification');
  document.title = 'Please verify';
  document.markers = [node('', false)];
  assert.equal(apply(true).status, 'verification');
  document.markers = [];
  document.results = [];
  assert.equal(apply(true).status, 'layout-waiting');
  document.results = [node('', false)];
  assert.equal(apply(true).status, 'layout-waiting');
  assert.deepEqual(tags, [original]);
  assert.equal(original.content, 'width=device-width, initial-scale=1');
});

test('page layout sets and removes only its viewport on matched visible results', () => {
  const { document, tags, original, apply } = layoutDocument();
  document.results = [node('Sample product')];
  assert.equal(apply(true, 'https://jp.mercari.com/search?keyword=other').status, 'sample-page-changed');
  assert.equal(apply(true).status, 'layout-wide');
  assert.equal(apply(true).status, 'layout-wide');
  assert.equal(tags.length, 2);
  assert.equal(tags[1].name, 'viewport');
  assert.equal(tags[1].content, 'width=1200');
  const override = tags[1];
  assert.equal(apply(false).status, 'layout-standard');
  assert.deepEqual(tags, [original]);
  assert.equal(override.content, original.content);
  assert.equal(original.content, 'width=device-width, initial-scale=1');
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

function yahooTitle(href = '/jp/auction/Sample123?ref=private-value', current = '１,００１円', buyNow = '1,500円', tracking = '',
  photo = { currentSrc: 'https://auc-pctr.c.yimg.jp/example.jpg', getAttribute: () => null }) {
  const rows = [['現在', current], ['即決', buyNow]].map(([label, value]) =>
    ({ ...node(label + value), firstElementChild: node(label) }));
  const attributes = new Map([['href', href], ['data-cl-params', '_cl_vmodule:aal;_cl_link:tc;' + tracking]]);
  const link = { getAttribute: key => attributes.get(key) ?? null, querySelectorAll: () => rows };
  const fields = new Map([
    ['[aria-label="入札件数"]', { closest: () => node('3件') }],
    ['a[href] img', photo],
  ]);
  const card = { querySelector: key => fields.get(key) ?? null };
  return { ...node('テスト商品'), closest: key => key === 'a' ? link : key === 'li' ? card : null };
}

test('Yahoo auctions capture visible prices and omit tracking data from the detail URL', () => {
  const result = extract({ site: 'YAHOO', yahooTitles: [yahooTitle()], yahooState: yahooNextState(yahooListing()) });
  assert.equal(result.status, 'ready');
  assert.equal(result.report.invalidPrices, 0);
  assert.deepEqual(JSON.parse(result.payload), {
    pageUrl: yahooPageURL,
    items: [{
      href: 'https://auctions.yahoo.co.jp/jp/auction/Sample123', name: 'テスト商品', image: 'https://auc-pctr.c.yimg.jp/example.jpg',
      price: '1001', buyNow: '1500', bidCount: '3',
    }],
  });
  assert.doesNotMatch(result.payload, /private-value/);
});

test('Yahoo auctions accept a matching result page with tax labels on visible prices', () => {
  const yahooState = yahooNextState(yahooListing(['Sample123', 'Sample456']));
  const result = extract({ site: 'YAHOO', yahooState, yahooTitles: [
    yahooTitle(),
    yahooTitle('/jp/auction/Sample456', '１,１００円（税込）', '2,200円 (税込)'),
  ] });
  assert.equal(result.status, 'ready');
  const items = JSON.parse(result.payload).items;
  assert.deepEqual(items.map(({ price, buyNow }) => [price, buyNow]), [['1001', '1500'], ['1100', '2200']]);
});

test('ordinary Yahoo readiness and capture accept a verified visible list during document loading', () => {
  const options = {
    kind: 'search-readiness', readyState: 'interactive',
    cards: [yahooTitle(), yahooTitle('/jp/auction/Sample789')],
    inlineScripts: [yahooNextState(yahooListing(['Sample123', 'Sample456', 'Sample789']))],
  };
  assert.deepEqual(inspectYahoo(options), { status: 'ready' });
  const capture = inspectYahoo({ ...options, includeResults: true });
  assert.equal(capture.status, 'ready');
  assert.equal(capture.report.yahooApplied, true);
  assert.equal(JSON.parse(capture.payload).items.length, 2);
  assert.equal(inspectYahoo({ ...options, readyState: 'loading' }).status, 'sample-loading');
  assert.equal(inspectYahoo({ ...options, requiresYahooLogin: true }).status, 'sample-loading');
  assert.equal(inspectYahoo({ ...options, blocked: true }).status, 'verification');

  const wrongSort = yahooListing(['Sample123', 'Sample456', 'Sample789']);
  wrongSort.metadata.sort = '-RANKING';
  assert.equal(inspectYahoo({ ...options, inlineScripts: [yahooNextState(wrongSort)] }).status, 'yahoo-applied-sort');
  assert.equal(inspectYahoo({ ...options, cards: [], inlineScripts: [yahooNextState(yahooListing([]))] }).status, 'sample-loading');
});

test('Yahoo readiness and capture keep all auctions when photos include oversized inline previews', () => {
  const embedded = 'data:image/png;base64,' + 'A'.repeat(150_000);
  const preview = 'https://auc-pctr.c.yimg.jp/example.jpg?width=320';
  const options = {
    kind: 'search-readiness', requiresYahooLogin: true,
    inlineScripts: [yahooNextState(yahooListing(['Sample123', 'Sample456', 'Sample789']))],
    cards: [
      yahooTitle('/jp/auction/Sample123', '1,001円', '', '', {
        currentSrc: preview, getAttribute: name => name === 'data-src' ? embedded : null,
      }),
      yahooTitle('/jp/auction/Sample456', '1,002円', '', '', {
        currentSrc: embedded, getAttribute: () => null,
      }),
      yahooTitle('/jp/auction/Sample789', '1,003円', '', '', {
        currentSrc: 'blob:https://auctions.yahoo.co.jp/example',
        getAttribute: name => name === 'data-src' ? preview + 'X'.repeat(2048) : preview,
      }),
    ],
  };
  assert.deepEqual(inspectYahoo(options), { status: 'ready' });
  const capture = inspectYahoo({ ...options, includeResults: true });
  assert.equal(capture.status, 'ready');
  assert.equal(capture.report.yahooApplied, true);
  const items = JSON.parse(capture.payload).items;
  assert.deepEqual(items.map(({ href, price, image }) => [href.split('/').at(-1), price, image]), [
    ['Sample123', '1001', preview], ['Sample456', '1002', ''], ['Sample789', '1003', preview],
  ]);
});

test('legacy Yahoo layout reads auction title and price without including Fleamarket cards', () => {
  function legacy(href) {
    const title = { getAttribute: key => ({ href, 'data-auction-title': '適合商品', 'data-auction-price': '800' })[key] ?? null };
    const fields = new Map([
      ['.Product__detail .Product__titleLink', title],
      ['.Product__detail .Product__bonus', { getAttribute: () => '1,200円' }],
      ['.Product__bidWrap .Product__bid', node('2')],
    ]);
    return { ...node(''), querySelector: key => fields.get(key) ?? null };
  }
  const result = extract({ site: 'YAHOO', yahooState: yahooNextState(yahooListing()), yahooCards: [
    legacy('https://page.auctions.yahoo.co.jp/jp/auction/Sample123'),
    legacy('https://paypayfleamarket.yahoo.co.jp/item/z123'),
  ] });
  assert.equal(result.status, 'ready');
  assert.deepEqual(JSON.parse(result.payload).items, [{
    href: 'https://page.auctions.yahoo.co.jp/jp/auction/Sample123', name: '適合商品',
    price: '800', buyNow: '1200', bidCount: '2', image: '',
  }]);
});

test('Yahoo auctions do not submit invalid links or use a shipping label as the price', () => {
  const yahooState = yahooNextState(yahooListing());
  const unsafe = extract({ site: 'YAHOO', yahooTitles: [yahooTitle('https://example.test/jp/auction/Sample123')], yahooState });
  assert.equal(unsafe.status, 'yahoo-applied-list');
  assert.equal(unsafe.payload, undefined);
  const unpriced = extract({ site: 'YAHOO', yahooTitles: [yahooTitle('/jp/auction/Sample123', '送料230円', '')], yahooState });
  assert.equal(unpriced.status, 'invalid-prices');
  assert.equal(unpriced.report.invalidPrices, 1);
  assert.equal(unpriced.payload, undefined);
  const blocked = extract({ site: 'YAHOO', yahooTitles: [yahooTitle()], markers: [node('', false)] });
  assert.equal(blocked.status, 'verification');
  assert.equal(blocked.payload, undefined);
  const empty = extract({ site: 'YAHOO', notices: [node('条件に一致する商品は見つかりませんでした。')], yahooState: yahooNextState(yahooListing([])) });
  assert.equal(empty.status, 'ready');
  assert.deepEqual(JSON.parse(empty.payload).items, []);
});

function inspectYahoo({ navigation = [], resources = [], cards = [yahooTitle()], blocked = false, readyState = 'complete',
  current = yahooPageURL, sampleURL = current, structured = [], previousList, listSalt, pageData, inlineScripts = [],
  previousSortProbe, notices = [], relatedLinks = [], legacyCards = [], kind = 'yahoo-result-state', expected = yahooCaptureExpected,
  signInPrompts = [], accountLinks = [], matchesTask = true, requiresYahooLogin = false, includeResults = false,
  limit = 150_000 } = {}) {
  const document = {
    title: blocked ? 'Just a moment...' : 'Listings',
    readyState,
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === 'script[type="application/json"]') return inlineScripts;
      if (selector === 'script[type="application/ld+json"]') {
        return structured.map(value => ({ textContent: JSON.stringify(value) }));
      }
      if (selector.startsWith('.Result__body .Products .Notice,')) return notices;
      if (selector.startsWith('.Result__body .Notice,')) return signInPrompts;
      if (selector.startsWith('header a[href]')) return accountLinks;
      if (selector === 'a[href*="/auction/"]') return relatedLinks;
      if (selector === '.Result__body .Products__items .Product') return legacyCards;
      return selector.endsWith(' [data-grid-item-title]') ? cards : [];
    },
  };
  const sample = {
    url: sampleURL,
    kind,
    expected,
    matchesTask,
    includeResults,
    requiresYahooLogin,
    previousList,
    listSalt,
    previousSortProbe,
  };
  const performance = { getEntriesByType: type => type === 'navigation' ? navigation : resources };
  const read = runInNewContext(script, {
    document, performance, location: { href: current }, URL, pageData, getComputedStyle: () => ({ visibility: 'visible' }),
    fetch: () => { throw new Error('Read-only diagnostics must not send requests'); },
  });
  const reply = read(limit, sample, 'YAHOO');
  const result = JSON.parse(reply);
  if (result.status !== 'ready') assert.doesNotMatch(reply, /https:|private-example|Sample123|テスト商品|pageUrl|items/);
  return result;
}

test('Yahoo drops only photos that exceed the combined payload budget', () => {
  const image = 'https://auc-pctr.c.yimg.jp/sample.jpg?size=' + '1'.repeat(600);
  const photo = { currentSrc: image, getAttribute: () => null };
  const options = {
    kind: 'search-readiness', includeResults: true,
    inlineScripts: [yahooNextState(yahooListing(['Sample123', 'Sample456']))],
    cards: [
      yahooTitle('/jp/auction/Sample123', '100円', '200円', '', photo),
      yahooTitle('/jp/auction/Sample456', '101円', '201円', '', photo),
    ],
  };
  const full = JSON.parse(inspectYahoo(options).payload);
  const expected = { ...full, items: [full.items[0], { ...full.items[1], image: '' }] };
  const limit = JSON.stringify(expected).length;
  assert.deepEqual(inspectYahoo({ ...options, limit, includeResults: false }), { status: 'ready' });
  const compact = inspectYahoo({ ...options, limit });
  assert.equal(compact.status, 'ready');
  assert.equal(compact.report.payloadChars, limit);
  assert.deepEqual(JSON.parse(compact.payload), expected);
  const required = { ...full, items: full.items.map(item => ({ ...item, image: '' })) };
  assert.equal(inspectYahoo({ ...options, limit: JSON.stringify(required).length - 1 }).status, 'too-large');
});

test('Yahoo applies the server title length limit without truncating the title', () => {
  const options = {
    kind: 'search-readiness', includeResults: true,
    inlineScripts: [yahooNextState(yahooListing())],
  };
  const name = '🌸'.repeat(255);
  const ready = inspectYahoo({ ...options, cards: [{ ...yahooTitle(), textContent: name }] });
  assert.equal(ready.status, 'ready');
  assert.equal(JSON.parse(ready.payload).items[0].name, name);
  const invalid = inspectYahoo({ ...options, cards: [{ ...yahooTitle(), textContent: name + '花' }] });
  assert.equal(invalid.status, 'invalid-cards');
  assert.equal(invalid.report.invalidNames, 1);
  assert.equal(invalid.payload, undefined);
});

test('Yahoo read-only checks distinguish document navigation from candidate requests and missing fields', () => {
  const result = inspectYahoo({
    current: 'https://auctions.yahoo.co.jp/search/search/private-example/0?b=1&n=50',
    navigation: [{ name: yahooPageURL + '&s1=new&o1=d&va=private-example', redirectCount: 1 }],
    resources: [
      { name: yahooPageURL + '&s1=featured&o1=d', initiatorType: 'fetch' },
      { name: 'https://auctions.yahoo.co.jp/some-api', initiatorType: 'xmlhttprequest' },
      { name: 'https://example.test/search/search?s1=new&o1=d', initiatorType: 'fetch' },
      { name: yahooPageURL, initiatorType: 'img' },
    ],
  });
  assert.equal(result.status, 'yahoo-result-state');
  assert.deepEqual(result.payload, {
    visibleResults: true,
    emptyState: 'unknown',
    appliedListing: missingYahooApplied,
    cardTiming: { visible: 1, usable: 0, stDescendingInversions: 0, stTies: 0,
      endAscendingInversions: 0, endTies: 0, legacyCompared: 0, legacyMismatches: 0 },
    inlineJSON: 0,
    structuredList: 'missing',
    pageData: { association: 'missing' },
    navigation: { sort: 'match', va: 'match', address: 'different', redirects: 1 },
    request: { sort: 'conflict', va: 'missing' },
    sameSiteRequests: 2,
    searchRequests: 1,
  });
});

test('Yahoo read-only checks do not select a request from multiple candidates', () => {
  const result = inspectYahoo({
    navigation: [{ name: yahooPageURL }],
    resources: [
      { name: yahooPageURL + '&s1=new&o1=d', initiatorType: 'fetch' },
      { name: yahooPageURL + '&s1=featured&o1=d', initiatorType: 'xmlhttprequest' },
    ],
  });
  assert.deepEqual(result.payload, {
    visibleResults: true,
    emptyState: 'unknown',
    appliedListing: missingYahooApplied,
    cardTiming: { visible: 1, usable: 0, stDescendingInversions: 0, stTies: 0,
      endAscendingInversions: 0, endTies: 0, legacyCompared: 0, legacyMismatches: 0 },
    inlineJSON: 0,
    structuredList: 'missing',
    pageData: { association: 'missing' },
    navigation: { sort: 'missing', va: 'missing', address: 'same' },
    sameSiteRequests: 2,
    searchRequests: 2,
  });
  const malformed = inspectYahoo({ navigation: [{ name: yahooPageURL + '&va=%ZZ' }] });
  assert.equal(malformed.payload.navigation.va, 'unknown');
  const duplicate = inspectYahoo({ navigation: [{ name: yahooPageURL + '&va=private-example&v%61=private-example' }] });
  assert.equal(duplicate.payload.navigation.va, 'conflict');
});

test('Yahoo read-only checks require the loaded page and visible results and keep the verification gate', () => {
  const navigation = [{ name: yahooPageURL + '&s1=new&o1=d' }];
  assert.equal(inspectYahoo({ navigation, blocked: true }).status, 'verification');
  assert.equal(inspectYahoo({ navigation, sampleURL: yahooPageURL + '&b=51' }).status, 'sample-page-changed');
  assert.equal(inspectYahoo({ navigation, readyState: 'loading' }).status, 'sample-loading');
  assert.equal(inspectYahoo({ navigation, current: 'https://example.test/search/search' }).status, 'sample-miss');
  assert.deepEqual(inspectYahoo({ navigation, cards: [] }).payload, {
    visibleResults: false, emptyState: 'unknown', appliedListing: missingYahooApplied,
    navigation: { sort: 'match', va: 'missing', address: 'different' },
  });
});

test('Yahoo preparation catches a visible login gate and requires current applied results', () => {
  const options = { inlineScripts: [yahooNextState(yahooListing())], kind: 'search-readiness' };
  const login = node('アダルト商品は Yahoo! JAPAN ID でログインしてください。');
  assert.equal(inspectYahoo({ ...options, signInPrompts: [login] }).status, 'login');
  assert.equal(inspectYahoo({ ...options, matchesTask: false }).status, 'sample-page-changed');
  assert.notEqual(inspectYahoo({ ...options, inlineScripts: [] }).status, 'ready');
  const ready = inspectYahoo({ ...options, signInPrompts: [node(login.textContent, false)] });
  assert.deepEqual(ready, { status: 'ready' });
  assert.equal(inspectYahoo({ ...options, signInPrompts: [login], kind: 'search-readiness', includeResults: true }).status, 'login');
});

test('a Yahoo account log-in link blocks adult categories without blocking ordinary verified results', () => {
  const accountLinks = [{ ...node('ログイン'), getAttribute: () => 'https://login.yahoo.co.jp/config/login' }];
  const options = { inlineScripts: [yahooNextState(yahooListing())], kind: 'search-readiness', accountLinks };
  assert.deepEqual(inspectYahoo(options), { status: 'ready' });
  assert.equal(inspectYahoo({ ...options, requiresYahooLogin: true }).status, 'login');
  assert.equal(inspectYahoo({ ...options, requiresYahooLogin: true, kind: 'search-readiness', includeResults: true }).status, 'login');
  const external = [{ ...node('ログイン'), getAttribute: () => 'https://other.invalid/config/login' }];
  assert.deepEqual(inspectYahoo({ ...options, requiresYahooLogin: true, accountLinks: external }), { status: 'ready' });
});

test('Yahoo requires an official zero notice without fallback or related auctions', () => {
  const exact = '条件に一致する商品は見つかりませんでした。';
  const fallback = '一致する商品はありません。キーワードの一部を利用した結果を表示しています。';
  const sample = (messages, options = {}) => inspectYahoo({ cards: [], notices: messages.map(text => node(text)), ...options });
  const address = yahooPageURL + '&s1=new&o1=d&va=private-example';
  assert.deepEqual(sample([exact], { current: address, navigation: [{ name: address, redirectCount: 0 }] }).payload, {
    visibleResults: false, emptyState: 'exact', appliedListing: missingYahooApplied,
    navigation: { sort: 'match', va: 'match', address: 'same', redirects: 0 },
  });
  assert.equal(sample([exact, fallback]).payload.emptyState, 'fallback');
  assert.equal(sample([fallback]).payload.emptyState, 'fallback');
  assert.equal(sample([exact], { cards: [yahooTitle()] }).payload.emptyState, 'unknown');
  const related = { ...node('Other auction'), getAttribute: () => '/jp/auction/Unlisted' };
  assert.equal(sample([exact], { relatedLinks: [related] }).payload.emptyState, 'unknown');
  assert.equal(sample(['Loading'], { notices: [node(exact, false)] }).payload.emptyState, 'unknown');
  assert.equal(sample([exact], { blocked: true }).status, 'verification');
});

test('Yahoo capture requires an applied ordinary listing bound to complete visible order', () => {
  const ids = ['Sample123', 'Sample124'];
  const cards = ids.map(id => yahooTitle('/jp/auction/' + id));
  const listing = yahooListing(['HiddenOne', ids[0], 'HiddenTwo', ids[1]]);
  const inlineScripts = [yahooNextState(listing, yahooListing([...ids].reverse()))];
  const diagnostic = inspectYahoo({ cards, inlineScripts }).payload.appliedListing;
  assert.deepEqual(diagnostic, {
    sort: 'match', query: 'match', mode: 'newest', association: 'projected', sourceRows: 4, state: 'verified', reason: 'ok',
  });
  const captured = inspectYahoo({ cards, inlineScripts, kind: 'search-readiness', includeResults: true });
  assert.equal(captured.status, 'ready');
  assert.equal(captured.report.yahooApplied, true);
  assert.deepEqual(JSON.parse(captured.payload).items.map(item => item.href.split('/').pop()), ids);
  assert.equal(inspectYahoo({ cards, inlineScripts, kind: 'search-readiness', includeResults: true, sampleURL: yahooPageURL + '&b=51' }).status,
    'sample-page-changed');
  assert.equal(inspectYahoo({ cards, inlineScripts, kind: 'search-readiness', includeResults: true, readyState: 'loading' }).status, 'sample-loading');
  assert.equal(inspectYahoo({ cards, inlineScripts, kind: 'search-readiness', includeResults: true, blocked: true }).status, 'verification');
});

test('Yahoo refuses stale, ambiguous, featured, and request echo candidates', () => {
  const ids = ['Sample123', 'Sample124'];
  const cards = ids.map(id => yahooTitle('/jp/auction/' + id));
  const sample = (listing, options = {}, featured) =>
    inspectYahoo({ cards, inlineScripts: [yahooNextState(listing, featured)], kind: 'search-readiness', includeResults: true, ...options });
  const changed = (metadata, rows = ids) => {
    const listing = yahooListing(rows);
    return { ...listing, metadata: { ...listing.metadata, ...metadata } };
  };
  const rejected = [
    [sample(undefined, {}, yahooListing(ids)), 'missing-state'],
    [sample(changed({ sort: '-RANKING' }), {}, yahooListing(ids)), 'sort'],
    [sample(changed({ sort: undefined })), 'sort'],
    [sample(changed({ request: { query: 'StaleQuery' } })), 'query'],
    [sample(changed({ request: {} })), 'query'],
    [sample(changed({ searchEngineStatus: '403' })), 'metadata'],
    [sample(changed({ limit: 100 })), 'metadata'],
    [sample({ ...yahooListing(ids), isFetching: true }), 'loading'],
    [sample(yahooListing([...ids].reverse())), 'list'],
    [sample(yahooListing([ids[0], 'StaleListing'])), 'list'],
    [sample(yahooListing([...ids, ids[1]])), 'list'],
    [sample(yahooListing([...ids, 123])), 'list'],
    [sample(yahooListing(ids), { expected: { ...yahooCaptureExpected, va: 'AlternateQuery' } }), 'task-condition'],
  ];
  for (const [result, reason] of rejected) {
    assert.equal(result.status, 'yahoo-applied-' + reason);
    assert.equal(result.payload, undefined);
    assert.equal(result.report.yahooApplied, undefined);
    assert.doesNotMatch(JSON.stringify(result), /StaleQuery|AlternateQuery|StaleListing|Sample12/);
  }
  const duplicateState = yahooNextState(yahooListing(ids));
  assert.equal(sample(undefined, { inlineScripts: [duplicateState, duplicateState] }).status, 'yahoo-applied-missing-state');
  const unrelatedPage = { ...duplicateState, textContent: duplicateState.textContent.replace('/search/search/[[...params]]', '/other') };
  assert.equal(sample(undefined, { inlineScripts: [unrelatedPage] }).status, 'yahoo-applied-missing-state');
  for (const [sort, mode] of [['-RANKING', 'recommended'], ['+END_TIME', 'ending-soon']]) {
    const diagnostic = inspectYahoo({ cards, inlineScripts: [yahooNextState(changed({ sort }))] }).payload.appliedListing;
    assert.equal(diagnostic.mode, mode);
    assert.equal(diagnostic.state, 'rejected');
    assert.equal(diagnostic.reason, 'sort');
    const reordered = inspectYahoo({ cards, inlineScripts: [yahooNextState(changed({ sort }, [...ids].reverse()))] });
    assert.equal(reordered.payload.appliedListing.mode, 'unknown');
  }
});

test('Yahoo capture accepts zero only with matching empty ordinary metadata and exact official notice', () => {
  const exact = node('条件に一致する商品は見つかりませんでした。');
  const fallback = node('一致する商品はありません。キーワードの一部を利用した結果を表示しています。');
  const inlineScripts = [yahooNextState(yahooListing([]))];
  const sample = options => inspectYahoo({ cards: [], inlineScripts, kind: 'search-readiness', includeResults: true, ...options });
  const empty = sample({ notices: [exact] });
  assert.equal(empty.status, 'ready');
  assert.equal(empty.report.yahooApplied, true);
  assert.deepEqual(JSON.parse(empty.payload).items, []);
  assert.equal(sample({}).status, 'yahoo-applied-empty-unverified');
  assert.equal(sample({ notices: [fallback] }).status, 'yahoo-applied-empty-unverified');
  assert.equal(sample({ notices: [exact], inlineScripts: [yahooNextState(yahooListing())] }).status, 'yahoo-applied-empty-unverified');
  assert.equal(sample({ notices: [exact], cards: [yahooTitle()], inlineScripts: [yahooNextState(yahooListing())] }).status,
    'yahoo-applied-list');
});

test('Yahoo estimates time ordering only from unique visible cards with matching telemetry', () => {
  const title = (id, tracking, href = '/jp/auction/' + id) => yahooTitle(href, undefined, undefined, tracking);
  const cards = [
    title('Sample123', 'cid:Sample123;st:1750000002;end:1750000020'),
    title('Sample124', 'cid:Sample124;st:1750000002;end:1750000021'),
    title('Sample125', 'cid:Sample125;st:1750000003;end:1750000020'),
    title('DuplicateTime', 'cid:DuplicateTime;st:1750000009;st:1750000009;end:1750000020'),
    title('DuplicateId', 'cid:DuplicateId;cid:DuplicateId;st:1750000009;end:1750000020'),
    title('BadCid', 'cid:Another;st:1750000009;end:1750000020'),
    title('BadEnd', 'cid:BadEnd;st:1750000009;end:1750000009'),
    title('Overflow', 'cid:Overflow;st:1750000009;end:9999999999'),
    title('External', 'cid:External;st:1750000009;end:1750000020', 'https://example.test/jp/auction/External'),
    title('Repeated', 'cid:Repeated;st:1750000009;end:1750000020'),
    title('Repeated', 'cid:Repeated;st:1750000009;end:1750000020'),
  ];
  const { payload } = inspectYahoo({ cards });
  assert.deepEqual(payload.cardTiming, {
    visible: 11, usable: 3, stDescendingInversions: 2, stTies: 1,
    endAscendingInversions: 1, endTies: 1, legacyCompared: 0, legacyMismatches: 0,
  });
  assert.doesNotMatch(JSON.stringify(payload), /17500000|Repeated|BadCid|Duplicate/);
});

test('Yahoo checks a legacy card end time against its matching bonus marker', () => {
  const legacy = (id, bonusEnd) => {
    const title = { getAttribute: key => ({
      href: '/jp/auction/' + id,
      'data-cl-params': 'cid:' + id + ';st:1750000002;end:1750000020',
    })[key] ?? null };
    const bonus = { getAttribute: key => ({
      'data-auction-id': id, 'data-auction-endtime': bonusEnd,
    })[key] ?? null };
    return { ...node('Legacy result'), querySelector: () => title, querySelectorAll: () => [bonus] };
  };
  const { payload } = inspectYahoo({ cards: [], legacyCards: [legacy('LegacyOne', '1750000020'), legacy('LegacyTwo', '1750000021')] });
  assert.deepEqual(payload.cardTiming, {
    visible: 2, usable: 1, stDescendingInversions: 0, stTies: 0,
    endAscendingInversions: 0, endTies: 0, legacyCompared: 2, legacyMismatches: 1,
  });
});

test('Yahoo only associates structured result data with the same ordered auction list', () => {
  const first = '/jp/auction/Sample123';
  const second = '/jp/auction/SecondItem';
  const third = '/jp/auction/DifferentItem';
  const cards = [yahooTitle(first), yahooTitle(second)];
  const list = (paths, type = 'ItemList') => ({
    '@context': 'https://schema.org', '@type': type,
    itemListElement: paths.map((url, index) => ({ '@type': 'ListItem', position: index + 1, item: { url } })),
  });
  assert.equal(inspectYahoo({ cards, structured: [list([first, second])] }).payload.structuredList, 'match');
  assert.equal(inspectYahoo({ cards, structured: [list([first, second], 'BreadcrumbList')] }).payload.structuredList, 'missing');
  assert.equal(inspectYahoo({ cards, structured: [list([first, third])] }).payload.structuredList, 'conflict');
  assert.equal(inspectYahoo({ cards, structured: [list([second, first])] }).payload.structuredList, 'conflict');
});

test('Yahoo compares tracking summary rows and reports candidate fields without returning original values', () => {
  const ids = ['Sample123', 'Sample124', 'Sample125', 'Sample126'];
  const cards = ids.map(id => yahooTitle('/jp/auction/' + id));
  const sample = (rows, navigation) => inspectYahoo({
    cards, pageData: { items: rows.map(productID => ({ productID })), navigation },
  }).payload.pageData;
  // The historical pageData shape covered only selected visible rows and lacked applied parameters.
  assert.deepEqual(sample(ids.slice(1), { keyword: 'private-example' }), {
    association: 'partial', keyword: 'match', sort: 'missing', va: 'missing',
  });
  assert.deepEqual(sample(ids, { keyword: 'private-example', s1: 'new', o1: 'd', va: 'different-keyword' }), {
    association: 'all', keyword: 'match', sort: 'match', va: 'conflict',
  });
  assert.deepEqual(sample([...ids].reverse(), { keyword: 'private-example', s1: 'new', o1: 'd' }), {
    association: 'conflict',
  });
  assert.deepEqual(sample([ids[0], 'StaleAuction'], { keyword: 'private-example' }), { association: 'conflict' });
  const repeated = inspectYahoo({
    cards: [...cards, cards[0]],
    pageData: { items: ids.slice(1).map(productID => ({ productID })), navigation: { keyword: 'private-example' } },
  }).payload;
  assert.equal(repeated.pageData.association, 'partial');
  assert.equal(repeated.listFingerprint, undefined);
});

test('Yahoo checks an inline JSON candidate against the complete ordered list', () => {
  const ids = ['Sample123', 'Sample124', 'Sample125'];
  const cards = ids.map(id => yahooTitle('/jp/auction/' + id));
  const items = ids.map(productID => ({ productID, value: 'private-opaque-json-value' }));
  const searchParams = { s1: 'new', o1: 'd', va: 'private-example' };
  const sample = data => {
    const payload = inspectYahoo({ cards, inlineScripts: [{ id: '__NEXT_DATA__', textContent: JSON.stringify(data) }] }).payload;
    assert.doesNotMatch(JSON.stringify(payload), /private-opaque|Sample12/);
    return payload.inlineState;
  };
  const inPageProps = pageProps => sample({ props: { pageProps } });
  assert.deepEqual(inPageProps({ result: { items, searchParams } }), {
    marker: 'next', scan: 'complete', association: 'ordered',
    fields: ['s1', 'o1', 'va', 'searchParams'], conditions: 'present', sort: 'match', va: 'match',
    rootQueryFields: [], pagePropsFields: ['s1', 'o1', 'va', 'searchParams'], pagePropsCovered: 3, pagePropsTotal: 3,
    comparedArrays: 1, oversizedArrays: 0,
    sortProbe: { state: 'missing' },
  });
  const different = inPageProps({ result: { items, searchParams: { ...searchParams, o1: 'a' } } });
  assert.equal(different.sort, 'conflict');
  assert.equal(inPageProps({ result: { items: items.slice(1), searchParams } }).association, 'partial');
  assert.equal(inPageProps({ result: { items: [...items].reverse(), searchParams } }).association, 'reordered');
  assert.equal(sample({ props: { pageProps: { result: { items } } }, query: searchParams }).conditions, 'missing');
  assert.equal(inPageProps({ result: { items, searchParams, params: searchParams } }).conditions, 'ambiguous');
  assert.equal(inPageProps({ result: { items, searchParams }, other: { items } }).association, 'ambiguous');
});

test('Yahoo distinguishes Next route fields, result state, and unbound index coverage', () => {
  const ids = ['Sample123', 'Sample124', 'Sample125'];
  const cards = ids.map(id => yahooTitle('/jp/auction/' + id));
  const parameters = { s1: 'new', o1: 'd', va: 'private-example' };
  const sample = (query, pageProps) => {
    const textContent = JSON.stringify({ query, props: { pageProps } });
    const result = inspectYahoo({ cards, inlineScripts: [{ id: '__NEXT_DATA__', textContent }] });
    assert.doesNotMatch(JSON.stringify(result), /Sample12|cache-key-disallowed|secret-payload/);
    return result.payload.inlineState;
  };
  const routeOnly = sample({ ...parameters, items: ids });
  assert.deepEqual(routeOnly.rootQueryFields, ['s1', 'o1', 'va']);
  assert.deepEqual(routeOnly.pagePropsFields, []);
  assert.equal(routeOnly.pagePropsCovered, 0);
  assert.equal(routeOnly.association, 'none');
  assert.equal(routeOnly.conditions, undefined);

  const items = [
    { summary: { auctionId: ids[0], extra: [{ url: '/jp/auction/' + ids[0] }] } },
    { target: { href: 'https://auctions.yahoo.co.jp/jp/auction/' + ids[1] } },
    { row: { href: '/jp/auction/' + ids[2], title: 'secret-payload' } },
  ];
  const matched = sample(parameters, { results: { items, conditions: parameters } });
  assert.deepEqual(matched.pagePropsFields, ['s1', 'o1', 'va']);
  assert.equal(matched.pagePropsCovered, 3);
  assert.equal(matched.pagePropsTotal, 3);
  assert.equal(matched.association, 'ordered');
  assert.equal(matched.sort, 'match');

  const index = sample(parameters, { entries: {
    ['Auction:' + ids[0]]: {},
    ['/jp/auction/' + ids[1]]: {},
    [ids[2]]: {},
    'cache-key-disallowed': {},
  } });
  assert.equal(index.pagePropsCovered, 3);
  assert.equal(index.association, 'none');
  assert.equal(index.conditions, undefined);

  const ambiguous = sample(parameters, { results: {
    items: [{ ...items[0], sibling: { productID: ids[1] } }, ...items.slice(1)],
    conditions: parameters,
  } });
  assert.equal(ambiguous.association, 'none');
  assert.equal(ambiguous.conditions, undefined);
  const stale = sample(parameters, { results: {
    items: [{ ...items[0], target: { href: '/jp/auction/StaleAuction' } }, ...items.slice(1)],
    conditions: parameters,
  } });
  assert.equal(stale.association, 'none');
  assert.equal(stale.conditions, undefined);
});

test('Yahoo compares the visible order within a longer Next result array with explicit ID references', () => {
  const ids = ['Sample123', 'Sample124', 'Sample125'];
  const cards = ids.map(id => yahooTitle('/jp/auction/' + id));
  const conditions = { s1: 'new', o1: 'd', va: 'private-example' };
  const sample = pageProps => {
    const textContent = JSON.stringify({ props: { pageProps } });
    const result = inspectYahoo({ cards, inlineScripts: [{ id: '__NEXT_DATA__', textContent }] });
    assert.doesNotMatch(JSON.stringify(result), /Sample12|ExtraListing|PrivateLabel/);
    return result.payload.inlineState;
  };
  const items = [
    { message: 'PrivateLabel' },
    { nested: { __ref: 'Auction:' + ids[0] } },
    'Product:ExtraListing',
    { target: { href: '/jp/auction/' + ids[1] } },
    'Listing:' + ids[2],
  ];
  const matched = sample({ result: { items, conditions, sort: { value: 'PrivateLabel' } } });
  assert.equal(matched.association, 'projected');
  assert.equal(matched.sourceArrayTotal, 5);
  assert.equal(matched.pagePropsCovered, 3);
  assert.equal(matched.comparedArrays, 1);
  assert.equal(matched.oversizedArrays, 0);
  assert.equal(matched.conditions, 'present');
  assert.equal(matched.sort, 'match');
  assert.equal(matched.sourceSort, 'object');

  const exact = ids.map(id => 'Auction:' + id);
  const ambiguous = sample({ result: { items, conditions }, another: { items: exact } });
  assert.equal(ambiguous.association, 'ambiguous');
  assert.equal(ambiguous.sourceArrayTotal, undefined);
  assert.equal(ambiguous.conditions, undefined);

  assert.equal(sample({ result: { items: [...items].reverse(), conditions } }).association, 'reordered');
  for (const invalid of [
    [...items, 'Item:' + ids[0]],
    [...items, { auctionID: 'ExtraListing' }],
    [...items.slice(0, 4), { auctionId: ids[2], wrong: 'Auction:ExtraListing' }],
  ]) {
    const rejected = sample({ result: { items: invalid, conditions } });
    assert.equal(rejected.association, 'none');
    assert.equal(rejected.sourceArrayTotal, undefined);
    assert.equal(rejected.conditions, undefined);
  }

  const oversized = sample({ result: { items: [...items, ...Array(236).fill(null)], conditions } });
  assert.equal(oversized.association, 'none');
  assert.equal(oversized.sourceArrayTotal, undefined);
  assert.equal(oversized.comparedArrays, 0);
  assert.equal(oversized.oversizedArrays, 1);
});

test('Yahoo bounds inline parsing and ignores opaque identifiers in the report', () => {
  const sample = textContent => inspectYahoo({
    inlineScripts: [{ id: 'private-example-script-name', textContent }],
  }).payload.inlineState;
  assert.deepEqual(sample('{broken'), { marker: 'other', scan: 'invalid' });
  assert.deepEqual(sample(' '.repeat(512001)), { marker: 'other', scan: 'limited' });
  const deep = sample('{"child":'.repeat(14) + '{}' + '}'.repeat(14));
  assert.equal(deep.scan, 'limited');
  assert.equal(deep.association, undefined);
});

test('Yahoo compares nearest Next sort state only at the same structural location', () => {
  const ids = ['Sample123', 'Sample124', 'Sample125'];
  const cards = ids.map(id => yahooTitle('/jp/auction/' + id));
  const items = ['Auction:Unlisted', ...ids.map(auctionId => ({ auctionId }))];
  const listSalt = '00000000-0000-0000-0000-000000000000';
  const sample = (pageProps, previousSortProbe) => {
    const data = { sort: 'OutsideSecret', query: { sort: 'QuerySecret' }, props: { pageProps } };
    const inlineScripts = [{ id: '__NEXT_DATA__', textContent: JSON.stringify(data) }];
    const payload = inspectYahoo({ cards, inlineScripts, listSalt, previousSortProbe }).payload;
    assert.doesNotMatch(JSON.stringify(payload), /Sample12|OutsideSecret|QuerySecret|SecretMode|SecretContainer|SecretKey/);
    return payload.inlineState;
  };
  const shape = (sort, group = 'SecretContainer') => ({
    [group]: { searchParams: { sort }, result: { items } },
  });
  const first = sample(shape({ SecretKey: 'SecretMode', order: 1 }));
  assert.equal(first.association, 'projected');
  assert.equal(first.sourceSort, undefined);
  assert.equal(first.sortProbe.state, 'observed');
  assert.equal(first.sortProbe.depth, 1);
  assert.equal(first.sortProbe.kind, 'object');
  assert.equal(first.sortProbe.comparison, 'first');
  assert.match(first.sortProbe.location, /^[a-f0-9]{8}$/);
  assert.match(first.sortProbe.fingerprint, /^[a-f0-9]{8}$/);
  const same = sample(shape({ order: 1, SecretKey: 'SecretMode' }), first.sortProbe).sortProbe;
  assert.equal(same.comparison, 'same');
  const switched = sample(shape({ order: 2, SecretKey: 'SecretMode' }), first.sortProbe).sortProbe;
  assert.equal(switched.comparison, 'changed');
  assert.equal(switched.location, first.sortProbe.location);
  assert.notEqual(switched.fingerprint, first.sortProbe.fingerprint);
  const moved = sample(shape({ order: 1, SecretKey: 'SecretMode' }, 'otherGroup'), first.sortProbe).sortProbe;
  assert.equal(moved.comparison, 'location-changed');
  assert.equal(moved.fingerprint, first.sortProbe.fingerprint);

  const nearest = sample({ results: { items, sort: null }, sort: 'HigherSecret' }).sortProbe;
  assert.equal(nearest.depth, 0);
  assert.equal(nearest.kind, 'null');
  const ambiguity = sample({
    result: { items, sort: 1, params: { sort: 1 } },
    sort: 'HigherSecret',
  }).sortProbe;
  assert.deepEqual(ambiguity, { state: 'ambiguous', depth: 0 });
  assert.deepEqual(sample({ result: { items } }).sortProbe, { state: 'missing' });
  assert.deepEqual(sample({ result: { items, sort: 'x'.repeat(4097) } }).sortProbe, {
    state: 'limited', depth: 0, kind: 'string',
  });

  let beyond = { items };
  for (let i = 0; i < 5; i++) beyond = { beyond };
  beyond.sort = 'HigherSecret';
  assert.deepEqual(sample(beyond).sortProbe, { state: 'limited' });
  assert.equal(sample({ results: { items, sort: 1 }, competing: { items, sort: 1 } }).sortProbe, undefined);
});

test('Yahoo keeps a matching sort request separate from a list that has not changed after switching', () => {
  const first = '/jp/auction/Sample123';
  const second = '/jp/auction/SecondItem';
  const cards = [yahooTitle(first), yahooTitle(second)];
  const listSalt = '00000000-0000-0000-0000-000000000000';
  const before = inspectYahoo({ cards, listSalt });
  assert.equal(before.payload.listComparison, 'first');

  const current = yahooPageURL + '&s1=new&o1=d&va=private-example';
  const sample = { current, navigation: [{ name: current }], listSalt, previousList: before.payload.listFingerprint };
  const after = inspectYahoo({ ...sample, cards });
  assert.equal(after.payload.navigation.sort, 'match');
  assert.equal(after.payload.listComparison, 'same');
  assert.equal(after.payload.structuredList, 'missing');
  assert.equal(inspectYahoo({ ...sample, cards: [...cards].reverse() }).payload.listComparison, 'changed');
});

test('Yahoo replays the 0.3.15 phone sort round trip without treating navigation as applied conditions', () => {
  // The phone showed newest → shortest remaining time → newest on page 1.
  // Synthetic cards reproduce the observed order change and restoration without retaining the listings.
  const route = 'https://auctions.yahoo.co.jp/search/search/private-example/0?b=1&n=50';
  const newest = route + '&va=private-example';
  const resources = Array.from({ length: 5 }, (_, i) => ({
    name: 'https://auctions.yahoo.co.jp/fixture-request-' + i,
    initiatorType: 'fetch',
  }));
  const listSalt = '00000000-0000-0000-0000-000000000000';
  const first = ['Sample123', 'Sample124', 'Sample125'].map(id => yahooTitle('/jp/auction/' + id));
  const alternate = ['Sample126', 'Sample127', 'Sample128'].map(id => yahooTitle('/jp/auction/' + id));
  const sample = (current, cards, previousList) => inspectYahoo({
    current, cards, previousList, listSalt, resources, navigation: [{ name: current }],
  }).payload;
  const initial = sample(newest, first);
  const switched = sample(route, alternate, initial.listFingerprint);
  const restored = sample(route, first, switched.listFingerprint);

  assert.deepEqual([initial, switched, restored].map(state => [
    state.listComparison, state.navigation.sort, state.navigation.va,
    state.sameSiteRequests, state.searchRequests, state.structuredList,
  ]), [
    ['first', 'missing', 'match', 5, 0, 'missing'],
    ['changed', 'missing', 'missing', 5, 0, 'missing'],
    ['changed', 'missing', 'missing', 5, 0, 'missing'],
  ]);
  assert.equal(restored.listFingerprint, initial.listFingerprint);
});

function extractMarketplace(site, href, document, sample = null) {
  const read = runInNewContext(script, {
    document: { title: 'Search results', readyState: 'complete', ...document }, location: { href }, URL,
    getComputedStyle: () => ({ visibility: 'visible' }),
  });
  return JSON.parse(read(150_000, sample, site));
}

test('Yahoo confirms an adult task session only on the account page with an account control', () => {
  const my = 'https://auctions.yahoo.co.jp/my';
  const roleLink = (href, shown = true) => ({ ...node('', shown), getAttribute: () => href });
  const read = (url, links) => extractMarketplace('YAHOO', url, {
    querySelectorAll: selector => selector === 'a[href]' ? links : [],
  }, { url, kind: 'yahoo-account-readiness' });
  assert.deepEqual(read(my, [roleLink('/my/bidding')]), { status: 'ready' });
  assert.deepEqual(read(my, [roleLink('https://login.yahoo.co.jp/config/login?.logout=1')]), { status: 'ready' });
  assert.deepEqual(read(my, [
    roleLink('https://login.yahoo.co.jp/config/login?.done=logout'), roleLink('/my/bidding', false),
  ]), { status: 'auth-unconfirmed' });
  assert.deepEqual(read(yahooPageURL, [roleLink('/my/bidding')]), { status: 'sample-miss' });
});

test('Surugaya preparation rejects Cloudflare even with a matching URL and recognises an official empty page', () => {
  const sample = { url: pageURL, kind: 'search-readiness', matchesTask: true };
  const read = (challenge, notices, cards = [], options = {}) => extractMarketplace('SURUGAYA', pageURL, {
    querySelector: () => null,
    querySelectorAll: selector => selector.startsWith('#challenge-form') ? challenge :
      selector.startsWith('#search_header') ? notices : selector === '#search_result .item_box .item' ? cards : [],
  }, { ...sample, ...options });
  assert.equal(read([node('', false)], [node('該当件数：０件')]).status, 'verification');
  assert.equal(read([], []).status, 'no-cards');
  assert.equal(read([], [], [card('Unmatched product', '/not-a-product')]).status, 'invalid-cards');
  assert.deepEqual(read([], [], [card('Valid item')]), { status: 'ready' });
  assert.deepEqual(read([], [node('該当件数：０件')]), { status: 'ready' });

  const capture = { includeResults: true };
  assert.equal(read([node('', false)], [], [card('Valid item')], capture).payload, undefined);
  assert.equal(read([], [], [card('Valid item')], { ...capture, matchesTask: false }).status, 'sample-page-changed');
  const confirmed = read([], [], [card('Valid item')], capture);
  assert.equal(confirmed.status, 'ready');
  assert.equal(JSON.parse(confirmed.payload).items[0].name, 'Valid item');
  assert.deepEqual(JSON.parse(read([], [node('該当件数：０件')], [], capture).payload).items, []);
});

test('Mercari keeps the item and sold status when the card shows a non-yen currency', () => {
  const card = {
    querySelector: selector => ({
      '.merPrice': node('₩1,000'),
      '.number': node('1,000'),
      '[data-testid="thumbnail-item-name"]': node('Sample item'),
      '[data-testid="item-tile-sticker"]': node('SOLD'),
    })[selector] ?? null,
  };
  const anchor = { ...node(''), getAttribute: () => '/item/m123',
    closest: selector => selector.startsWith('li') ? card : null };
  const result = extractMarketplace('MERCARI', 'https://jp.mercari.com/search?keyword=figure', {
    querySelectorAll: selector => selector.startsWith('#item-grid li') ? [anchor] : [],
  });
  assert.equal(result.status, 'ready');
  assert.deepEqual(JSON.parse(result.payload).items, [{
    href: 'https://jp.mercari.com/item/m123', status: 'STATUS_SOLD_OUT', name: 'Sample item', price: '', image: '',
  }]);
});

test('Mandarake reports sold-out and confirmation-only cards separately before upload', () => {
  const card = (href, sold = false) => ({
    ...node(''),
    querySelector: selector => ({
      '.title a': { ...node('Sample'), getAttribute: () => href },
      '.soldout': sold ? node('') : null,
      '.price p': node('1,200円'),
    })[selector] ?? null,
  });
  const cards = [card('/order/detailPage/item?itemCode=123'), card('#adult_confirm'),
    card('/order/detailPage/item?itemCode=456', true), card('#adult_confirm', true)];
  const result = extractMarketplace('MANDARAKE', 'https://order.mandarake.co.jp/order/listPage/list?keyword=figure', {
    querySelector: () => node(''),
    querySelectorAll: selector => selector === '.entry .thumlarge .block' ? cards : [],
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.report.skippedCards, 3);
  assert.equal(result.report.skippedSoldOut, 2);
  assert.equal(result.report.skippedAdultConfirmation, 1);
  assert.equal(JSON.parse(result.payload).items.length, 1);
});

function fleaSearch(query = 'figure') {
  const listings = [
    { id: 'z1', itemStatus: 'OPEN', title: 'Visible item', price: 1250 },
    { id: 'z2', itemStatus: 'OPEN', title: 'Hidden item', price: 2000 },
    { id: 'z3', itemStatus: 'SOLD', title: 'Sold item', price: 3000 },
  ];
  const snapshot = {
    page: '/search/[query]',
    props: {
      pageProps: { query, currentPage: 1 },
      initialState: { searchState: { search: {
        searchParams: { query, sort: 'openTime', order: 'DESC', itemStatus: 'open' },
        result: { offset: 0, items: listings, totalResultsAvailable: 3, totalResultsReturned: 3 },
      } } },
    },
  };
  const links = ['z1', 'z2', 'z3', 'recommendation'].map(id => ({
    ...node('', id !== 'z2'), getAttribute: () => `/item/${id}`,
  }));
  return extractMarketplace('YAHOO_FLEAMARKET', 'https://paypayfleamarket.yahoo.co.jp/search/figure', {
    getElementById: id => id === '__NEXT_DATA__' ? node(JSON.stringify(snapshot)) : null,
    querySelectorAll: selector => selector === 'a[href*="/item/"]' ? links : [],
  });
}

test('Yahoo Fleamarket submits visible on-sale search results and ignores recommendations', () => {
  const result = fleaSearch();
  assert.equal(result.status, 'ready');
  assert.equal(result.report.candidates, 3);
  assert.equal(result.report.visibleCards, 2);
  assert.deepEqual(JSON.parse(result.payload).items, [{
    href: 'https://paypayfleamarket.yahoo.co.jp/item/z1', status: 'OPEN', name: 'Visible item', price: '1250', image: '',
  }]);
});

test('Yahoo Fleamarket rejects a search snapshot for a different keyword', () => {
  const result = fleaSearch('previous figure');
  assert.equal(result.status, 'invalid-search-state');
  assert.equal(result.payload, undefined);
});

function xianyuSearch({ page = '1/3', price = '￥12.34', prices = [], abbreviated = false, verification = false,
  mobile = false, href = '/item?id=123&fixture=tracking', titles = ['Search result'], diagnostic = false, readiness = false,
  includeResults = false, sampleURL = 'https://www.goofish.com/search?q=figure' } = {}) {
  const listing = (name, index) => ({
    ...node(''), getAttribute() {
      if (diagnostic) throw new Error('Title length mode must not read item links');
      return prices[index]?.href ?? href;
    },
    querySelector: selector => ({
      '[class*="row1-wrap-title--"]': { getAttribute: () => name },
      '[class*="row3-wrap-price--"]': {
        querySelector: () => node(prices[index]?.text ?? price),
        querySelectorAll: () => abbreviated ? [node('万')] : prices[index]?.unit ? [node(prices[index].unit)] : [],
        textContent: (prices[index]?.prefix ?? '') + (prices[index]?.text ?? price) + (prices[index]?.suffix ?? ''),
      },
    })[selector] ?? null,
  });
  const recommendation = { ...listing('示'.repeat(300)), closest: selector => selector.includes('empty-feed-container') ? {} : null };
  const root = {
    querySelectorAll(selector) {
      if (selector.includes('search-pagination-page-box-active')) return [node(page)];
      const legacyCards = '[class*="feeds-list-container--"] a[class*="feeds-item-wrap--"][href]';
      // The on-device report shows direct children: #content > search-container > list-container > item-wrap.
      const mobileCards = ':scope > div[class*="list-container"] > a[class*="item-wrap"][href]';
      return selector.includes(mobile ? mobileCards : legacyCards) ? [...titles.map(listing), recommendation] : [];
    },
  };
  const rootSelector = mobile ? '#content > div[class*="search-container"]' : '[class*="search-container--"]';
  return extractMarketplace('XIANYU', 'https://www.goofish.com/search?q=figure', {
    querySelector: selector => selector === rootSelector ? root : null,
    querySelectorAll: selector => selector.startsWith('iframe') && verification ? [node('')] : [],
  }, readiness ? { url: sampleURL, kind: 'search-readiness', matchesTask: true, includeResults } :
    diagnostic ? { url: sampleURL, kind: 'xianyu-title-lengths' } : null);
}

test('Xianyu preparation reports login before listing readiness and ignores recommendations', () => {
  const options = { mobile: true, readiness: true };
  assert.equal(xianyuSearch({ ...options, verification: true }).status, 'login');
  assert.equal(xianyuSearch({ ...options, page: '2/3' }).status, 'invalid-search-state');
  assert.equal(xianyuSearch({ ...options, titles: [] }).status, 'no-cards');
  assert.equal(xianyuSearch({ ...options, abbreviated: true }).status, 'invalid-prices');
  assert.deepEqual(xianyuSearch(options), { status: 'ready' });
});

test('Xianyu reads search results without recommendations and converts yuan to fen', () => {
  const result = xianyuSearch();
  assert.equal(result.status, 'ready');
  assert.equal(result.report.candidates, 1);
  assert.deepEqual(JSON.parse(result.payload).items, [{
    href: 'https://www.goofish.com/item?id=123', name: 'Search result', price: '1234', image: '',
  }]);
});

test('Xianyu keeps daily rates distinct from sale prices and ignores adjacent interest counts', () => {
  for (const mobile of [true, false]) {
    const result = xianyuSearch({ mobile, titles: ['日租', '普通', '日租小数', '分开标价'], prices: [
      { text: '￥25/天', suffix: '7人想要' },
      { text: '¥25', suffix: '7人想要' },
      { text: '￥25.15', unit: ' ／ 天 ' },
      { prefix: '￥', text: '25', suffix: ' /天 7人想要', unit: '天' },
    ] });
    assert.equal(result.status, 'ready');
    assert.deepEqual(JSON.parse(result.payload).items.map(i => [i.price, i.priceUnit]),
      [['2500', 'day'], ['2500', undefined], ['2515', 'day'], ['2500', 'day']]);
  }
});

test('Xianyu skips only unreadable cards, including during readiness checks', () => {
  const options = { mobile: true, titles: ['面议', '界'.repeat(632), '缩写', '坏链接', '', '日租', '精度', '月租'],
    prices: [{ text: '面议' }, { text: '￥29.80' }, { text: '1.2', unit: '万' },
      { href: '/item?id=abc' }, {}, { text: '25/天', href: '/item?id=456' }, { text: '1.234' }, { text: '99/月' }] };
  assert.deepEqual(xianyuSearch({ ...options, readiness: true }), { status: 'ready' });
  const result = xianyuSearch({ ...options, readiness: true, includeResults: true });
  assert.equal(result.status, 'ready');
  assert.deepEqual(JSON.parse(result.payload).items.map(i => i.price), ['2980', '2500']);
  assert.equal(result.report.skippedCards, 6);
  assert.equal(result.report.invalidPrices, 4);
  assert.equal(result.report.invalidNames, 1);
  assert.equal(result.report.invalidLinks, 1);
  assert.equal(xianyuSearch({ ...options, titles: ['面议'] }).status, 'invalid-prices');
});

test('Xianyu blocks uploads for another page, ambiguous prices and visible verification', () => {
  for (const [options, status] of [
    [{ page: '2/3' }, 'invalid-search-state'],
    [{ price: '￥1.2', abbreviated: true }, 'invalid-prices'],
    [{ verification: true }, 'verification'],
  ]) {
    const result = xianyuSearch(options);
    assert.equal(result.status, status);
    assert.equal(result.payload, undefined);
  }
});

test('Xianyu captures the WebView card structure reported by the device', () => {
  const result = xianyuSearch({ mobile: true });
  assert.equal(result.status, 'ready');
  assert.equal(result.report.resultContainer, true);
  assert.equal(result.report.candidates, 1);
  assert.deepEqual(JSON.parse(result.payload).items, [{
    href: 'https://www.goofish.com/item?id=123', name: 'Search result', price: '1234', image: '',
  }]);
});

test('Xianyu WebView cards must still have a same-site detail URL with a single ID', () => {
  for (const href of ['https://example.test/item?id=123', '/item?id=123&id=456', '/detail?id=123']) {
    const result = xianyuSearch({ mobile: true, href });
    assert.equal(result.status, 'invalid-cards');
    assert.equal(result.report.invalidLinks, 1);
    assert.equal(result.payload, undefined);
  }
});

test('Xianyu reports a visible site verification gate before inspecting WebView cards', () => {
  const result = xianyuSearch({ mobile: true, verification: true });
  assert.equal(result.status, 'verification');
  assert.equal(result.report.visibleVerificationMarkers, 1);
  assert.equal(result.report.candidates, undefined);
  assert.equal(result.payload, undefined);
});

test('Xianyu title diagnostics return only code-point counts and omit recommendations', () => {
  const result = xianyuSearch({ mobile: true, diagnostic: true, titles: ['🙂'.repeat(255), '示'.repeat(256)] });
  assert.deepEqual(result, { status: 'xianyu-title-lengths', payload: { longestCodePoints: 256, over255: 1 } });
});

test('Xianyu title diagnostics stop for verification, another page, or navigation', () => {
  for (const [options, status] of [
    [{ verification: true }, 'verification'],
    [{ page: '2/3' }, 'invalid-search-state'],
    [{ sampleURL: 'https://www.goofish.com/search?q=other' }, 'sample-page-changed'],
  ]) {
    const result = xianyuSearch({ mobile: true, diagnostic: true, ...options });
    assert.equal(result.status, status);
    assert.equal(result.payload, undefined);
  }
});

function sampleStructure({ href = '/smp/product/detail/X3A.mp4.html?session=private-token#secret-fragment',
  url, title = 'Unrelated product and private keyword', marker, depth = 0, site = 'SURUGAYA' } = {}) {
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
    documentElement: { clientWidth: 1200 },
    elementFromPoint(x, y) { hitTests.push([x, y]); return hit; },
    querySelectorAll(selector) {
      if (selector.startsWith('#challenge-form')) return marker ? [marker] : [];
      if (selector.startsWith('#search_result')) return [];
      if (selector.startsWith('a[href*=')) return Array.from({ length: 24 }, () => link);
      if (selector === 'li.product-row') return Array.from({ length: 24 }, () => row);
      return [link];
    },
  };
  const currentURL = site === 'YAHOO' ? yahooPageURL : pageURL;
  const options = JSON.stringify({ url: url ?? currentURL, x: 0.5, y: 0.25 });
  const reply = runInNewContext(script.trim() + '(150000,' + options + ',' + JSON.stringify(site) + ')', {
    document, location: { href: currentURL }, URL,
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
  assert.equal(reply.payload.viewportWidth, 1200);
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

test('Yahoo structure sample recognizes the auction detail host and masks its auction ID', () => {
  const { reply } = sampleStructure({ site: 'YAHOO', href: 'https://page.auctions.yahoo.co.jp/jp/auction/PrivateID?session=PrivateValue' });
  assert.equal(reply.status, 'structure');
  assert.equal(reply.payload.path, '/jp/auction/{ID}');
  assert.doesNotMatch(JSON.stringify(reply), /PrivateID|PrivateValue/);
});

test('Surugaya resolves alternate title link forms on the official HTTPS site', () => {
  const result = extract({ cards: [
    card('Offer', '//www.suruga-ya.jp/product/other/12345'),
    card('Product', 'product/detail/67890'),
  ] });
  assert.equal(result.status, 'ready');
  assert.deepEqual(JSON.parse(result.payload).items.map(item => item.href), [
    'https://www.suruga-ya.jp/product/other/12345',
    'https://www.suruga-ya.jp/product/detail/67890',
  ]);
  for (const href of ['//example.test/product/other/12345', 'javascript:void(0)', '#detail']) {
    assert.equal(extract({ cards: [card('Invalid', href)] }).status, 'invalid-cards');
  }
});

test('Surugaya can verify visible results before unrelated page resources finish', () => {
  const sample = { url: pageURL, kind: 'search-readiness', matchesTask: true };
  const read = ({ state = 'interactive', cards = [], notices = [], markers = [], includeResults = false }) =>
    extractMarketplace('SURUGAYA', pageURL, {
      readyState: state,
      querySelector: () => null,
      querySelectorAll: selector => selector.startsWith('#challenge-form') ? markers :
        selector.startsWith('#search_header') ? notices : selector === '#search_result .item_box .item' ? cards : [],
    }, { ...sample, includeResults });
  const cards = [card('Visible product')];
  assert.deepEqual(read({ cards }), { status: 'ready' });
  const captured = read({ cards, includeResults: true });
  assert.equal(captured.status, 'ready');
  assert.equal(JSON.parse(captured.payload).items[0].name, 'Visible product');
  assert.equal(read({ state: 'loading', cards }).status, 'sample-loading');
  assert.equal(read({ cards, markers: [node('', false)] }).status, 'verification');
  assert.equal(read({ notices: [node('該当件数：０件')] }).status, 'sample-loading');
});

test('Cloudflare challenge stage stops Surugaya preflight even with the task URL and cards still rendered', () => {
  const document = {
    title: '接続の安全性を確認しています',
    querySelector: () => null,
    querySelectorAll: selector => selector.includes('#challenge-stage') ? [node('')] :
      selector === '#search_result .item_box .item' ? [card('Previous render')] : [],
  };
  const sample = { url: pageURL, kind: 'search-readiness', matchesTask: true };
  const check = extractMarketplace('SURUGAYA', pageURL, document, sample);
  assert.deepEqual(check, { status: 'verification' });
  const capture = extractMarketplace('SURUGAYA', pageURL, document, { ...sample, includeResults: true });
  assert.equal(capture.status, 'verification');
  assert.equal(capture.payload, undefined);
});

test('A Cloudflare page challenge blocks both search stages on every supported marketplace', () => {
  const pages = {
    SURUGAYA: pageURL,
    YAHOO: yahooPageURL,
    MERCARI: 'https://jp.mercari.com/search?keyword=figure',
    MANDARAKE: 'https://order.mandarake.co.jp/order/listPage/list?keyword=figure',
    YAHOO_FLEAMARKET: 'https://paypayfleamarket.yahoo.co.jp/search/figure',
    XIANYU: 'https://www.goofish.com/search?q=figure',
  };
  const document = {
    querySelectorAll: selector => selector.includes('/orchestrate/chl_page/') ? [node('', false)] : [],
  };
  for (const [site, url] of Object.entries(pages)) {
    for (const includeResults of [false, true]) {
      const result = extractMarketplace(site, url, document, {
        url, kind: 'search-readiness', matchesTask: true, includeResults,
      });
      assert.equal(result.status, 'verification', site);
      assert.equal(result.payload, undefined, site);
    }
  }
});
