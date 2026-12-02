import { AuthorizationError } from './errors.js';
import { DEFAULT_CATEGORIES, MOVEMENT_HEADERS, CATEGORY_HEADERS, categoryKey, cleanCategory, dateToSerial, serialToDate } from './domain.js';
import { summaryFormula } from './summary-formula.js';

const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
const SCHEMA_KEY = 'gastos.schema';
const RECEIPT_KEY = 'gastos.tx';
const RECEIPT_TTL = 48 * 60 * 60 * 1000;
const TITLES = ['Movimientos', 'Categorías', 'Resumen'];
const textCell = value => ({ userEnteredValue: { stringValue: String(value) } });
const numberCell = value => ({ userEnteredValue: { numberValue: value } });
const isEmpty = row => !row?.some(value => value !== '' && value != null);
const quoteSheet = name => `'${name.replaceAll("'", "''")}'`;

// Sheets puede devolver separadores canónicos y quitar comillas innecesarias.
// No normalizamos el contenido de los literales de texto.
export function canonicalFormula(formula) {
  return String(formula).split(/("(?:[^"]|"")*")/g).map((part, index) => index % 2 ? part :
    part.replace(/;/g, ',').replace(/'Movimientos'!/g, 'Movimientos!').replace(/\s+/g, '')).join('');
}

export class StructureError extends Error {
  constructor(tab, reason) {
    super(`La pestaña «${tab}» es incompatible: ${reason} No se continuará escribiendo. Corregí la estructura o elegí otra planilla.`);
    this.name = 'StructureError';
  }
}
export class SheetsError extends Error {
  constructor(status, message) { super(message); this.name = 'SheetsError'; this.status = status; }
}

function validateHeaders(title, rows, expected) {
  if (!rows.length || rows.every(isEmpty)) return false;
  const header = rows[0] || [];
  if (expected.some((value, index) => header[index] !== value) || header.slice(expected.length).some(Boolean)) {
    throw new StructureError(title, `la fila 1 debe ser ${expected.join(' | ')}.`);
  }
  if (rows.slice(1).some(row => row.slice(expected.length).some(value => value !== '' && value != null))) {
    throw new StructureError(title, `hay datos fuera de las ${expected.length} columnas esperadas.`);
  }
  return true;
}

export function parseMovementRows(rows) {
  if (!validateHeaders('Movimientos', rows, MOVEMENT_HEADERS)) return [];
  const ids = new Set();
  return rows.slice(1).flatMap((row, index) => {
    if (isEmpty(row)) return [];
    const [id, serial, category, amount, detail = ''] = row;
    const line = index + 2;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) throw new StructureError('Movimientos', `el ID de la fila ${line} falta o está repetido.`);
    ids.add(id);
    let date;
    try { date = serialToDate(serial); } catch { throw new StructureError('Movimientos', `la fecha de la fila ${line} debe ser una fecha de Sheets, no texto.`); }
    if (typeof category !== 'string' || !cleanCategory(category) || typeof amount !== 'number' || !Number.isFinite(amount)) {
      throw new StructureError('Movimientos', `la fila ${line} necesita una categoría y un importe numérico.`);
    }
    return [{ id, date, category, amount, detail: String(detail) }];
  });
}

export function parseCategoryRows(rows) {
  if (!validateHeaders('Categorías', rows, CATEGORY_HEADERS)) return [];
  const seen = new Set();
  return rows.slice(1).flatMap((row, index) => {
    if (isEmpty(row)) return [];
    if (typeof row[0] !== 'string' || !cleanCategory(row[0])) throw new StructureError('Categorías', `la fila ${index + 2} debe contener un nombre.`);
    const key = categoryKey(row[0]);
    if (seen.has(key)) throw new StructureError('Categorías', `«${row[0]}» está repetida (se ignoran espacios, mayúsculas y tildes).`);
    seen.add(key);
    return [cleanCategory(row[0])];
  });
}

function cellUpdate(sheetId, rows) {
  return { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: rows.map(values => ({ values })), fields: 'userEnteredValue' } };
}

function formatting(sheetId, width) {
  return [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, endColumnIndex: width }, cell: { userEnteredFormat: {
      backgroundColor: { red: 0.12, green: 0.26, blue: 0.22 }, textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
    } }, fields: 'userEnteredFormat' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: width }, properties: { pixelSize: 170 }, fields: 'pixelSize' } },
  ];
}

