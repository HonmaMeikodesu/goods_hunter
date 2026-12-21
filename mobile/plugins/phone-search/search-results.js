((maxResultChars, sample, site = 'SURUGAYA') => {
  const taskSearch = sample?.kind === 'search-readiness';
  const readinessOnly = taskSearch && sample.includeResults !== true;
  const yahooAccountCheck = sample?.kind === 'yahoo-account-readiness';
  const report = {};
  const reply = (status, payload) => JSON.stringify(readinessOnly || yahooAccountCheck ? { status } : { status, report, payload });
  const encode = (items, yahooApplied = false) => {
    const data = { pageUrl: location.href, items };
    let payload = JSON.stringify(data);
    if (yahooApplied && payload.length > maxResultChars) payload = fitYahooPhotos(data);
    report.payloadChars = payload.length;
    if (payload.length > maxResultChars) return reply('too-large');
    if (yahooApplied) report.yahooApplied = true;
    return reply('ready', payload);
  };
  const visible = node => node.getClientRects().length > 0 &&
    !node.closest('[hidden], [aria-hidden="true"], script, style, template, noscript') &&
    getComputedStyle(node).visibility === 'visible';
  const normalize = value => value.normalize('NFKC').replace(/[\s\uFEFF]+/g, '').replace(/[。.]+$/, '');
  const cloudflareMarkers = '#challenge-form, #cf-challenge-running, #cf-please-wait, #challenge-stage, ' +
    'script[src*="/cdn-cgi/challenge-platform/"][src*="/orchestrate/chl_page/"]';
  const emptyTexts = ['該当件数:0件', '該当件数:0件中', '該当する商品がありません', '該当する商品はありません', '該当する商品が見つかりませんでした'];
  const legacyCardSelector = '#search_result .item_box .item';
  const yahooLegacyCards = '.Result__body .Products__items .Product';
  const yahooTitles = 'a[href*="/auction/"][data-cl-params*="_cl_vmodule:aal"] [data-grid-item-title]';
  const xianyuLegacyRoot = '[class*="search-container--"]';
  const xianyuLegacyCards = '[class*="feeds-list-container--"] a[class*="feeds-item-wrap--"][href]';
  const xianyuWebViewRoot = '#content > div[class*="search-container"]';
  const xianyuWebViewCards = ':scope > div[class*="list-container"] > a[class*="item-wrap"][href]';
  const mobileContainer = 'div.container.main_container';
  const mobileCardSelector = mobileContainer + ' > .container > .wrapper > .boxB';
  const mercariItemLink = 'li[data-testid="item-cell"] a[data-testid="thumbnail-link"]';
  const mercariSearchLinks = `#item-grid ${mercariItemLink}, [data-testid="search-item-grid"] ${mercariItemLink}, ` +
    `${mercariItemLink}[data-location^="search_result:"][data-location*=":item_list:"]`;
  const mandarakeCards = '.entry .thumlarge .block';
  const xianyuVerificationSelector = 'iframe[src*="passport.goofish.com/"], #nc_1_wrapper';
  const productPath = /^\/product\/(?:detail|other)\//;
  const productLink = /^(?:https:\/\/www\.suruga-ya\.jp)?\/product\/(?:detail|other)\/([A-Za-z0-9]+)\/?(?:[?#]|$)/;
  const publicPathParts = new Set(['smp', 'sp', 'mobile', 'product', 'products', 'detail', 'other', 'item', 'items',
    'goods', 'search', 'jp', 'auction', 'shops', 'order', 'detailPage']);
  const yahooAuctionHosts = new Set(['auctions.yahoo.co.jp', 'page.auctions.yahoo.co.jp']);
  const maxYahooPhotoLength = 2048;
  const maxLinkDiagnostics = 6;
  const text = (card, selector) => card.querySelector(selector)?.textContent.trim() ?? '';

  function pageAddress(href) {
    if (!href) return null;
    try {
      return new URL(href, location.href);
    } catch {
      return null;
    }
  }

  function auctionAddress(href) {
    const url = pageAddress(href);
    if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
        !yahooAuctionHosts.has(url.hostname) || !/^\/(?:jp\/)?auction\/[A-Za-z0-9]{1,255}$/.test(url.pathname)) return null;
    return url;
  }

  function yahooPhotoURL(...candidates) {
    for (const candidate of candidates) {
      if (!candidate || candidate.length > maxYahooPhotoLength) continue;
      const url = pageAddress(candidate);
      if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
          !['.yimg.jp', '.yahoo.co.jp'].some(suffix => url.hostname.endsWith(suffix))) continue;
      url.hash = '';
      if (url.href.length <= maxYahooPhotoLength) return url.href;
    }
    return '';
  }

  function fitYahooPhotos({ pageUrl, items }) {
    const compact = items.map(item => ({ ...item, image: '' }));
    const required = JSON.stringify({ pageUrl, items: compact });
    if (required.length >= maxResultChars) return required;
    let remaining = maxResultChars - required.length;
    // All verified auction fields fit first. The optional photo URLs share the remaining budget.
    for (const [index, { image }] of items.entries()) {
      const size = JSON.stringify(image).length - 2;
      if (size > remaining) continue;
      compact[index].image = image;
      remaining -= size;
    }
    return JSON.stringify({ pageUrl, items: compact });
  }

  function auctionNumber(value, unit = '') {
    const normalized = value.trim().normalize('NFKC');
    const digits = unit && normalized.endsWith(unit) ? normalized.slice(0, -unit.length).trim() : normalized;
    if (!/^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)$/.test(digits)) return '';
    const number = Number(digits.replace(/,/g, ''));
    return number <= 2147483647 ? String(number) : '';
  }

  function visibleAuctionPrice(link, label) {
    for (const row of link?.querySelectorAll('p') ?? []) {
      if (visible(row) && row.firstElementChild?.textContent.trim() === label) {
        const amount = row.textContent.trim().slice(label.length).normalize('NFKC').replace(/\s*\(\s*税込\s*\)$/, '');
        return auctionNumber(amount, '円');
      }
    }
    return '';
  }

  const yahooLegacyTitle = '.Product__detail .Product__titleLink';
  const yahooNoticeSelector = '.Result__body .Products .Notice, .Result__body p, main p, main h2, [role=main] p';
  const yahooExactEmpty = '条件に一致する商品は見つかりませんでした';
  const yahooPartialKeyword = '一致する商品はありません。キーワードの一部を利用した結果を表示しています';
  const surugayaNotices = '#search_header .hit, #search_result > p, #search_result > h2, #search_result > .notice';
  const mercariNotices = 'main p, main h2, main h3, [data-testid="search-no-results"], #item-grid p';
  const mercariEmpty = ['該当する商品が見つかりませんでした', '該当する商品がありません', '該当する商品はありません'];
  const mandarakeNotices = '.list_nav__count, .entry p, .entry h2, .entry .notice';
  const mandarakeEmpty = ['検索結果0', '検索結果0件', '該当する商品がありません', '該当する商品はありません'];

  function signInRequired(requiresYahooLogin = false) {
    if (site === 'XIANYU') {
      if ([...document.querySelectorAll('iframe[src*="passport.goofish.com/"]')].some(visible)) return true;
      const prompts = document.querySelectorAll('[role="dialog"] h2, [role="dialog"] p, main h1, main h2, main p, ' +
        '[class*="login-modal"] h2, [class*="login-modal"] p');
      return [...prompts].some(node => visible(node) && /^(?:请先登录|登录后(?:才能)?(?:继续|搜索|查看)|扫码登录)/
        .test(normalize(node.textContent)));
    }
    if (site !== 'YAHOO') return false;
    const prompts = document.querySelectorAll('.Result__body .Notice, main h1, main h2, main > p, ' +
      '[role="dialog"] h2, [role="dialog"] p, form[action^="https://login.yahoo.co.jp/"]');
    if ([...prompts].some(node => visible(node) && (node.tagName === 'FORM' ||
      /ログイン(?:が必要|してください|して(?:から|ご利用|検索))|ログイン後(?:に|、)|年齢確認(?:が必要|を行|してください)/.test(normalize(node.textContent))))) return true;
    return requiresYahooLogin && [...document.querySelectorAll('header a[href], [role="banner"] a[href]')].some(link => {
      if (!visible(link) || !/^ログイン(?:する)?$/.test(normalize(link.textContent))) return false;
      const target = pageAddress(link.getAttribute('href'));
      return target?.origin === 'https://login.yahoo.co.jp' && target.pathname === '/config/login';
    });
  }

  function yahooAccountReadiness() {
    if (site !== 'YAHOO') return reply('sample-miss');
    const page = pageAddress(location.href);
    if (page?.origin !== 'https://auctions.yahoo.co.jp' ||
        !['/my', '/my/', '/user/jp/show/mystatus'].includes(page.pathname)) return reply('sample-miss');
    if (signInRequired(true)) return reply('login');
    if (document.readyState !== 'complete') return reply('sample-loading');
    const signedIn = [...document.querySelectorAll('a[href]')].some(link => {
      if (!visible(link)) return false;
      const target = pageAddress(link.getAttribute('href'));
      return (target?.origin === page.origin && target.pathname === '/my/bidding') ||
        (target?.origin === 'https://login.yahoo.co.jp' && (target.pathname === '/config/logout' ||
          (target.pathname === '/config/login' && target.searchParams.get('.logout') === '1')));
    });
    return reply(signedIn ? 'ready' : 'auth-unconfirmed');
  }

  function yahooResultCards() {
    let candidates = [...document.querySelectorAll(yahooTitles)].filter(title =>
      title.closest('a')?.getAttribute('data-cl-params')?.split(';').includes('_cl_vmodule:aal'));
    let cards = candidates.filter(visible);
    const modern = cards.length > 0;
    if (!modern) {
      const legacy = [...document.querySelectorAll(yahooLegacyCards)].filter(card =>
        pageAddress(card.querySelector(yahooLegacyTitle)?.getAttribute('href'))?.hostname !== 'paypayfleamarket.yahoo.co.jp');
      if (legacy.length) {
        candidates = legacy;
        cards = legacy.filter(visible);
      }
    }
    return { candidates, cards, modern };
  }

  function readYahoo({ expected }) {
    if (!yahooSearchAddress(location.href)) return reply('sample-miss');
    const { candidates, cards, modern } = yahooResultCards();
    if (!cards.length && document.readyState !== 'complete') return reply('sample-loading');
    report.resultContainer = candidates.length > 0 || document.querySelector('.Result__body .Products') !== null;
    report.candidates = candidates.length;
    report.visibleCards = cards.length;
    if (cards.length > 120) return reply('too-many-cards');
    const links = yahooCardLinks(cards, modern);
    const ids = links.map(link => yahooAuctionID(link?.getAttribute('href')));
    const emptyState = yahooZeroState(cards);
    const scripts = document.querySelectorAll('script[type="application/json"]');
    const applied = yahooAppliedListing(scripts, ids, expected, emptyState);
    if (applied.state !== 'verified') return reply('yahoo-applied-' + applied.reason);
    if (applied.association === 'empty') return encode([], true);

    const items = cards.map((card, index) => {
      const link = links[index];
      const row = modern ? card.closest('li') ?? link : card;
      const target = auctionAddress(link?.getAttribute('href'));
      const name = modern ? card.textContent.trim() :
        (link?.getAttribute('data-auction-title') || link?.textContent || '').trim();
      const buyNow = modern ? visibleAuctionPrice(link, '即決') :
        auctionNumber(row?.querySelector('.Product__detail .Product__bonus')?.getAttribute('data-auction-buynowprice') ?? '', '円');
      const price = modern ? visibleAuctionPrice(link, '現在') :
        auctionNumber(link?.getAttribute('data-auction-price') ?? '', '円');
      const bidText = modern ? row?.querySelector('[aria-label="入札件数"]')?.closest('p')?.textContent :
        row?.querySelector('.Product__bidWrap .Product__bid')?.textContent;
      const photo = row?.querySelector('a[href] img');
      const image = yahooPhotoURL(modern ? null : link?.getAttribute('data-auction-img'),
        photo?.getAttribute('data-src'), photo?.currentSrc, photo?.getAttribute('src'));
      return { href: target ? target.origin + target.pathname : '', name, image,
        price: price || buyNow, buyNow, bidCount: auctionNumber(bidText ?? '', '件') };
    });
    report.invalidNames = items.filter(({ name }) => !name || (name.length > 255 && [...name].length > 255)).length;
    report.invalidLinks = items.filter(item => !item.href).length;
    report.invalidPrices = items.filter(item => !item.price).length;
    if (report.invalidNames || report.invalidLinks) return reply('invalid-cards');
    if (report.invalidPrices) return reply('invalid-prices');
    return encode(items, true);
  }

  function yahooSearchAddress(href) {
    const url = pageAddress(href);
    if (!url || url.origin !== 'https://auctions.yahoo.co.jp' || url.username || url.password ||
        !/^\/search\/search(?:\/[^/]+\/[0-9]+)?\/?$/.test(url.pathname)) return null;
    url.hash = '';
    return url;
  }

  function yahooRequestConditions(url, expected) {
    const fields = new Map();
    try {
      for (const part of url.search.slice(1).split('&')) {
        if (!part) continue;
        const separator = part.indexOf('=');
        const key = decodeURIComponent((separator < 0 ? part : part.slice(0, separator)).replace(/\+/g, ' '));
        const value = decodeURIComponent((separator < 0 ? '' : part.slice(separator + 1)).replace(/\+/g, ' '));
        fields.set(key, fields.has(key) ? null : value);
      }
    } catch {
      return { sort: 'unknown', va: 'unknown' };
    }
    return yahooConditionStates(expected, key => fields.get(key));
  }

  function yahooConditionStates(expected, read) {
    const state = key => {
      const value = read(key);
      return value === undefined ? 'missing' : value === expected[key] ? 'match' : 'conflict';
    };
    const sortFields = [state('s1'), state('o1')];
    return {
      sort: sortFields.includes('conflict') ? 'conflict' : sortFields.includes('missing') ? 'missing' : 'match',
      va: state('va'),
    };
  }

  function yahooStructuredList(cards) {
    let foundOtherList = false;
    for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 10)) {
      const source = script.textContent;
      if (!source || source.length > 200_000) continue;
      let data;
      try {
        data = JSON.parse(source);
      } catch {
        continue;
      }
      const entries = Array.isArray(data) ? data : [data, ...(Array.isArray(data?.['@graph']) ? data['@graph'].slice(0, 20) : [])];
      for (const list of entries.slice(0, 21)) {
        const context = list?.['@context'] ?? data?.['@context'];
        const elements = list?.itemListElement;
        if (!/^https?:\/\/schema\.org\/?$/.test(context) || list?.['@type'] !== 'ItemList' ||
            !Array.isArray(elements) || elements.length === 0 || elements.length > 120) continue;
        const ids = new Array(elements.length).fill(null);
        for (const entry of elements) {
          const position = entry?.position;
          if (entry?.['@type'] !== 'ListItem' || !Number.isInteger(position) || position < 1 || position > elements.length ||
              ids[position - 1] !== null) break;
          ids[position - 1] = yahooAuctionID(entry?.item?.url ?? entry?.url);
          if (!ids[position - 1]) break;
        }
        if (ids.includes(null) || new Set(ids).size !== ids.length) continue;
        if (ids.length === cards.length && ids.every((id, index) => id === cards[index])) return 'match';
        // Other structured lists may describe recommendations. Continue looking for the visible auction list.
        foundOtherList = true;
      }
    }
    return foundOtherList ? 'conflict' : 'missing';
  }

  function yahooAuctionID(href) {
    if (typeof href !== 'string') return null;
    return auctionAddress(href)?.pathname.split('/').pop() ?? null;
  }

  function yahooCardLinks(cards, modern) {
    return cards.map(card => modern ? card.closest('a') : card.querySelector(yahooLegacyTitle));
  }

  function yahooZeroState(cards) {
    const notices = [...document.querySelectorAll(yahooNoticeSelector)].filter(visible).map(node => normalize(node.textContent));
    if (notices.includes(yahooPartialKeyword)) return 'fallback';
    if (cards.length || !notices.includes(yahooExactEmpty)) return 'unknown';
    const links = document.querySelectorAll('a[href*="/auction/"]');
    return [...links].some(link => visible(link) && yahooAuctionID(link.getAttribute('href'))) ? 'unknown' : 'exact';
  }

  function yahooEpoch(value) {
    if (typeof value !== 'string' || !/^[0-9]{10}$/.test(value)) return null;
    const seconds = Number(value);
    return seconds >= 1_000_000_000 && seconds <= 4_102_444_800 ? seconds : null;
  }

  function yahooCardTimes(link, id) {
    const raw = link?.getAttribute('data-cl-params');
    if (!id || !raw || raw.length > 2048) return null;
    const fields = new Map();
    for (const part of raw.split(';')) {
      const separator = part.indexOf(':');
      const name = separator === -1 ? part : part.slice(0, separator);
      if (name !== 'cid' && name !== 'st' && name !== 'end') continue;
      if (fields.has(name)) return null;
      fields.set(name, separator === -1 ? '' : part.slice(separator + 1));
    }
    const st = yahooEpoch(fields.get('st'));
    const end = yahooEpoch(fields.get('end'));
    return fields.get('cid') === id && st !== null && end !== null && st < end ? { st, end } : null;
  }

  function yahooCardTiming(cards, links, ids, modern) {
    const counts = new Map();
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    const usable = [];
    let legacyCompared = 0;
    let legacyMismatches = 0;
    for (let i = 0; i < cards.length; i++) {
      const id = ids[i];
      const times = counts.get(id) === 1 ? yahooCardTimes(links[i], id) : null;
      if (!times) continue;
      if (!modern) {
        const candidates = cards[i].querySelectorAll('.Product__bonus[data-auction-id][data-auction-endtime]');
        if (candidates.length === 1 && candidates[0].getAttribute('data-auction-id') === id) {
          const end = yahooEpoch(candidates[0].getAttribute('data-auction-endtime'));
          if (end !== null) {
            legacyCompared++;
            if (end !== times.end) {
              legacyMismatches++;
              continue;
            }
          }
        }
      }
      usable.push(times);
    }
    let stDescendingInversions = 0;
    let stTies = 0;
    let endAscendingInversions = 0;
    let endTies = 0;
    for (let i = 0; i < usable.length; i++) {
      for (let j = i + 1; j < usable.length; j++) {
        if (usable[i].st < usable[j].st) stDescendingInversions++;
        if (usable[i].st === usable[j].st) stTies++;
        if (usable[i].end > usable[j].end) endAscendingInversions++;
        if (usable[i].end === usable[j].end) endTies++;
      }
    }
    return { visible: cards.length, usable: usable.length, stDescendingInversions, stTies,
      endAscendingInversions, endTies, legacyCompared, legacyMismatches };
  }

  function yahooSessionFingerprint(value, salt) {
    let digest = 2166136261;
    const encoded = JSON.stringify([salt, value]);
    for (let i = 0; i < encoded.length; i++) digest = Math.imul(digest ^ encoded.charCodeAt(i), 16777619);
    return (digest >>> 0).toString(16).padStart(8, '0');
  }

  function yahooPageData(cards, expected) {
    // The archived results page exposes this tracking summary with a subset of its rows.
    const { items, navigation: parameters } = globalThis.pageData ?? {};
    if (!Array.isArray(items) || !items.length || items.length > 120) return { association: 'missing' };
    const positions = items.map(item => typeof item?.productID === 'string' && /^[A-Za-z0-9]{1,255}$/.test(item.productID)
      ? cards.indexOf(item.productID) : -1);
    if (positions.some((position, index) => position < 0 || cards.lastIndexOf(items[index].productID) !== position ||
        (index > 0 && position <= positions[index - 1]))) {
      return { association: 'conflict' };
    }
    const keyword = parameters?.keyword;
    const read = key => parameters && Object.prototype.hasOwnProperty.call(parameters, key) ? parameters[key] : undefined;
    return {
      association: items.length === cards.length ? 'all' : 'partial',
      keyword: keyword === undefined ? 'missing' : keyword === expected.va ? 'match' : 'conflict',
      ...yahooConditionStates(expected, read),
    };
  }

  function yahooInlineValueID(value, visible) {
    if (typeof value !== 'string') return null;
    if (visible.has(value)) return value;
    if (value.length > 2048) return null;
    if (value.startsWith('/') || value.startsWith('https://')) return yahooAuctionID(value);
    return /^(?:Auction|Product|Item|Listing):([A-Za-z0-9]{1,255})$/.exec(value)?.[1] ?? null;
  }

  const yahooIDFields = new Set(['productID', 'productId', 'auctionID', 'auctionId']);

  function yahooInlineRowID(row, visible) {
    const queue = [{ value: row, depth: 0, idField: typeof row === 'string' }];
    let found = null;
    for (let i = 0; i < queue.length; i++) {
      const { value, depth, idField } = queue[i];
      if (value !== null && typeof value === 'object') {
        for (const [key, part] of Object.entries(value)) {
          if (queue.length >= 96 || depth >= 6) return undefined;
          queue.push({ value: part, depth: depth + 1, idField: yahooIDFields.has(key) });
        }
        continue;
      }
      const namedID = idField && typeof value === 'string' && /^[A-Za-z0-9]{1,255}$/.test(value) ? value : null;
      const id = namedID ?? yahooInlineValueID(value, visible);
      if (!id) continue;
      if (found !== null && found !== id) return undefined;
      found = id;
    }
    return found;
  }

  function yahooInlineArrayAssociation(rows, cards, visible) {
    const seen = new Set();
    const projected = [];
    for (const row of rows) {
      const id = yahooInlineRowID(row, visible);
      // Unknown rows can be skipped, but ambiguous rows and repeated identities disqualify the array.
      if (id === undefined || seen.has(id)) return 'none';
      if (id === null) continue;
      seen.add(id);
      if (visible.has(id)) projected.push(id);
    }
    if (projected.length < 2) return 'none';
    if (projected.length < cards.length) return 'partial';
    if (projected.some((id, index) => id !== cards[index])) return 'reordered';
    return rows.length === cards.length ? 'ordered' : 'projected';
  }

  const yahooConditionObjects = ['searchParams', 'params', 'conditions', 'searchCondition'];

  function yahooSortFingerprint(value, salt) {
    let nodes = 96;
    let characters = 4096;
    function canonical(node, depth) {
      if (--nodes < 0 || depth > 6) return undefined;
      if (typeof node === 'string') {
        characters -= node.length;
        return characters >= 0 ? node : undefined;
      }
      if (typeof node === 'number' && !Number.isFinite(node)) return undefined;
      if (node === null || typeof node !== 'object') return node;
      const keys = Object.keys(node);
      if (keys.length > nodes) return undefined;
      const array = Array.isArray(node);
      const ordered = array ? [] : Object.create(null);
      for (const key of array ? keys : keys.sort()) {
        characters -= key.length;
        if (characters < 0) return undefined;
        const part = canonical(node[key], depth + 1);
        if (part === undefined) return undefined;
        ordered[key] = part;
      }
      return ordered;
    }
    const normalized = canonical(value, 0);
    return normalized === undefined ? null : yahooSessionFingerprint(['sort-value', normalized], salt);
  }

  function yahooAncestorSortProbe(queue, arrayIndex, salt, previous, own) {
    function pathToPageProps(index) {
      const path = [];
      while (queue[queue[index].parent]?.inPageProps) {
        const entry = queue[index];
        if (entry.key.length > 192) return null;
        path.push(entry.key);
        index = entry.parent;
      }
      return path.reverse();
    }
    let parent = queue[arrayIndex].parent;
    for (let depth = 0; depth <= 4 && queue[parent]?.inPageProps; depth++) {
      const { node } = queue[parent];
      const slots = (Array.isArray(node) ? [] : [null, ...yahooConditionObjects]).filter(slot => {
        const source = slot === null ? node : own(node, slot);
        return !Array.isArray(source) && own(source, 'sort') !== undefined;
      });
      if (slots.length > 1) return { state: 'ambiguous', depth };
      if (slots.length === 1) {
        const slot = slots[0];
        const value = own(slot === null ? node : own(node, slot), 'sort');
        const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
        const result = { state: 'observed', depth, kind, comparison: 'unknown' };
        if (typeof salt !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(salt)) return result;
        const arrayPath = pathToPageProps(arrayIndex);
        const ownerPath = pathToPageProps(parent);
        const fingerprint = yahooSortFingerprint(value, salt);
        if (!arrayPath || !ownerPath || !fingerprint) return { state: 'limited', depth, kind };
        const location = yahooSessionFingerprint(['sort-location', arrayPath, ownerPath, slot], salt);
        const hex = /^[a-f0-9]{8}$/;
        const canCompare = typeof previous?.location === 'string' && hex.test(previous.location) &&
          typeof previous?.fingerprint === 'string' && hex.test(previous.fingerprint);
        const comparison = !canCompare ? 'first' : location !== previous.location ? 'location-changed' :
          fingerprint === previous.fingerprint ? 'same' : 'changed';
        return { ...result, location, fingerprint, comparison };
      }
      parent = queue[parent].parent;
    }
    return { state: queue[parent]?.inPageProps ? 'limited' : 'missing' };
  }

  function yahooInlineResultState(script, cards, expected, uniqueCards, salt, previousSortProbe) {
    const summary = { marker: script.id === '__NEXT_DATA__' ? 'next' : 'other', scan: 'complete' };
    const text = script.textContent;
    if (!text || text.length > 512_000) return { ...summary, scan: text ? 'limited' : 'invalid' };
    let root;
    try {
      root = JSON.parse(text);
    } catch {
      return { ...summary, scan: 'invalid' };
    }

    const names = ['s1', 'o1', 'va', 'sort', 'sortBy', 'sortOrder', 'keyword', 'searchParams'];
    const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
    const own = (object, key) => object !== null && typeof object === 'object' && has(object, key) ? object[key] : undefined;
    const present = new Set();
    const visible = new Set(cards);
    const query = own(root, 'query');
    const pageProps = own(own(root, 'props'), 'pageProps');
    const pageFields = new Set();
    const covered = new Set();
    const coverageID = value => {
      const id = yahooInlineValueID(value, visible);
      if (visible.has(id)) covered.add(id);
    };
    const queue = [{ node: root, parent: -1, key: '', depth: 0, inPageProps: false }];
    let orderedCount = 0;
    let comparedArrays = 0;
    let oversizedArrays = 0;
    let match = null;
    let reordered = false;
    let partial = false;
    for (let i = 0; i < queue.length; i++) {
      const { node, depth, inPageProps } = queue[i];
      if (node === null || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        if ((summary.marker !== 'next' || inPageProps) && uniqueCards && node.length >= 2) {
          if (node.length > 240) {
            oversizedArrays++;
          } else {
            comparedArrays++;
            const association = yahooInlineArrayAssociation(node, cards, visible);
            if (association === 'ordered' || association === 'projected') {
              orderedCount++;
              match = { association, index: i, total: node.length };
            } else if (association === 'reordered') {
              reordered = true;
            } else if (association === 'partial') {
              partial = true;
            }
          }
        }
      } else {
        for (const key of names) {
          if (!has(node, key)) continue;
          present.add(key);
          if (inPageProps) pageFields.add(key);
        }
      }
      for (const [key, value] of Object.entries(node)) {
        if (inPageProps) {
          if (!Array.isArray(node)) coverageID(key);
          coverageID(value);
        }
        if (value === null || typeof value !== 'object') continue;
        if (depth >= 12 || queue.length >= 8000) {
          summary.scan = 'limited';
          break;
        }
        queue.push({
          node: value, parent: i, key, depth: depth + 1,
          inPageProps: inPageProps || value === pageProps,
        });
      }
    }

    summary.fields = names.filter(name => present.has(name));
    if (summary.marker === 'next') {
      summary.rootQueryFields = names.filter(name => own(query, name) !== undefined);
      summary.pagePropsFields = names.filter(name => pageFields.has(name));
      if (summary.scan === 'complete' && visible.size) {
        summary.pagePropsCovered = covered.size;
        summary.pagePropsTotal = visible.size;
      }
    }
    if (summary.scan !== 'complete' || !uniqueCards || cards.length < 2) return summary;
    summary.comparedArrays = comparedArrays;
    summary.oversizedArrays = oversizedArrays;
    summary.association = orderedCount > 1 ? 'ambiguous' : orderedCount === 1 ? match.association :
      reordered ? 'reordered' : partial ? 'partial' : 'none';
    if (orderedCount === 1) {
      if (match.association === 'projected') summary.sourceArrayTotal = match.total;
      // Check only the immediate owner of the matched array or one of its declared condition objects.
      const conditionKeys = ['s1', 'o1', 'va'];
      const parent = queue[queue[match.index].parent]?.node;
      const owner = Array.isArray(parent) ? null : parent;
      const sources = [owner, ...yahooConditionObjects.map(key => own(owner, key))]
        .filter(block => block && !Array.isArray(block) && typeof block === 'object');
      const blocks = sources.filter(block => conditionKeys.some(key => has(block, key)));
      summary.conditions = blocks.length > 1 ? 'ambiguous' : blocks.length === 1 ? 'present' : 'missing';
      if (blocks.length === 1) {
        const block = blocks[0];
        Object.assign(summary, yahooConditionStates(expected, key => has(block, key) ? block[key] : undefined));
      }
      const sortBlocks = sources.filter(block => has(block, 'sort'));
      if (sortBlocks.length > 1) summary.sourceSort = 'ambiguous';
      if (sortBlocks.length === 1) {
        const sort = sortBlocks[0].sort;
        summary.sourceSort = sort === null ? 'null' : Array.isArray(sort) ? 'array' : typeof sort;
      }
      if (summary.marker === 'next') summary.sortProbe = yahooAncestorSortProbe(queue, match.index, salt, previousSortProbe, own);
    }
    return summary;
  }

  function yahooAppliedListing(scripts, cards, expected, emptyState) {
    const summary = { sort: 'unknown', query: 'unknown', mode: 'unknown', association: 'unknown' };
    const result = (state, reason) => ({ ...summary, state, reason });
    if (typeof expected?.p !== 'string' || !expected.p || expected.p !== expected.va ||
        expected.s1 !== 'new' || expected.o1 !== 'd') return result('unknown', 'task-condition');
    const next = [...scripts].filter(script => script.id === '__NEXT_DATA__');
    if (next.length !== 1) return result('unknown', 'missing-state');
    const source = next[0].textContent;
    if (!source || source.length > 512_000) return result('unknown', 'missing-state');
    let data;
    try {
      data = JSON.parse(source);
    } catch {
      return result('unknown', 'missing-state');
    }
    const own = (object, key) => object !== null && typeof object === 'object' && !Array.isArray(object) &&
      Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
    if (own(data, 'page') !== '/search/search/[[...params]]') return result('unknown', 'missing-state');
    const initial = own(own(own(data, 'props'), 'pageProps'), 'initialState');
    const listing = own(own(own(initial, 'search'), 'items'), 'listing');
    if (!listing) return result('unknown', 'missing-state');
    if (own(listing, 'isFetching') !== false) return result('unknown', 'loading');
    const metadata = own(listing, 'metadata');
    if (own(metadata, 'searchEngineStatus') !== '200' || own(metadata, 'limit') !== 50) return result('unknown', 'metadata');
    const sort = own(metadata, 'sort');
    const query = own(own(metadata, 'request'), 'query');
    summary.sort = typeof sort !== 'string' ? 'unknown' : sort === '-FIRST_START_TIME' ? 'match' : 'different';
    summary.query = typeof query !== 'string' ? 'unknown' : query === expected.p ? 'match' : 'different';
    const items = own(listing, 'items');
    if (!Array.isArray(items) || items.length > 50) return result('unknown', 'list');
    summary.sourceRows = items.length;
    if (!cards.length) {
      if (items.length || emptyState !== 'exact') return result('rejected', 'empty-unverified');
      summary.association = 'empty';
    } else {
      const ids = items.map(item => own(item, 'auctionId'));
      const visible = new Set(cards);
      if (emptyState === 'fallback' || verifiedEmpty(yahooNoticeSelector, [yahooExactEmpty]) ||
          visible.size !== cards.length || cards.some(id => !id) ||
          ids.some(id => typeof id !== 'string' || !/^[A-Za-z0-9]{1,255}$/.test(id)) ||
          new Set(ids).size !== ids.length) return result('rejected', 'list');
      const projected = ids.filter(id => visible.has(id));
      if (projected.length !== cards.length || projected.some((id, index) => id !== cards[index])) {
        return result('rejected', 'list');
      }
      summary.association = ids.length === cards.length ? 'ordered' : 'projected';
    }
    summary.mode = sort === '-FIRST_START_TIME' ? 'newest' : sort === '+END_TIME' ? 'ending-soon' :
      sort === '-RANKING' ? 'recommended' : typeof sort === 'string' && sort ? 'other' : 'unknown';
    if (summary.sort !== 'match') return result(summary.sort === 'unknown' ? 'unknown' : 'rejected', 'sort');
    if (summary.query !== 'match') return result(summary.query === 'unknown' ? 'unknown' : 'rejected', 'query');
    return result('verified', 'ok');
  }

  function inspectYahooResult({ expected, listSalt, previousList, previousSortProbe }) {
    const page = yahooSearchAddress(location.href);
    if (!page) return reply('sample-miss');
    if (document.readyState !== 'complete') return reply('sample-loading');
    const { cards, modern } = yahooResultCards();
    const links = yahooCardLinks(cards.slice(0, 120), modern);
    const ids = links.map(link => yahooAuctionID(link?.getAttribute('href')));
    const visibleResults = ids.some(Boolean);
    const payload = { visibleResults, emptyState: yahooZeroState(cards) };
    const jsonScripts = document.querySelectorAll('script[type="application/json"]');
    if (cards.length <= 120) payload.appliedListing = yahooAppliedListing(jsonScripts, ids, expected, payload.emptyState);

    // Timing entries describe document requests, including official empty results.
    const entries = performance.getEntriesByType('navigation');
    const navigation = entries.length === 1 ? yahooSearchAddress(entries[0].name) : null;
    if (navigation) {
      payload.navigation = {
        ...yahooRequestConditions(navigation, expected),
        address: navigation.href === page.href ? 'same' : 'different',
      };
      const redirects = entries[0].redirectCount;
      if (Number.isInteger(redirects) && redirects >= 0 && redirects <= 999) payload.navigation.redirects = redirects;
    }
    if (!visibleResults) return reply('yahoo-result-state', payload);
    if (cards.length <= 120) payload.cardTiming = yahooCardTiming(cards, links, ids, modern);
    payload.inlineJSON = Math.min(jsonScripts.length, 999);
    const uniqueCards = cards.length <= 120 && ids.every(Boolean) && new Set(ids).size === ids.length;
    if (jsonScripts.length === 1) {
      payload.inlineState = yahooInlineResultState(
        jsonScripts[0], cards.length <= 120 ? ids.filter(Boolean) : [], expected, uniqueCards, listSalt, previousSortProbe,
      );
    }
    if (cards.length <= 120) payload.pageData = yahooPageData(ids, expected);
    if (uniqueCards) {
      payload.structuredList = yahooStructuredList(ids);
      if (typeof listSalt === 'string' && listSalt.length === 36) {
        payload.listFingerprint = yahooSessionFingerprint(ids, listSalt);
        payload.listComparison = !previousList ? 'first' : previousList === payload.listFingerprint ? 'same' : 'changed';
      }
    }

    // Resource timing does not identify which response set the current rows.
    const requests = performance.getEntriesByType('resource').filter(entry =>
      entry.initiatorType === 'fetch' || entry.initiatorType === 'xmlhttprequest');
    const sameSiteRequests = requests.filter(entry => {
      const url = pageAddress(entry.name);
      return url?.origin === page.origin && !url.username && !url.password;
    });
    const searchRequests = sameSiteRequests.map(entry => yahooSearchAddress(entry.name)).filter(Boolean);
    payload.sameSiteRequests = Math.min(sameSiteRequests.length, 999);
    payload.searchRequests = Math.min(searchRequests.length, 999);
    if (searchRequests.length === 1) payload.request = yahooRequestConditions(searchRequests[0], expected);
    return reply('yahoo-result-state', payload);
  }

  function productAddress(href, host, path) {
    const url = pageAddress(href);
    if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
        url.hostname !== host || !path.test(url.pathname)) return null;
    return url;
  }

  function imageSource(image) {
    return image?.getAttribute('data-src') || image?.currentSrc || image?.getAttribute('src') || '';
  }

  function verifiedEmpty(selector, messages) {
    return [...document.querySelectorAll(selector)].some(node => visible(node) && messages.includes(normalize(node.textContent)));
  }

  function finishListings(items, requirePrice) {
    report.invalidNames = items.filter(item => !item.name).length;
    report.invalidLinks = items.filter(item => !item.href).length;
    if (requirePrice) report.invalidPrices = items.filter(item => !item.price).length;
    if (site === 'XIANYU') {
      const valid = items.filter(item => item.name && item.href && item.price);
      if (valid.length !== items.length) report.skippedCards = report.visibleCards - valid.length;
      if (valid.length) return encode(valid);
    }
    if (report.invalidNames || report.invalidLinks) return reply('invalid-cards');
    if (report.invalidPrices) return reply('invalid-prices');
    return encode(items);
  }

  function readCards(candidates, readCard, requirePrice = false) {
    const cards = candidates.filter(visible);
    report.candidates = candidates.length;
    report.visibleCards = cards.length;
    if (cards.length === 0) return reply('no-cards');
    if (cards.length > 120) return reply('too-many-cards');
    const items = cards.map(readCard).filter(item => item !== null);
    if (items.length !== cards.length) report.skippedCards = cards.length - items.length;
    return finishListings(items, requirePrice);
  }

  function mercariYen(card) {
    for (const selector of ['[data-testid="item-tile-price"]', '.merPrice', '.number', '[class^="number__"], [class*=" number__"]']) {
      const node = card.querySelector(selector);
      if (!node || !visible(node)) continue;
      const value = node.textContent.trim().normalize('NFKC').replace(/^現在\s*/, '');
      const match = value.match(/^(?:¥\s*)?([0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\s*円)?$/);
      if (match) return match[1].replace(/,/g, '');
      if (/\p{Sc}|円|^[A-Z]{3}\s*[\d,.]+$|^[\d,.]+\s*[A-Z]{3}$/u.test(value)) return '';
    }
    return '';
  }

  function readMercari() {
    const candidates = [...document.querySelectorAll(mercariSearchLinks)];
    report.resultContainer = candidates.length > 0 || document.querySelector('#item-grid, [data-testid="search-item-grid"]') !== null;
    if (verifiedEmpty(mercariNotices, mercariEmpty)) return encode([]);
    return readCards(candidates, anchor => {
      const card = anchor.closest('li[data-testid="item-cell"]') ?? anchor;
      const target = productAddress(anchor.getAttribute('href'), 'jp.mercari.com', /^\/(?:item|shops\/product)\/[A-Za-z0-9]{1,255}$/);
      const photo = card.querySelector('img');
      const name = text(card, '[data-testid="thumbnail-item-name"]') || photo?.getAttribute('alt')?.trim() || '';
      const sold = card.querySelector('div[role="img"][data-testid="thumbnail-sticker"][aria-label="売り切れ"]') !== null ||
        text(card, '[data-testid="item-tile-sticker"]') === 'SOLD';
      return { href: target ? target.origin + target.pathname : '', name, image: imageSource(photo),
        price: mercariYen(card), status: sold ? 'STATUS_SOLD_OUT' : 'STATUS_ON_SALE' };
    });
  }

  function readMandarake() {
    const candidates = [...document.querySelectorAll(mandarakeCards)];
    report.resultContainer = document.querySelector('.entry .thumlarge') !== null;
    if (verifiedEmpty(mandarakeNotices, mandarakeEmpty)) return encode([]);
    report.skippedSoldOut = 0;
    report.skippedAdultConfirmation = 0;
    return readCards(candidates, card => {
      const title = card.querySelector('.title a');
      const href = title?.getAttribute('href');
      if (card.querySelector('.soldout')) {
        report.skippedSoldOut++;
        return null;
      }
      if (href === '#adult_confirm') {
        report.skippedAdultConfirmation++;
        return null;
      }
      const target = productAddress(href, 'order.mandarake.co.jp', /^\/order\/detailPage\/item$/);
      const ids = target?.searchParams.getAll('itemCode') ?? [];
      const id = ids.length === 1 && /^[0-9]{1,30}$/.test(ids[0]) ? ids[0] : '';
      return { href: id ? target.origin + target.pathname + '?itemCode=' + id : '',
        name: title?.textContent.trim() ?? '', image: imageSource(card.querySelector('.thum img')),
        price: text(card, '.price p').split('\n', 1)[0].trim() };
    });
  }

  function readFleamarket() {
    const snapshot = document.getElementById('__NEXT_DATA__');
    report.resultContainer = snapshot !== null;
    if (!snapshot || snapshot.textContent.length > 1500000) return reply('invalid-search-state');

    let data, keyword;
    try {
      data = JSON.parse(snapshot.textContent);
      keyword = decodeURIComponent(new URL(location.href).pathname.replace(/\/+$/, '').slice('/search/'.length));
    } catch {
      return reply('invalid-search-state');
    }
    const props = data?.props;
    const search = props?.initialState?.searchState?.search;
    const params = search?.searchParams;
    const result = search?.result;
    if (data?.page !== '/search/[query]' || props?.pageProps?.query !== keyword || props?.pageProps?.currentPage !== 1 ||
        params?.query !== keyword || params?.sort !== 'openTime' ||
        typeof params?.order !== 'string' || params.order.toUpperCase() !== 'DESC' ||
        params?.itemStatus !== 'open' || result?.offset !== 0 || !Array.isArray(result?.items) ||
        result.items.length > 100 || result.totalResultsReturned !== result.items.length ||
        !Number.isSafeInteger(result.totalResultsAvailable) || result.totalResultsAvailable < 0) return reply('invalid-search-state');
    if (search.isZeroMatch === true || (result.totalResultsAvailable === 0 && result.items.length === 0)) return encode([]);
    if (result.items.length === 0) return reply('invalid-search-state');

    // A matching snapshot alone is insufficient. Read only items with a rendered link on this page.
    const visibleLinks = new Map();
    for (const link of document.querySelectorAll('a[href*="/item/"]')) {
      if (!visible(link)) continue;
      const url = productAddress(link.getAttribute('href'), 'paypayfleamarket.yahoo.co.jp', /^\/item\/[A-Za-z0-9_-]{1,200}$/);
      if (url) visibleLinks.set(url.pathname.slice('/item/'.length), url.origin + url.pathname);
    }
    report.candidates = result.items.length;
    const shown = result.items.filter(item => visibleLinks.has(item?.id));
    report.visibleCards = shown.length;
    if (!shown.length) return reply('no-cards');
    const available = shown.filter(item => item.itemStatus === 'OPEN');
    if (available.length !== shown.length) report.skippedCards = shown.length - available.length;
    return finishListings(available.map(item => ({
      href: visibleLinks.get(item.id), status: item.itemStatus,
      name: typeof item.title === 'string' ? item.title.trim() : '',
      price: Number.isSafeInteger(item.price) && item.price >= 0 ? String(item.price) : '',
      image: typeof item.thumbnailImageUrl === 'string' ? item.thumbnailImageUrl : '',
    })), true);
  }

  function xianyuPrice(card) {
    const row = card.querySelector('[class*="row3-wrap-price--"]');
    const wrap = row?.querySelector('[class*="price-wrap--"]');
    if (!wrap || !visible(wrap)) return null;
    const compact = value => value.normalize('NFKC').replace(/\s+/g, '');
    const amount = compact(wrap.textContent).replace(/^¥/, '');
    const match = amount.match(/^([0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.([0-9]{1,2}))?(\/天)?$/);
    if (!match) return null;
    // The rate can be inside the price, in the unit span, or immediately after it.
    // Never parse the trailing interest count as part of the amount.
    const line = compact(row.textContent ?? '').replace(/^¥/, '');
    const suffix = line.startsWith(amount) ? line.slice(amount.length) : '';
    if (suffix.startsWith('/') && !suffix.startsWith('/天')) return null;
    const daily = !!match[3] || suffix.startsWith('/天');
    const units = [...row.querySelectorAll('[class*="magnitude--"]')].filter(visible).map(unit => compact(unit.textContent));
    if (units.some(unit => unit !== '/天' && !(daily && unit === '天'))) return null;
    const fen = Number(match[1].replace(/,/g, '') + (match[2] ?? '').padEnd(2, '0'));
    if (!Number.isSafeInteger(fen)) return null;
    return daily || units.length ? { price: String(fen), priceUnit: 'day' } : { price: String(fen) };
  }

  function xianyuTitle(card) {
    const title = card.querySelector('[class*="row1-wrap-title--"]');
    return title?.getAttribute('title')?.trim() || text(card, '[class*="main-title--"]');
  }

  function xianyuTitleLengths(cards) {
    const shown = cards.filter(visible);
    if (!shown.length) return reply('no-cards');
    if (shown.length > 120) return reply('too-many-cards');
    const lengths = shown.map(card => Array.from(xianyuTitle(card)).length);
    return JSON.stringify({ status: 'xianyu-title-lengths', payload: {
      longestCodePoints: Math.max(...lengths),
      over255: lengths.filter(length => length > 255).length,
    } });
  }

  function readXianyu(titleLengthsOnly = false) {
    const markers = [...document.querySelectorAll(xianyuVerificationSelector)];
    const visibleMarkers = markers.filter(visible).length;
    report.verificationMarkers += markers.length;
    report.visibleVerificationMarkers += visibleMarkers;
    if (visibleMarkers > 0) return reply('verification');
    if (signInRequired()) return reply('login');

    const webViewRoot = document.querySelector(xianyuWebViewRoot);
    const root = webViewRoot ?? document.querySelector(xianyuLegacyRoot);
    report.resultContainer = root !== null;
    const pages = root?.querySelectorAll('[class*="search-pagination-page-box-active--"], [class*="search-page-tiny-page--"]') ?? [];
    if ([...pages].some(node => visible(node) && node.textContent.trim().split('/', 1)[0].trim() !== '1')) {
      return reply('invalid-search-state');
    }
    const cardSelector = webViewRoot ? `${xianyuLegacyCards}, ${xianyuWebViewCards}` : xianyuLegacyCards;
    const cards = [...(root?.querySelectorAll(cardSelector) ?? [])].filter(card => !card.closest('[class*="empty-feed-container"]'));
    if (titleLengthsOnly) return xianyuTitleLengths(cards);
    return readCards(cards, card => {
      const target = productAddress(card.getAttribute('href'), 'www.goofish.com', /^\/item$/);
      const ids = target?.searchParams.getAll('id') ?? [];
      const id = ids.length === 1 && /^[0-9]{1,30}$/.test(ids[0]) ? ids[0] : '';
      return { href: id ? target.origin + '/item?id=' + id : '', name: xianyuTitle(card), ...xianyuPrice(card),
        image: imageSource(card.querySelector('[class*="feeds-image-container--"] img')) };
    }, true);
  }

  function setSearchLayout(desktop) {
    if (window !== window.top || !document.head) return reply('layout-waiting');
    if (site === 'XIANYU' && [...document.querySelectorAll(xianyuVerificationSelector)].some(visible)) {
      return reply('verification');
    }
    const override = document.head.querySelector('meta[data-goods-hunter-viewport]');
    if (!desktop) {
      if (override) {
        const original = [...document.head.querySelectorAll('meta[name="viewport" i]')].reverse().find(tag => tag !== override);
        // Removing a viewport tag alone can leave its width in effect.
        override.content = original?.content ?? 'width=device-width';
        override.remove();
      }
      return reply('layout-standard');
    }
    const cardSelectors = {
      SURUGAYA: `${legacyCardSelector}, ${mobileCardSelector}`,
      MERCARI: mercariSearchLinks,
      MANDARAKE: mandarakeCards,
      YAHOO: `${yahooTitles}, ${yahooLegacyCards}`,
      YAHOO_FLEAMARKET: 'a[href^="/item/"]',
      XIANYU: `${xianyuLegacyCards}, ${xianyuWebViewCards.replace(':scope', xianyuWebViewRoot)}`,
    };
    const selector = cardSelectors[site];
    if (!selector || ![...document.querySelectorAll(selector)].some(visible)) return reply('layout-waiting');
    if (!override) {
      const viewport = document.createElement('meta');
      viewport.setAttribute('data-goods-hunter-viewport', '');
      viewport.name = 'viewport';
      viewport.content = 'width=1200';
      document.head.appendChild(viewport);
    }
    return reply('layout-wide');
  }

  function linkHref(link) {
    const raw = link?.getAttribute('href') ?? '';
    const resolved = link?.href;
    return productLink.test(raw) || typeof resolved !== 'string' ? raw : resolved;
  }

  function mobileThumbnail(row, href) {
    const id = productLink.exec(href)?.[1];
    for (const link of row.querySelectorAll('a[href]')) {
      if (productLink.exec(linkHref(link))?.[1] !== id) continue;
      const image = link.querySelector('img');
      if (image && visible(image)) return image;
    }
    return null;
  }

  function maskedPath(path) {
    const parts = path.split('/').filter(Boolean).slice(0, 8);
    return parts.map((part, index) => {
      const previous = parts[index - 1];
      const afterShopProduct = previous === 'product' && parts[index - 2] === 'shops';
      if (!afterShopProduct && !['detail', 'other', 'auction', 'item'].includes(previous) && publicPathParts.has(part)) return '/' + part;
      const suffix = part.match(/\.(html|php)$/i)?.[0].toLowerCase() ?? '';
      return '/{ID}' + suffix;
    }).join('');
  }

  function hrefForm(raw) {
    if (raw === null) return 'missing';
    const trimmed = raw.trim();
    if (!trimmed) return 'empty';
    if (trimmed.startsWith('//')) return 'protocol-relative';
    if (trimmed.startsWith('/')) return 'root-relative';
    if (/^[?#]/.test(trimmed)) return 'page-reference';
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return 'absolute';
    return 'relative';
  }

  function countVisibleDetailIDs(links) {
    const ids = new Set();
    for (const link of links) {
      if (!visible(link)) continue;
      const id = productLink.exec(linkHref(link))?.[1];
      if (id) ids.add(id);
    }
    return ids.size;
  }

  function describeRejectedLink({ card, row, link, href, position }, titleSelector) {
    const raw = link?.getAttribute('href') ?? null;
    const detail = {
      card: position,
      form: hrefForm(raw),
      checkedForm: hrefForm(href),
      titleMatches: countVisibleDetailIDs(card.querySelectorAll(titleSelector + ' a[href]')),
      rowMatches: countVisibleDetailIDs(row.querySelectorAll('a[href]')),
    };
    const reject = reason => ({ ...detail, reason });
    if (!link) return reject('title-anchor-missing');
    if (raw === null) return reject('href-missing');
    if (!raw.trim()) return reject('href-empty');

    let target;
    try {
      target = new URL(href, location.href);
    } catch {
      return reject('url-invalid');
    }
    if (target.protocol === 'javascript:') return reject('script-href');
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return reject('unsupported-scheme');
    detail.path = maskedPath(target.pathname);
    detail.query = target.search !== '';
    detail.fragment = target.hash !== '';
    if (target.protocol !== 'https:') return reject('insecure');
    if (target.hostname !== 'www.suruga-ya.jp') {
      const sameSite = target.hostname === 'suruga-ya.jp' || target.hostname.endsWith('.suruga-ya.jp');
      return reject(sameSite ? 'other-site-host' : 'external-host');
    }
    if (target.username || target.password || target.port) return reject('credentials-or-port');
    const prefix = productPath.exec(target.pathname)?.[0];
    if (!prefix) return reject('path-mismatch');
    const [id] = target.pathname.slice(prefix.length).split('/', 1);
    if (!id) return reject('id-missing');
    if (!/^[A-Za-z0-9]+$/.test(id)) {
      detail.idMarks = [
        id.includes('-') && 'dash',
        id.includes('_') && 'underscore',
        id.includes('.') && 'dot',
        id.includes('%') && 'escape',
        /[^A-Za-z0-9%._-]/.test(id) && 'other',
      ].filter(Boolean);
      return reject('id-chars');
    }
    return reject('href-format');
  }

  function sampleStructure({ x, y }) {
    const viewport = window.visualViewport;
    const hit = document.elementFromPoint(
      (viewport?.offsetLeft ?? 0) + x * (viewport?.width ?? window.innerWidth),
      (viewport?.offsetTop ?? 0) + y * (viewport?.height ?? window.innerHeight),
    );
    if (!hit || !visible(hit)) return reply('sample-miss');

    const page = new URL(location.href);
    const yahoo = site === 'YAHOO';
    const linkPath = anchor => {
      if (!anchor || !visible(anchor)) return '';
      try {
        const link = new URL(anchor.getAttribute('href'), page);
        const sameSite = yahoo ? auctionAddress(link.href) !== null : link.origin === page.origin;
        return sameSite && !link.username && !link.password &&
          link.pathname !== page.pathname ? link.pathname : '';
      } catch {
        return '';
      }
    };
    const detailLinks = {
      YAHOO: 'a[href*="/auction/"]',
      MERCARI: 'a[href*="/item/"], a[href*="/shops/product/"]',
      MANDARAKE: 'a[href*="/detailPage/item"]',
      YAHOO_FLEAMARKET: 'a[href*="/item/"]',
      XIANYU: 'a[href*="/item?"]',
    }[site] ?? 'a[href*="/product/detail/"], a[href*="/product/other/"]';
    let anchor = hit.closest('a[href]');
    let path = linkPath(anchor);
    for (let node = hit, depth = 0; !path && node && depth < 4; node = node.parentElement, depth++) {
      const nearby = [...node.querySelectorAll(detailLinks)].map(a => [a, linkPath(a)]).filter(([, value]) => value);
      if (nearby.length && nearby.every(([, value]) => value === nearby[0][1])) {
        [anchor, path] = nearby[0];
      } else if (nearby.length) {
        break;
      }
    }

    const layoutWords = new Set((
      'a active article b body box button c card cards cat category cell col column container content d detail details ' +
      'display dl dt dd div em fig figure flex footer goods grid group h1 h2 h3 h4 head header html i id iframe img image ' +
      'info inner item items js label layout left li link list listing lists main market marketplace media menu name nav ' +
      'new normal ol outer p pc photo picture place price product products result results right row rows search section ' +
      'smp sp span strong style sub summary table tbody td text th thead thum thumb thumbnail title top tr u ul used ' +
      'view wrapper wrap'
    ).split(' '));
    const label = value => {
      if (!value) return '';
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(value)) return '…';
      if (layoutWords.has(value.toLowerCase())) return value;
      // Keep layout words and mask other parts of arbitrary IDs or class names.
      return value.replace(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g,
        word => layoutWords.has(word.toLowerCase()) ? word : '…');
    };
    const nodes = [];
    for (let node = path ? anchor : hit; node && nodes.length < 12; node = node.parentElement) {
      const classes = [...node.classList].slice(0, 6);
      const selector = CSS.escape(node.localName) + classes.map(value => '.' + CSS.escape(value)).join('');
      const matches = [...document.querySelectorAll(selector)];
      nodes.push({ tag: label(node.localName), id: label(node.id), classes: classes.map(label),
        matches: matches.length, visible: matches.filter(visible).length });
      if (node === document.body) break;
    }
    const links = [...document.querySelectorAll(detailLinks)].filter(link => !yahoo || auctionAddress(link.getAttribute('href')));
    const legacyCards = {
      YAHOO: yahooLegacyCards,
      XIANYU: `${xianyuLegacyRoot} ${xianyuLegacyCards}`,
    }[site] ?? legacyCardSelector;
    return reply('structure', {
      path: maskedPath(path),
      viewportWidth: document.documentElement.clientWidth,
      legacyCards: document.querySelectorAll(legacyCards).length,
      detailLinks: links.length,
      visibleDetailLinks: links.filter(visible).length,
      nodes,
    });
  }

  try {
    if (sample && location.href !== sample.url) return reply('sample-page-changed');
    report.verificationTitle = /^(just a moment|attention required)\b/i.test(document.title.trim());
    const markers = [...document.querySelectorAll(cloudflareMarkers)];
    report.verificationMarkers = markers.length;
    report.visibleVerificationMarkers = markers.filter(visible).length;
    if (report.verificationTitle || markers.length) return reply('verification');
    if (yahooAccountCheck) return yahooAccountReadiness();
    if (taskSearch) {
      if (site === 'XIANYU' && [...document.querySelectorAll('#nc_1_wrapper')].some(visible)) return reply('verification');
      if (signInRequired(sample.requiresYahooLogin === true)) return reply('login');
      if (!sample.matchesTask) return reply('sample-page-changed');
      const ordinaryYahoo = site === 'YAHOO' && sample.requiresYahooLogin !== true;
      const canCheckRenderedCards = site === 'SURUGAYA' || ordinaryYahoo;
      if (document.readyState !== 'complete' && !(canCheckRenderedCards && document.readyState === 'interactive')) {
        return reply('sample-loading');
      }
    }
    if (sample?.kind === 'page-layout') return setSearchLayout(sample.desktop === true);
    if (sample?.kind === 'yahoo-result-state') return site === 'YAHOO' ? inspectYahooResult(sample) : reply('sample-miss');
    if (sample?.kind === 'xianyu-title-lengths') return site === 'XIANYU' ? readXianyu(true) : reply('sample-miss');
    if (sample && !taskSearch) return sampleStructure(sample);
    if (site === 'YAHOO') return taskSearch ? readYahoo(sample) : reply('yahoo-applied-task-condition');
    if (site === 'MERCARI') return readMercari();
    if (site === 'MANDARAKE') return readMandarake();
    if (site === 'YAHOO_FLEAMARKET') return readFleamarket();
    if (site === 'XIANYU') return readXianyu();

    report.resultContainer = document.querySelector('#search_result, ' + mobileContainer) !== null;
    if (verifiedEmpty(surugayaNotices, emptyTexts)) {
      if (taskSearch && document.readyState !== 'complete') return reply('sample-loading');
      return encode([]);
    }
    let candidates = [...document.querySelectorAll(legacyCardSelector)];
    let cards = candidates.filter(visible);
    let mobile = false;
    if (cards.length === 0) {
      const mobileCandidates = [...document.querySelectorAll(mobileCardSelector)];
      if (mobileCandidates.length) {
        mobile = true;
        candidates = mobileCandidates;
        cards = candidates.filter(visible);
      }
    }
    report.candidates = candidates.length;
    report.visibleCards = cards.length;
    if (cards.length === 0) return reply('no-cards');
    if (cards.length > 120) return reply('too-many-cards');

    const titleSelector = mobile ? '.itemTitle > h3.product-name' : '.item_detail .title';
    const rows = cards.map((card, index) => {
      const link = card.querySelector(titleSelector + ' > a');
      return {
        card,
        row: mobile ? card.parentElement.parentElement : card,
        link,
        href: linkHref(link),
        position: index + 1,
        name: text(card, mobile ? titleSelector : '.item_detail .product-name'),
      };
    });
    const invalidLinks = rows.filter(row => !productLink.test(row.href));
    report.invalidNames = rows.filter(row => !row.name).length;
    report.invalidLinks = invalidLinks.length;
    if (invalidLinks.length) {
      report.linkFailures = invalidLinks.slice(0, maxLinkDiagnostics).map(row => describeRejectedLink(row, titleSelector));
    }
    if (report.invalidNames || report.invalidLinks) return reply('invalid-cards');
    return encode(rows.map(({ row, href, name }) => {
      const thumbnail = row.querySelector('.thum img') ?? (mobile ? mobileThumbnail(row, href) : null);
      const image = thumbnail?.getAttribute('data-src') || thumbnail?.currentSrc || thumbnail?.getAttribute('src') || '';
      return { href, name, image, price: text(row, '.item_price .price_teika strong'), marketPrice: text(row, '.item_price .mgnB5.mgnT5 strong') };
    }));
  } catch {
    return reply('script-error');
  }
})
