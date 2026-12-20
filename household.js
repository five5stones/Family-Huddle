import { randomUUID } from 'node:crypto';
import { birthdayOccurrence } from './public/birthdays.js';
import { priceBook } from './prices.js';

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function label(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max + 1) : '';
}

function required(value, max, name) {
  const result = label(value, max);
  if (!result || result.length > max) invalid('Enter ' + name + ' of up to ' + max + ' characters.');
  return result;
}

function calendarBirthday(birthday, year) {
  const item = birthdayOccurrence(birthday, year);
  if (!item) return null;
  return {
    ...item, id: birthday.id, title: birthday.name + '’s birthday',
    recurrence: 'FREQ=YEARLY' + (birthday.month === 2 && birthday.day === 29 ? ';BYMONTH=2;BYMONTHDAY=-1' : '')
  };
}

function integer(value, low, high) {
  return Number.isInteger(value) && value >= low && value <= high;
}

function price(value) {
  if (!integer(value, 0, 999999)) invalid('Enter a price between £0 and £9,999.99.');
  return value;
}

function productLink(value) {
  if (value === '') return '';
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* The URL is optional but must be valid if supplied. */ }
  invalid('Enter a product link starting with https:// or http://.');
}

function offersFor(offers = []) {
  if (!Array.isArray(offers) || offers.length > 12) invalid('Add up to 12 stores per item.');
  const result = offers.map(offer => {
    const store = required(offer?.store, 36, 'a store name');
    const aisle = label(offer.aisle, 20);
    const link = label(offer.url, 1500);
    if (aisle.length > 20 || link.length > 1500) invalid('Shorten the aisle or product link.');
    return { store, aisle, url: productLink(link), price: offer.price == null ? null : price(offer.price) };
  });
  if (new Set(result.map(offer => offer.store.toLowerCase())).size !== result.length) invalid('Use one row per store.');
  return result;
}

