#!/usr/bin/env node
/*
 * Tests de la lógica de negocio de brami3d_supabase.html.
 *
 * La app es un HTML sin build, así que no hay módulos que importar: este
 * script EXTRAE las funciones reales del HTML (por nombre, con emparejado de
 * llaves) y las evalúa en un contexto aislado con stubs mínimos. Así los
 * tests prueban el código de producción, no una copia.
 *
 * Se centra en lo que toca dinero e impuestos: costes, totales de líneas,
 * hash canónico VeriFactu, resolución de plan y validación numérica.
 *
 * Uso:  node scripts/test.js   (también corre en CI junto a validate.js)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

// La app vive en el HTML + los módulos de /js (i18n, verifactu). Se concatena
// todo para que extractFunction encuentre las funciones vivan donde vivan.
const ROOT = path.join(__dirname, '..');
const src = [
  path.join(ROOT, 'brami3d_supabase.html'),
  path.join(ROOT, 'js', 'i18n.js'),
  path.join(ROOT, 'js', 'verifactu.js'),
  path.join(ROOT, 'js', 'slicer.js'),
].filter(fs.existsSync).map((f) => fs.readFileSync(f, 'utf8')).join('\n\n');

// ── Extractores ─────────────────────────────────────────────────────────────
function extractFunction(name) {
  const sig = `function ${name}(`;
  const i = src.indexOf(sig);
  if (i < 0) throw new Error(`No se encontró "function ${name}(" en el HTML`);
  // 1) Saltar la lista de parámetros balanceando paréntesis (los parámetros
  //    desestructurados como {min=0}={} llevan llaves que no son el cuerpo).
  let k = i + sig.length - 1;   // apunta al '(' de la firma
  let pd = 0;
  for (; k < src.length; k++) {
    if (src[k] === '(') pd++;
    else if (src[k] === ')') { pd--; if (pd === 0) { k++; break; } }
  }
  // 2) Balancear las llaves del cuerpo desde la primera '{' tras los parámetros.
  let m = src.indexOf('{', k);
  let depth = 0;
  for (; m < src.length; m++) {
    if (src[m] === '{') depth++;
    else if (src[m] === '}') { depth--; if (depth === 0) { m++; break; } }
  }
  return src.slice(i, m);
}

function extractConstLine(name) {
  const m = src.match(new RegExp(`^const ${name}\\s*=.*$`, 'm'));
  if (!m) throw new Error(`No se encontró "const ${name} = …" en el HTML`);
  return m[0];
}

// ── Contexto de evaluación con stubs mínimos ────────────────────────────────
const ctx = vm.createContext({ console, URLSearchParams });
const code = [
  'var CU = null;',
  'var _plan = {};',
  'var _cache = { filamentos: [], impresoras: [], pedidos: [] };',
  'var LANG = "es";',
  `var I18N = { es: {
    'pdf.deposit':'Se abonará el 50% del importe ({v}) a la aceptación del pedido y el resto a la entrega.',
    'pdf.depositPct':'Se abonará el {pct}% del importe ({v}) a la aceptación del pedido y el resto a la entrega.',
    'pdf.deposit100':'Se abonará el 100% del importe ({v}) a la aceptación del pedido.',
    'pdf.deposit0':'El importe total ({v}) se abonará a la entrega del pedido.',
    'pdf.validity':'Presupuesto válido durante {d} días.',
    'pdf.taxIncl':'incluido'
  }, en: { 'pdf.taxIncl':'included' } };`,
  extractFunction('t'),
  extractConstLine('ADMIN_EMAILS'),
  extractConstLine('isoDate'),
  extractFunction('calcLineasTotals'),
  extractFunction('costeGramoFil'),
  extractFunction('congelarPreciosLineas'),
  extractFunction('ingresoNetoPedido'),
  extractFunction('calcOrderCosts'),
  extractFunction('tipoFacturaAEAT'),
  extractFunction('codigoImpuestoAEAT'),
  extractFunction('canonicalRegistroString'),
  extractFunction('resolvePlan'),
  extractFunction('pedidosEsteMes'),
  extractFunction('numVal'),
  extractFunction('validateNum'),
  extractFunction('qrAEATUrl'),
  extractFunction('desgloseImpuestos'),
  extractFunction('precioCongelado'),
  extractFunction('textoCondicionesPago'),
  extractFunction('etiquetaImpuestoPresupuesto'),
  extractConstLine('DENSIDADES'),
  extractFunction('normalizarMaterial'),
  extractFunction('densidadMaterial'),
  extractFunction('gramosDesdeMetros'),
  extractFunction('parseTiempoTexto'),
  extractFunction('hexColor'),
  extractFunction('nombreDesdeArchivo'),
  extractConstLine('esc'),
  extractFunction('webFilesHTML'),
  extractFunction('_urlResenaOk'),
  extractFunction('resenaUrl'),
  extractFunction('importesFactura'),
  extractFunction('detectarLaminador'),
  extractFunction('parseSlicerGcode'),
  extractFunction('parseSliceInfo'),
  extractFunction('sumarResultados'),
  extractFunction('bloquesMiniaturaGcode'),
  extractFunction('parseMiniaturaGcode'),
  extractFunction('decodificarQOI'),
  extractFunction('recorrerExtrusiones'),
  // isoDate es const (léxico): exponerla al exterior del script.
  'var __isoDate = isoDate;',
].join('\n\n');
vm.runInContext(code, ctx, { filename: 'extraido-de-brami3d_supabase.html' });

const approx = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

// ── calcLineasTotals ────────────────────────────────────────────────────────
test('calcLineasTotals: peso y tiempo multiplican por qty', () => {
  const r = ctx.calcLineasTotals([{ qty: 2, peso: '10', tiempoImpresion: '1.5' }]);
  approx(r.pesoTotal, 20);
  approx(r.tiempoTotal, 3);
});

test('calcLineasTotals: multi-filamento suma los pesos de la línea', () => {
  const r = ctx.calcLineasTotals([{ qty: 2, filamentos: [{ peso: '5' }, { peso: '3' }], tiempoImpresion: '' }]);
  approx(r.pesoTotal, 16);
  approx(r.tiempoTotal, 0);
});

test('calcLineasTotals: entradas vacías o no numéricas cuentan 0', () => {
  const r = ctx.calcLineasTotals([{ qty: '', peso: 'abc', tiempoImpresion: null }]);
  approx(r.pesoTotal, 0);
  approx(r.tiempoTotal, 0);
});

// ── calcOrderCosts ──────────────────────────────────────────────────────────
const CFG = { costePorGramo: 0.05, costePorHora: 0.20, margen: 50 };

test('calcOrderCosts: pedido legado (sin líneas) con margen por defecto del cfg', () => {
  ctx._cache.filamentos = []; ctx._cache.impresoras = [];
  const c = ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 10 }, CFG);
  approx(c.mc, 5);            // 100 g × 0.05
  approx(c.ec, 0.4);          // 10 h × 0.2 kW (defecto) × 0.20 €/kWh
  approx(c.tc, 5.4);
  approx(c.fp, 8.1);          // tc × 1.5 (margen 50 %)
  approx(c.profit, 2.7);
});

test('calcOrderCosts: precioFinal manda sobre margen y ganancia', () => {
  const c = ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 10, precioFinal: 20, gananciaManual: 5 }, CFG);
  approx(c.fp, 20);
});

test('calcOrderCosts: presupuesto aceptado usa el precio aceptado (precioPublico)', () => {
  const c = ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 10, gananciaManual: 5, aceptado: true, precioPublico: 45 }, CFG);
  approx(c.fp, 45);
  // precioFinal manual sigue mandando
  approx(ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 10, precioFinal: 50, aceptado: true, precioPublico: 45 }, CFG).fp, 50);
  // sin aceptar, precioPublico no influye
  const libre = ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 10, gananciaManual: 5 }, CFG).fp;
  approx(ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 10, gananciaManual: 5, precioPublico: 45 }, CFG).fp, libre);
});

test('calcOrderCosts: gananciaManual = coste total + ganancia', () => {
  const c = ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 10, gananciaManual: 5 }, CFG);
  approx(c.fp, 10.4);         // tc 5.4 + 5
});

test('calcOrderCosts: precio redondeado a céntimos (los totales cuadran con las filas)', () => {
  // tc 6.664 × 1.5 = 9.996 → 10.00 ; tc 16.664 × 1.5 = 24.996 → 25.00 ; suma 35, no 34.99
  const a = ctx.calcOrderCosts({ peso: 133.28, tiempoImpresion: 0 }, CFG);
  const b = ctx.calcOrderCosts({ peso: 333.28, tiempoImpresion: 0 }, CFG);
  assert.strictEqual(a.fp, 10);
  assert.strictEqual(b.fp, 25);
  assert.strictEqual((a.fp + b.fp).toFixed(2), '35.00');
});

test('calcOrderCosts: filamento asignado usa su precio/kg, no el cfg', () => {
  ctx._cache.filamentos = [{ id: 'f1', precioPorKg: 30 }];
  const c = ctx.calcOrderCosts({ lineas: [{ qty: 1, peso: '100', filamentoId: 'f1' }], tiempoImpresion: 0 }, CFG);
  approx(c.mc, 3);            // 100 g × 30 €/kg / 1000
});

test('calcOrderCosts: precio congelado manda aunque cambie el rollo', () => {
  ctx._cache.filamentos = [{ id: 'f1', precioPorKg: 30 }];
  const lineas = ctx.congelarPreciosLineas([{ qty: 1, filamentos: [{ filamentoId: 'f1', peso: '100' }] }], CFG);
  ctx._cache.filamentos = [{ id: 'f1', precioPorKg: 60 }];      // sube el precio del rollo
  approx(ctx.calcOrderCosts({ lineas, tiempoImpresion: 0 }, CFG).mc, 3);
  ctx._cache.filamentos = [];                                      // rollo borrado
  approx(ctx.calcOrderCosts({ lineas, tiempoImpresion: 0 }, CFG).mc, 3);
});

test('calcOrderCosts: coste eléctrico usa el consumo de la impresora asignada', () => {
  ctx._cache.impresoras = [{ id: 'i1', consumoW: 400 }];
  const c = ctx.calcOrderCosts({ peso: 0, tiempoImpresion: 10, impresoraId: 'i1' }, CFG);
  approx(c.ec, 0.8);          // 10 h × 0.4 kW × 0.20
  approx(c.wc, 0);
});

test('calcOrderCosts: suma amortización por hora (costeHora) de la impresora asignada', () => {
  ctx._cache.impresoras = [{ id: 'x1c', consumoW: 350, costeHora: 0.40 }];
  const c = ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 5, impresoraId: 'x1c' }, CFG);
  approx(c.mc, 5);            // 100 g × 0.05
  approx(c.ec, 0.35);         // 5 h × 0.35 kW × 0.20
  approx(c.wc, 2.0);          // 5 h × 0.40 €/h
  approx(c.tc, 7.35);         // 5 + 0.35 + 2.0
  approx(c.fp, 11.03);        // 7.35 × 1.5 = 11.025 → 11.03
  ctx._cache.impresoras = [];
});

test('textoCondicionesPago: 50%, 100%, a la entrega, validez y texto personalizado', () => {
  assert.match(ctx.textoCondicionesPago(40, { moneda: '€', anticipoPct: 50, validezDias: 15 }), /50%.*20\.00 €.*15 días/);
  assert.match(ctx.textoCondicionesPago(25, { moneda: '€', anticipoPct: 100, validezDias: 0 }), /100%.*25\.00 €/);
  assert.match(ctx.textoCondicionesPago(35, { moneda: '€', anticipoPct: 0, validezDias: 0 }), /35\.00 €.*a la entrega/);
  assert.match(ctx.textoCondicionesPago(100, { moneda: '€', anticipoPct: 30, validezDias: 0 }), /30%.*30\.00 €/);
  assert.equal(ctx.textoCondicionesPago(50, { condicionesPago: 'Pago por Bizum al recoger.' }), 'Pago por Bizum al recoger.');
});

// ── canonicalRegistroString / tipoFacturaAEAT / codigoImpuestoAEAT ──────────
test('canonicalRegistroString: formato canónico exacto F1 con NIF (Orden HAC/1177/2024)', () => {
  const s = ctx.canonicalRegistroString({
    emisor_nif: 'B12345678', receptor_nif: '43807041E', factura_num: 'B3D-F-2026-001', factura_fecha: '2026-07-03',
    tipo: 'emision', cuota_iva: 4.2, importe_total: 24.2,
    hash_anterior: 'abc123', ts_emision: '2026-07-03T10:00:00.000Z',
  });
  assert.equal(s,
    'IDEmisorFactura=B12345678&NumSerieFactura=B3D-F-2026-001&' +
    'FechaExpedicionFactura=03-07-2026&TipoFactura=F1&CuotaTotal=4.20&' +
    'ImporteTotal=24.20&Huella=abc123&FechaHoraHusoGenRegistro=2026-07-03T10:00:00.000Z');
});

test('canonicalRegistroString: F2 simplificada sin NIF, R1/R5 rectificativas y ANULACION', () => {
  assert.match(ctx.canonicalRegistroString({ tipo: 'emision', ts_emision: 'T' }), /TipoFactura=F2/);
  assert.match(ctx.canonicalRegistroString({ tipo: 'rectificativa', receptor_nif: 'B12345678', ts_emision: 'T' }), /TipoFactura=R1/);
  assert.match(ctx.canonicalRegistroString({ tipo: 'rectificativa', ts_emision: 'T' }), /TipoFactura=R5/);
  assert.match(ctx.canonicalRegistroString({ tipo: 'anulacion', ts_emision: 'T' }), /TipoFactura=ANULACION/);
  assert.match(ctx.canonicalRegistroString({ ts_emision: 'T' }), /FechaExpedicionFactura=&/);
});

test('canonicalRegistroString: rectificativa con importes negativos (2 decimales con signo)', () => {
  const s = ctx.canonicalRegistroString({
    tipo: 'rectificativa', receptor_nif: 'B12345678', cuota_iva: -4.2, importe_total: -24.2, ts_emision: 'T',
  });
  assert.match(s, /TipoFactura=R1/);
  assert.match(s, /CuotaTotal=-4\.20/);
  assert.match(s, /ImporteTotal=-24\.20/);
});

test('codigoImpuestoAEAT: códigos oficiales AEAT (01 IVA, 02 IPSI, 03 IGIC, 05 Otros)', () => {
  assert.equal(ctx.codigoImpuestoAEAT('IGIC'), '03');
  assert.equal(ctx.codigoImpuestoAEAT('igic 7%'), '03');
  assert.equal(ctx.codigoImpuestoAEAT('IPSI'), '02');
  assert.equal(ctx.codigoImpuestoAEAT('IVA'), '01');
  assert.equal(ctx.codigoImpuestoAEAT(''), '01');
  assert.equal(ctx.codigoImpuestoAEAT('Sales Tax'), '05');
});

test('pedidosEsteMes: cuenta por createdAt UTC (igual que sql/020), no por fecha manual atrasada', () => {
  const ahoraIso = new Date().toISOString();
  ctx._cache.pedidos = [
    { id: '1', fecha: '2020-01-15', createdAt: ahoraIso },
    { id: '2', fecha: ahoraIso.slice(0, 10), createdAt: '2020-01-15T10:00:00.000Z' },
  ];
  assert.equal(ctx.pedidosEsteMes(), 1);
  ctx._cache.pedidos = [];
});

// ── resolvePlan ─────────────────────────────────────────────────────────────
const FUTURO = new Date(Date.now() + 30 * 864e5).toISOString();
const PASADO = new Date(Date.now() - 30 * 864e5).toISOString();

test('resolvePlan: email de la whitelist es admin aunque no haya fila', () => {
  ctx.CU = { email: 'ALEXRI69@GMAIL.COM' };   // case-insensitive
  ctx.resolvePlan(null);
  assert.equal(ctx._plan.tier, 'admin');
  assert.ok(ctx._plan.isAdmin && ctx._plan.isPro);
});

test('resolvePlan: pro vigente', () => {
  ctx.CU = { email: 'taller@ejemplo.com' };
  ctx.resolvePlan({ plan: 'pro', expires_at: FUTURO });
  assert.equal(ctx._plan.tier, 'pro');
  assert.equal(ctx._plan.source, 'db');
});

test('resolvePlan: pro caducado con trial vigente cae a trial (sigue siendo pro efectivo)', () => {
  ctx.CU = { email: 'taller@ejemplo.com' };
  ctx.resolvePlan({ plan: 'pro', expires_at: PASADO, trial_until: FUTURO });
  assert.equal(ctx._plan.tier, 'pro');
  assert.equal(ctx._plan.source, 'trial');
});

test('resolvePlan: pro y trial caducados → free', () => {
  ctx.CU = { email: 'taller@ejemplo.com' };
  ctx.resolvePlan({ plan: 'pro', expires_at: PASADO, trial_until: PASADO });
  assert.equal(ctx._plan.tier, 'free');
  assert.equal(ctx._plan.isPro, false);
});

test('resolvePlan: sin fila → free por defecto; hasStripe refleja el customer', () => {
  ctx.CU = { email: 'taller@ejemplo.com' };
  ctx.resolvePlan(null);
  assert.equal(ctx._plan.tier, 'free');
  assert.equal(ctx._plan.source, 'default');
  ctx.resolvePlan({ plan: 'free', stripe_customer_id: 'cus_123' });
  assert.equal(ctx._plan.hasStripe, true);
});

// ── numVal / validateNum ────────────────────────────────────────────────────
test('numVal: coma decimal, clamps y valores por defecto', () => {
  assert.equal(ctx.numVal('3,5'), 3.5);
  assert.equal(ctx.numVal('-2', { min: 0 }), 0);
  assert.equal(ctx.numVal('999', { max: 100 }), 100);
  assert.equal(ctx.numVal('', { def: 7 }), 7);
  assert.equal(ctx.numVal('abc', { def: 7 }), 7);
});

test('validateNum: estricta, sin clamp silencioso', () => {
  assert.equal(ctx.validateNum('X', '3,25').value, 3.25);
  assert.equal(ctx.validateNum('X', '2.5', { integer: true }).ok, false);
  assert.equal(ctx.validateNum('X', '7', { min: 10 }).ok, false);
  assert.equal(ctx.validateNum('X', '', { allowEmpty: false }).ok, false);
  const vacio = ctx.validateNum('X', '');   // objetos del contexto VM: comparar campos, no referencia
  assert.equal(vacio.ok, true);
  assert.equal(vacio.value, null);
});

// ── qrAEATUrl / isoDate ─────────────────────────────────────────────────────
test('qrAEATUrl: NIF sin espacios, fecha DD-MM-YYYY, importe con 2 decimales', () => {
  const url = ctx.qrAEATUrl({ emisorNif: 'B 123 45678', numSerie: 'F-1', fecha: '2026-07-03', importe: 24.2 });
  assert.match(url, /^https:\/\/www2\.agenciatributaria\.gob\.es\//);
  assert.match(url, /nif=B12345678/);
  assert.match(url, /fecha=03-07-2026/);
  assert.match(url, /importe=24\.20/);
});

test('isoDate: fecha local YYYY-MM-DD con padding', () => {
  assert.equal(ctx.__isoDate(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(ctx.__isoDate(new Date(2026, 11, 31)), '2026-12-31');
});

// ── desgloseImpuestos (XML AEAT, CSV gestor, PDFs) ──────────────────────────
test('desgloseImpuestos: solo IVA → un detalle con la cuota registrada', () => {
  const d = ctx.desgloseImpuestos({ base_imponible: 100, tipo_iva: 21, cuota_iva: 21, datos_json: {} });
  assert.strictEqual(d.length, 1);
  approx(d[0].tipo, 21); approx(d[0].cuota, 21);
});

test('desgloseImpuestos: IVA + recargo → dos detalles que suman la cuota exacta', () => {
  const r = { base_imponible: 33.33, tipo_iva: 21, cuota_iva: 8.55,
    datos_json: { cfg_snapshot: { tipo_iva2: 5.2, nombre_impuesto: 'IVA', nombre_impuesto2: 'Recargo' } } };
  const [a, b] = ctx.desgloseImpuestos(r);
  approx(a.cuota, 7.0);        // 33.33 × 21 % = 6.9993 → 7.00
  approx(b.cuota, 1.55);       // resto: 8.55 − 7.00
  approx(a.cuota + b.cuota, 8.55, 1e-9);
  assert.strictEqual(b.nombre, 'Recargo');
});

test('desgloseImpuestos: rectificativa en negativo conserva el signo', () => {
  const [a] = ctx.desgloseImpuestos({ base_imponible: -50, tipo_iva: 21, cuota_iva: -10.5, datos_json: {} });
  approx(a.cuota, -10.5);
});

// ── precioCongelado ─────────────────────────────────────────────────────────
test('precioCongelado: respeta precioFinal guardado aunque cambie el margen', () => {
  ctx._cache.cfg = { costePorGramo: 0.05, costePorHora: 0.2, margen: 200 };
  ctx._cache.filamentos = []; ctx._cache.impresoras = [];
  approx(ctx.precioCongelado({ peso: 100, tiempoImpresion: 10, precioFinal: 8.1 }), 8.1);
});

test('precioCongelado: sin precioFinal calcula con la config actual', () => {
  ctx._cache.cfg = { costePorGramo: 0.05, costePorHora: 0.2, margen: 50 };
  approx(ctx.precioCongelado({ peso: 100, tiempoImpresion: 10, precioFinal: null }), 8.1);
});

// ── Lector de archivos del laminador (js/slicer.js) ─────────────────────────
test('parseTiempoTexto: formatos de PrusaSlicer, Bambu, Simplify3D y h:m:s', () => {
  assert.equal(ctx.parseTiempoTexto('1d 2h 3m 4s'), 93784);
  assert.equal(ctx.parseTiempoTexto('2h 5m'), 7500);
  assert.equal(ctx.parseTiempoTexto('1 hour 23 minutes'), 4980);
  assert.equal(ctx.parseTiempoTexto('1:02:03'), 3723);
  assert.equal(ctx.parseTiempoTexto(''), null);
});

test('normalizarMaterial: variantes del laminador → materiales de la app', () => {
  assert.equal(ctx.normalizarMaterial('PLA Basic'), 'PLA');
  assert.equal(ctx.normalizarMaterial('PLA+'), 'PLA+');
  assert.equal(ctx.normalizarMaterial('PETG-HF'), 'PETG');
  assert.equal(ctx.normalizarMaterial('PA-CF'), 'Nylon');
  assert.equal(ctx.normalizarMaterial('flex'), 'TPU');
  assert.equal(ctx.normalizarMaterial('PC'), 'Otro');
});

test('parseSlicerGcode: PrusaSlicer multimaterial', () => {
  const r = ctx.parseSlicerGcode([
    '; generated by PrusaSlicer 2.8.1+win64',
    'G1 X10 Y10',
    '; filament used [mm] = 5000.12, 1200.00',
    '; filament used [g] = 14.92, 3.58',
    '; estimated printing time (normal mode) = 1h 2m 3s',
    '; filament_colour = #FF8000;#000000',
    '; filament_type = PLA;PETG',
  ].join('\n'));
  assert.equal(r.segundos, 3723);
  assert.equal(r.laminador, 'PrusaSlicer');
  assert.equal(r.filamentos.length, 2);
  assert.equal(r.filamentos[0].gramos, 14.92);
  assert.equal(r.filamentos[0].material, 'PLA');
  assert.equal(r.filamentos[0].color, '#ff8000');
  assert.equal(r.filamentos[1].material, 'PETG');
});

test('parseSlicerGcode: metadatos de .bgcode (sin ";" y con "=")', () => {
  const r = ctx.parseSlicerGcode('GCDE\u0001\u0000filament used [g]=22.5\nestimated printing time (normal mode)=45m 10s\nfilament_type=PETG\n');
  approx(r.filamentos[0].gramos, 22.5);
  assert.equal(r.segundos, 2710);
  assert.equal(r.filamentos[0].material, 'PETG');
});

test('parseSlicerGcode: Bambu/Orca prefiere el tiempo total y descarta filamentos a 0', () => {
  const r = ctx.parseSlicerGcode([
    '; BambuStudio 01.09.07.52',
    '; model printing time: 1h 2m 3s; total estimated time: 1h 10m 3s',
    '; total filament weight [g] : 12.34,0.00',
    '; filament_type = PLA;PLA',
  ].join('\n'));
  assert.equal(r.segundos, 4203);
  assert.equal(r.filamentos.length, 1);
  approx(r.filamentos[0].gramos, 12.34);
});

test('parseSlicerGcode: Cura (metros → gramos con densidad del PLA)', () => {
  const r = ctx.parseSlicerGcode(';FLAVOR:Marlin\n;TIME:6666\n;Filament used: 2.27896m\n;Layer height: 0.2\n;Generated with Cura_SteamEngine 5.7.1');
  assert.equal(r.segundos, 6666);
  // 2.27896 m × π × 0.875² mm² × 1.24 g/cm³ ≈ 6.80 g
  approx(r.filamentos[0].gramos, 6.8, 0.01);
  assert.equal(r.laminador, 'Cura');
});

test('parseSlicerGcode: archivo sin datos → null', () => {
  assert.equal(ctx.parseSlicerGcode('G28\nG1 X0 Y0\n'), null);
});

test('parseSliceInfo: 3MF de Bambu con dos placas suma tiempo y gramos por filamento', () => {
  const xml = `<?xml version="1.0"?><config>
  <plate><metadata key="index" value="1"/><metadata key="prediction" value="3600"/><metadata key="weight" value="12.85"/>
    <filament id="1" type="PLA" color="#FFFFFFFF" used_m="4.31" used_g="10.00" /></plate>
  <plate><metadata key="index" value="2"/><metadata key="prediction" value="1800"/>
    <filament id="1" type="PLA" color="#FFFFFF" used_m="1" used_g="2.5" />
    <filament id="2" type="PETG" color="#00FF00" used_m="1" used_g="4" /></plate>
</config>`;
  const r = ctx.parseSliceInfo(xml);
  assert.equal(r.segundos, 5400);
  assert.equal(r.placas, 2);
  assert.equal(r.filamentos.length, 2);
  approx(r.filamentos[0].gramos, 12.5);
  assert.equal(r.filamentos[0].color, '#ffffff');
  assert.equal(r.filamentos[1].material, 'PETG');
});

test('parseSliceInfo: 3MF sin laminar → null', () => {
  assert.equal(ctx.parseSliceInfo('<config><plate><metadata key="index" value="1"/></plate></config>'), null);
});

test('parseMiniaturaGcode: la más grande en PNG/JPG, ignora QOI y CRLF', () => {
  const b = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const g = [
    '; generated by PrusaSlicer 2.8.1',
    '; thumbnail begin 16x16 100', '; ' + b.slice(0, 60), '; ' + b.slice(60), '; thumbnail end',
    '; thumbnail_JPG begin 300x300 100', '; ' + b, '; thumbnail_JPG end',
    '; thumbnail_QOI begin 400x400 100', '; ' + b, '; thumbnail_QOI end',
    'G1 X0',
  ].join('\r\n');
  const r = ctx.parseMiniaturaGcode(g);
  assert.ok(r.startsWith('data:image/jpeg;base64,'));
  assert.ok(r.endsWith(b));
  const solo = ctx.parseMiniaturaGcode(g.replace(/thumbnail_(JPG|QOI)/g, 'otro'));
  assert.equal(solo, 'data:image/png;base64,' + b);
  assert.equal(ctx.parseMiniaturaGcode('G1 X0\n; filament used [g] = 3'), null);
});

test('decodificarQOI: RGB, DIFF e INDEX (miniaturas de PrusaSlicer)', () => {
  const u8 = new Uint8Array([
    0x71, 0x6f, 0x69, 0x66, 0, 0, 0, 3, 0, 0, 0, 1, 4, 0, // "qoif", 3×1, RGBA
    0xfe, 255, 0, 0,   // RGB → rojo
    0x6d,              // DIFF → (255, 1, 255)
    0x32,              // INDEX 50 → rojo otra vez
    0, 0, 0, 0, 0, 0, 0, 1,
  ]);
  const d = ctx.decodificarQOI(u8);
  assert.equal(d.w, 3); assert.equal(d.h, 1);
  assert.deepEqual(Array.from(d.px), [255, 0, 0, 255, 255, 1, 255, 255, 255, 0, 0, 255]);
  assert.equal(ctx.decodificarQOI(new Uint8Array([1, 2, 3])), null);
});

test('parseSlicerGcode: Bambu con ranuras 1 y 3 del AMS toma colores de esas ranuras', () => {
  const r = ctx.parseSlicerGcode([
    '; BambuStudio 02.09.01.70',
    '; total estimated time: 3h 42m 11s',
    '; total filament weight [g] : 36.28,18.80',
    '; filament: 1,3',
    '; filament_type = PLA;PLA;PETG;PLA;PLA;PLA',
    '; filament_colour = #161616;#020202;#DCF478;#00AE42;#AF077D;#161616',
  ].join('\n'));
  assert.equal(r.filamentos[0].color, '#161616');
  assert.equal(r.filamentos[1].color, '#dcf478');
  assert.equal(r.filamentos[1].material, 'PETG');
});

test('recorrerExtrusiones: solo piezas, arcos y cambio de filamento', () => {
  const segs = [];
  ctx.recorrerExtrusiones([
    'G90', 'M83',
    'G1 X0 Y0 E5 ; línea de purga antes de la primera capa',
    '; CHANGE_LAYER', 'G1 Z0.2',
    '; FEATURE: Outer wall',
    'G1 X10 Y0 E1',
    'G1 X20 Y0',                      // viaje sin extruir
    'G3 X10 Y10 I-10 J0 E1',          // cuarto de círculo
    '; FEATURE: Prime tower',
    'G1 X50 Y50 E1',
    '; FEATURE: Inner wall',
    'M620 S2A', 'T2',
    'G1 X10 Y20 E1',
  ].join('\n'), (x1, y1, x2, y2, z, t) => segs.push({ x1, y1, x2, y2, z, t }));
  assert.equal(segs[0].x2, 10); assert.equal(segs[0].z, 0.2); assert.equal(segs[0].t, 0);
  const arco = segs.filter(s => s.t === 0).slice(1);
  assert.ok(arco.length > 2, 'el arco se divide en tramos');
  const fin = arco[arco.length - 1];
  approx(fin.x2, 10); approx(fin.y2, 10);
  assert.ok(!segs.some(s => s.x2 === 50), 'la torre de purga no se dibuja');
  assert.equal(segs[segs.length - 1].t, 2);
});

test('nombreDesdeArchivo: quita extensiones dobles y guiones bajos', () => {
  assert.equal(ctx.nombreDesdeArchivo('Soporte_movil_PLA.gcode.3mf'), 'Soporte movil PLA');
  assert.equal(ctx.nombreDesdeArchivo('maceta.bgcode'), 'maceta');
});

test('importesFactura: impuesto incluido se desglosa hacia dentro y siempre cuadra', () => {
  // IGIC 7 % incluido: el cliente paga 25 € justos
  assert.deepEqual({ ...ctx.importesFactura(25, 7, 0, true) }, { base: 23.36, cuota: 1.64, total: 25 });
  assert.deepEqual({ ...ctx.importesFactura(140, 7, 0, true) }, { base: 130.84, cuota: 9.16, total: 140 });
  // Sin incluir: se suma encima (comportamiento de siempre)
  assert.deepEqual({ ...ctx.importesFactura(25, 7, 0, false) }, { base: 25, cuota: 1.75, total: 26.75 });
  // Sin impuesto: igual en los dos modos
  assert.deepEqual({ ...ctx.importesFactura(25, 0, 0, true) }, { base: 25, cuota: 0, total: 25 });
  // Dos impuestos incluidos
  assert.deepEqual({ ...ctx.importesFactura(121, 21, 0, true) }, { base: 100, cuota: 21, total: 121 });
  for (const p of [0.99, 3.33, 19.99, 35, 77.77, 1234.56]) {
    const r = ctx.importesFactura(p, 7, 0, true);
    assert.equal(Math.round((r.base + r.cuota) * 100) / 100, r.total);
    assert.equal(r.total, p);
  }
});

test('resenaUrl: solo acepta enlaces https sin espacios ni comillas', () => {
  assert.equal(ctx.resenaUrl({ resenaUrl: 'https://g.page/r/CWImRPvKapuhEBM/review' }), 'https://g.page/r/CWImRPvKapuhEBM/review');
  assert.equal(ctx.resenaUrl({ resenaUrl: '  https://g.page/r/x/review  ' }), 'https://g.page/r/x/review');
  assert.equal(ctx.resenaUrl({}), '');
  assert.equal(ctx.resenaUrl(null), '');
  assert.equal(ctx.resenaUrl({ resenaUrl: 'http://g.page/r/x' }), '');
  assert.equal(ctx.resenaUrl({ resenaUrl: 'javascript:alert(1)' }), '');
  assert.equal(ctx.resenaUrl({ resenaUrl: 'https://a.b/x y' }), '');
  assert.equal(ctx.resenaUrl({ resenaUrl: 'https://a.b/"onx' }), '');
});

test('webFilesHTML: solo pinta los archivos de ese pedido y escapa el nombre', () => {
  ctx._cache.archivos = [
    { id: 'a1', pedido_id: 'p1', name: 'pieza<b>.stl', size: 2097152, is_image: false },
    { id: 'a2', pedido_id: 'p2', name: 'otra.stl', size: 1000 },
  ];
  assert.equal(ctx.webFilesHTML({}), '');
  assert.equal(ctx.webFilesHTML({ id: 'p9' }), '');
  const h = ctx.webFilesHTML({ id: 'p1' });
  assert.match(h, /pieza&lt;b&gt;\.stl/);
  assert.match(h, /2\.0 MB/);
  assert.match(h, /dlFile\('a1'\)/);
  assert.match(h, /delFile\('a1'\)/);
  assert.doesNotMatch(h, /otra\.stl/);
});

test('ingresoNetoPedido y calcOrderCosts: impuesto incluido desglosa beneficio sobre la base sin impuesto', () => {
  ctx._cache.filamentos = []; ctx._cache.impresoras = [];
  // 107 € con 7% IGIC incluido y coste 30 € → ingreso neto 100 €, beneficio 70 € (no 77 €)
  const cfgIncl = { costePorGramo: 0.30, costePorHora: 0, margen: 30, tipoIva: 7, impuestoIncluido: true };
  const cIncl = ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 0, precioFinal: 107 }, cfgIncl);
  approx(cIncl.fp, 107);
  approx(cIncl.net, 100);
  approx(cIncl.profit, 70);

  // Con impuesto NO incluido (se suma encima en factura): fp = 100 € ya es la base neta → beneficio 70 €
  const cfgAdd = { costePorGramo: 0.30, costePorHora: 0, margen: 30, tipoIva: 7, impuestoIncluido: false };
  const cAdd = ctx.calcOrderCosts({ peso: 100, tiempoImpresion: 0, precioFinal: 100 }, cfgAdd);
  approx(cAdd.fp, 100);
  approx(cAdd.net, 100);
  approx(cAdd.profit, 70);
});

test('saveConfigIntl: no llama a mapCfg(row) parcial para no borrar impuestoIncluido ni resenaUrl', () => {
  const fn = extractFunction('saveConfigIntl');
  assert.doesNotMatch(fn, /mapCfg\s*\(\s*row\s*\)/);
});

test('etiquetaImpuestoPresupuesto: aclara IGIC/IVA incluido o sumado en ES y EN', () => {
  ctx.LANG = 'es';
  assert.equal(ctx.etiquetaImpuestoPresupuesto({ tipoIva: 0 }), '');
  assert.equal(ctx.etiquetaImpuestoPresupuesto({ tipoIva: 7, nombreImpuesto: 'IGIC', impuestoIncluido: true }), '(7% IGIC incluido)');
  assert.equal(ctx.etiquetaImpuestoPresupuesto({ tipoIva: 7, nombreImpuesto: 'IGIC', impuestoIncluido: false }), '(+ 7% IGIC)');
  assert.equal(ctx.etiquetaImpuestoPresupuesto({ tipoIva: 21, nombreImpuesto: 'IVA', tipoIva2: 5.2, nombreImpuesto2: 'RE', impuestoIncluido: false }), '(+ 21% IVA + 5.2% RE)');
  ctx.LANG = 'en';
  assert.equal(ctx.etiquetaImpuestoPresupuesto({ tipoIva: 7, nombreImpuesto: 'IGIC', impuestoIncluido: true }), '(7% IGIC included)');
  ctx.LANG = 'es';
});

test('toggleSb y cargarRegistroFiscal: no fallan si falta el elemento o se cambia de pantalla', () => {
  assert.doesNotMatch(extractFunction('toggleSb'), /\$\('[a-z-]+-lbl'\)\.style/);
  assert.doesNotMatch(extractFunction('cargarRegistroFiscal'), /\$\('regf-list'\)\.innerHTML/);
});

test('resenasPendientes: 3-90 días, último pedido del cliente, sin repetir ni descartados', () => {
  const fn = new Function(`const RESENA_DIAS_MIN=3, RESENA_DIAS_MAX=90; ${extractFunction('resenasPendientes')}; return resenasPendientes;`)();
  const hoy = Date.parse('2026-12-23T12:00:00Z');
  const hace = (d) => new Date(hoy - d * 864e5).toISOString();
  const ped = (id, clienteId, d, estado = 'entregado') => ({ id, clienteId, estado, entregadoEn: d == null ? null : hace(d) });
  const cl = (id, x = {}) => ({ id, telefono: '600000000', ...x });
  const pedidos = [ped(1, 'a', 10), ped(2, 'a', 5), ped(3, 'b', 1), ped(4, 'c', 91), ped(5, 'd', 8), ped(6, 'e', 8),
    ped(7, 'f', 8), ped(8, 'g', null), ped(9, 'h', 3), ped(10, 'i', 20), ped(11, 'i', 1), ped(12, 'j', 9, 'terminado')];
  const clientes = [cl('a'), cl('b'), cl('c'), cl('d', { resena_estado: 'pedida' }), cl('e', { resena_estado: 'descartada' }),
    cl('f', { telefono: '' }), cl('g'), cl('h'), cl('i'), cl('j')];
  assert.deepEqual(fn(pedidos, clientes, hoy).map((r) => [r.cl.id, r.o.id, r.dias]), [['h', 9, 3], ['a', 2, 5]]);
});

test('avisoResenaToca: solo con pedidos entregados, sin enlace y sin haberlo descartado', () => {
  const fn = new Function('resenaUrl', `${extractFunction('avisoResenaToca')}; return avisoResenaToca;`)((c) => (c || {}).resenaUrl || '');
  const ent = [{ estado: 'pendiente' }, { estado: 'entregado' }];
  assert.equal(fn(ent, {}, {}, false), true);
  assert.equal(fn(ent, null, undefined, false), true);
  assert.equal(fn([{ estado: 'pendiente' }], {}, {}, false), false);
  assert.equal(fn([], {}, {}, false), false);
  assert.equal(fn(ent, { resenaUrl: 'https://x.y/z' }, {}, false), false);
  assert.equal(fn(ent, {}, { aviso_resena: 'no' }, false), false);
  assert.equal(fn(ent, {}, {}, true), false);
});

test('resenaMensaje: saluda sin el número de conductor y firma según la configuración', () => {
  const fn = new Function('t', 'brandFooterName', 'resenaUrl', `${extractFunction('resenaMensaje')}; return resenaMensaje;`)(
    (k, v) => k + JSON.stringify(v || {}), () => 'Taller', () => 'https://x');
  assert.match(fn({ proyecto: 'P' }, { nombre: 'Miguel 12920' }, { resenaFirma: 'Alex' }), /rev\.hola\{"n":", Miguel"\}[\s\S]*rev\.soyYo\{"n":"Alex","e":"Taller"\}/);
  assert.match(fn({ proyecto: 'P' }, {}, {}), /rev\.hola\{"n":""\}[\s\S]*rev\.soyEmp/);
});

// ── Cola sin conexión (2026-12-27) ──────────────────────────────────────────
// Servidor de mentira: cada envío consume una respuesta de `respuestas` (una función o el objeto que devuelve supabase-js).
function montarCola(respuestas, { alEnviar } = {}) {
  const guardado = new Map(), enviados = [], avisos = [], esperas = [];
  const K = 'b3d_outbox_u1';
  const enviar = async (x) => {
    enviados.push(x);
    if (alEnviar) alEnviar(x, enviados.length);
    const r = respuestas.length ? respuestas.shift() : { error: null, status: 200 };
    if (r instanceof Error) throw r;
    return r;
  };
  const sb = { from: () => ({ upsert: (p) => enviar(p.id), delete: () => ({ eq: (_, id) => ({ eq: () => enviar('del ' + id) }) }) }) };
  const localStorage = { getItem: (k) => guardado.get(k) ?? null, setItem: (k, v) => guardado.set(k, v) };
  const estado = { CU: { id: 'u1' } };
  const nombres = ['_outboxK', '_outboxGet', '_outboxSet', '_outboxAdd', '_outboxCount', '_isNetErr', '_isTransitorio'];
  const f = new Function('sb', 'localStorage', 'navigator', 'showToast', '_logError', 'setTimeout', 'estado', `
    with(estado){ ${extractConstLine('OUTBOX_KEY')} ${extractConstLine('OUTBOX_MAX_INTENTOS')} let _flushing=false, _flushTimer=null;
    const _updatePendingBadge=()=>{}, loadAll=async()=>{}, saveLocalCache=()=>{}, render=()=>{}, refreshAlerts=()=>{}, clearTimeout=()=>{};
    ${nombres.map(extractFunction).join('\n')}
    async ${extractFunction('flushOutbox')}
    return { flushOutbox, add:_outboxAdd }; }`)(sb, localStorage, { onLine: true }, (m, tipo) => avisos.push(tipo),
    () => {}, (fn) => { esperas.push(fn); return 1; }, estado);
  return { ...f, enviados, avisos, esperas, estado, cola: () => JSON.parse(guardado.get(K) || '[]').map((e) => (e.payload || e).id) };
}
const guardar = (id) => ({ op: 'save', table: 'pedidos', payload: { id } });

test('cola sin conexión: todo bien, se vacía en orden y avisa', async () => {
  const c = montarCola([]);
  c.add(guardar('a')); c.add({ op: 'del', table: 'pedidos', id: 'b' });
  await c.flushOutbox();
  assert.deepEqual([c.enviados, c.cola(), c.avisos], [['a', 'del b'], [], ['success']]);
});

test('cola sin conexión: un error pasajero del servidor no descarta nada y se reintenta', async () => {
  for (const status of [0, 401, 408, 429, 500, 503]) {
    const c = montarCola([{ error: { message: 'Service Unavailable' }, status }]);
    c.add(guardar('a')); c.add(guardar('b'));
    await c.flushOutbox();
    assert.deepEqual([c.cola(), c.avisos, c.esperas.length], [['a', 'b'], [], 1], 'estado ' + status);
    await c.esperas[0]();
    assert.deepEqual([c.cola(), c.avisos], [[], ['success']], 'estado ' + status);
  }
});

test('cola sin conexión: lo que se guarda durante la sincronización no se pisa', async () => {
  let c;
  c = montarCola([], { alEnviar: (id) => { if (id === 'a') c.add(guardar('nuevo')); } });
  c.add(guardar('a'));
  await c.flushOutbox();
  assert.deepEqual([c.enviados, c.cola()], [['a', 'nuevo'], []]);
  // y si lo siguiente falla por red, se conserva
  c = montarCola([{ error: null, status: 200 }, new Error('Failed to fetch')], { alEnviar: (id) => { if (id === 'a') c.add(guardar('nuevo')); } });
  c.add(guardar('a'));
  await c.flushOutbox();
  assert.deepEqual(c.cola(), ['nuevo']);
});

test('cola sin conexión: lo que el servidor rechaza se descarta con aviso, sin decir «sincronizado»', async () => {
  const c = montarCola([{ error: { message: 'violates row-level security' }, status: 403 }]);
  c.add(guardar('mala')); c.add(guardar('buena'));
  await c.flushOutbox();
  assert.deepEqual([c.enviados, c.cola(), c.avisos], [['mala', 'buena'], [], ['err']]);
});

test('cola sin conexión: un 500 que no se cura no atasca la cola para siempre', async () => {
  const c = montarCola(Array.from({ length: 20 }, () => ({ error: { message: 'boom' }, status: 500 })));
  c.add(guardar('mala')); c.add(guardar('buena'));
  for (let i = 0; i < 20; i++) await c.flushOutbox();
  assert.deepEqual([c.cola(), c.avisos], [[], ['err']]);
});

test('cola sin conexión: si se cierra la sesión a medias, no falla ni toca la cola de nadie', async () => {
  const c = montarCola([], { alEnviar: (_, n) => { if (n === 1) c.estado.CU = null; } });
  c.add(guardar('a')); c.add(guardar('b'));
  await c.flushOutbox();
  assert.deepEqual(c.enviados, ['a']);
  c.estado.CU = { id: 'u1' };
  await c.flushOutbox();
  assert.deepEqual(c.cola(), []);
});
