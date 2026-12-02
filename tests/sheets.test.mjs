import test from 'node:test';
import assert from 'node:assert/strict';
import { SheetsStore, initializationRequests, movementRequests, receiptId, StructureError, parseMovementRows } from '../lib/sheets.js';
import { summaryFormula } from '../lib/summary-formula.js';
import { MOVEMENT_HEADERS, DEFAULT_CATEGORIES, dateToSerial } from '../lib/domain.js';


const info = () => ({ locale:'es_AR', title:'Mis gastos', metadata:[], sheets:[], rows:{} });
test('la aplicación conecta y lee sin depender de Resumen ni de su metadata', async () => {
  for (const hasSummary of [true, false]) {
    const snapshot = compatible(); snapshot.metadata = [];
    snapshot.summaryFormula = '=FORMULA_AJENA()';
    if (!hasSummary) { snapshot.sheets = snapshot.sheets.filter(sheet => sheet.title !== 'Resumen'); delete snapshot.rows.Resumen; }
    const store = new SheetsStore({}, 'test');
    store.inspect = async () => snapshot;
    store.batch = async () => { assert.fail('No debe escribir en una planilla con Movimientos y Categorías preparados'); };
    assert.equal((await store.connect()).movements.length, 0);
    assert.equal((await store.read()).categories.length, 10);
  }
});
test('preparar una planilla para la web solo crea Movimientos y Categorías', () => {
  const requests = initializationRequests(info(), { includeSummary:false });
  assert.deepEqual(requests.filter(item => item.addSheet).map(item => item.addSheet.properties.title), ['Movimientos', 'Categorías']);
});
test('reconoce la fórmula real devuelta por Sheets con comas y referencias sin comillas', () => {
  const snapshot = compatible();
  snapshot.summaryFormula = `=IF(COUNT(Movimientos!B2:B)=0,VSTACK("Categoría",IFERROR(SORT(UNIQUE(TOCOL(VSTACK('Categorías'!A2:A,Movimientos!C2:C),1))),""),"Total"),LET(categorias,SORT(UNIQUE(TOCOL(VSTACK('Categorías'!A2:A,Movimientos!C2:C),1))),meses,SORT(UNIQUE(FILTER(ARRAYFORMULA(IF(ISNUMBER(Movimientos!B2:B),DATE(YEAR(Movimientos!B2:B),MONTH(Movimientos!B2:B),1),"")),ISNUMBER(Movimientos!B2:B))),1,TRUE),valores,MAKEARRAY(ROWS(categorias),ROWS(meses),LAMBDA(fila,columna,SUMPRODUCT(N(Movimientos!C2:C=INDEX(categorias,fila)),N(Movimientos!B2:B>=INDEX(meses,columna)),N(Movimientos!B2:B<EDATE(INDEX(meses,columna),1)),N(Movimientos!D2:D)))),VSTACK(HSTACK("Categoría",TRANSPOSE(MAP(meses,LAMBDA(mes,CHOOSE(MONTH(mes),"ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic")&" "&YEAR(mes))))),HSTACK(categorias,valores),HSTACK("Total",BYCOL(valores,LAMBDA(columna,SUM(columna)))))))`;
  assert.deepEqual(initializationRequests(snapshot), []);
  snapshot.summaryFormula = snapshot.summaryFormula.replace('"Total"', '"Otro total"');
  assert.throws(() => initializationRequests(snapshot), StructureError);
});

