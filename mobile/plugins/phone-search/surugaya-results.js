((maxResultChars, sample) => {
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
  const mobileContainer = '#content .container.main_container';
  const mobileCardSelector = mobileContainer + ' > .container > .wrapper > .boxB';
  const productPath = /^\/product\/(?:detail|other)\//;
  const productLink = /^(?:https:\/\/www\.suruga-ya\.jp)?\/product\/(?:detail|other)\/([A-Za-z0-9]+)\/?(?:[?#]|$)/;
  const publicPathParts = new Set(['smp', 'sp', 'mobile', 'product', 'products', 'detail', 'other', 'item', 'items', 'goods', 'search']);
  const maxLinkDiagnostics = 6;
  const text = (card, selector) => card.querySelector(selector)?.textContent.trim() ?? '';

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
      if (previous !== 'detail' && previous !== 'other' && publicPathParts.has(part)) return '/' + part;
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
    const linkPath = anchor => {
      if (!anchor || !visible(anchor)) return '';
      try {
        const link = new URL(anchor.getAttribute('href'), page);
        return link.origin === page.origin && !link.username && !link.password &&
          link.pathname !== page.pathname ? link.pathname : '';
      } catch {
        return '';
      }
    };
    const detailLinks = 'a[href*="/product/detail/"], a[href*="/product/other/"]';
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
    const links = [...document.querySelectorAll(detailLinks)];
    return reply('structure', {
      path: maskedPath(path),
      legacyCards: document.querySelectorAll(legacyCardSelector).length,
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
