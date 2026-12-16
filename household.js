import { randomUUID } from 'node:crypto';
import { birthdayOccurrence } from './public/birthdays.js';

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

  return {
    birthdays,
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
    async handle(path, method, request, response, read, send) {
      const reply = value => send(response, value);
      if (path === '/api/household' && method === 'GET') {
        const grouped = Map.groupBy(rows.all(), row => row.list_id);
        return reply({ birthdays: birthdays(), lists: lists.all().map(list => ({ ...list, rows: (grouped.get(list.id) || []).map(row => JSON.parse(row.payload)) })) });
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
        putList.run(id, body.kind, name);
        return reply({ id, name });
      }

      const route = path.match(/^\/api\/household\/lists\/([\w-]+)(?:\/(rows|receipt)(?:\/([\w-]+))?)?$/);
      if (!route) invalid('Page not found.', 404);
      const [, id, section, rowId] = route;
      const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await read(request) : null;
      const list = getList.get(id);
      if (!list) invalid('List not found.', 404);
      if (!section && method === 'PUT') {
        const name = required(body.name, 64, 'a list name');
        putList.run(id, list.kind, name);
        return reply({ id, name });
      }
      if (!section && method === 'DELETE') {
        db.prepare('DELETE FROM household_lists WHERE id = ?').run(id);
        return reply({});
      }
      if (section === 'receipt' && !rowId && method === 'POST' && list.kind === 'shopping') {
        const store = required(body.store, 36, 'a store name');
        if (!Array.isArray(body.prices) || !body.prices.length || body.prices.length > 100) invalid('Review between 1 and 100 receipt lines.');
        if (new Set(body.prices.map(line => line?.id)).size !== body.prices.length) invalid('Choose each shopping item only once.');
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const line of body.prices) {
            if (typeof line?.id !== 'string') invalid('Choose an item for every price.');
            const row = getRow.get(line.id, id);
            if (!row) invalid('An item was removed. Reload the shopping list and review the receipt again.', 409);
            const value = JSON.parse(row.payload);
            const offer = value.offers.find(offer => offer.store.toLowerCase() === store.toLowerCase());
            const nextPrice = price(line.price);
            if (offer) offer.price = nextPrice;
            else value.offers.push({ store, price: nextPrice, aisle: '', url: '' });
            value.offers = offersFor(value.offers);
            value.version = randomUUID();
            insertRow(value.id, id, value);
          }
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return reply({ count: body.prices.length });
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
          if (list.kind === 'shopping' && typeof body.checked === 'boolean') previous.checked = body.checked;
          else if (list.kind === 'cards' && integer(body.year, 1900, 9999) && typeof body.sent === 'boolean') {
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
        if ((!rowId && method === 'POST') || (rowId && method === 'PUT')) {
          const name = required(body.name, 96, 'a name');
          const value = { id: rowId || randomUUID(), name };
          if (list.kind === 'shopping') {
            const quantity = label(body.quantity, 32);
            if (quantity.length > 32) invalid('Keep quantities to 32 characters.');
            if (previous && previous.version !== body.version) invalid('This item changed. Reload the list and try again.', 409);
            Object.assign(value, { quantity, checked: previous?.checked || false, offers: offersFor(body.offers), version: randomUUID() });
          } else value.sent = previous?.sent || [];
          insertRow(value.id, id, value);
          return reply(value);
        }
      }
      invalid('Page not found.', 404);
    }
  };
}