test('fetch nativo recibe globalThis y los fetchers inyectados se preservan', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = function () { assert.equal(this, globalThis); return Promise.resolve(Response.json({ok:true})); };
    const store = new SheetsStore({getToken:()=> 'test'}, 'test');
    assert.deepEqual(await store.request(), {ok:true});
    const fake = () => Promise.resolve(Response.json({}));
    assert.equal(new SheetsStore({}, 'test', fake).fetcher, fake);
  } finally { globalThis.fetch = original; }
});
function compatible() {
  return { ...info(), sheets:['Movimientos','Categorías','Resumen'].map((title,i) => ({ title,sheetId:i+1,sheetType:'GRID',gridProperties:{rowCount:1000,columnCount:240} })),
    rows:{ Movimientos:[MOVEMENT_HEADERS], Categorías:[['Categoría'],...DEFAULT_CATEGORIES.map(x => [x])], Resumen:[['Categoría'],['Total']] },
    summaryFormula:summaryFormula('es_AR'), metadata:[{metadataId:900,metadataKey:'gastos.schema',metadataValue:'1',location:{sheetId:3}}] };
}
function fakeStore(options = {}) {
  const snapshot = compatible();
  let calls = 0;
  let lost = false;
  const connection = { getToken:() => 'test-token', clear:() => {} };
  const fetcher = async (url, request = {}) => {
    if (options.unauthorized) return Response.json({}, {status:401});
    if (options.offline) throw new Error('offline');
    if (url.includes('/developerMetadata/')) {
      const id = Number(url.split('/').at(-1));
      const value = snapshot.metadata.find(item => item.metadataId === id);
      return Response.json(value || {}, {status:value ? 200 : 404});
    }
    if (url.endsWith(':batchUpdate')) {
      calls++;
      const batch = JSON.parse(request.body).requests;
      // Simula validación atómica de la API antes de mutar cualquier celda.
      const marker = batch.find(item => item.createDeveloperMetadata)?.createDeveloperMetadata.developerMetadata;
      if (marker && snapshot.metadata.some(item => item.metadataId === marker.metadataId)) return Response.json({error:{message:'duplicate metadataId'}},{status:400});
      if (marker) snapshot.metadata.push(marker);
      for (const operation of batch) {
        if (operation.appendCells) {
          const title = snapshot.sheets.find(sheet => sheet.sheetId === operation.appendCells.sheetId).title;
          for (const row of operation.appendCells.rows) snapshot.rows[title].push(row.values.map(cell => cell.userEnteredValue.stringValue ?? cell.userEnteredValue.numberValue));
        }
      }
      if (options.loseFirstResponse && !lost) { lost = true; throw new Error('response lost after commit'); }
      return Response.json({replies:[]});
    }
    throw new Error(`Solicitud inesperada: ${url}`);
  };
  const store = new SheetsStore(connection,'test-sheet',fetcher);
  store.inspect = async () => structuredClone(snapshot);
  return {store,snapshot,calls:() => calls};
}
const pending = () => ({sheetId:'test-sheet',metadataId:receiptId('expense-1'),movement:{id:'expense-1',date:'2026-12-01',category:'Supermercado',amount:12500.5,detail:'Compra'}});

