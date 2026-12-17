import { randomUUID } from 'node:crypto';
import { validDate } from './calendar.js';

const standardStores = ['Tesco', 'Asda', 'Sainsbury’s', 'Aldi', 'Lidl', 'Morrisons', 'Waitrose'];
const priceTypes = ['regular', 'promotion', 'loyalty', 'unknown'];
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit + 1) : '';
const storeKey = name => name.trim().normalize('NFKC').toLowerCase();
function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function priceBook(db, today) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stores (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, size TEXT NOT NULL DEFAULT '',
      amount INTEGER, unit TEXT
    );
    CREATE TABLE IF NOT EXISTS catalogue_offers (
      product_id TEXT NOT NULL REFERENCES products(id), store_id TEXT NOT NULL REFERENCES stores(id),
      aisle TEXT NOT NULL, url TEXT NOT NULL, price INTEGER,
      PRIMARY KEY (product_id, store_id)
    );
    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), purchased_on TEXT NOT NULL,
      total INTEGER, image_hash TEXT, lines TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS price_observations (
      id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), store_id TEXT NOT NULL REFERENCES stores(id),
      purchased_on TEXT NOT NULL, price INTEGER NOT NULL, type TEXT NOT NULL,
      source TEXT NOT NULL, receipt_id TEXT REFERENCES receipts(id) ON DELETE CASCADE,
      amount INTEGER, unit TEXT
    );
    CREATE INDEX IF NOT EXISTS prices_by_product_store_date ON price_observations(product_id, store_id, purchased_on);
    CREATE INDEX IF NOT EXISTS receipts_by_store_date ON receipts(store_id, purchased_on);
    CREATE TABLE IF NOT EXISTS receipt_aliases (
      store_id TEXT NOT NULL REFERENCES stores(id), description TEXT NOT NULL, product_id TEXT NOT NULL REFERENCES products(id),
      PRIMARY KEY (store_id, description)
    );
    CREATE TABLE IF NOT EXISTS basket (product_id TEXT PRIMARY KEY REFERENCES products(id), quantity INTEGER NOT NULL);
  `);
  const stores = db.prepare('SELECT id, name, archived FROM stores ORDER BY name COLLATE NOCASE');
  const getStore = db.prepare('SELECT * FROM stores WHERE name_key = ?');
  const storeById = db.prepare('SELECT * FROM stores WHERE id = ?');
  const insertStore = db.prepare('INSERT INTO stores (id, name, name_key) VALUES (?, ?, ?)');
  const productById = db.prepare('SELECT * FROM products WHERE id = ?');
  const products = db.prepare('SELECT * FROM products ORDER BY name COLLATE NOCASE');
  const putProduct = db.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, size = excluded.size, amount = excluded.amount, unit = excluded.unit');
  const latestPrice = db.prepare('SELECT price FROM price_observations WHERE product_id = ? AND store_id = ? ORDER BY purchased_on DESC, rowid DESC LIMIT 1');
  const saveOffer = db.prepare(`
    INSERT INTO catalogue_offers (product_id, store_id, aisle, url, price) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(product_id, store_id) DO UPDATE SET aisle = excluded.aisle, url = excluded.url, price = excluded.price
  `);
  const selectOffers = db.prepare(`
    SELECT stores.id AS store_id, stores.name AS store, aisle, url, price FROM catalogue_offers
    JOIN stores ON stores.id = store_id WHERE product_id = ? AND archived = 0 ORDER BY stores.name COLLATE NOCASE
  `);
  const insertPrice = db.prepare('INSERT INTO price_observations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const putReceipt = db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET store_id = excluded.store_id, purchased_on = excluded.purchased_on, total = excluded.total, image_hash = excluded.image_hash, lines = excluded.lines');
  const observations = db.prepare(`
    SELECT price_observations.*, stores.name AS store FROM price_observations
    JOIN stores ON stores.id = store_id ORDER BY purchased_on DESC, price_observations.rowid DESC
  `);
  const shoppingRows = db.prepare("SELECT household_rows.* FROM household_rows JOIN household_lists ON household_lists.id = list_id WHERE kind = 'shopping'");
  const updateRow = db.prepare('UPDATE household_rows SET payload = ? WHERE id = ?');
  const addAlias = db.prepare('INSERT INTO receipt_aliases VALUES (?, ?, ?) ON CONFLICT(store_id, description) DO UPDATE SET product_id = excluded.product_id');

  function ensureStore(label, allowArchived = false) {
    const name = text(label, 36);
    if (!name || name.length > 36) fail('Enter a shop name of up to 36 characters.');
    const current = getStore.get(storeKey(name));
    if (current) {
      if (current.archived && !allowArchived) fail('Reactivate this store before adding new prices.', 409);
      return current;
    }
    const id = randomUUID();
    insertStore.run(id, name, storeKey(name));
    return storeById.get(id);
  }

  function rememberOffers(productId, offers) {
    for (const offer of offers) {
      const shop = getStore.get(storeKey(offer.store));
      if (shop) saveOffer.run(productId, shop.id, offer.aisle, offer.url, offer.price);
    }
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare("SELECT 1 FROM settings WHERE key = 'shopping_catalogue_v1'").get()) {
      for (const name of standardStores) ensureStore(name);
      for (const row of shoppingRows.all()) {
        const item = JSON.parse(row.payload);
        if (!item.productId) {
          item.productId = item.id;
          putProduct.run(item.id, item.name, '', null, null);
        }
        for (const offer of item.offers) offer.store = ensureStore(offer.store, true).name;
        updateRow.run(JSON.stringify(item), item.id);
      }
      db.prepare("INSERT INTO settings VALUES ('shopping_catalogue_v1', '1')").run();
    }
    if (!db.prepare("SELECT 1 FROM settings WHERE key = 'shopping_catalogue_v2'").get()) {
      const checkedAt = new Date().toISOString();
      for (const row of shoppingRows.all()) {
        const item = JSON.parse(row.payload);
        rememberOffers(item.productId, item.offers);
        if (item.checked && !item.checkedAt) {
          item.checkedAt = checkedAt;
          updateRow.run(JSON.stringify(item), item.id);
        }
      }
      db.prepare("INSERT INTO settings VALUES ('shopping_catalogue_v2', '1')").run();
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  function purchaseDate(value) {
    if (!validDate(value) || value > today()) fail('Enter a purchase date on or before today.');
    return value;
  }

  function observe(productId, store, date, price, type, source, receipt = null) {
    const product = productById.get(productId);
    if (!product) fail('Choose an existing product.');
    if (!Number.isInteger(price) || price < 0 || price > 999999) fail('Enter a valid pack price.');
    if (!priceTypes.includes(type)) fail('Choose a price type.');
    insertPrice.run(randomUUID(), productId, store.id, purchaseDate(date), price, type, source, receipt, product.amount, product.unit);
  }

  function attachProduct(existing, body, name, id) {
    if (body.productId && typeof body.productId === 'string' && body.productId !== existing?.productId) {
      const current = productById.get(body.productId);
      if (!current) fail('Choose an existing product.');
      return current.id;
    }
    const productId = existing?.productId || id;
    const previous = productById.get(productId);
    const size = text(body.packSize ?? previous?.size, 60);
    const amount = Object.hasOwn(body, 'packAmount') ? body.packAmount : previous?.amount ?? null;
    const unit = amount === null ? null : body.packUnit || previous?.unit;
    if (size.length > 60 || (amount !== null && (!Number.isInteger(amount) || amount < 1 || amount > 1000000 || !['g', 'ml', 'item'].includes(unit)))) {
      fail('Use a valid pack size and a quantity in grams, millilitres or items.');
    }
    // A changed package keeps its old measurement in the observations.
    putProduct.run(productId, name, size, amount, unit);
    return productId;
  }

  function saveReceipt(store, date, total, lines, imageHash, replaceId, allowDuplicate) {
    purchaseDate(date);
    if (total !== null && (!Number.isInteger(total) || total < 0 || total > 10000000)) fail('Enter a valid receipt total.');
    if (imageHash && !/^[a-f0-9]{64}$/.test(imageHash)) fail('Invalid receipt image fingerprint.');
    const duplicate = db.prepare(`
      SELECT id FROM receipts WHERE id <> ? AND ((? IS NOT NULL AND image_hash = ?) OR
        (store_id = ? AND purchased_on = ? AND total = ?)) LIMIT 1
    `).get(replaceId || '', imageHash, imageHash, store.id, date, total);
    if (duplicate && !allowDuplicate) fail('A receipt with this image or the same shop, date and total already exists.', 409);
    const id = replaceId || randomUUID();
    db.prepare('DELETE FROM price_observations WHERE receipt_id = ?').run(id);
    putReceipt.run(id, store.id, date, total, imageHash, JSON.stringify(lines));
    for (const line of lines) {
      observe(line.productId, store, date, line.price, line.type, 'receipt', id);
    }
    db.prepare('DELETE FROM receipt_aliases').run();
    const recorded = db.prepare('SELECT store_id, lines FROM receipts ORDER BY purchased_on, rowid').all();
    for (const receipt of recorded) {
      for (const line of JSON.parse(receipt.lines)) {
        if (line.description) addAlias.run(receipt.store_id, storeKey(line.description), line.productId);
      }
    }
    return id;
  }

  function reports(filters) {
    const from = filters.get('from') || today().slice(0, 4) + '-01-01';
    const to = filters.get('to') || today();
    const store = filters.get('store');
    const basis = filters.get('basis') || 'regular';
    if (!validDate(from) || !validDate(to) || from > to || !priceTypes.includes(basis)) fail('Choose valid report dates and price type.');
    const history = observations.all();
    const byProductStore = Map.groupBy(history.filter(row => row.type === basis && row.purchased_on <= to),
      row => row.product_id + ':' + row.store_id);
    const measurementsMatch = (a, b) => a.amount === b.amount && a.unit === b.unit;
    const nearest = (rows, boundary, comparable) => rows.find(row => row.purchased_on <= boundary && (!comparable || measurementsMatch(row, comparable)));
    const changes = [];
    const basketRows = db.prepare('SELECT * FROM basket').all();
    const basket = new Map(stores.all().map(row => [row.id, { store: row.name, previous: 0, latest: 0, matched: 0, missing: [], oldest: null }]));
    for (const [key, values] of byProductStore) {
      const latest = values[0];
      if (store && store !== latest.store_id) continue;
      const previous = nearest(values, from, latest);
      const older = nearest(values, from);
      changes.push({ key, latest, previous: previous || null,
        smallerPack: Boolean(older?.amount && latest.amount && older.unit === latest.unit && older.amount > latest.amount),
        unitPriceIncrease: Boolean(older?.amount && latest.amount && older.unit === latest.unit &&
          latest.price * older.amount > older.price * latest.amount),
        difference: previous ? latest.price - previous.price : null,
        percentage: previous?.price ? (latest.price - previous.price) / previous.price * 100 : null });
    }
    for (const [storeId, comparison] of basket) {
      for (const product of basketRows) {
        const rows = byProductStore.get(product.product_id + ':' + storeId) || [];
        const latest = rows[0];
        const previous = latest && nearest(rows, from, latest);
        if (!previous || !latest) { comparison.missing.push(product.product_id); continue; }
        comparison.matched++;
        comparison.previous += previous.price * product.quantity;
        comparison.latest += latest.price * product.quantity;
        if (!comparison.oldest || latest.purchased_on < comparison.oldest) comparison.oldest = latest.purchased_on;
      }
    }
    const stockedStores = [...basket.keys()].filter(storeId => basketRows.some(product => byProductStore.has(product.product_id + ':' + storeId)));
    const common = basketRows.filter(product => stockedStores.length > 1 && stockedStores.every(storeId => {
      const row = byProductStore.get(product.product_id + ':' + storeId)?.[0];
      const first = byProductStore.get(product.product_id + ':' + stockedStores[0])?.[0];
      return row && first && measurementsMatch(row, first) && (Date.parse(to) - Date.parse(row.purchased_on)) / 86400000 <= 28;
    }));
    const storeComparison = common.length ? stockedStores.map(id => ({
      id, store: basket.get(id).store,
      total: common.reduce((sum, product) => sum + byProductStore.get(product.product_id + ':' + id)[0].price * product.quantity, 0)
    })).sort((a, b) => a.total - b.total) : [];
    const receipts = db.prepare(`
      SELECT receipts.*, stores.name AS store FROM receipts JOIN stores ON stores.id = store_id
      WHERE purchased_on >= ? AND purchased_on <= ? ORDER BY purchased_on DESC
    `).all(from, to).filter(row => !store || row.store_id === store)
      .map(row => ({ ...row, lines: JSON.parse(row.lines) }));
    return { from, to, basis, changes, products: products.all(), history: history.filter(row => row.purchased_on >= from && row.purchased_on <= to && (!store || row.store_id === store)),
      receipts, basket: basketRows, commonBasketCount: common.length, storeComparison, comparisons: [...basket].map(([id, value]) => ({ id, ...value })), stores: stores.all() };
  }

  return {
    activeStores: () => stores.all(), products: () => products.all(),
    ensureStore, attachProduct, observe, saveReceipt, reports, purchaseDate, rememberOffers,
    product: id => productById.get(id),
    productOffers: id => selectOffers.all(id).map(({ store_id, ...offer }) =>
      ({ ...offer, price: latestPrice.get(id, store_id)?.price ?? offer.price })),
    latestPrice: (product, store) => latestPrice.get(product, store)?.price,
    receipt: id => db.prepare('SELECT * FROM receipts WHERE id = ?').get(id),
    aliases: () => db.prepare('SELECT stores.name AS store, description, product_id FROM receipt_aliases JOIN stores ON stores.id = store_id').all(),
    replaceBasket(items) {
      if (!Array.isArray(items) || items.length > 100 || new Set(items.map(item => item?.id)).size !== items.length) fail('Choose up to 100 different basket products.');
      for (const item of items) {
        if (typeof item?.id !== 'string' || !productById.get(item.id) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000) fail('Choose valid basket quantities.');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM basket').run();
        for (const item of items) db.prepare('INSERT INTO basket VALUES (?, ?)').run(item.id, item.quantity);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    manageStore(id, body, method) {
      const previous = id ? storeById.get(id) : null;
      if (id && !previous) fail('Store not found.', 404);
      if (method === 'DELETE') {
        if (shoppingRows.all().some(row => JSON.parse(row.payload).offers.some(offer => storeKey(offer.store) === previous.name_key)) ||
          db.prepare('SELECT 1 FROM catalogue_offers WHERE store_id = ?').get(id) || db.prepare('SELECT 1 FROM receipts WHERE store_id = ?').get(id) || db.prepare('SELECT 1 FROM price_observations WHERE store_id = ?').get(id)) {
          fail('This store has shopping items, receipts or prices. Archive it to keep its history.', 409);
        }
        db.prepare('DELETE FROM stores WHERE id = ?').run(id);
        return {};
      }
      const name = text(body.name, 36);
      if (!name || name.length > 36) fail('Enter a shop name of up to 36 characters.');
      const key = storeKey(name);
      const same = getStore.get(key);
      if (same && same.id !== id) fail('A store with this name already exists.', 409);
      if (!previous) return ensureStore(name);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE stores SET name = ?, name_key = ?, archived = ? WHERE id = ?').run(name, key, body.archived === true ? 1 : 0, id);
        if (previous.name !== name) {
          for (const row of shoppingRows.all()) {
            const item = JSON.parse(row.payload);
            const offer = item.offers.find(offer => storeKey(offer.store) === previous.name_key);
            if (!offer) continue;
            offer.store = name;
            item.version = randomUUID();
            updateRow.run(JSON.stringify(item), item.id);
          }
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return storeById.get(id);
    }
  };
}
