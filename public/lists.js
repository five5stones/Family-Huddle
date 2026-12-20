import { birthdayOccurrence } from './birthdays.js';
import { trolleyExpiry } from './shopping.js';

const views = { shopping: 'Shopping', birthdays: 'Birthdays', cards: 'Cards & Invite Lists', reports: 'Prices' };
const priceTypes = { unknown: 'Unknown', regular: 'Regular', promotion: 'Promotion', loyalty: 'Loyalty' };
const months = Array.from({ length: 12 }, (_, index) => new Date(2000, index, 1).toLocaleDateString('en-GB', { month: 'long' }));
const money = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
const natural = new Intl.Collator('en-GB', { numeric: true, sensitivity: 'base' });
const endpoints = '/api/household';
const rowURL = (list, row = '') => endpoints + '/lists/' + list.id + '/rows' + (row ? '/' + row : '');
const pounds = value => value == null ? '' : (value / 100).toFixed(2);
const pence = value => value === '' ? null : Math.round(Number(value) * 100);

function receiptLines(text) {
  return text.split(/\r?\n/).flatMap(line => {
    const found = line.trim().match(/^(.+?)\s+£?\s*(\d{1,4}[.,]\d{2})\s*$/);
    if (!found || /^(sub\s?total|total|balance|change|cash|card|vat|saving|discount|payment|amount|visa|mastercard)\b/i.test(found[1])) return [];
    return [{ name: found[1].trim(), price: found[2].replace(',', '.') }];
  });
}