test('crea solo las tres pestañas faltantes, categorías y fórmula', () => {
  const requests = initializationRequests(info());
  assert.deepEqual(requests.filter(r=>r.addSheet).map(r=>r.addSheet.properties.title), ['Movimientos','Categorías','Resumen']);
  const initial = requests.filter(r=>r.updateCells);
  assert.equal(initial.length,3);
  assert.equal(initial[1].updateCells.rows.length,11);
  assert.equal(initial[2].updateCells.rows[0].values[0].userEnteredValue.formulaValue,summaryFormula('es_AR'));
});
test('reconexión no escribe ni sobrescribe los datos existentes', () => {
  const snapshot = compatible();
  snapshot.rows.Movimientos.push(['id-original',dateToSerial('2026-12-01'),'Supermercado',100,'Nota']);
  assert.deepEqual(initializationRequests(snapshot),[]);
  assert.equal(snapshot.rows.Movimientos[1][4],'Nota');
});
test('no hay escrituras si alguna pestaña tiene una estructura incompatible', () => {
  const snapshot = compatible();
  snapshot.rows.Categorías = [['Otra estructura']];
  snapshot.sheets = snapshot.sheets.filter(s=>s.title!=='Movimientos');
  delete snapshot.rows.Movimientos;
  assert.throws(() => initializationRequests(snapshot), StructureError);
});
test('Resumen ajeno y categorías duplicadas se rechazan antes de escribir', () => {
  const snapshot = compatible(); snapshot.metadata = [];
  snapshot.summaryFormula = '=SUM(A2:A10)';
  assert.throws(() => initializationRequests(snapshot),/Resumen.*incompatible/);
  const other = compatible(); other.rows.Categorías.push([' CARNICERIA ']);
  assert.throws(() => initializationRequests(other),/repetida/);
});
test('recupera metadata faltante con fórmula conocida es_MX sin cambiar celdas', () => {
  const snapshot = compatible();
  snapshot.locale = 'es_MX'; snapshot.metadata = [];
  snapshot.summaryFormula = summaryFormula('es_MX').replaceAll("'Movimientos'!", 'Movimientos!');
  const before = structuredClone(snapshot.rows);
  const requests = initializationRequests(snapshot);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], { createDeveloperMetadata: { developerMetadata: {
    metadataKey:'gastos.schema', metadataValue:'1', location:{sheetId:3}, visibility:'DOCUMENT',
  } } });
  assert.deepEqual(snapshot.rows, before);
  snapshot.metadata.push(requests[0].createDeveloperMetadata.developerMetadata);
  assert.deepEqual(initializationRequests(snapshot), []);
});
test('no adopta una versión desconocida ni una fórmula con error', () => {
  const snapshot = compatible(); snapshot.metadata[0].metadataValue = '2';
  assert.throws(() => initializationRequests(snapshot), /versión/);
  snapshot.metadata = []; snapshot.rows.Resumen = [['#REF!']];
  assert.throws(() => initializationRequests(snapshot), /fórmula devuelve un error/);
});
test('se detectan importes texto, fechas texto, IDs repetidos y columnas extra', () => {
  for (const row of [['a','2026-12-01','Otros',1,''],['a',46357,'Otros','100',''],['a',46357,'Otros',1,'','extra']]) {
    assert.throws(() => parseMovementRows([MOVEMENT_HEADERS,row]),StructureError);
  }
  assert.throws(() => parseMovementRows([MOVEMENT_HEADERS,['a',46357,'Otros',1],['a',46358,'Otros',2]]),/repetido/);
});
test('el importe se envía como número y detalle/categoría como texto literal', () => {
  const request = pending(); request.movement.detail = '=IMPORTXML("https://example.com")';
  const ops = movementRequests(1,request);
  const cells = ops.at(-1).appendCells.rows[0].values;
  assert.equal(cells[3].userEnteredValue.numberValue,12500.5);
  assert.equal(cells[4].userEnteredValue.stringValue,request.movement.detail);
  assert.ok(!cells[4].userEnteredValue.formulaValue);
  assert.equal(ops[0].createDeveloperMetadata.developerMetadata.metadataId,request.metadataId);
});
test('respuesta perdida después de guardar se confirma sin duplicar', async () => {
  const fake = fakeStore({loseFirstResponse:true}); const draft = pending();
  await fake.store.saveMovement(draft);
  await fake.store.saveMovement(draft);
  assert.equal(fake.snapshot.rows.Movimientos.length,2);
  assert.equal(fake.calls(),1);
});
test('dos operaciones concurrentes con el mismo ID agregan una sola fila', async () => {
  const fake = fakeStore();
  await Promise.all([fake.store.saveMovement(pending()),fake.store.saveMovement(pending())]);
  assert.equal(fake.snapshot.rows.Movimientos.length,2);
});
test('una colisión de metadataId no se confunde con un gasto guardado', async () => {
  const fake = fakeStore(); const draft = pending();
  fake.snapshot.metadata.push({metadataId:draft.metadataId,metadataKey:'another-app',metadataValue:'unrelated'});
  await fake.store.saveMovement(draft);
  assert.equal(fake.snapshot.rows.Movimientos.length,2);
  assert.notEqual(draft.metadataId,receiptId('expense-1'));
});
test('sin red o autorización se conserva el gasto con su ID', async () => {
  for (const options of [{offline:true},{unauthorized:true}]) {
    const fake = fakeStore(options); const draft = pending(); const before = structuredClone(draft);
    await assert.rejects(fake.store.saveMovement(draft));
    assert.deepEqual(draft,before); assert.equal(fake.snapshot.rows.Movimientos.length,1);
  }
});
test('alta de categoría y reintento equivalente no duplican', async () => {
  const fake = fakeStore();
  assert.deepEqual(await fake.store.addCategory('  Transporte público '),{name:'Transporte público',existed:false});
  assert.deepEqual(await fake.store.addCategory('TRANSPORTE PUBLICO'),{name:'Transporte público',existed:true});
  assert.equal(fake.calls(),1);
});
test('borra recibos viejos propios, preserva IDs y metadata de otras apps', () => {
  const old = [{metadataId:44,metadataKey:'gastos.tx',metadataValue:'old|1'},{metadataId:55,metadataKey:'another-app',metadataValue:'x|1'}];
  const ops = movementRequests(1,pending(),old,200000000);
  assert.equal(ops.filter(r=>r.deleteDeveloperMetadata).length,1);
  assert.equal(ops[0].deleteDeveloperMetadata.dataFilter.developerMetadataLookup.metadataId,44);
});

test('categorías concurrentes y respuesta perdida se deduplican en el servidor', async () => {
  const fake = fakeStore({loseFirstResponse:true});
  await Promise.all([fake.store.addCategory('Transporte público'), fake.store.addCategory(' TRANSPORTE PUBLICO ')]);
  assert.equal(fake.snapshot.rows.Categorías.filter(row => row[0] === 'Transporte público').length, 1);
});