export function makeHousehold(db, demo, today) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS birthdays (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS household_lists (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS card_list_options (
      list_id TEXT PRIMARY KEY REFERENCES household_lists(id) ON DELETE CASCADE, annual INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS household_rows (
      id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES household_lists(id) ON DELETE CASCADE,
      payload TEXT NOT NULL
    );
  `);
  const selectBirthdays = db.prepare('SELECT payload FROM birthdays ORDER BY rowid');
  const getBirthday = db.prepare('SELECT payload FROM birthdays WHERE id = ?');
  const putBirthday = db.prepare('INSERT INTO birthdays VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload');
  const lists = db.prepare('SELECT * FROM household_lists ORDER BY rowid');
  const getList = db.prepare('SELECT * FROM household_lists WHERE id = ?');
  const putList = db.prepare('INSERT INTO household_lists VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name');
  const rows = db.prepare('SELECT id, list_id, payload FROM household_rows ORDER BY rowid');
  const listRows = db.prepare('SELECT payload FROM household_rows WHERE list_id = ? ORDER BY rowid DESC');
  const getRow = db.prepare('SELECT payload FROM household_rows WHERE id = ? AND list_id = ?');
  const putRow = db.prepare('INSERT INTO household_rows VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload');
  const birthdays = () => selectBirthdays.all().map(row => JSON.parse(row.payload));
  const insertRow = (id, listId, value) => putRow.run(id, listId, JSON.stringify(value));

  if (demo) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!db.prepare("SELECT 1 FROM settings WHERE key = 'household_tools_demo'").get()) {
        const sample = [
          { name: 'Gran', month: 12, day: 19, year: 1962, notes: 'Give her a call.', updatedAt: new Date().toISOString() },
          { name: 'Charlie', month: 1, day: 10, year: 2011, notes: '', updatedAt: new Date().toISOString() }
        ];
        for (const birthday of sample) {
          const id = randomUUID();
          putBirthday.run(id, JSON.stringify({ ...birthday, id }));
        }
        const shop = randomUUID();
        putList.run(shop, 'shopping', 'Weekly shop');
        for (const [name, quantity, aisle, storePrice] of [['Oat milk', '2 cartons', '4', 165], ['Bananas', '1 bunch', '1', 110], ['Pasta', '2 packs', '7', 125]]) {
          const id = randomUUID();
          insertRow(id, shop, { id, name, quantity, checked: false, offers: [
            { store: 'Tesco', aisle, price: storePrice, url: '' },
            { store: 'Asda', aisle: String(Number(aisle) + 1), price: storePrice + 10, url: '' }
          ] });
        }
        for (const [name, people] of [['School class', ['Amelia', 'Finn', 'Maya']], ['Work', ['Jamie', 'Robin']]]) {
          const group = randomUUID();
          putList.run(group, 'cards', name);
          for (const name of people) {
            const id = randomUUID();
            insertRow(id, group, { id, name, sent: [] });
          }
        }
        db.prepare("INSERT INTO settings VALUES ('household_tools_demo', '1')").run();
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const book = priceBook(db, today);
  const cardPolicy = db.prepare('SELECT annual FROM card_list_options WHERE list_id = ?');
  const saveCardPolicy = db.prepare('INSERT INTO card_list_options VALUES (?, ?) ON CONFLICT(list_id) DO UPDATE SET annual = excluded.annual');
  const isAnnual = id => cardPolicy.get(id)?.annual !== 0;

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    birthdays, getReport: book.reports,
    widgetOptions() {
      return { lists: lists.all().filter(list => list.kind === 'shopping').map(({ id, name }) => ({ id, name })),
        stores: book.activeStores().map(({ id, name }) => ({ id, name })) };
    },
    widgetShopping(id) {
      const list = id ? getList.get(id) : lists.all().find(item => item.kind === 'shopping');
      if (list?.kind !== 'shopping') return null;
      return { ...list, rows: listRows.all(list.id).map(row => JSON.parse(row.payload)) };
    },
    birthdaySeries(year) {
      return birthdays().map(birthday => calendarBirthday(birthday, year)).filter(Boolean);
    },
    birthdayEntries(from, to) {
      const firstYear = Number(from.slice(0, 4));
      const lastYear = Number(to.slice(0, 4));
      if (lastYear - firstYear > 20) invalid('Use a range of up to 21 calendar years.');
      const result = [];
      for (const birthday of birthdays()) {
        for (let year = firstYear; year <= lastYear; year++) {
          const item = birthdayOccurrence(birthday, year);
          if (item && item.date >= from && item.date <= to) result.push(item);
        }
      }
      return result;
    },
    async handle(path, method, request, response, read, send, user, query) {
      const reply = value => send(response, value);
      if (path === '/api/household' && method === 'GET') {
        const grouped = Map.groupBy(rows.all(), row => row.list_id);
        return reply({ serverTime: Date.now(), birthdays: birthdays(), canManageStores: user.role === 'owner', stores: book.activeStores(), products: book.products(), aliases: book.aliases(),
          lists: lists.all().map(list => ({ ...list, annual: isAnnual(list.id), rows: (grouped.get(list.id) || []).map(row => JSON.parse(row.payload)) })) });
      }
      const storeRoute = path.match(/^\/api\/household\/stores(?:\/([\w-]+))?$/);
      if (storeRoute && ['PUT', 'POST', 'DELETE'].includes(method)) {
        if (user.role !== 'owner') invalid('Only the household owner manages the store catalogue.', 403);
        if (!storeRoute[1] && method !== 'POST' || storeRoute[1] && method === 'POST') invalid('Store not found.', 404);
        return reply(book.manageStore(storeRoute[1], method === 'DELETE' ? null : await read(request), method));
      }
      if (path === '/api/household/reports' && method === 'GET') return reply(book.reports(query));
      if (path === '/api/household/basket' && method === 'PUT') {
        book.replaceBasket((await read(request)).items);
        return reply({});
      }

      const birthdayPath = path.match(/^\/api\/household\/birthdays(?:\/([\w-]+))?$/);
      if (birthdayPath) {
        const id = birthdayPath[1] || randomUUID();
        const body = method === 'POST' || method === 'PUT' ? await read(request) : null;
        if (birthdayPath[1] && !getBirthday.get(id)) invalid('Birthday not found.', 404);
        if (birthdayPath[1] && method === 'DELETE') {
          db.prepare('DELETE FROM birthdays WHERE id = ?').run(id);
          return reply({});
        }
        if ((!birthdayPath[1] && method === 'POST') || (birthdayPath[1] && method === 'PUT')) {
          const { day, month, year } = body;
          const name = required(body.name, 80, 'a name');
          const maxYear = Number(today().slice(0, 4));
          if (!integer(month, 1, 12) || !integer(day, 1, new Date(2000, month, 0).getDate()) ||
              (year !== null && !integer(year, 1900, maxYear))) invalid('Choose a valid birthday and optional birth year.');
          if (year !== null) {
            const date = new Date(year, month - 1, day, 12);
            if (date.getMonth() !== month - 1 || date.getTime() > new Date(today() + 'T12:00:00').getTime()) invalid('Choose a birth date that already occurred.');
          }
          const notes = label(body.notes, 1000);
          if (notes.length > 1000) invalid('Keep notes to 1,000 characters.');
          const value = { id, name, day, month, year, notes, updatedAt: new Date().toISOString() };
          putBirthday.run(id, JSON.stringify(value));
          return reply(value);
        }
      }

      if (path === '/api/household/lists' && method === 'POST') {
        const body = await read(request);
        if (!['shopping', 'cards'].includes(body.kind)) invalid('Choose shopping or Christmas cards.');
        const id = randomUUID();
        const name = required(body.name, 64, 'a list name');
        transaction(() => {
          putList.run(id, body.kind, name);
          if (body.kind === 'cards') saveCardPolicy.run(id, body.annual === false ? 0 : 1);
        });
        return reply({ id, name });
      }

      const route = path.match(/^\/api\/household\/lists\/([\w-]+)(?:\/(rows|receipt|reset)(?:\/([\w-]+))?)?$/);
      if (!route) invalid('Page not found.', 404);
      const [, id, section, rowId] = route;
      const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await read(request) : null;
      const list = getList.get(id);
      if (!list) invalid('List not found.', 404);
      if (!section && method === 'PUT') {
        const name = required(body.name, 64, 'a list name');
        transaction(() => {
          putList.run(id, list.kind, name);
          if (list.kind === 'cards' && typeof body.annual === 'boolean') saveCardPolicy.run(id, body.annual ? 1 : 0);
        });
        return reply({ id, name });
      }
      if (!section && method === 'DELETE') {
        db.prepare('DELETE FROM household_lists WHERE id = ?').run(id);
        return reply({});
      }
      if (section === 'receipt' && ['POST', 'PUT'].includes(method) && list.kind === 'shopping') {
        if (rowId && method !== 'PUT' || !rowId && method !== 'POST') invalid('Receipt not found.', 404);
        return reply(transaction(() => {
          const previous = rowId ? book.receipt(rowId) : null;
          if (rowId && !previous) invalid('Receipt not found.', 404);
          const store = book.ensureStore(body.store, Boolean(previous));
          if (!Array.isArray(body.prices) || !body.prices.length || body.prices.length > 100) invalid('Review between 1 and 100 receipt lines.');
          if (new Set(body.prices.map(line => line?.id || (line?.newName || '') + ':' + (line?.packSize || ''))).size !== body.prices.length) invalid('Choose each shopping item only once.');
          const updated = [];
          const receiptLines = body.prices.map(line => {
            let value;
            if (line?.id) {
              if (typeof line.id !== 'string') invalid('Choose an item for every price.');
              const row = getRow.get(line.id, id);
              if (!row) invalid('An item was removed. Reload the shopping list and review the receipt again.', 409);
              value = JSON.parse(row.payload);
            } else {
              const name = required(line?.newName, 96, 'a new product name');
              const itemId = randomUUID();
              value = { id: itemId, name, quantity: '', checked: true, checkedAt: new Date().toISOString(), offers: [],
                productId: book.attachProduct(null, { packSize: line.packSize }, name, itemId) };
            }
            const nextPrice = price(line.price);
            const offer = value.offers.find(offer => offer.store.toLowerCase() === store.name.toLowerCase());
            if (!offer) value.offers.push({ store: store.name, price: nextPrice, aisle: '', url: '' });
            value.offers = offersFor(value.offers);
            updated.push(value);
            return {
              rowId: value.id, listId: id, productId: value.productId, price: nextPrice,
              type: line.type || 'unknown', description: label(line.description || value.name, 240).slice(0, 240),
              quantity: integer(line.quantity, 1, 1000) ? line.quantity : null,
              packSize: label(line.packSize, 60).slice(0, 60),
              lineTotal: integer(line.lineTotal, 0, 10000000) ? line.lineTotal : null,
              discount: integer(line.discount, 0, 10000000) ? line.discount : null
            };
          });
          const receiptId = book.saveReceipt(store, body.purchasedOn ?? today(), body.total ?? null, receiptLines,
            body.imageHash || previous?.image_hash || null, rowId, body.allowDuplicate === true);
          const affected = new Map(updated.map(value => [value.id, { value, listId: id }]));
          for (const old of previous ? JSON.parse(previous.lines) : []) {
            if (affected.has(old.rowId)) continue;
            const source = getRow.get(old.rowId, old.listId);
            if (source) affected.set(old.rowId, { value: JSON.parse(source.payload), listId: old.listId });
          }
          const products = new Set([...affected.values()].map(({ value }) => value.productId));
          const names = new Map(book.activeStores().map(shop => [shop.name, shop.id]));
          for (const row of rows.all()) {
            if (affected.has(row.id)) continue;
            const value = JSON.parse(row.payload);
            if (products.has(value.productId) && value.offers?.some(offer => {
              const storeId = names.get(offer.store);
              return storeId === store.id || storeId === previous?.store_id;
            })) affected.set(value.id, { value, listId: row.list_id });
          }
          for (const { value, listId } of affected.values()) {
            for (const offer of value.offers) {
              const storeId = names.get(offer.store);
              if (storeId === store.id || storeId === previous?.store_id) {
                offer.price = book.latestPrice(value.productId, storeId) ?? null;
              }
            }
            value.version = randomUUID();
            insertRow(value.id, listId, value);
          }
          for (const value of updated) {
            const offer = value.offers.find(offer => offer.store === store.name);
            if (offer && !book.productOffers(value.productId).some(item => item.store === store.name)) book.rememberOffers(value.productId, [offer]);
          }
          return { count: receiptLines.length, receiptId };
        }));
      }
      if (section === 'reset' && method === 'POST' && list.kind === 'cards') {
        const year = isAnnual(id) ? body.year : 0;
        if (isAnnual(id) && !integer(year, 1900, 9999)) invalid('Choose a valid checklist year.');
        return reply(transaction(() => {
          for (const row of rows.all().filter(row => row.list_id === id)) {
            const value = JSON.parse(row.payload);
            value.sent = value.sent.filter(item => item !== year);
            insertRow(row.id, id, value);
          }
          return {};
        }));
      }
      if (section === 'rows') {
        const row = rowId ? getRow.get(rowId, id) : null;
        if (rowId && !row) invalid('Item not found.', 404);
        const previous = row ? JSON.parse(row.payload) : null;
        if (rowId && method === 'DELETE') {
          db.prepare('DELETE FROM household_rows WHERE id = ? AND list_id = ?').run(rowId, id);
          return reply({});
        }
        if (rowId && method === 'PATCH') {
          if (list.kind === 'shopping' && typeof body.checked === 'boolean') {
            if (user.role === 'widget' && previous.checked !== body.checked &&
                (previous.version !== body.version || previous.checked !== body.previous)) {
              invalid('This shopping item changed. Refresh the widget.', 409);
            }
            if (body.checked && !previous.checked) previous.checkedAt = new Date().toISOString();
            if (!body.checked) delete previous.checkedAt;
            previous.checked = body.checked;
          } else if (list.kind === 'cards' && (isAnnual(id) ? integer(body.year, 1900, 9999) : body.year === 0) && typeof body.sent === 'boolean') {
            previous.sent = previous.sent.filter(year => year !== body.year);
            if (body.sent) previous.sent.push(body.year);
          } else invalid('Choose a valid checklist status.');
          insertRow(rowId, id, previous);
          return reply(previous);
        }
        if (!rowId && method === 'POST' && list.kind === 'cards' && Array.isArray(body.names)) {
          if (!body.names.length || body.names.length > 100) invalid('Add between 1 and 100 recipients.');
          const names = body.names.map(value => required(value, 96, 'a recipient name'));
          db.exec('BEGIN IMMEDIATE');
          try {
            for (const name of names) {
              const id = randomUUID();
              insertRow(id, list.id, { id, name, sent: [] });
            }
            db.exec('COMMIT');
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
          return reply({ count: names.length });
        }
        if (!rowId && method === 'POST' && list.kind === 'shopping' && !body.name && typeof body.productId === 'string') {
          return reply(transaction(() => {
            const product = book.product(body.productId);
            if (!product) invalid('Product not found.', 404);
            const items = listRows.all(id).map(row => JSON.parse(row.payload)).filter(item => item.productId === product.id);
            const active = items.find(item => !item.checked);
            if (active) return { ...active, alreadyOnList: true };
            const previous = items[0];
            const offers = previous?.offers ?? book.productOffers(product.id);
            if (body.store) {
              const chosen = book.activeStores().find(shop => !shop.archived && shop.name === body.store);
              if (!chosen) invalid('Choose an active store.');
              if (!offers.some(offer => offer.store === chosen.name)) {
                if (offers.length === 12) offers.pop();
                offers.push({ store: chosen.name, aisle: body.aisle, price: null, url: '' });
              }
            }
            const value = { id: previous?.id || randomUUID(), productId: product.id, name: product.name,
              quantity: previous?.quantity || '', offers: offersFor(offers), checked: false, version: randomUUID() };
            const savedStores = new Set(book.productOffers(product.id).map(item => item.store));
            book.rememberOffers(product.id, value.offers.filter(offer => !savedStores.has(offer.store)));
            insertRow(value.id, id, value);
            return value;
          }));
        }
        if ((!rowId && method === 'POST') || (rowId && method === 'PUT')) {
          const name = required(body.name, 96, 'a name');
          const value = { id: rowId || randomUUID(), name };
          if (list.kind === 'shopping') {
            const quantity = label(body.quantity, 32);
            if (quantity.length > 32) invalid('Keep quantities to 32 characters.');
            if (previous && previous.version !== body.version) invalid('This item changed. Reload the list and try again.', 409);
            const offers = offersFor(body.offers);
            transaction(() => {
              value.productId = book.attachProduct(previous, body, name, value.id);
              for (const offer of offers) {
                const earlier = previous?.offers.find(item => item.store.toLowerCase() === offer.store.toLowerCase());
                const changed = !earlier || earlier.price !== offer.price || previous.productId !== value.productId;
                const store = book.ensureStore(offer.store, Boolean(earlier && !changed));
                offer.store = store.name;
                if (changed && offer.price !== null) {
                  book.observe(value.productId, store, body.priceDate ?? today(), offer.price, body.priceType || 'unknown', 'manual');
                  offer.price = book.latestPrice(value.productId, store.id);
                }
              }
              Object.assign(value, { quantity, checked: previous?.checked || false, checkedAt: previous?.checkedAt, offers, version: randomUUID() });
              const editedOffers = offers.filter(offer => {
                const earlier = previous?.offers.find(item => item.store === offer.store);
                return !earlier || earlier.aisle !== offer.aisle || earlier.url !== offer.url || previous.productId !== value.productId;
              });
              book.rememberOffers(value.productId, editedOffers);
              insertRow(value.id, id, value);
            });
          } else {
            value.sent = previous?.sent || [];
            value.notes = label(body.notes, 1000).slice(0, 1000);
            insertRow(value.id, id, value);
          }
          return reply(value);
        }
      }
      invalid('Page not found.', 404);
    }
  };
}
