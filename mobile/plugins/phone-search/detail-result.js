((site) => {
  const read = selector => document.querySelector(selector)?.textContent.trim() ?? '';
  const meta = key => document.querySelector('meta[property="og:' + key + '"]')?.content?.trim() ?? '';
  const norm = text => (text ?? '').normalize('NFKC').replace(/\s+/g, '').replace(/[。.:]+$/, '');
  const shown = el => !el.closest('[hidden],[aria-hidden=true],script,template');
  const label = (el, names) => shown(el) && [el.value, el.getAttribute('aria-label'), el.getAttribute('alt'),
    el.querySelector('img[alt]')?.alt, el.textContent].some(text => names.includes(norm(text)));
  if (document.querySelector('#challenge-form,#cf-challenge-running,#cf-please-wait') ||
      /^(just a moment|attention required)/i.test(document.title)) return JSON.stringify({status: 'verification'});
  const name = meta('title');
  if (!name) return null;
  let price = '', sold = false, canBuy = false;
  if (site === 'YAHOO') {
    for (const dt of document.querySelectorAll('dt')) {
      if (!['現在','現在価格','現在の価格'].includes(norm(dt.textContent)) || dt.nextElementSibling?.tagName !== 'DD') continue;
      const dd = dt.nextElementSibling;
      price = dd.textContent.trim();
      if (/税/.test(price)) price = dd.querySelector('span,strong')?.textContent.trim() ?? price;
      break;
    }
    sold = [...document.querySelectorAll('h1,h2,[role=status],[role=alert]')].some(el =>
      shown(el) && ['このオークションは終了しています','このオークションは終了しました','オークションは終了しました'].includes(norm(el.textContent)));
  } else if (site === 'MERCARI') {
    price = read('[data-testid="converted-currency-section"] > p:nth-child(3)') || read('[data-testid="price"]');
    sold = !!document.querySelector('[role=img][data-testid="thumbnail-sticker"][aria-label="売り切れ"]');
  } else if (site === 'SURUGAYA') {
    sold = [...document.querySelectorAll('button,input,[role=button]')].some(el =>
      label(el, ['入荷待ちリストへ','入荷待ちリストに追加']));
    if (!sold) {
      price = read('.text-price-detail.price-buy');
      canBuy = [...document.querySelectorAll(':is(#price_group,.price_group) :is(button,input,a,[role=button])')]
        .some(el => !el.closest('[disabled],[aria-disabled=true]') && label(el, ['カートに入れる']));
    }
  } else if (site === 'MANDARAKE') {
    price = read('.shohin_price.__price+p');
    sold = !!document.querySelector('.operate .soldout');
  }
  if (!price && !sold && !canBuy) return null;
  return JSON.stringify({pageUrl: location.href, detail: {name, price, image: meta('image'), sold, canBuy}});
})
