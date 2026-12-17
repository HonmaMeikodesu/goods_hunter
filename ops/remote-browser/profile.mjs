// Optional, one desktop per account. Playwright controls Chromium over a
// private pipe. The HTTP listener only accepts fixed marketplace operations.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const script = readFileSync(new URL('./search-results.js', import.meta.url), 'utf8').trim();
const hosts = new Set(['jp.mercari.com', 'auctions.yahoo.co.jp', 'www.suruga-ya.jp',
  'order.mandarake.co.jp', 'paypayfleamarket.yahoo.co.jp', 'www.goofish.com']);

function target(route, input) {
  if (route === '/flea') {
    if (!Number.isSafeInteger(input.page) || input.page < 1 || typeof input.keyword !== 'string') throw Error();
    const url = new URL('https://paypayfleamarket.yahoo.co.jp/search/' + encodeURIComponent(input.keyword));
    url.search = new URLSearchParams({ withSpeller: 0, sort: 'openTime', order: 'desc', open: 1, page: input.page });
    return url;
  }
  const url = new URL(input.target_url);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.has(url.hostname)) throw Error();
  if (route === '/xianyu' && url.hostname !== 'www.goofish.com') throw Error();
  return url;
}

async function flea(page, input) {
  const props = await page.evaluate(() => JSON.parse(document.getElementById('__NEXT_DATA__')?.textContent || '{}').props);
  const data = props?.initialState?.searchState?.search;
  const params = data?.searchParams;
  const result = data?.result;
  if (props?.pageProps?.currentPage !== input.page || props.pageProps.query !== input.keyword ||
      params?.query !== input.keyword || params.sort !== 'openTime' || params.order?.toLowerCase() !== 'desc' ||
      params.itemStatus !== 'open' || !Array.isArray(result?.items) || result.totalResultsReturned !== result.items.length ||
      !Number.isSafeInteger(result.totalResultsAvailable)) return;
  return { success: true, source: 'yahooFleamarket', keyword: input.keyword, page: input.page,
    offset: result.offset, totalResultsAvailable: result.totalResultsAvailable,
    items: result.items.map(item => ({id: item.id, name: item.title, status: item.itemStatus, price: item.price,
      thumbnailImageURL: item.thumbnailImageUrl})) };
}

async function read(page, route, input, url) {
  // Leave time for serialization and the tunnel within the Go client's 120s deadline.
  const end = Date.now() + 105000;
  const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 85000 });
  do {
    const current = new URL(page.url());
    if (current.hostname === 'login.yahoo.co.jp' || current.hostname.endsWith('.login.yahoo.co.jp') ||
        current.hostname === 'passport.goofish.com' || response?.status() === 401) return {code: 'LOGIN_REQUIRED'};
    if (current.origin !== url.origin) return {code: 'TARGET_MISMATCH'};
    if (await page.evaluate(() => /^(just a moment|attention required)\b/i.test(document.title.trim()) ||
        !!document.querySelector('#challenge-form,#cf-please-wait,#cf-challenge-running'))) return {code:'CHALLENGE_REQUIRED'};
    if (route === '/xianyu') {
      const sample = { kind: 'search-readiness', url: current.href, matchesTask: true, includeResults: true };
      const result = JSON.parse(await page.evaluate(script + '(2000000,' + JSON.stringify(sample) + ',"XIANYU")'));
      if (result.status === 'login') return {code: 'LOGIN_REQUIRED'};
      if (result.status === 'verification') return {code: 'CHALLENGE_REQUIRED'};
      if (result.status === 'ready') return JSON.parse(result.payload);
    } else if (route === '/flea') {
      const result = await flea(page, input);
      if (result) return result;
    } else {
      const ready = await page.evaluate(({search, page_loaded_assertion: text}) => {
        if (search) return !!document.querySelector(search.itemSelector) ||
          [...document.querySelectorAll(search.emptySelector)].some(el => search.emptyTexts.some(s => el.textContent.includes(s)));
        if (location.hostname === 'jp.mercari.com' && location.pathname.startsWith('/item/')) {
          const price = document.querySelector('[data-testid="price"], [data-testid="converted-currency-section"] > p:nth-child(3)');
          const sold = document.querySelector('div[role="img"][data-testid="thumbnail-sticker"][aria-label="売り切れ"]');
          return !!document.querySelector('meta[property="og:title"][content]') && (/[0-9]/.test(price?.textContent || '') || !!sold);
        }
        return document.documentElement.outerHTML.includes(text);
      }, input);
      if (ready) return {success: true, url: page.url(), content: await page.content()};
    }
    await delay(500);
  } while (Date.now() < end);
  return {code: 'FETCH_TIMEOUT'};
}

export function profileServer(context) {
  let repair;
  return createServer(async (req, res) => {
    function reply(status, data) {
      res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify(data));
    }
    if (req.method === 'GET' && req.url === '/health') return reply(200, {success:true, source:'profile'});
    if (req.method !== 'POST' || req.headers.origin || req.headers['content-type'] !== 'application/json' ||
        !['/page','/flea','/xianyu','/repair'].includes(req.url)) return reply(400, {});
    let page;
    try {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 65536) return reply(413, {});
      }
      const input = JSON.parse(raw);
      const url = target(req.url, input);
      page = await context.newPage();
      if (req.url === '/repair') {
        repair = page;
        await page.bringToFront();
        void page.goto(url.href).catch(() => {});
        page = undefined; // the user closes this tab
        return reply(200, {success:true});
      }
      if (repair && !repair.isClosed()) await repair.bringToFront().catch(() => {});
      if (url.hostname === 'jp.mercari.com') await page.addInitScript(() => {
        if (location.origin === 'https://jp.mercari.com') localStorage.setItem('userPreferenceCurrencyCode', '"JPY"');
      });
      const result = await read(page, req.url, input, url);
      reply(result.code ? 422 : 200, result);
    } catch {
      reply(502, {code:'FETCH_FAILED'});
    } finally {
      await page?.close().catch(() => {});
    }
  });
}

if (process.env.COLLECT_IN_BROWSER === '1') {
  const context = await chromium.launchPersistentContext('/profile', {
    executablePath: '/usr/bin/chromium', headless: false, viewport: null,
    args: ['--window-position=0,0', '--window-size=1024,768', '--no-first-run'],
  });
  const server = profileServer(context);
  context.on('close', () => server.close());
  process.on('SIGTERM', () => void context.close());
  server.listen(6090, '0.0.0.0');
}
