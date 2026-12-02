export const DEFAULT_CATEGORIES = Object.freeze([
  'Alquiler', 'Expensas', 'Carnicería', 'Supermercado', 'Verdulería',
  'Servicios', 'Facultad', 'Tenis', 'Limpieza', 'Otros',
]);
export const MOVEMENT_HEADERS = Object.freeze(['ID', 'Fecha', 'Categoría', 'Importe', 'Detalle']);
export const CATEGORY_HEADERS = Object.freeze(['Categoría']);
const DAY = 86400000;
const SHEETS_EPOCH = Date.UTC(1899, 11, 30);

export function cleanCategory(value) {
  return String(value).trim().replace(/\s+/gu, ' ');
}

export function categoryKey(value) {
  return cleanCategory(value).normalize('NFD').replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es-AR').replace(/\s/gu, '');
}

export function uniqueCategories(values) {
  const seen = new Set();
  return values.map(cleanCategory).filter(value => {
    const key = categoryKey(value);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function parseAmount(raw) {
  let value = String(raw).trim();
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(value)) value = value.replace(/\./g, '');
  if (!/^\d+(?:[,.]\d{1,2})?$/.test(value)) {
    throw new Error('Ingresá un importe como 12500 o 12500,50, con hasta dos decimales.');
  }
  const [whole, fraction = ''] = value.replace(',', '.').split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 99999999999999) {
    throw new Error('El importe debe ser mayor que cero y menor que un billón de pesos.');
  }
  return cents / 100;
}

export function today(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function dateToSerial(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error('Elegí una fecha válida.');
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || year > 9999 || date.toISOString().slice(0, 10) !== iso) {
    throw new Error('Elegí una fecha válida entre 1900 y 9999.');
  }
  return (date.getTime() - SHEETS_EPOCH) / DAY;
}

export function serialToDate(serial) {
  if (typeof serial !== 'number' || !Number.isFinite(serial) || serial < 2 || serial > 2958465) {
    throw new Error('La fecha en Movimientos debe ser una fecha real de Google Sheets.');
  }
  return new Date(SHEETS_EPOCH + Math.floor(serial) * DAY).toISOString().slice(0, 10);
}

export const formatMoney = value => new Intl.NumberFormat('es-AR', {
  style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(value);

export function formatMonth(month, short = false) {
  const [year, number] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('es-AR', { month: short ? 'short' : 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, number - 1, 1))).replace(' de ', ' ').replace('.', '');
}

export function summarize(movements, categories, month) {
  const names = uniqueCategories([...categories, ...movements.map(item => item.category)]);
  const amounts = new Map(names.map(name => [categoryKey(name), 0]));
  const selected = movements.filter(item => item.date.slice(0, 7) === month);
  for (const item of selected) {
    const key = categoryKey(item.category);
    amounts.set(key, amounts.get(key) + Math.round(item.amount * 100));
  }
  const rows = names.map(category => ({ category, amount: amounts.get(categoryKey(category)) / 100 }));
  return {
    rows: rows.sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category, 'es-AR')),
    total: [...amounts.values()].reduce((sum, cents) => sum + cents, 0) / 100,
    count: selected.length,
  };
}

export function prepareMovement(form, id = crypto.randomUUID()) {
  dateToSerial(form.date);
  const category = cleanCategory(form.category);
  if (!category) throw new Error('Elegí una categoría.');
  if (category.length > 80) throw new Error('La categoría puede tener hasta 80 caracteres.');
  const detail = String(form.detail || '').trim();
  if (detail.length > 500) throw new Error('El detalle puede tener hasta 500 caracteres.');
  return { id, date: form.date, category, amount: parseAmount(form.amount), detail };
}

// Los handlers comparten la misma promesa mientras una operación está en curso.
export function singleFlight(action) {
  let pending;
  return (...args) => {
    if (pending) return pending;
    pending = Promise.resolve().then(() => action(...args)).finally(() => { pending = undefined; });
    return pending;
  };
}
