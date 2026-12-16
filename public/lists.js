import { birthdayOccurrence } from './birthdays.js';

const views = { shopping: 'Shopping', birthdays: 'Birthdays', cards: 'Christmas cards' };
const stores = ['Tesco', 'Asda', 'Sainsbury’s', 'Aldi', 'Lidl', 'Morrisons', 'Waitrose'];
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
  let selected = '';
  let store = '';
  let aisle = '';
  let year = currentYear;
  let gesture;
  let updating = false;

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
    render();
  }

  async function save(formElement, action, message) {
    return dialogAction(formElement, async () => {
      await action();
      dialog.close();
      await load();
      toast(message);
    });
  }

  function removeButton(path, message) {
    dialog.querySelector('[data-delete]')?.addEventListener('click', async () => {
      if (!confirm(message)) return;
      try {
        await api(path, 'DELETE');
        dialog.close();
        await load();
      } catch (error) { toast(error.message); }
    });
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

  function filteredRows(list) {
    const matchingOffer = row => row.offers.find(offer => offer.store.toLowerCase() === store);
    return list.rows.filter(row => (!store || !row.offers.length || matchingOffer(row)) && (!aisle || (matchingOffer(row)?.aisle || 'unassigned') === aisle))
      .sort((a, b) => store ? natural.compare(matchingOffer(a)?.aisle || '\uffff', matchingOffer(b)?.aisle || '\uffff') || natural.compare(a.name, b.name) : natural.compare(a.name, b.name));
  }

  function storeOptions(list) {
    return [...new Map([...stores, ...list.rows.flatMap(row => row.offers.map(offer => offer.store))].map(value => [value.toLowerCase(), value]))];
  }

  function shoppingMarkup(list) {
    const available = storeOptions(list);
    const aisles = [...new Set(list.rows.flatMap(row => row.offers.filter(offer => offer.store.toLowerCase() === store && offer.aisle).map(offer => offer.aisle)))].sort(natural.compare);
    if (aisle !== 'unassigned' && !aisles.includes(aisle)) aisle = '';
    if (store && !available.some(([key]) => key === store)) store = '';
    const filtered = filteredRows(list);
    return '<div class="list-controls shopping-controls"><label>Store<select data-filter-store aria-label="Store"><option value="">All stores</option>' +
      available.map(([key, name]) => '<option value="' + html(key) + '"' + (store === key ? ' selected' : '') + '>' + html(name) + '</option>').join('') + '</select></label>' +
      '<label>Aisle<select data-filter-aisle aria-label="Aisle"' + (store ? '' : ' disabled') + '><option value="">All aisles</option>' +
      aisles.map(value => '<option value="' + html(value) + '"' + (aisle === value ? ' selected' : '') + '>' + html(value) + '</option>').join('') +
      '<option value="unassigned"' + (aisle === 'unassigned' ? ' selected' : '') + '>No aisle</option></select></label>' +
      '<button class="secondary" data-action="receipt">Enter receipt</button></div>' +
      '<form class="quick-add" data-quick-add>' +
      '<input name="name" aria-label="Shopping item" required maxlength="96" placeholder="Add an item…"><button class="primary">Add item</button></form>' +
      (filtered.length ? '<p class="swipe-help">Swipe right to tick off, left for details.</p>' + shoppingSection('To buy', filtered.filter(row => !row.checked)) + shoppingSection('In the trolley', filtered.filter(row => row.checked)) :
        '<p class="list-empty">' + (list.rows.length ? 'No items match these filters.' : 'Your shopping list is empty.') + '</p>');
  }

  function shoppingSection(title, items) {
    if (!items.length) return '';
    return '<h2 class="list-section-label">' + title + ' <span>' + items.length + '</span></h2><ul class="huddle-list">' +
      items.map(item => {
        const offers = store ? item.offers.filter(offer => offer.store.toLowerCase() === store) : item.offers;
        const showOffers = offers.map(offer => '<span>' +
          (offer.url ? '<a href="' + html(offer.url) + '" target="_blank" rel="noopener noreferrer">' + html(offer.store) + '</a>' : html(offer.store)) +
          (offer.aisle ? ' · Aisle ' + html(offer.aisle) : '') + (offer.price !== null ? ' · ' + money.format(offer.price / 100) : '') + '</span>').join('');
        return '<li class="huddle-row shopping-row' + (item.checked ? ' checked' : '') + '" data-swipe="' + item.id + '">' +
          '<input type="checkbox" class="list-check" aria-label="' + (item.checked ? 'Return ' : 'Tick off ') + html(item.name) + '" data-check="' + item.id + '"' + (item.checked ? ' checked' : '') + '>' +
          '<div class="row-copy"><strong>' + html(item.name) + '</strong>' + (item.quantity ? '<small>' + html(item.quantity) + '</small>' : '') +
          (showOffers ? '<div class="store-badges">' + showOffers + '</div>' : '') + '</div>' +
          '<button class="secondary" data-row="' + item.id + '">Details<span class="sr-only"> for ' + html(item.name) + '</span></button></li>';
      }).join('') + '</ul>';
  }

  function cardsMarkup(list) {
    const sent = list.rows.filter(row => row.sent.includes(year)).length;
    return '<div class="list-controls"><label>Card season<input type="number" min="1900" max="9999" step="1" value="' + year + '" data-card-year></label>' +
      '<button class="primary" data-action="item">Add recipients</button></div>' +
      '<h2 class="list-section-label">' + sent + ' of ' + list.rows.length + ' given or sent</h2>' +
      (list.rows.length ? '<ul class="huddle-list">' + list.rows.toSorted((a, b) => natural.compare(a.name, b.name)).map(row => {
        const checked = row.sent.includes(year);
        return '<li class="huddle-row' + (checked ? ' checked' : '') + '"><input type="checkbox" class="list-check" data-check="' + row.id +
          '" aria-label="Card given or sent to ' + html(row.name) + '"' + (checked ? ' checked' : '') + '><div class="row-copy"><strong>' + html(row.name) +
          '</strong></div><button class="secondary" data-row="' + row.id + '">Edit<span class="sr-only"> ' + html(row.name) + '</span></button></li>';
      }).join('') + '</ul>' : '<p class="list-empty">Add the people you want to give or send cards to.</p>');
  }

  function activeList() {
    return data.lists.find(list => list.kind === view && list.id === selected);
  }

  function render() {
    const lists = data.lists.filter(list => list.kind === view);
    if (!lists.some(list => list.id === selected)) selected = lists[0]?.id || '';
    const list = activeList();
    const card = view === 'cards';
    const group = card ? 'group' : 'list';
    page.innerHTML = '<header class="lists-header"><h1 id="lists-title">Family lists</h1><nav aria-label="List tools" class="list-tabs">' +
      Object.entries(views).map(([key, label]) => '<button data-view="' + key + '" aria-pressed="' + (view === key) + '">' + label + '</button>').join('') + '</nav></header>' +
      '<div class="list-content">' + (view === 'birthdays' ? birthdaysMarkup() :
        '<div class="list-controls list-heading">' +
        (lists.length ? '<label>' + (card ? 'Card group' : 'Shopping list') + '<select data-select-list aria-label="' + (card ? 'Card group' : 'Shopping list') + '">' +
          lists.map(entry => '<option value="' + entry.id + '"' + (entry.id === selected ? ' selected' : '') + '>' + html(entry.name) + '</option>').join('') + '</select></label>' : '') +
        '<button class="' + (list ? 'secondary' : 'primary') + '" data-action="new-list">New ' + group + '</button>' +
        (list ? '<button class="secondary" data-action="edit-list">Manage ' + group + '</button>' : '') + '</div>' +
        (list ? card ? cardsMarkup(list) : shoppingMarkup(list) :
          '<p class="list-empty">' + (card ? 'Create a group for a school class, workplace, or another circle.' : 'Create a shopping list to share with your household.') + '</p>')) + '</div>';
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
    modal((list ? 'Manage ' : 'New ') + group, form('<label>Name<input name="name" required maxlength="64" value="' + html(list?.name) + '"></label>', 'Save ' + group, list && 'Delete ' + group));
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const form = event.currentTarget;
      return save(form, async () => {
        const result = await api(endpoint, list ? 'PUT' : 'POST', { name: form.elements.name.value, kind: view });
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
      '<label>Name<input name="name" maxlength="96" required value="' + html(row.name) + '"></label>' :
      '<label>Recipient names<textarea name="names" rows="6" required maxlength="9700" placeholder="One name per line"></textarea></label>',
      row ? 'Save recipient' : 'Add recipients', row && 'Delete recipient'));
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const form = event.currentTarget;
      const body = row ? { name: form.elements.name.value } : { names: form.elements.names.value.split(/\r?\n/).map(name => name.trim()).filter(Boolean) };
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
    modal(item ? 'Shopping item' : 'Add item', form('<div class="form-row"><label>Item<input name="name" maxlength="96" required value="' + html(item?.name) + '"></label>' +
      '<label>Quantity<input name="quantity" maxlength="32" value="' + html(item?.quantity) + '"></label></div><datalist id="known-stores">' + options + '</datalist>' +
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
      return save(editor, () => api(endpoint, item ? 'PUT' : 'POST', { name: editor.elements.name.value, quantity: editor.elements.quantity.value, offers, version: item?.version }), 'Item saved');
    };
    removeButton(endpoint, 'Delete this shopping item?');
  }

  function enterReceipt(list, suppliedStore = '', text = '', review = false) {
    const matches = review ? receiptLines(text).slice(0, 100) : [];
    const selectStore = '<label>Store<input name="store" required maxlength="36" list="receipt-stores" value="' + html(suppliedStore) + '"></label><datalist id="receipt-stores">' +
      storeOptions(list).map(([, name]) => '<option value="' + html(name) + '"></option>').join('') + '</datalist>';
    modal(review ? 'Review receipt prices' : 'Enter receipt', form(selectStore + (review ?
      '<p class="help">Choose a shopping item for each price you want to save. Check that the amount is for one pack.</p>' +
      matches.map(line => {
        const key = compareText(line.name);
        const exact = list.rows.filter(row => compareText(row.name) === key);
        const suggestion = exact.length === 1 ? exact[0].id : '';
        return '<fieldset class="receipt-line"><legend>' + html(line.name) + '</legend><div class="form-row"><label>Item<select name="item" aria-label="Shopping item"><option value="">Skip line</option>' +
          list.rows.map(row => '<option value="' + row.id + '"' + (suggestion === row.id ? ' selected' : '') + '>' + html(row.name) + '</option>').join('') + '</select></label>' +
          '<label>Price (£)<input type="number" step=".01" min="0" max="9999.99" name="price" value="' + html(line.price) + '" required></label></div></fieldset>';
      }).join('') : '<label>Receipt text<textarea name="receipt" rows="6" required maxlength="10000" placeholder="Oat milk 1.65&#10;Bananas 1.10"></textarea></label>' +
      '<p class="help">Paste receipt text or type one item and price per line.</p>'), review ? 'Save prices' : 'Review prices'));
    const formElement = dialog.querySelector('form');
    if (review) {
      formElement.querySelector('.dialog-actions').insertAdjacentHTML('afterbegin', '<button type="button" class="secondary" data-back>Back</button>');
      formElement.querySelector('[data-back]').onclick = () => enterReceipt(list, formElement.elements.store.value, text);
    } else formElement.elements.receipt.value = text;
    formElement.onsubmit = event => {
      event.preventDefault();
      const store = formElement.elements.store.value;
      if (!review) {
        const content = formElement.elements.receipt.value;
        const lines = receiptLines(content);
        if (!lines.length || lines.length > 100) {
          formElement.querySelector('.error').textContent = 'Enter 1–100 lines with a name followed by a price, such as Oat milk 1.65.';
          return;
        }
        enterReceipt(list, store, content, true);
        return;
      }
      const prices = [...formElement.querySelectorAll('.receipt-line')].map(row => ({
        id: row.querySelector('select').value, price: pence(row.querySelector('[name=price]').value)
      })).filter(row => row.id);
      return save(formElement, () => api(endpoints + '/lists/' + list.id + '/receipt', 'POST', { store, prices }), 'Receipt prices updated');
    };
  }

  async function check(list, id, checked, input) {
    if (updating) return;
    if (input) input.disabled = true;
    updating = true;
    try {
      await api(rowURL(list, id), 'PATCH', list.kind === 'shopping' ? { checked } : { year, sent: checked });
      await load();
      if (input) page.querySelector('[data-check="' + id + '"]')?.focus({ preventScroll: true });
    } catch (error) {
      if (input) input.checked = !checked;
      toast(error.message);
    } finally { updating = false; if (input) input.disabled = false; }
  }

  page.onclick = event => {
    const tab = event.target.closest('[data-view]');
    if (tab) {
      view = tab.dataset.view;
      history.replaceState(null, '', '/lists?view=' + view);
      selected = store = aisle = '';
      render();
      page.querySelector('[data-view="' + view + '"]').focus({ preventScroll: true });
      return;
    }
    const birthday = event.target.closest('[data-birthday]');
    if (birthday) editBirthday(data.birthdays.find(row => row.id === birthday.dataset.birthday));
    const list = activeList();
    const row = list?.rows.find(row => row.id === event.target.closest('[data-row]')?.dataset.row);
    if (row) (list.kind === 'shopping' ? editShopping : editCard)(list, row);
    switch (event.target.closest('[data-action]')?.dataset.action) {
      case 'birthday': editBirthday(); break;
      case 'new-list': editList(); break;
      case 'edit-list': editList(list); break;
      case 'item': editCard(list); break;
      case 'receipt': enterReceipt(list, storeOptions(list).find(([key]) => key === store)?.[1]); break;
    }
  };

  page.onchange = event => {
    const input = event.target;
    if (input.matches('[data-select-list]')) {
      selected = input.value;
      store = aisle = '';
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
      if (updating) { input.checked = activeList().kind === 'shopping' ? row.checked : row.sent.includes(year); return; }
      check(activeList(), row.id, input.checked, input);
      return;
    } else return;
    const selector = [...input.attributes].find(attribute => attribute.name.startsWith('data-')).name;
    render();
    page.querySelector('[' + selector + ']')?.focus({ preventScroll: true });
  };

  page.onsubmit = async event => {
    const form = event.target;
    if (!form.matches('[data-quick-add]')) return;
    event.preventDefault();
    const list = activeList();
    const submit = form.querySelector('button');
    submit.disabled = true;
    try {
      const chosenStore = storeOptions(list).find(([key]) => key === store)?.[1];
      await api(rowURL(list), 'POST', { name: form.elements.name.value,
        offers: chosenStore ? [{ store: chosenStore, aisle: aisle === 'unassigned' ? '' : aisle }] : [] });
      await load();
      page.querySelector('[data-quick-add] input').focus();
    } catch (error) { toast(error.message); }
    finally { submit.disabled = false; }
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
}
