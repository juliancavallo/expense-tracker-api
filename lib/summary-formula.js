// La fórmula vive en Sheets: no depende de JavaScript, triggers ni Apps Script.
// HSTACK/VSTACK evitan literales de matrices que cambian con la configuración regional.
export function summaryFormula(locale = 'es_AR') {
  const commaDecimal = new Intl.NumberFormat(locale.replaceAll('_', '-')).format(1.1).includes(',');
  const separator = commaDecimal ? ';' : ',';
  const call = (name, ...args) => `${name}(${args.join(separator)})`;
  const dates = "'Movimientos'!B2:B";
  const names = "'Movimientos'!C2:C";
  const amounts = "'Movimientos'!D2:D";
  const categories = call('SORT', call('UNIQUE', call('TOCOL', call('VSTACK', "'Categorías'!A2:A", names), '1')));
  const months = call('SORT', call('UNIQUE', call('FILTER',
    call('ARRAYFORMULA', call('IF', call('ISNUMBER', dates), call('DATE', call('YEAR', dates), call('MONTH', dates), '1'), '""')),
    call('ISNUMBER', dates))), '1', 'TRUE');
  const monthLabel = call('CHOOSE', call('MONTH', 'mes'), ...['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'].map(x => `"${x}"`)) + '&" "&YEAR(mes)';
  // SUMPRODUCT usa igualdad literal: categorías como "A*" no se interpretan como comodines.
  const value = call('SUMPRODUCT', `N(${names}=INDEX(categorias${separator}fila))`,
    `N(${dates}>=INDEX(meses${separator}columna))`,
    `N(${dates}<EDATE(INDEX(meses${separator}columna)${separator}1))`, `N(${amounts})`);
  const matrix = call('MAKEARRAY', 'ROWS(categorias)', 'ROWS(meses)', call('LAMBDA', 'fila', 'columna', value));
  const table = call('VSTACK',
    call('HSTACK', '"Categoría"', call('TRANSPOSE', call('MAP', 'meses', call('LAMBDA', 'mes', monthLabel)))),
    call('HSTACK', 'categorias', 'valores'),
    call('HSTACK', '"Total"', call('BYCOL', 'valores', call('LAMBDA', 'columna', 'SUM(columna)'))));
  return '=' + call('IF', `COUNT(${dates})=0`,
    call('VSTACK', '"Categoría"', call('IFERROR', categories, '""'), '"Total"'),
    call('LET', 'categorias', categories, 'meses', months, 'valores', matrix, table));
}