export function initializationRequests(snapshot, { includeSummary = true } = {}) {
  const requests = [];
  const existingIds = new Set(snapshot.sheets.map(sheet => sheet.sheetId));
  const byTitle = new Map(snapshot.sheets.map(sheet => [sheet.title, sheet]));
  // Validar TODO antes de preparar una sola escritura.
  parseMovementRows(snapshot.rows.Movimientos || []);
  parseCategoryRows(snapshot.rows.Categorías || []);
  const summaryRows = snapshot.rows.Resumen || [];
  const summaryNonempty = summaryRows.some(row => !isEmpty(row));
  const existingSummary = byTitle.get('Resumen');
  if (includeSummary && summaryNonempty) {
    const marker = snapshot.metadata.find(item => item.metadataKey === SCHEMA_KEY && item.metadataValue === '1' && item.location?.sheetId === existingSummary?.sheetId);
    if (canonicalFormula(snapshot.summaryFormula) !== canonicalFormula(summaryFormula(snapshot.locale))) {
      throw new StructureError('Resumen', 'contiene datos o una fórmula que esta aplicación no reconoce; renombrá esa pestaña para conservarla y crear un Resumen nuevo.');
    }
    if (typeof summaryRows[0]?.[0] === 'string' && /^#/.test(summaryRows[0][0])) {
      throw new StructureError('Resumen', 'su fórmula devuelve un error. Revisá A1 y que no haya celdas ocupando el área del resumen.');
    }
    // Una copia puede conservar la fórmula pero perder developerMetadata.
    // Adoptamos únicamente la fórmula conocida, sin reescribir ninguna celda.
    if (!marker) {
      const otherVersion = snapshot.metadata.some(item => item.metadataKey === SCHEMA_KEY && item.location?.sheetId === existingSummary?.sheetId);
      if (otherVersion) throw new StructureError('Resumen', 'tiene una versión de metadata no compatible.');
      requests.push({ createDeveloperMetadata: { developerMetadata: {
        metadataKey: SCHEMA_KEY, metadataValue: '1',
        location: { sheetId: existingSummary.sheetId }, visibility: 'DOCUMENT',
      } } });
    }
  }
  for (const title of TITLES.filter(title => includeSummary || title !== 'Resumen')) {
    let sheet = byTitle.get(title);
    if (sheet && sheet.sheetType !== 'GRID') throw new StructureError(title, 'debe ser una pestaña de celdas común.');
    const rows = snapshot.rows[title] || [];
    if (!sheet) {
      let id = 1; while (existingIds.has(id)) id++;
      existingIds.add(id);
      sheet = { sheetId: id, title, gridProperties: { rowCount: 1000, columnCount: title === 'Resumen' ? 240 : 10 } };
      requests.push({ addSheet: { properties: sheet } });
      byTitle.set(title, sheet);
    }
    if (rows.some(row => !isEmpty(row))) continue;
    const minColumns = title === 'Resumen' ? 240 : title === 'Movimientos' ? 5 : 1;
    const minRows = title === 'Categorías' ? DEFAULT_CATEGORIES.length + 1 : 1000;
    if ((sheet.gridProperties?.columnCount || 0) < minColumns || (sheet.gridProperties?.rowCount || 0) < minRows) {
      requests.push({ updateSheetProperties: { properties: { sheetId: sheet.sheetId, gridProperties: {
        columnCount: Math.max(sheet.gridProperties?.columnCount || 0, minColumns),
        rowCount: Math.max(sheet.gridProperties?.rowCount || 0, minRows),
      } }, fields: 'gridProperties.columnCount,gridProperties.rowCount' } });
    }
    if (title === 'Movimientos') {
      requests.push(cellUpdate(sheet.sheetId, [MOVEMENT_HEADERS.map(textCell)]), ...formatting(sheet.sheetId, 5));
      requests.push({ repeatCell: { range: { sheetId: sheet.sheetId, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 },
        cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } }, fields: 'userEnteredFormat.numberFormat' } });
      requests.push({ repeatCell: { range: { sheetId: sheet.sheetId, startRowIndex: 1, startColumnIndex: 3, endColumnIndex: 4 },
        cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$" #,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } });
    } else if (title === 'Categorías') {
      requests.push(cellUpdate(sheet.sheetId, [CATEGORY_HEADERS.map(textCell), ...DEFAULT_CATEGORIES.map(name => [textCell(name)])]), ...formatting(sheet.sheetId, 1));
    } else {
      requests.push(cellUpdate(sheet.sheetId, [[{ userEnteredValue: { formulaValue: summaryFormula(snapshot.locale) } }]]), ...formatting(sheet.sheetId, 12));
      requests.push({ repeatCell: { range: { sheetId: sheet.sheetId, startRowIndex: 1, startColumnIndex: 1 },
        cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$" #,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } });
      if (!snapshot.metadata.some(item => item.metadataKey === SCHEMA_KEY && item.location?.sheetId === sheet.sheetId)) {
        requests.push({ createDeveloperMetadata: { developerMetadata: { metadataKey: SCHEMA_KEY, metadataValue: '1', location: { sheetId: sheet.sheetId }, visibility: 'DOCUMENT' } } });
      }
    }
  }
  return requests;
}

export function receiptId(id, attempt = 0) {
  let hash = 2166136261;
  for (const char of `${id}:${attempt}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0) % 2147483646 + 1;
}

export function movementRequests(sheetId, pending, oldReceipts = [], now = Date.now()) {
  const item = pending.movement;
  const values = [textCell(item.id), { ...numberCell(dateToSerial(item.date)), userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } },
    textCell(item.category), { ...numberCell(item.amount), userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"$" #,##0.00' } } }, textCell(item.detail)];
  return [
    ...oldReceipts.filter(meta => meta.metadataKey === RECEIPT_KEY && meta.metadataId !== pending.metadataId && Number(meta.metadataValue?.split('|')[1]) < now - RECEIPT_TTL)
      .map(meta => ({ deleteDeveloperMetadata: { dataFilter: { developerMetadataLookup: { metadataId: meta.metadataId } } } })),
    { createDeveloperMetadata: { developerMetadata: { metadataId: pending.metadataId, metadataKey: RECEIPT_KEY,
      metadataValue: `${item.id}|${now}`, visibility: 'DOCUMENT', location: { sheetId } } } },
    { appendCells: { sheetId, rows: [{ values }], fields: 'userEnteredValue,userEnteredFormat.numberFormat' } },
  ];
}

export class SheetsStore {
  constructor(connection, spreadsheetId, fetcher = globalThis.fetch) {
    this.connection = connection;
    this.id = spreadsheetId;
    this.fetcher = fetcher === globalThis.fetch ? fetcher.bind(globalThis) : fetcher;
  }
  async request(path = '', options = {}) {
    const token = this.connection.getToken();
    let response;
    try {
      response = await this.fetcher(`${API}${encodeURIComponent(this.id)}${path}`, {
        ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(25000),
      });
    } catch (error) {
      console.error('Error de conexión con Google Sheets:', error);
      throw new SheetsError(0, 'No pudimos confirmar la respuesta de Google. Revisá la conexión y reintentá; se usará el mismo ID.');
    }
    if (response.status === 401) { this.connection.clear(); throw new AuthorizationError(); }
    const body = await response.json();
    if (!response.ok) {
      const messages = { 403: 'Google no permitió escribir o leer esta planilla. Revisá los permisos de edición, la cuota y las APIs habilitadas. Podés volver a elegirla desde Drive.',
        404: 'No encontramos la planilla. Elegila otra vez desde Drive con la misma cuenta.',
        429: 'Google recibió demasiadas solicitudes. Esperá unos segundos y reintentá.' };
      throw new SheetsError(response.status, messages[response.status] || `Google Sheets rechazó la operación: ${body.error?.message || response.status}`);
    }
    return body;
  }
  batch(requests) { return this.request(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests }) }); }

  async inspect() {
    const info = await this.request('?fields=properties(title,locale),sheets(properties),developerMetadata');
    const sheets = (info.sheets || []).map(sheet => sheet.properties);
    const present = TITLES.filter(title => title !== 'Resumen' && sheets.some(sheet => sheet.title === title));
    const rows = {};
    if (present.length) {
      const query = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
      present.forEach(title => query.append('ranges', quoteSheet(title)));
      const result = await this.request(`/values:batchGet?${query}`);
      present.forEach((title, index) => { rows[title] = result.valueRanges[index].values || []; });
    }
    let formula = '';
    if (present.includes('Resumen') && rows.Resumen.some(row => !isEmpty(row))) {
      const result = await this.request(`/values/${encodeURIComponent("'Resumen'!A1")}?valueRenderOption=FORMULA`);
      formula = result.values?.[0]?.[0] || '';
    }
    return { title: info.properties.title, locale: info.properties.locale || 'en_US', sheets, rows,
      metadata: info.developerMetadata || [], summaryFormula: formula };
  }
  async connect() {
    const snapshot = await this.inspect();
    const requests = initializationRequests(snapshot, { includeSummary: false });
    if (requests.length) await this.batch(requests);
    return this.read();
  }
  async read() {
    const snapshot = await this.inspect();
    const requests = initializationRequests(snapshot, { includeSummary: false });
    if (requests.length) throw new StructureError('Planilla', 'faltan pestañas o encabezados; volvé a conectar para prepararlos.');
    return { title: snapshot.title, categories: parseCategoryRows(snapshot.rows.Categorías), movements: parseMovementRows(snapshot.rows.Movimientos), snapshot };
  }
  async saveMovement(pending, persist = () => {}) {
    const { movements, snapshot } = await this.read();
    if (movements.some(item => item.id === pending.movement.id)) return { alreadySaved: true };
    const sheetId = snapshot.sheets.find(sheet => sheet.title === 'Movimientos').sheetId;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (!pending.metadataId) { pending.metadataId = receiptId(pending.movement.id, attempt); persist(pending); }
      let receipt;
      try { receipt = await this.request(`/developerMetadata/${pending.metadataId}`); }
      catch (error) { if (error.status !== 404) throw error; }
      if (receipt) {
        if (receipt.metadataKey === RECEIPT_KEY && receipt.metadataValue?.split('|')[0] === pending.movement.id) return { alreadySaved: true };
        pending.metadataId = receiptId(pending.movement.id, attempt + 1); persist(pending); continue;
      }
      try {
        await this.batch(movementRequests(sheetId, pending, snapshot.metadata));
        return { alreadySaved: false };
      } catch (error) {
        // Una respuesta perdida o dos pestañas concurrentes se resuelven con el recibo atómico.
        try {
          const committed = await this.request(`/developerMetadata/${pending.metadataId}`);
          if (committed.metadataKey === RECEIPT_KEY && committed.metadataValue?.split('|')[0] === pending.movement.id) return { alreadySaved: true };
          if (error.status === 400) { pending.metadataId = receiptId(pending.movement.id, attempt + 1); persist(pending); continue; }
        } catch { /* Conservar el error original y el ID para el siguiente intento. */ }
        throw error;
      }
    }
    throw new Error('No pudimos reservar un identificador. Conservamos el gasto para reintentar.');
  }

  async addCategory(rawName) {
    const name = cleanCategory(rawName);
    if (!name || name.length > 80) throw new Error('Ingresá una categoría de entre 1 y 80 caracteres.');
    const action = async () => {
      const { categories, snapshot } = await this.read();
      const existing = categories.find(item => categoryKey(item) === categoryKey(name));
      if (existing) return { name: existing, existed: true };
      const sheetId = snapshot.sheets.find(sheet => sheet.title === 'Categorías').sheetId;
      // La reserva y la fila se crean en el mismo batch: también deduplica
      // solicitudes concurrentes en distintos procesos del backend.
      const key = categoryKey(name);
      for (let attempt = 0; attempt < 20; attempt++) {
        const metadataId = receiptId(`category:${key}`, attempt);
        let receipt;
        try { receipt = await this.request(`/developerMetadata/${metadataId}`); }
        catch (error) { if (error.status !== 404) throw error; }
        if (receipt) {
          if (receipt.metadataKey === 'gastos.category' && receipt.metadataValue === key) {
            const current = await this.read();
            const found = current.categories.find(item => categoryKey(item) === key);
            if (found) return { name: found, existed: true };
            // La categoría fue borrada manualmente; otra reserva permite reponerla.
          }
          continue;
        }
        try {
          await this.batch([
            { createDeveloperMetadata: { developerMetadata: { metadataId, metadataKey: 'gastos.category', metadataValue: key, visibility: 'DOCUMENT', location: { spreadsheet: true } } } },
            { appendCells: { sheetId, rows: [{ values: [textCell(name)] }], fields: 'userEnteredValue' } },
          ]);
          return { name, existed: false };
        } catch (error) {
          const current = await this.read();
          const found = current.categories.find(item => categoryKey(item) === key);
          if (found) return { name: found, existed: true };
          if (error.status !== 400) throw error;
        }
      }
      throw new Error('No pudimos reservar la categoría. Volvé a intentar.');
    };
    // Serializa también dos pestañas del mismo navegador. Ante una respuesta perdida,
    // el reintento vuelve a leer la lista antes de agregar.
    if (globalThis.navigator?.locks) return navigator.locks.request(`gastos:categories:${this.id}`, action);
    return action();
  }
}