function compareText(value) {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export async function setupLists({ api, html, closeButton, dialogAction, toast, today }) {
  const page = document.querySelector('#lists-view');
  const dialog = document.querySelector('#lists-dialog');
  const query = new URLSearchParams(location.search);
  const currentYear = Number(today.slice(0, 4));
  let view = Object.hasOwn(views, query.get('view')) ? query.get('view') : 'shopping';
  let data;
  let selected = query.get('list') || '';
  let store = '';
  let aisle = '';
  let year = currentYear;
  let gesture;
  let updating = false;
  let report;
  let reportFilters = { from: today.slice(0, 4) + '-01-01', to: today, store: '', basis: 'regular' };
  if (view === 'reports' && /^\d{4}-\d{2}-\d{2}$/.test(query.get('from') || '') && query.get('from') <= today) reportFilters.from = query.get('from');
  if (view === 'reports' && /^[a-f0-9-]{36}$/.test(query.get('store') || '')) reportFilters.store = query.get('store');
  let historyProduct = /^[a-f0-9-]{36}$/.test(query.get('product') || '') ? query.get('product') : '';
  let period = 'custom';
  let reportExternal = false;
  let productQuery = '';
  let expiryTimer;
  let clockOffset = 0;
  let adding = false;
  const collapsedTrolleys = new Set();
  const shoppingTime = () => Date.now() + clockOffset;

  function modal(title, body) {
    dialog.innerHTML = '<div class="dialog-head"><h2 id="lists-dialog-title">' + html(title) + '</h2>' + closeButton() + '</div>' + body;
    if (!dialog.open) dialog.showModal();
  }

  function form(tag, submit, remove) {
    return '<form>' + tag + '<p class="error" role="alert"></p><div class="dialog-actions">' +
      (remove ? '<button type="button" class="danger" data-delete>' + html(remove) + '</button>' : '') +
      '<button type="button" data-close class="secondary cancel">Cancel</button><button class="primary">' + html(submit) + '</button></div></form>';
  }

  async function load() {
    data = await api(endpoints);
    clockOffset = Number.isFinite(data.serverTime) ? data.serverTime - Date.now() : 0;
    if (view === 'reports') {
      const [summary, scan] = await Promise.all([api(endpoints + '/reports?' + new URLSearchParams(reportFilters)),
        api(endpoints + '/ocr/config').catch(() => ({}))]);
      report = summary;
      if (!report.products.some(product => product.id === historyProduct)) historyProduct = '';
      reportExternal = scan.external === true;
    }
    render();
  }

  function typeOptions(selected) {
    return Object.entries(priceTypes).map(([key, name]) => '<option value="' + key + '"' + (selected === key ? ' selected' : '') + '>' + name + '</option>').join('');
  }

  function reportMarkup() {
    if (!report) return '<p class="list-empty">Loading price history…</p>';
    const shopOptions = report.stores.map(item => '<option value="' + item.id + '"' + (reportFilters.store === item.id ? ' selected' : '') + '>' + html(item.name) + '</option>').join('');
    const products = new Map(report.products.map(product => [product.id, product]));
    const titled = id => {
      const product = products.get(id);
      return html(product?.name || 'Product') + (product?.size ? ' · ' + html(product.size) : '');
    };
    const format = price => price == null ? '—' : money.format(price / 100);
    const signed = (amount, suffix = '') => amount === null ? '—' : (amount > 0 ? '+' : '') + (suffix ? amount.toFixed(1) + suffix : format(amount));
    const stale = date => (Date.parse(report.to) - Date.parse(date)) / 86400000 > 28 ? ' · stale' : '';
    const display = observation => observation ? format(observation.price) + '<small>' + observation.purchased_on + stale(observation.purchased_on) + '</small>' : 'Insufficient price history';
    const rows = [...report.changes].sort((a, b) => (Math.abs(b.difference) || 0) - (Math.abs(a.difference) || 0));
    const eligible = rows.filter(row => !stale(row.latest.purchased_on));
    const cheapest = new Map();
    for (const row of eligible) {
      const last = row.latest;
      const key = last.product_id + ':' + last.amount + ':' + last.unit;
      if (!cheapest.has(key) || cheapest.get(key).price > last.price) cheapest.set(key, last);
    }
    const compareBasket = report.basket.length ? '<ul class="huddle-list">' + report.comparisons.filter(item => !reportFilters.store || item.id === reportFilters.store).map(item =>
      '<li class="huddle-row"><div class="row-copy"><strong>' + html(item.store) + '</strong><small>' + item.matched + ' of ' + report.basket.length + ' products matched' + (item.oldest ? ' · oldest price ' + item.oldest + stale(item.oldest) : '') +
      (item.missing.length ? ' · missing ' + item.missing.map(titled).join(', ') : '') + '</small></div><div>' +
      (item.matched ? (item.matched < report.basket.length ? '<small>Matched items</small> ' : '') + format(item.previous) + ' → ' + format(item.latest) +
        ' (' + signed(item.latest - item.previous) + ', ' + (item.previous ? signed((item.latest / item.previous - 1) * 100, '%') : '—') + ')' : 'Insufficient price history') + '</div></li>').join('') + '</ul>' :
      '<p class="list-empty">Choose the products and quantities you regularly buy.</p>';
    const history = report.history.filter(row => row.product_id === historyProduct).slice(0, 40);
    const maxPrice = Math.max(1, ...history.map(row => row.price));
    const recordedTotals = report.receipts.filter(item => item.total !== null);
    const spend = recordedTotals.reduce((sum, receipt) => sum + receipt.total, 0);
    const weeks = Math.max(1, ((Date.parse(report.to) - Date.parse(report.from)) / 86400000 + 1) / 7);
    const mostPurchased = [...Map.groupBy(report.receipts.flatMap(receipt => receipt.lines), line => line.productId)]
      .sort((a, b) => b[1].length - a[1].length).slice(0, 3).map(([id]) => titled(id)).join(', ');
    const storeSpending = [...Map.groupBy(recordedTotals, receipt => receipt.store)].map(([name, receipts]) =>
      html(name) + ' ' + format(receipts.reduce((sum, receipt) => sum + receipt.total, 0))).join(' · ');
    const periodOptions = { custom: 'Custom', weekly: 'This week', monthly: 'This month', quarterly: 'This quarter', annual: 'This year' };
    return '<form class="list-controls report-controls" data-report><label>Period<select data-report-period aria-label="Period">' +
      Object.entries(periodOptions).map(([key, label]) => '<option value="' + key + '"' + (period === key ? ' selected' : '') + '>' + label + '</option>').join('') +
      '</select></label><label>From<input type="date" name="from" required value="' + reportFilters.from + '"></label>' +
      '<label>To<input type="date" name="to" required value="' + reportFilters.to + '"></label><label>Store<select name="store" aria-label="Report store"><option value="">All stores</option>' +
      shopOptions + '</select></label><label>Price type<select name="basis" aria-label="Price type">' + typeOptions(reportFilters.basis) +
      '</select></label><button class="secondary">Apply</button></form><div class="list-controls"><h2>Product price changes</h2>' +
      '<label>Sort<select data-price-sort aria-label="Sort price changes"><option value="money">Biggest £ change</option><option value="percentage">Biggest % change</option><option value="rise">Biggest rise</option><option value="fall">Biggest fall</option></select></label></div>' +
      '<p class="help report-note">Based on recorded prices. Prices older than 28 days are marked stale.</p>' +
      (rows.length ? '<div class="report-scroll"><table class="price-table"><thead><tr><th>Product / shop</th><th>Baseline</th><th>Latest</th><th>Change</th></tr></thead><tbody>' + rows.map(row => {
        const last = row.latest;
        const best = cheapest.get(last.product_id + ':' + last.amount + ':' + last.unit);
        const unit = { g: 'kg', ml: 'litre', item: 'item' }[last.unit];
        return '<tr data-change="' + (row.difference ?? 0) + '" data-percent="' + (row.percentage ?? 0) + '"><th scope="row">' + titled(last.product_id) + '<small>' + html(last.store) +
          (best && best.store_id !== last.store_id ? ' · lowest recent: ' + html(best.store) + ' ' + format(best.price) : '') +
          (row.smallerPack ? ' · smaller recorded pack' : '') + (row.unitPriceIncrease ? ' · higher price per unit' : '') + '</small></th><td>' + display(row.previous) + '</td><td>' + display(last) +
          (last.amount && unit ? '<small>' + format(Math.round(last.price * (last.unit === 'item' ? 1 : 1000) / last.amount)) + ' / ' + unit + '</small>' : '') + '</td><td class="' +
          (row.difference > 0 ? 'price-up' : row.difference < 0 ? 'price-down' : '') + '">' + signed(row.difference) + '<small>' + signed(row.percentage, '%') + '</small></td></tr>';
      }).join('') + '</tbody></table></div>' : '<p class="list-empty">No recorded prices match these filters.</p>') +
      '<div class="list-controls"><h2>Product history</h2><label>Product<select data-history-product aria-label="Product"><option value="">Choose product</option>' +
        report.products.map(product => '<option value="' + product.id + '"' + (historyProduct === product.id ? ' selected' : '') + '>' + titled(product.id) + '</option>').join('') + '</select></label></div>' +
      (historyProduct && !history.length ? '<p class="list-empty">No observations in this period.</p>' : '') +
      (history.length ? '<ul class="huddle-list price-chart">' + history.map(row =>
        '<li class="huddle-row"><div class="row-copy"><strong>' + row.purchased_on + ' · ' + html(row.store) + '</strong><small>' + priceTypes[row.type] + ' · ' + row.source + '</small>' +
        '<span class="price-bar" aria-hidden="true" style="--bar:' + Math.round(row.price / maxPrice * 100) + '%"></span></div><strong>' + format(row.price) + '</strong></li>').join('') + '</ul>' : '') +
      '<div class="list-controls"><h2>Regular basket</h2><button class="secondary" data-action="basket">Edit basket</button></div>' + compareBasket +
      (report.storeComparison.length && !reportFilters.store ?
        '<h2 class="list-section-label">Same basket across stores</h2><p class="list-empty">' + report.commonBasketCount + ' of ' + report.basket.length +
        ' products matched and current at every compared store · ' + report.storeComparison.map(row => html(row.store) + ' ' + format(row.total)).join(' · ') + '</p>' : '') +
      (reportExternal ? '<div><button class="secondary" data-action="insights">Generate AI insights</button><p class="help" data-insight hidden></p></div>' : '') +
      '<h2 class="list-section-label">Receipt spending</h2><p class="list-empty">' + format(spend) + ' across ' + recordedTotals.length + ' recorded receipt totals' +
        (recordedTotals.length ? '<br>Weekly average ' + format(Math.round(spend / weeks)) + (storeSpending ? '<br>' + storeSpending : '') : '') +
        (mostPurchased ? '<br>Most frequently recorded: ' + mostPurchased : '') + '</p>' +
      (report.receipts.length ? '<ul class="huddle-list">' + report.receipts.map(item => '<li class="huddle-row"><div class="row-copy"><strong>' + html(item.store) +
        '</strong><small>' + item.purchased_on + ' · ' + format(item.total) + '</small></div><button class="secondary" data-receipt="' + item.id + '">Edit receipt</button></li>').join('') + '</ul>' : '');
  }

  function editBasket() {
    const chosen = new Map(report.basket.map(item => [item.product_id, item.quantity]));
    modal('Regular basket', form('<p class="help">Enter a fixed quantity for each product you want to compare.</p>' +
      report.products.map(item => '<label>' + html(item.name) + (item.size ? ' · ' + html(item.size) : '') + '<input type="number" min="0" max="1000" data-product="' +
      item.id + '" value="' + (chosen.get(item.id) || 0) + '"></label>').join(''), 'Save basket'));
    const editor = dialog.querySelector('form');
    editor.onsubmit = event => {
      event.preventDefault();
      const items = [...editor.querySelectorAll('[data-product]')].filter(input => Number(input.value) > 0).map(input => ({ id: input.dataset.product, quantity: Number(input.value) }));
      return save(editor, () => api(endpoints + '/basket', 'PUT', { items }), 'Basket saved');
    };
  }

  function manageStores() {
    modal('Manage stores', '<div class="manage-members">' + data.stores.map(store =>
      '<button class="manage-member" data-shop="' + store.id + '">' + html(store.name) + '<span>' + (store.archived ? 'Archived' : 'Edit') + '</span></button>').join('') +
      '</div><button class="primary" data-new-shop>Add store</button>');
    dialog.querySelector('[data-new-shop]').onclick = () => editStore();
    dialog.querySelectorAll('[data-shop]').forEach(button => button.onclick = () => editStore(data.stores.find(item => item.id === button.dataset.shop)));
  }

  function editStore(shop) {
    const endpoint = endpoints + '/stores' + (shop ? '/' + shop.id : '');
    modal(shop ? 'Edit store' : 'Add store', form('<label>Store name<input name="name" required maxlength="36" value="' + html(shop?.name) + '"></label>' +
      (shop ? '<label class="done-control"><input name="archived" type="checkbox"' + (shop.archived ? ' checked' : '') + '> Archive store</label>' : ''), 'Save store', shop && 'Delete store'));
    const editor = dialog.querySelector('form');
    editor.onsubmit = event => {
      event.preventDefault();
      return save(editor, () => api(endpoint, shop ? 'PUT' : 'POST',
        { name: editor.elements.name.value, archived: editor.elements.archived?.checked }), 'Store saved');
    };
    removeButton(endpoint, 'Permanently delete this store?');
  }

  async function save(formElement, action, message) {
    return dialogAction(formElement, async () => {
      await action();
      dialog.close();
      await load();
      toast(message);
    });
  }

  async function remove(path, message, button, closeDialog = false) {
    if (!confirm(message)) return false;
    button.disabled = true;
    try {
      await api(path, 'DELETE');
      if (closeDialog) dialog.close();
      await load();
      return true;
    } catch (error) {
      toast(error.message);
      return false;
    } finally {
      button.disabled = false;
    }
  }

  function removeButton(path, message) {
    const button = dialog.querySelector('[data-delete]');
    button?.addEventListener('click', () => remove(path, message, button, true));
  }

  function upcoming(birthday) {
    const thisYear = birthdayOccurrence(birthday, currentYear);
    return thisYear.date >= today ? thisYear : birthdayOccurrence(birthday, currentYear + 1);
  }

  function birthdaysMarkup() {
    const items = data.birthdays.map(birthday => ({ birthday, occurrence: upcoming(birthday) }))
      .sort((a, b) => a.occurrence.date.localeCompare(b.occurrence.date) || natural.compare(a.birthday.name, b.birthday.name));
    return '<div class="list-controls"><h2>Upcoming birthdays</h2><button class="primary" data-action="birthday">Add birthday</button></div>' +
      (items.length ? '<ul class="huddle-list">' + items.map(({ birthday, occurrence }) => {
        const date = new Date(occurrence.date + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
        return '<li class="huddle-row"><span class="list-mark" aria-hidden="true">✦</span><div class="row-copy"><strong>' + html(birthday.name) + '</strong><small>' + html(date) +
          (occurrence.age !== null ? ' · Turning ' + occurrence.age : '') + '</small></div><button class="secondary" data-birthday="' + birthday.id + '">Edit<span class="sr-only"> ' + html(birthday.name) + '</span></button></li>';
      }).join('') + '</ul>' : '<p class="list-empty">Add an extended family member or friend to see their birthday each year.</p>');
  }

  function searchProducts(query) {
    const words = compareText(query).split(' ').filter(Boolean);
    return data.products.filter(product => {
      const match = compareText(product.name + ' ' + product.size);
      return words.every(word => match.includes(word));
    });
  }

  function productMatches(query, browse = false) {
    if (!browse && !query.trim()) return '';
    const results = searchProducts(query);
    if (!results.length) return '<p class="catalogue-empty">' + (browse ? 'No matching products.' : 'No match in the catalogue. Add this as a new item.') + '</p>';
    const limit = browse ? 100 : 6;
    return '<ul class="catalogue-results">' + results.slice(0, limit).map(product =>
      '<li><button type="button" class="catalogue-result" data-product-add="' + product.id + '"><span><strong>' +
      html(product.name) + '</strong>' + (product.size ? '<small>' + html(product.size) + '</small>' : '') + '</span><span class="catalogue-add">Add</span></button></li>'
    ).join('') + '</ul>' + (results.length > limit ? '<p class="catalogue-empty">' + (browse ? 'Refine your search to see more results.' : 'Open Products to see more matches.') + '</p>' : '');
  }

  function showProducts(list) {
    modal('Products', '<p class="help">Add to ' + html(list.name) + '</p><label class="catalogue-search">Search products<input type="search" aria-label="Search products" maxlength="96" placeholder="Product name or pack size" value="' +
      html(productQuery) + '"></label><div class="catalogue-browser" data-browse-matches>' + productMatches(productQuery, true) + '</div>');
    const input = dialog.querySelector('input');
    const result = dialog.querySelector('[data-browse-matches]');
    input.oninput = () => { result.innerHTML = productMatches(input.value, true); };
    result.onclick = event => {
      const button = event.target.closest('[data-product-add]');
      if (!button) return;
      addShoppingProduct(list, { productId: button.dataset.productAdd }, button, true);
    };
    input.focus();
  }

  async function addShoppingProduct(list, body, button, fromBrowser = false) {
    if (!list || adding) return;
    adding = true;
    button.disabled = true;
    try {
      const chosenStore = storeOptions(list).find(([key]) => key === store)?.[1];
      const result = await api(rowURL(list), 'POST', body.productId ? { ...body, store: chosenStore, aisle: aisle === 'unassigned' ? '' : aisle } :
        { ...body, offers: chosenStore ? [{ store: chosenStore, aisle: aisle === 'unassigned' ? '' : aisle }] : [] });
      const hasOffers = result.offers?.length;
      const chosenOffer = result.offers?.find(offer => offer.store === chosenStore);
      if (store && hasOffers && !chosenOffer) store = aisle = '';
      else if (aisle && (chosenOffer?.aisle || 'unassigned') !== aisle) aisle = '';
      productQuery = '';
      if (fromBrowser && dialog.open) dialog.close();
      await load();
      page.querySelector('[data-quick-add] input')?.focus({ preventScroll: true });
      toast(result.alreadyOnList ? result.name + ' is already on this list.' : result.name + ' added');
    } catch (error) { toast(error.message); }
    finally { adding = false; button.disabled = false; }
  }

  function scheduleShoppingExpiry(list) {
    clearTimeout(expiryTimer);
    if (!list || list.kind !== 'shopping') return;
    const time = shoppingTime();
    const next = list.rows.reduce((first, item) => {
      const expiry = trolleyExpiry(item);
      return expiry > time ? Math.min(first, expiry) : first;
    }, Infinity);
    if (Number.isFinite(next)) expiryTimer = setTimeout(render, Math.max(10, next - time + 10));
  }

  function filteredRows(rows) {
    const matchingOffer = row => row.offers.find(offer => offer.store.toLowerCase() === store);
    return rows.filter(row => (!store || !row.offers.length || matchingOffer(row)) && (!aisle || (matchingOffer(row)?.aisle || 'unassigned') === aisle))
      .sort((a, b) => store ? natural.compare(matchingOffer(a)?.aisle || '\uffff', matchingOffer(b)?.aisle || '\uffff') || natural.compare(a.name, b.name) : natural.compare(a.name, b.name));
  }

  function storeOptions(list) {
    return data.stores.filter(item => !item.archived).map(item => [item.name.toLowerCase(), item.name]);
  }

  function shoppingMarkup(list) {
    const available = storeOptions(list);
    const active = list.rows.filter(row => trolleyExpiry(row) > shoppingTime());
    const aisles = [...new Set(active.flatMap(row => row.offers.filter(offer => offer.store.toLowerCase() === store && offer.aisle).map(offer => offer.aisle)))].sort(natural.compare);
    if (aisle !== 'unassigned' && !aisles.includes(aisle)) aisle = '';
    if (store && !available.some(([key]) => key === store)) store = '';
    const filtered = filteredRows(active);
    const trolley = filtered.filter(row => row.checked);
    return '<div class="list-controls shopping-controls"><label>Store<select data-filter-store aria-label="Store"><option value="">All stores</option>' +
      available.map(([key, name]) => '<option value="' + html(key) + '"' + (store === key ? ' selected' : '') + '>' + html(name) + '</option>').join('') + '</select></label>' +
      '<label>Aisle<select data-filter-aisle aria-label="Aisle"' + (store ? '' : ' disabled') + '><option value="">All aisles</option>' +
      aisles.map(value => '<option value="' + html(value) + '"' + (aisle === value ? ' selected' : '') + '>' + html(value) + '</option>').join('') +
      '<option value="unassigned"' + (aisle === 'unassigned' ? ' selected' : '') + '>No aisle</option></select></label>' +
      '<button class="secondary" data-action="receipt">Enter receipt</button></div>' +
      '<form class="quick-add" data-quick-add>' +
      '<input name="name" type="search" autocomplete="off" aria-label="Shopping item" required maxlength="96" placeholder="Search or add an item…" value="' + html(productQuery) + '">' +
      '<button class="primary">Add item</button><button type="button" class="secondary" data-action="products">Products</button></form>' +
      '<div data-catalogue-matches aria-live="polite">' + productMatches(productQuery) + '</div>' +
      (filtered.length ? '<p class="swipe-help">Swipe right to tick off, left for details.</p>' + shoppingSection('To buy', filtered.filter(row => !row.checked)) +
        (trolley.length ? '<details class="trolley" data-trolley="' + list.id + '"' + (collapsedTrolleys.has(list.id) ? '' : ' open') + '><summary>In the trolley <span>' +
          trolley.length + '</span></summary>' + shoppingSection('', trolley) + '</details>' : '') :
        '<p class="list-empty">' + (active.length ? 'No items match these filters.' : 'Your shopping list is empty.') + '</p>');
  }

  function rowActions(row, label) {
    return '<div class="row-actions"><button type="button" class="secondary" data-row="' + row.id + '">' + label +
      '<span class="sr-only"> for ' + html(row.name) + '</span></button>' +
      '<button type="button" class="danger" data-remove-row="' + row.id + '">Remove' +
      '<span class="sr-only"> ' + html(row.name) + '</span></button></div>';
  }

  function shoppingSection(title, items) {
    if (!items.length) return '';
    return (title ? '<h2 class="list-section-label">' + title + ' <span>' + items.length + '</span></h2>' : '') + '<ul class="huddle-list">' +
      items.map(item => {
        const offers = store ? item.offers.filter(offer => offer.store.toLowerCase() === store) : item.offers;
        const showOffers = offers.map(offer => '<span>' +
          (offer.url ? '<a href="' + html(offer.url) + '" target="_blank" rel="noopener noreferrer">' + html(offer.store) + '</a>' : html(offer.store)) +
          (offer.aisle ? ' · Aisle ' + html(offer.aisle) : '') + (offer.price !== null ? ' · ' + money.format(offer.price / 100) : '') + '</span>').join('');
        return '<li class="huddle-row shopping-row' + (item.checked ? ' checked' : '') + '" data-swipe="' + item.id + '">' +
          '<input type="checkbox" class="list-check" aria-label="' + (item.checked ? 'Return ' : 'Tick off ') + html(item.name) + '" data-check="' + item.id + '"' + (item.checked ? ' checked' : '') + '>' +
          '<div class="row-copy"><strong>' + html(item.name) + '</strong>' + (item.quantity ? '<small>' + html(item.quantity) + '</small>' : '') +
          (showOffers ? '<div class="store-badges">' + showOffers + '</div>' : '') + '</div>' +
          rowActions(item, 'Details') + '</li>';
      }).join('') + '</ul>';
  }

  function cardsMarkup(list) {
    const season = list.annual ? year : 0;
    const sent = list.rows.filter(row => row.sent.includes(season)).length;
    return '<div class="list-controls">' + (list.annual ? '<label>Card season<input type="number" min="1900" max="9999" step="1" value="' + year + '" data-card-year></label>' : '') +
      '<button class="primary" data-action="item">Add recipients</button></div>' +
      '<h2 class="list-section-label">' + sent + ' of ' + list.rows.length + ' complete</h2>' +
      (list.rows.length ? '<ul class="huddle-list">' + list.rows.toSorted((a, b) => natural.compare(a.name, b.name)).map(row => {
        const checked = row.sent.includes(season);
        return '<li class="huddle-row' + (checked ? ' checked' : '') + '"><input type="checkbox" class="list-check" data-check="' + row.id +
          '" aria-label="Card given or sent to ' + html(row.name) + '"' + (checked ? ' checked' : '') + '><div class="row-copy"><strong>' + html(row.name) +
          '</strong>' + (row.notes ? '<small>' + html(row.notes) + '</small>' : '') + '</div>' + rowActions(row, 'Edit') + '</li>';
      }).join('') + '</ul>' : '<p class="list-empty">Add the people you want to give or send cards to.</p>');
  }

  function activeList() {
    return data.lists.find(list => list.kind === view && list.id === selected);
  }

  function render() {
    const focused = document.activeElement?.matches('[data-quick-add] input');
    const lists = data.lists.filter(list => list.kind === view);
    if (!lists.some(list => list.id === selected)) selected = lists[0]?.id || '';
    const list = activeList();
    const card = view === 'cards';
    const group = card ? 'group' : 'list';
    page.innerHTML = '<header class="lists-header"><h1 id="lists-title">Family lists</h1><nav aria-label="List tools" class="list-tabs">' +
      Object.entries(views).map(([key, label]) => '<button data-view="' + key + '" aria-pressed="' + (view === key) + '">' + label + '</button>').join('') + '</nav></header>' +
      '<div class="list-content">' + (view === 'birthdays' ? birthdaysMarkup() : view === 'reports' ? reportMarkup() :
        '<div class="list-controls list-heading">' +
        (lists.length ? '<label>' + (card ? 'Card group' : 'Shopping list') + '<select data-select-list aria-label="' + (card ? 'Card group' : 'Shopping list') + '">' +
          lists.map(entry => '<option value="' + entry.id + '"' + (entry.id === selected ? ' selected' : '') + '>' + html(entry.name) + '</option>').join('') + '</select></label>' : '') +
        '<button class="' + (list ? 'secondary' : 'primary') + '" data-action="new-list">New ' + group + '</button>' +
        (list ? '<button class="secondary" data-action="edit-list">Manage ' + group + '</button>' : '') +
        (!card && data.canManageStores ? '<button class="secondary" data-action="stores">Manage stores</button><button class="secondary" data-action="ocr-settings">Scan settings</button>' : '') + '</div>' +
        (list ? card ? cardsMarkup(list) : shoppingMarkup(list) :
          '<p class="list-empty">' + (card ? 'Create a group for a school class, workplace, or another circle.' : 'Create a shopping list to share with your household.') + '</p>')) + '</div>';
    const trolley = page.querySelector('[data-trolley]');
    trolley?.addEventListener('toggle', () => {
      if (!trolley.isConnected) return;
      if (trolley.open) collapsedTrolleys.delete(list.id);
      else collapsedTrolleys.add(list.id);
    });
    scheduleShoppingExpiry(list);
    if (focused) page.querySelector('[data-quick-add] input')?.focus({ preventScroll: true });
  }

  function editBirthday(value) {
    const id = value?.id;
    const endpoint = endpoints + '/birthdays' + (id ? '/' + id : '');
    modal(id ? 'Edit birthday' : 'Add birthday', form(
      '<label>Name<input name="name" maxlength="80" required value="' + html(value?.name) + '"></label>' +
      '<div class="form-row birthday-date"><label>Day<input name="day" type="number" inputmode="numeric" min="1" max="31" required value="' + html(value?.day) + '"></label>' +
      '<label>Month<select name="month" aria-label="Month">' + months.map((month, index) => '<option value="' + (index + 1) + '"' + ((value?.month ?? Number(today.slice(5, 7))) === index + 1 ? ' selected' : '') + '>' + month + '</option>').join('') + '</select></label>' +
      '<label>Birth year <span class="optional">optional</span><input name="year" type="number" inputmode="numeric" min="1900" max="' + currentYear + '" value="' + html(value?.year ?? '') + '"></label></div>' +
      '<label>Notes <span class="optional">optional</span><textarea name="notes" rows="2" maxlength="1000">' + html(value?.notes) + '</textarea></label>',
      'Save birthday', id && 'Delete birthday'));
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget));
      return save(event.currentTarget, () => api(endpoint, id ? 'PUT' : 'POST',
        { ...data, day: Number(data.day), month: Number(data.month), year: data.year ? Number(data.year) : null }), 'Birthday saved');
    };
    removeButton(endpoint, 'Delete this recurring birthday reminder?');
  }

  function editList(list) {
    const group = view === 'cards' ? 'group' : 'list';
    const endpoint = endpoints + '/lists' + (list ? '/' + list.id : '');
    modal((list ? 'Manage ' : 'New ') + group, form('<label>Name<input name="name" required maxlength="64" value="' + html(list?.name) + '"></label>' +
      (view === 'cards' ? '<label class="done-control"><input type="checkbox" name="annual"' + (list?.annual !== false ? ' checked' : '') + '> Start a fresh checklist each January</label>' +
      (list ? '<button type="button" class="secondary" data-reset>Reset current checklist</button>' : '') : ''), 'Save ' + group, list && 'Delete ' + group));
    dialog.querySelector('[data-reset]')?.addEventListener('click', async () => {
      if (!confirm('Clear checks in this checklist?')) return;
      try { await api(endpoint + '/reset', 'POST', { year }); dialog.close(); await load(); }
      catch (error) { toast(error.message); }
    });
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const form = event.currentTarget;
      return save(form, async () => {
        const result = await api(endpoint, list ? 'PUT' : 'POST', { name: form.elements.name.value, kind: view, annual: form.elements.annual?.checked });
        selected = result.id;
        store = '';
        aisle = '';
      }, 'List saved');
    };
    removeButton(endpoint, 'Delete this ' + group + ' and all its entries?');
  }

  function editCard(list, row) {
    const endpoint = rowURL(list, row?.id);
    modal(row ? 'Edit recipient' : 'Add recipients', form(row ?
      '<label>Name<input name="name" maxlength="96" required value="' + html(row.name) + '"></label><label>Notes<textarea name="notes" maxlength="1000">' + html(row.notes) + '</textarea></label>' :
      '<label>Recipient names<textarea name="names" rows="6" required maxlength="9700" placeholder="One name per line"></textarea></label>',
      row ? 'Save recipient' : 'Add recipients', row && 'Delete recipient'));
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const form = event.currentTarget;
      const body = row ? { name: form.elements.name.value, notes: form.elements.notes.value } : { names: form.elements.names.value.split(/\r?\n/).map(name => name.trim()).filter(Boolean) };
      return save(form, () => api(endpoint, row ? 'PUT' : 'POST', body), row ? 'Recipient saved' : 'Recipients added');
    };
    removeButton(endpoint, 'Delete this recipient and their card history?');
  }

  function offerFields(offer = {}) {
    return '<fieldset class="offer-fields"><label>Store<input name="store" list="known-stores" maxlength="36" required value="' + html(offer.store) + '"></label>' +
      '<div class="form-row"><label>Aisle<input name="aisle" maxlength="20" value="' + html(offer.aisle) + '"></label>' +
      '<label>Price (£)<input name="price" type="number" inputmode="decimal" min="0" max="9999.99" step=".01" value="' + pounds(offer.price) + '"></label></div>' +
      '<label>Product URL<input name="url" type="url" maxlength="1500" value="' + html(offer.url) + '"></label>' +
      '<button type="button" class="secondary" data-remove-offer>Remove store</button></fieldset>';
  }

  function editShopping(list, item) {
    const endpoint = rowURL(list, item?.id);
    const options = storeOptions(list).map(([, name]) => '<option value="' + html(name) + '"></option>').join('');
    const product = data.products.find(product => product.id === item?.productId);
    const catalogue = '<details><summary>Product and price history</summary><label>Link an existing product<select name="productId"><option value="">Use this item’s product</option>' +
      data.products.map(product => '<option value="' + product.id + '"' + (product.id === item?.productId ? ' selected' : '') + '>' + html(product.name) +
        (product.size ? ' · ' + html(product.size) : '') + '</option>').join('') + '</select></label>' +
      '<label>Pack size label<input name="packSize" maxlength="60" placeholder="e.g. 500 g" value="' + html(product?.size) + '"></label>' +
      '<div class="form-row"><label>Pack measurement<input name="packAmount" type="number" min="1" max="1000000" value="' + html(product?.amount ?? '') + '"></label>' +
      '<label>Unit<select name="packUnit">' + [['g','grams'],['ml','millilitres'],['item','items']].map(([value,label]) =>
        '<option value="' + value + '"' + (product?.unit === value ? ' selected' : '') + '>' + label + '</option>').join('') + '</select></label></div>' +
      '<div class="form-row"><label>Observed date<input name="priceDate" type="date" max="' + today + '" value="' + today + '"></label>' +
      '<label>Price type<select name="priceType">' + typeOptions('unknown') + '</select></label></div></details>';
    modal(item ? 'Shopping item' : 'Add item', form('<div class="form-row"><label>Item<input name="name" maxlength="96" required value="' + html(item?.name) + '"></label>' +
      '<label>Quantity<input name="quantity" maxlength="32" value="' + html(item?.quantity) + '"></label></div><datalist id="known-stores">' + options + '</datalist>' + catalogue +
      '<div class="offer-list">' + (item?.offers || []).map(offerFields).join('') + '</div><div><button type="button" class="secondary" data-add-offer>Add store</button></div>',
      'Save item', item && 'Delete item'));
    const editor = dialog.querySelector('form');
    editor.onclick = event => {
      if (event.target.closest('[data-add-offer]') && editor.querySelectorAll('.offer-fields').length < 12) {
        const list = editor.querySelector('.offer-list');
        list.insertAdjacentHTML('beforeend', offerFields());
        list.lastElementChild.querySelector('input').focus();
      }
      event.target.closest('[data-remove-offer]')?.closest('fieldset').remove();
    };
    editor.onsubmit = event => {
      event.preventDefault();
      const offers = [...editor.querySelectorAll('.offer-fields')].map(fields => ({
        store: fields.querySelector('[name=store]').value, aisle: fields.querySelector('[name=aisle]').value,
        url: fields.querySelector('[name=url]').value, price: pence(fields.querySelector('[name=price]').value)
      }));
      return save(editor, () => api(endpoint, item ? 'PUT' : 'POST', { name: editor.elements.name.value, quantity: editor.elements.quantity.value, offers, version: item?.version,
        productId: editor.elements.productId.value, packSize: editor.elements.packSize.value, packAmount: editor.elements.packAmount.value ? Number(editor.elements.packAmount.value) : null,
        packUnit: editor.elements.packUnit.value, priceDate: editor.elements.priceDate.value || today, priceType: editor.elements.priceType.value }), 'Item saved');
    };
    removeButton(endpoint, 'Delete this shopping item?');
  }

  function metadata(text) {
    const date = text.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2}|\d{2})\b/);
    const total = text.match(/^(?:total(?: to pay)?|balance due)\s*£?\s*(\d{1,5}[.,]\d{2})\s*$/im);
    const match = data.stores.find(item => new RegExp('^' + item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'im').test(text));
    const iso = date ? (date[3].length === 2 ? '20' : '') + date[3] + '-' + date[2].padStart(2, '0') + '-' + date[1].padStart(2, '0') : '';
    return { store: match?.name || '', purchasedOn: iso && iso <= today ? iso : '', total: total ? pence(total[1].replace(',', '.')) : null };
  }

  function convertLines(text, scanned) {
    return receiptLines(text).map(line => {
      const quantity = line.name.match(/^([2-9]|[1-9]\d)\s*[x×]\s+/i);
      return { description: line.name, quantity: quantity ? Number(quantity[1]) : null,
        packPrice: quantity ? null : pence(line.price), lineTotal: scanned ? pence(line.price) : null, type: 'unknown' };
    });
  }

  async function scanSettings() {
    try {
      const config = await api(endpoints + '/ocr/config');
      modal('Receipt scan settings', form('<p class="help">Local scanning reads the photo on the Family Huddle server. OpenRouter is optional and receives a photo only when you choose it and consent.</p>' +
        (config.configurable ? '<label>OpenRouter API key<input name="secret" type="password" autocomplete="new-password"></label><label>Vision model ID<input name="model" value="' +
          html(config.model) + '"></label>' : '<p class="help">OpenRouter can be configured through server settings.</p>') +
        (config.external ? '<button type="button" class="secondary" data-test-ocr>Test OpenRouter connection</button>' : '') +
        '<p class="help" data-ocr-status>' + (config.external ? 'Configured · ' + html(config.model) : 'OpenRouter is off') + '</p>', 'Save settings', config.configurable && config.external && 'Remove stored key'));
      const editor = dialog.querySelector('form');
      editor.querySelector('[data-test-ocr]')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try { await api(endpoints + '/ocr/test', 'POST'); editor.querySelector('[data-ocr-status]').textContent = 'OpenRouter key verified.'; }
        catch (error) { editor.querySelector('.error').textContent = error.message; }
        finally { button.disabled = false; }
      });
      editor.querySelector('[data-delete]')?.addEventListener('click', () =>
        save(editor, () => api(endpoints + '/ocr/config', 'PUT', { remove: true }), 'Stored key removed'));
      editor.onsubmit = event => {
        event.preventDefault();
        if (!config.configurable) { dialog.close(); return; }
        return save(editor, () => api(endpoints + '/ocr/config', 'PUT', Object.fromEntries(new FormData(editor))), 'Scan settings saved');
      };
    } catch (error) { toast(error.message); }
  }

  async function enterReceipt(list, draft = {}, review = false) {
    let scan = { external: false };
    if (!review) {
      try { scan = await api(endpoints + '/ocr/config'); } catch { /* Pasted and typed receipts still work. */ }
    }
    const currentStore = draft.store || storeOptions(list).find(([key]) => key === store)?.[1] || '';
    const selectStore = '<div class="form-row"><label>Store<input name="store" ' + (review ? 'required ' : '') +
      'maxlength="36" list="receipt-stores" value="' + html(currentStore) + '"></label><label>Purchase date<input name="purchasedOn" type="date" ' +
      (review ? 'required ' : '') + 'max="' + today + '" value="' + html(draft.purchasedOn ?? today) + '"></label></div>' +
      '<label>Receipt total (£)<input type="number" name="total" min="0" max="100000" step=".01" value="' + pounds(draft.total) + '"></label>' +
      '<datalist id="receipt-stores">' + storeOptions(list).map(([, name]) => '<option value="' + html(name) + '"></option>').join('') + '</datalist>';
    const reviewFields = () => '<p class="help">Verify the shop, purchase date and the paid price for one pack. Choose the items to save.</p>' +
      '<p class="help" data-reconcile aria-live="polite"></p>' + draft.lines.map(line => {
        const aliases = data.aliases.filter(alias => compareText(alias.store) === compareText(currentStore) && compareText(alias.description) === compareText(line.description));
        const exact = list.rows.filter(row => line.rowId ? row.id === line.rowId :
          (compareText(row.name) === compareText(line.description) || aliases.some(alias => alias.product_id === row.productId)) &&
          (!line.packSize || !data.products.find(product => product.id === row.productId)?.size || compareText(data.products.find(product => product.id === row.productId).size) === compareText(line.packSize)));
        const suggestion = exact.length === 1 ? exact[0].id : '';
        return '<fieldset class="receipt-line"><legend>' + html(line.description) + '</legend><label>Item<select name="item" aria-label="Shopping item"><option value="">Skip line</option><option value="new">Create and add a new product</option>' +
          list.rows.map(row => '<option value="' + row.id + '"' + (suggestion === row.id ? ' selected' : '') + '>' + html(row.name) + '</option>').join('') + '</select></label>' +
          '<label data-new-name hidden>New product name<input name="newName" maxlength="96" value="' + html(line.description.slice(0, 96)) + '"></label>' +
          '<div class="form-row"><label>Price (£)<input type="number" step=".01" min="0" max="9999.99" name="price" value="' + pounds(line.packPrice) + '"></label>' +
          '<label>Price type<select name="type">' + typeOptions(line.type) + '</select></label></div>' +
          '<details><summary>Quantity, package and discounts</summary><div class="form-row"><label>Quantity<input name="quantity" type="number" min="1" max="1000" value="' + html(line.quantity ?? '') + '"></label>' +
          '<label>Pack size<input name="packSize" maxlength="60" value="' + html(line.packSize || '') + '"></label>' +
          '<label>Line total (£)<input name="lineTotal" type="number" min="0" max="100000" step=".01" value="' + pounds(line.lineTotal) + '"></label>' +
          '<label>Discount (£)<input name="discount" type="number" min="0" max="100000" step=".01" value="' + pounds(line.discount) + '"></label></div></details></fieldset>';
      }).join('') + '<label class="done-control"><input name="allowDuplicate" type="checkbox"> Save even if a duplicate is detected</label>';
    modal(review ? 'Review receipt prices' : 'Enter receipt', form(selectStore + (review ? reviewFields() :
      '<label>Receipt photo<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label><label>Take a photo<input name="camera" type="file" accept="image/jpeg,image/png,image/webp" capture="environment"></label>' +
      (scan.external ? '<p class="help">Crop out any payment or loyalty details before sending a photo externally.</p><label class="done-control"><input type="checkbox" name="external"> Send this photo to OpenRouter for extraction</label>' : '') +
      '<button type="button" class="secondary" data-scan>Scan photo</button><label>Receipt text<textarea name="receipt" rows="6" maxlength="10000" placeholder="Oat milk 1.65&#10;Bananas 1.10">' +
      html(draft.text || '') + '</textarea></label><p class="help">Paste receipt text or type one item and price per line.</p>'), review ? 'Save prices' : 'Review prices'));
    const editor = dialog.querySelector('form');
    if (review) {
      if (!draft.id) {
        editor.querySelector('.dialog-actions').insertAdjacentHTML('afterbegin', '<button type="button" class="secondary" data-back>Back</button>');
        editor.querySelector('[data-back]').onclick = () => enterReceipt(list, { ...draft, store: editor.elements.store.value, purchasedOn: editor.elements.purchasedOn.value, total: pence(editor.elements.total.value) });
      }
      const reconcile = () => {
        const fields = [...editor.querySelectorAll('.receipt-line')];
        for (const field of fields) {
          const selected = field.querySelector('[name=item]').value;
          field.querySelector('[name=price]').required = Boolean(selected);
          field.querySelector('[data-new-name]').hidden = selected !== 'new';
          field.querySelector('[name=newName]').required = selected === 'new';
        }
        const totals = fields.map(field => pence(field.querySelector('[name=lineTotal]').value));
        const reference = pence(editor.elements.total.value);
        const reconciled = reference !== null && totals.every(value => value !== null);
        const sum = totals.reduce((total, value) => total + (value || 0), 0);
        const difference = reference - sum;
        editor.querySelector('[data-reconcile]').textContent = reconciled ?
          'Lines total ' + money.format(sum / 100) + ' · Receipt total ' + money.format(reference / 100) +
          (difference ? ' · Check difference of ' + money.format(Math.abs(difference) / 100) : ' · Totals match') : '';
      };
      editor.onchange = reconcile;
      reconcile();
    } else {
      editor.querySelector('[data-scan]').onclick = async event => {
        const control = event.currentTarget;
        const photo = editor.elements.camera.files[0] || editor.elements.photo.files[0];
        const error = editor.querySelector('.error');
        if (!photo) { error.textContent = 'Choose a receipt photo first.'; return; }
        error.textContent = '';
        control.disabled = true;
        control.textContent = 'Reading photo…';
        try {
          const external = editor.elements.external?.checked;
          const response = await fetch(endpoints + '/ocr', { method: 'POST', headers: { 'Content-Type': photo.type,
            ...(external ? { 'X-Huddle-OCR': 'openrouter', 'X-Huddle-Consent': 'yes' } : {}) }, body: photo });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error);
          if (!dialog.open || editor !== dialog.querySelector('form')) return;
          const text = result.text || '';
          const extracted = text ? { ...metadata(text), lines: convertLines(text, true) } : result;
          const next = { ...draft, scanned: true, imageHash: result.imageHash, text,
            store: extracted.store || editor.elements.store.value, purchasedOn: extracted.purchasedOn || '',
            total: extracted.total, lines: extracted.lines };
          if (!next.lines.length) {
            draft = next;
            editor.elements.receipt.value = text;
            error.textContent = 'Check the extracted text and add an item and price on each line.';
            return;
          }
          await enterReceipt(list, next, true);
        } catch (failure) { error.textContent = failure.message; }
        finally { control.disabled = false; control.textContent = 'Scan photo'; }
      };
    }
    editor.onsubmit = event => {
      event.preventDefault();
      const entered = { store: editor.elements.store.value, purchasedOn: editor.elements.purchasedOn.value, total: pence(editor.elements.total.value) };
      if (!review) {
        const text = editor.elements.receipt.value;
        const lines = convertLines(text, draft.scanned);
        if (!lines.length || lines.length > 100) {
          editor.querySelector('.error').textContent = 'Enter 1–100 lines with a name followed by a price, such as Oat milk 1.65.';
          return;
        }
        return enterReceipt(list, { ...draft, ...entered, text, lines }, true);
      }
      const prices = [...editor.querySelectorAll('.receipt-line')].flatMap((element, index) => {
        const read = name => element.querySelector('[name="' + name + '"]').value;
        const id = read('item');
        return id ? [{ id: id === 'new' ? '' : id, newName: id === 'new' ? read('newName') : '', description: draft.lines[index].description,
          price: pence(read('price')), type: read('type'), quantity: read('quantity') ? Number(read('quantity')) : null,
          packSize: read('packSize'), lineTotal: pence(read('lineTotal')), discount: pence(read('discount')) }] : [];
      });
      return save(editor, () => api(endpoints + '/lists/' + list.id + '/receipt' + (draft.id ? '/' + draft.id : ''), draft.id ? 'PUT' : 'POST',
        { ...entered, prices, imageHash: draft.imageHash, allowDuplicate: editor.elements.allowDuplicate.checked }), 'Receipt prices updated');
    };
  }

  async function check(list, id, checked, input) {
    if (updating) return;
    if (input) input.disabled = true;
    updating = true;
    try {
      await api(rowURL(list, id), 'PATCH', list.kind === 'shopping' ? { checked } : { year: list.annual ? year : 0, sent: checked });
      await load();
      if (input) {
        const updated = page.querySelector('[data-check="' + id + '"]');
        const closed = updated?.closest('details:not([open])');
        (closed ? closed.querySelector('summary') : updated)?.focus({ preventScroll: true });
      }
    } catch (error) {
      if (input) input.checked = !checked;
      toast(error.message);
    } finally { updating = false; if (input) input.disabled = false; }
  }

  async function removeListEntry(list, row, button) {
    if (updating) return;
    updating = true;
    try {
      const suffix = list.kind === 'cards' ? ' This also removes their card history.' : '';
      if (await remove(rowURL(list, row.id), 'Remove “' + row.name + '” from “' + list.name + '”?' + suffix, button)) {
        if (activeList()?.id === list.id) {
          (page.querySelector('[data-quick-add] input') || page.querySelector('[data-action="item"]'))?.focus({ preventScroll: true });
        }
        toast('Removed from ' + list.name);
      }
    } finally {
      updating = false;
    }
  }

  page.onclick = event => {
    const tab = event.target.closest('[data-view]');
    if (tab) {
      view = tab.dataset.view;
      history.replaceState(null, '', '/lists?view=' + view);
      selected = store = aisle = productQuery = '';
      if (view === 'reports') load().then(() => page.querySelector('[data-view="reports"]').focus({ preventScroll: true })).catch(error => toast(error.message));
      else { render(); page.querySelector('[data-view="' + view + '"]').focus({ preventScroll: true }); }
      return;
    }
    const birthday = event.target.closest('[data-birthday]');
    if (birthday) editBirthday(data.birthdays.find(row => row.id === birthday.dataset.birthday));
    const receiptButton = event.target.closest('[data-receipt]');
    if (receiptButton) {
      const receipt = report.receipts.find(item => item.id === receiptButton.dataset.receipt);
      const list = data.lists.find(item => item.id === receipt.lines[0]?.listId) || data.lists.find(item => item.kind === 'shopping');
      if (!list) { toast('Create a shopping list to reassign the receipt items.'); return; }
      enterReceipt(list, { id: receipt.id, store: receipt.store, purchasedOn: receipt.purchased_on, total: receipt.total,
        imageHash: receipt.image_hash, lines: receipt.lines.map(item => ({ ...item, packPrice: item.price })) }, true);
      return;
    }
    const list = activeList();
    const product = event.target.closest('[data-product-add]');
    if (product) { addShoppingProduct(list, { productId: product.dataset.productAdd }, product); return; }
    const removeControl = event.target.closest('[data-remove-row]');
    if (removeControl) {
      const item = list?.rows.find(item => item.id === removeControl.dataset.removeRow);
      if (item) removeListEntry(list, item, removeControl);
      return;
    }
    const row = list?.rows.find(row => row.id === event.target.closest('[data-row]')?.dataset.row);
    if (row) (list.kind === 'shopping' ? editShopping : editCard)(list, row);
    switch (event.target.closest('[data-action]')?.dataset.action) {
      case 'birthday': editBirthday(); break;
      case 'new-list': editList(); break;
      case 'edit-list': editList(list); break;
      case 'item': editCard(list); break;
      case 'receipt': enterReceipt(list); break;
      case 'products': showProducts(list); break;
      case 'stores': manageStores(); break;
      case 'basket': editBasket(); break;
      case 'ocr-settings': scanSettings(); break;
      case 'insights': {
        if (!confirm('Send the calculated product and basket price changes to OpenRouter for a summary?')) break;
        const button = event.target.closest('button');
        const result = page.querySelector('[data-insight]');
        button.disabled = true;
        result.hidden = false;
        result.textContent = 'Generating insights…';
        api(endpoints + '/ocr/insights', 'POST', { ...reportFilters, consent: true })
          .then(data => { result.textContent = data.insight; })
          .catch(error => { result.textContent = error.message; })
          .finally(() => { button.disabled = false; });
        break;
      }
    }
  };

  page.onchange = event => {
    const input = event.target;
    if (input.matches('[data-report-period]')) {
      period = input.value;
      if (period === 'custom') return;
      const date = new Date(today + 'T12:00:00Z');
      if (period === 'weekly') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
      else {
        const month = period === 'annual' ? 0 : period === 'quarterly' ? Math.floor(date.getUTCMonth() / 3) * 3 : date.getUTCMonth();
        date.setUTCMonth(month, 1);
      }
      input.form.elements.from.value = date.toISOString().slice(0, 10);
      input.form.elements.to.value = today;
      input.form.requestSubmit();
      return;
    }
    if (input.closest('[data-report]') && ['from', 'to'].includes(input.name)) {
      period = 'custom';
      page.querySelector('[data-report-period]').value = period;
      return;
    }
    if (input.matches('[data-price-sort]')) {
      const tbody = page.querySelector('.price-table tbody');
      if (!tbody) return;
      const score = row => input.value === 'percentage' ? Math.abs(Number(row.dataset.percent)) :
        input.value === 'fall' ? -Number(row.dataset.change) :
          input.value === 'rise' ? Number(row.dataset.change) : Math.abs(Number(row.dataset.change));
      tbody.append(...[...tbody.rows].sort((a, b) => score(b) - score(a)));
      return;
    }
    if (input.matches('[data-history-product]')) historyProduct = input.value;
    else if (input.matches('[data-select-list]')) {
      selected = input.value;
      store = aisle = productQuery = '';
    } else if (input.matches('[data-filter-store]')) {
      store = input.value;
      aisle = '';
    } else if (input.matches('[data-filter-aisle]')) {
      aisle = input.value;
    } else if (input.matches('[data-card-year]')) {
      if (!input.checkValidity() || input.value === '') { input.value = year; return; }
      year = Number(input.value);
    } else if (input.dataset.check) {
      const row = activeList().rows.find(row => row.id === input.dataset.check);
      if (updating) { input.checked = activeList().kind === 'shopping' ? row.checked : row.sent.includes(activeList().annual ? year : 0); return; }
      check(activeList(), row.id, input.checked, input);
      return;
    } else return;
    const selector = [...input.attributes].find(attribute => attribute.name.startsWith('data-')).name;
    render();
    page.querySelector('[' + selector + ']')?.focus({ preventScroll: true });
  };

  page.onsubmit = async event => {
    const form = event.target;
    if (form.matches('[data-report]')) {
      event.preventDefault();
      const previous = reportFilters;
      reportFilters = Object.fromEntries(new FormData(form));
      try { await load(); } catch (error) { reportFilters = previous; toast(error.message); }
      return;
    }
    if (!form.matches('[data-quick-add]')) return;
    event.preventDefault();
    const name = form.elements.name.value.trim();
    if (!name) return;
    const query = compareText(name);
    const matches = data.products.filter(product => compareText(product.name) === query || compareText(product.name + ' ' + product.size) === query);
    if (matches.length > 1) { showProducts(activeList()); return; }
    await addShoppingProduct(activeList(), matches.length ? { productId: matches[0].id } : { name }, form.querySelector('button'));
  };

  page.oninput = event => {
    if (!event.target.matches('[data-quick-add] input')) return;
    productQuery = event.target.value;
    page.querySelector('[data-catalogue-matches]').innerHTML = productMatches(productQuery);
  };

  page.onpointerdown = event => {
    const row = event.target.closest('[data-swipe]');
    if (!row || event.pointerType !== 'touch' || !event.isPrimary || event.target.closest('button, input, a')) return;
    gesture = { row, id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  page.onpointermove = event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (Math.abs(dx) > Math.abs(dy) * 1.4) gesture.row.style.setProperty('--swipe', Math.max(-65, Math.min(65, dx / 2)) + 'px');
  };
  page.onpointercancel = () => { gesture?.row.style.removeProperty('--swipe'); gesture = null; };
  page.onpointerup = event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { row, x, y } = gesture;
    gesture = null;
    row.style.removeProperty('--swipe');
    const dx = event.clientX - x;
    if (Math.abs(dx) < 52 || Math.abs(dx) < Math.abs(event.clientY - y) * 1.4) return;
    const list = activeList();
    const item = list.rows.find(item => item.id === row.dataset.swipe);
    if (dx > 0) check(list, item.id, !item.checked);
    else editShopping(list, item);
  };

  await load();
  const birthday = data.birthdays.find(item => item.id === query.get('id'));
  if (view === 'birthdays' && birthday) editBirthday(birthday);
  if (view === 'shopping' && activeList() && (!query.has('list') || activeList().id === query.get('list')) && query.get('add') === '1') {
    const field = page.querySelector("[data-quick-add] input");
    field?.focus();
  }
}
