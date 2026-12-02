import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, categoryKey, uniqueCategories, summarize, prepareMovement, dateToSerial, serialToDate, singleFlight, DEFAULT_CATEGORIES, today } from '../lib/domain.js';
import { summaryFormula } from '../lib/summary-formula.js';

test('diciembre de 2026 suma 100 + 250 = 350; enero de 2027 conserva sus 80', () => {
  const movements = [['2026-12-01','100'],['2026-12-15','250'],['2027-01-02','80']].map(([date,amount], i) => prepareMovement({ date,amount,category:'Supermercado' }, `id-${i}`));
  assert.equal(summarize(movements, DEFAULT_CATEGORIES, '2026-12').total, 350);
  assert.equal(summarize(movements, DEFAULT_CATEGORIES, '2026-12').rows.find(r => r.category === 'Supermercado').amount, 350);
  assert.equal(summarize(movements, DEFAULT_CATEGORIES, '2027-01').total, 80);
  assert.equal(summarize(movements, DEFAULT_CATEGORIES, '2026-11').total, 0);
});
test('coma decimal y separadores locales producen números', () => {
  assert.equal(parseAmount('12500'), 12500);
  assert.equal(parseAmount('12500,50'), 12500.5);
  assert.equal(parseAmount('12.500,50'), 12500.5);
  assert.equal(parseAmount('12500.50'), 12500.5);
  assert.equal(parseAmount('0,01'), .01);
  for (const value of ['0','-1','1,234','1e3','NaN','1.2.3','','Infinity','=1+1']) assert.throws(() => parseAmount(value));
});
test('la suma usa centavos para evitar errores de punto flotante', () => {
  assert.equal(summarize([{date:'2026-12-01',category:'Otros',amount:.1},{date:'2026-12-02',category:'Otros',amount:.2}], ['Otros'], '2026-12').total, .3);
});
test('categorías equivalentes por mayúsculas, espacios y tildes', () => {
  assert.equal(categoryKey('  CARNICERÍA '), categoryKey('carniceria'));
  assert.equal(categoryKey(' Transporte   público '), categoryKey('TRANSPORTE PUBLICO'));
  assert.deepEqual(uniqueCategories(['Carnicería',' carniceria ','CARNICERÍA','Transporte']), ['Carnicería','Transporte']);
});
test('fechas reales serializadas sin desplazamientos por zona horaria', () => {
  assert.equal(dateToSerial('2026-12-01'), 46357);
  assert.equal(serialToDate(dateToSerial('2027-01-01')), '2027-01-01');
  assert.throws(() => dateToSerial('2026-02-30'));
  assert.throws(() => dateToSerial('2026-13-01'));
  assert.equal(today(new Date(2026,11,1,23,59)), '2026-12-01');
});
test('doble clic comparte la operación pendiente; luego se puede guardar otro gasto', async () => {
  let calls = 0, release;
  const run = singleFlight(async () => { calls++; await new Promise(resolve => { release = resolve; }); return calls; });
  const first = run(); const second = run();
  assert.strictEqual(first,second);
  await Promise.resolve(); assert.equal(calls,1);
  release(); await first;
  const third = run(); await Promise.resolve(); release(); await third;
  assert.equal(calls,2);
});
test('fórmula dinámica sin años fijos, con columnas ordenadas y fila Total', () => {
  const formula = summaryFormula('es_AR');
  assert.match(formula, /SORT\(UNIQUE\(FILTER/);
  assert.match(formula, /"dic"/);
  assert.match(formula, /YEAR\(mes\)/);
  assert.match(formula, /HSTACK\("Total";BYCOL/);
  assert.match(formula, /'Movimientos'!B2:B/);
  assert.match(formula, /'Categorías'!A2:A/);
  assert.ok(!formula.includes('2026'));
  assert.ok(summaryFormula('en_US').includes('HSTACK("Total",BYCOL'));
  assert.ok(summaryFormula('es_MX').includes('HSTACK("Total",BYCOL'));
});
