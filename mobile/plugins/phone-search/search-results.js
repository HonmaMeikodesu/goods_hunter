((maxResultChars, sample, site = 'SURUGAYA') => {
  const report = {};
  const reply = (status, payload) => JSON.stringify({ status, report, payload });
  const encode = items => {
    const payload = JSON.stringify({ pageUrl: location.href, items });
    report.payloadChars = payload.length;
    return payload.length > maxResultChars ? reply('too-large') : reply('ready', payload);
  };
  const visible = node => node.getClientRects().length > 0 &&
    !node.closest('[hidden], [aria-hidden="true"], script, style, template, noscript') &&
    getComputedStyle(node).visibility === 'visible';
  const normalize = value => value.normalize('NFKC').replace(/[\s\uFEFF]+/g, '').replace(/[。.]+$/, '');
  const emptyTexts = ['該当件数:0件', '該当件数:0件中', '該当する商品がありません', '該当する商品はありません', '該当する商品が見つかりませんでした'];
  const legacyCardSelector = '#search_result .item_box .item';
  const yahooLegacyCards = '.Result__body .Products__items .Product';
  const yahooTitles = 'a[href*="/auction/"][data-cl-params*="_cl_vmodule:aal"] [data-grid-item-title]';
  const mobileContainer = '#content .container.main_container';
  const mobileCardSelector = mobileContainer + ' > .container > .wrapper > .boxB';
  const productPath = /^\/product\/(?:detail|other)\//;
  const productLink = /^(?:https:\/\/www\.suruga-ya\.jp)?\/product\/(?:detail|other)\/([A-Za-z0-9]+)\/?(?:[?#]|$)/;
  const publicPathParts = new Set(['smp', 'sp', 'mobile', 'product', 'products', 'detail', 'other', 'item', 'items',
    'goods', 'search', 'jp', 'auction', 'shops', 'order', 'detailPage']);
  const yahooAuctionHosts = new Set(['auctions.yahoo.co.jp', 'page.auctions.yahoo.co.jp']);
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
        return auctionNumber(row.textContent.trim().slice(label.length), '円');
      }
    }
    return '';
  }

  function readYahoo() {
    const notices = document.querySelectorAll('.Result__body .Products .Notice, .Result__body p, main p, main h2, [role=main] p');
    const empty = ['条件に一致する商品は見つかりませんでした', '一致する商品はありません。キーワードの一部を利用した結果を表示しています'];
    let candidates = [...document.querySelectorAll(yahooTitles)].filter(title =>
      title.closest('a')?.getAttribute('data-cl-params')?.split(';').includes('_cl_vmodule:aal'));
    let cards = candidates.filter(visible);
    const modern = cards.length > 0;
    const legacyTitle = '.Product__detail .Product__titleLink';
    if (!modern) {
      const legacy = [...document.querySelectorAll(yahooLegacyCards)].filter(card =>
        pageAddress(card.querySelector(legacyTitle)?.getAttribute('href'))?.hostname !== 'paypayfleamarket.yahoo.co.jp');
      if (legacy.length) {
        candidates = legacy;
        cards = legacy.filter(visible);
      }
    }
    report.resultContainer = candidates.length > 0 || document.querySelector('.Result__body .Products') !== null;
    if ([...notices].some(node => visible(node) && empty.includes(normalize(node.textContent)))) return encode([]);
    report.candidates = candidates.length;
    report.visibleCards = cards.length;
    if (cards.length === 0) return reply('no-cards');
    if (cards.length > 120) return reply('too-many-cards');

    const items = cards.map(card => {
      const link = modern ? card.closest('a') : card.querySelector(legacyTitle);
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
      const image = (modern ? '' : link?.getAttribute('data-auction-img')) ||
        photo?.getAttribute('data-src') || photo?.currentSrc || photo?.getAttribute('src') || '';
      return { href: target ? target.origin + target.pathname : '', name, image,
        price: price || buyNow, buyNow, bidCount: auctionNumber(bidText ?? '', '件') };
    });
    report.invalidNames = items.filter(item => !item.name).length;
    report.invalidLinks = items.filter(item => !item.href).length;
    report.invalidPrices = items.filter(item => !item.price).length;
    if (report.invalidNames || report.invalidLinks) return reply('invalid-cards');
    if (report.invalidPrices) return reply('invalid-prices');
    return encode(items);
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
    const link = 'li[data-testid="item-cell"] a[data-testid="thumbnail-link"]';
    const candidates = [...document.querySelectorAll('#item-grid ' + link + ', [data-testid="search-item-grid"] ' + link +
      ', ' + link + '[data-location^="search_result:"][data-location*=":item_list:"]')];
    report.resultContainer = candidates.length > 0 || document.querySelector('#item-grid, [data-testid="search-item-grid"]') !== null;
    if (verifiedEmpty('main p, main h2, main h3, [data-testid="search-no-results"], #item-grid p',
      ['該当する商品が見つかりませんでした', '該当する商品がありません', '該当する商品はありません'])) return encode([]);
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
    const candidates = [...document.querySelectorAll('.entry .thumlarge .block')];
    report.resultContainer = document.querySelector('.entry .thumlarge') !== null;
    if (verifiedEmpty('.list_nav__count, .entry p, .entry h2, .entry .notice',
      ['検索結果0', '検索結果0件', '該当する商品がありません', '該当する商品はありません'])) return encode([]);
    return readCards(candidates, card => {
      const title = card.querySelector('.title a');
      const href = title?.getAttribute('href');
      if (card.querySelector('.soldout') || href === '#adult_confirm') return null;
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

  function xianyuFen(card) {
    const row = card.querySelector('[class*="row3-wrap-price--"]');
    if (!row || [...row.querySelectorAll('[class*="magnitude--"]')].some(visible)) return '';
    const wrap = row.querySelector('[class*="price-wrap--"]');
    if (!wrap || !visible(wrap)) return '';
    const amount = wrap.textContent.trim().normalize('NFKC').replace(/[\s\uFEFF]+/g, '');
    const match = amount.match(/^¥?([0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.([0-9]{1,2}))?$/);
    if (!match) return '';
    const fen = Number(match[1].replace(/,/g, '') + (match[2] ?? '').padEnd(2, '0'));
    return Number.isSafeInteger(fen) ? String(fen) : '';
  }

  function readXianyu() {
    if ([...document.querySelectorAll('iframe[src*="passport.goofish.com/"], #nc_1_wrapper')].some(visible)) {
      return reply('verification');
    }
    const root = document.querySelector('[class*="search-container--"]');
    report.resultContainer = root !== null;
    const pages = root?.querySelectorAll('[class*="search-pagination-page-box-active--"], [class*="search-page-tiny-page--"]') ?? [];
    if ([...pages].some(node => visible(node) && node.textContent.trim().split('/', 1)[0].trim() !== '1')) {
      return reply('invalid-search-state');
    }
    const cards = [...(root?.querySelectorAll('[class*="feeds-list-container--"] a[class*="feeds-item-wrap--"][href]') ?? [])]
      .filter(card => !card.closest('[class*="empty-feed-container--"]'));
    return readCards(cards, card => {
      const target = productAddress(card.getAttribute('href'), 'www.goofish.com', /^\/item$/);
      const ids = target?.searchParams.getAll('id') ?? [];
      const id = ids.length === 1 && /^[0-9]{1,30}$/.test(ids[0]) ? ids[0] : '';
      const title = card.querySelector('[class*="row1-wrap-title--"]');
      const name = title?.getAttribute('title')?.trim() || text(card, '[class*="main-title--"]');
      return { href: id ? target.origin + '/item?id=' + id : '', name, price: xianyuFen(card),
        image: imageSource(card.querySelector('[class*="feeds-image-container--"] img')) };
    }, true);
  }

  function linkHref(link, mobile) {
    const raw = link?.getAttribute('href') ?? '';
    // Keep the original href when it matches the extraction pattern.
    return mobile && !productLink.test(raw) ? link?.href ?? '' : raw;
  }

  function mobileThumbnail(row, href) {
    const id = productLink.exec(href)?.[1];
    for (const link of row.querySelectorAll('a[href]')) {
      if (productLink.exec(linkHref(link, true))?.[1] !== id) continue;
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

  function countVisibleDetailIDs(links, mobile) {
    const ids = new Set();
    for (const link of links) {
      if (!visible(link)) continue;
      const id = productLink.exec(linkHref(link, mobile))?.[1];
      if (id) ids.add(id);
    }
    return ids.size;
  }

  function describeRejectedLink({ card, row, link, href, position }, titleSelector, mobile) {
    const raw = link?.getAttribute('href') ?? null;
    const detail = {
      card: position,
      form: hrefForm(raw),
      checkedForm: hrefForm(href),
      titleMatches: countVisibleDetailIDs(card.querySelectorAll(titleSelector + ' a[href]'), mobile),
      rowMatches: countVisibleDetailIDs(row.querySelectorAll('a[href]'), mobile),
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
    return reply('structure', {
      path: maskedPath(path),
      legacyCards: document.querySelectorAll(yahoo ? yahooLegacyCards : legacyCardSelector).length,
      detailLinks: links.length,
      visibleDetailLinks: links.filter(visible).length,
      nodes,
    });
  }

  try {
    if (sample && location.href !== sample.url) return reply('sample-page-changed');
    report.verificationTitle = /^(just a moment|attention required)\b/i.test(document.title.trim());
    const markers = [...document.querySelectorAll('#challenge-form, #cf-challenge-running, #cf-please-wait')];
    report.verificationMarkers = markers.length;
    report.visibleVerificationMarkers = markers.filter(visible).length;
    if (report.verificationTitle || markers.length) return reply('verification');
    if (sample) return sampleStructure(sample);
    if (site === 'YAHOO') return readYahoo();
    if (site === 'MERCARI') return readMercari();
    if (site === 'MANDARAKE') return readMandarake();
    if (site === 'YAHOO_FLEAMARKET') return readFleamarket();
    if (site === 'XIANYU') return readXianyu();

    report.resultContainer = document.querySelector('#search_result, ' + mobileContainer) !== null;
    const notices = document.querySelectorAll('#search_header .hit, #search_result > p, #search_result > h2, #search_result > .notice');
    if ([...notices].some(node => visible(node) && emptyTexts.includes(normalize(node.textContent)))) {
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
        href: linkHref(link, mobile),
        position: index + 1,
        name: text(card, mobile ? titleSelector : '.item_detail .product-name'),
      };
    });
    const invalidLinks = rows.filter(row => !productLink.test(row.href));
    report.invalidNames = rows.filter(row => !row.name).length;
    report.invalidLinks = invalidLinks.length;
    if (invalidLinks.length) {
      report.linkFailures = invalidLinks.slice(0, maxLinkDiagnostics).map(row => describeRejectedLink(row, titleSelector, mobile));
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
