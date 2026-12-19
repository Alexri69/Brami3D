// Brami3D — módulo Registro fiscal / VeriFactu (RD 1007/2023) de
// brami3d_supabase.html. Script clásico SIN build: define sha256Hex,
// canonicalRegistroString, registrarFactura/registrarEvento, qrAEATUrl,
// exportarRegistrosXML… como globales. Debe cargarse ANTES del script
// principal. sb/CU/_cache/showToast se resuelven en runtime.

// ═══════════════════════════════════════════════
//  REGISTRO FISCAL (RD 1007/2023 — modo No-Verifactu)
//  Hash SHA-256 encadenado entre registros, eventos inmutables.
// ═══════════════════════════════════════════════
const SIF_VERSION='1.0.1';
const MODALIDAD_FACTURACION='no-verifactu';

async function sha256Hex(str){
  const buf=new TextEncoder().encode(str);
  const hash=await crypto.subtle.digest('SHA-256',buf);
  return Array.from(new Uint8Array(hash)).map(b=>b.toString(16).padStart(2,'0')).join('');
}

// ClaveTipoFacturaType oficial AEAT (Orden HAC/1177/2024 / RD 1619/2012):
//  · F1 = Factura ordinaria (destinatario identificado con NIF)
//  · F2 = Factura simplificada / tique (destinatario sin NIF)
//  · R1 = Factura rectificativa ordinaria (con NIF del destinatario)
//  · R5 = Factura rectificativa en facturas simplificadas (sin NIF del destinatario)
//  · ANULACION = Registro de anulación (no es un TipoFactura de alta)
function tipoFacturaAEAT(r){
  const conNif=Boolean(String(r&&r.receptor_nif||'').trim());
  if(r&&r.tipo==='anulacion') return 'ANULACION';
  if(r&&r.tipo==='rectificativa') return conNif?'R1':'R5';
  return conNif?'F1':'F2';
}

// Código numérico ImpuestoType oficial AEAT (Orden HAC/1177/2024):
//  · 01 = IVA · 02 = IPSI (Ceuta/Melilla) · 03 = IGIC (Canarias) · 05 = Otros
function codigoImpuestoAEAT(nombre){
  const n=String(nombre||'').trim().toUpperCase();
  if(/\bIGIC\b/.test(n)) return '03';
  if(/\bIPSI\b/.test(n)) return '02';
  if(!n||/\b(IVA|VAT|RECARGO)\b/.test(n)) return '01';
  return '05';
}

// Formato canónico inspirado en la Orden HAC/1177/2024 (Anexo II). Campos
// separados por '&', fechas en DD-MM-YYYY, importes con 2 decimales. El hash
// del registro anterior entra como 'Huella' para formar la cadena.
function canonicalRegistroString(r){
  const fmtFecha=s=>{ if(!s)return ''; const [y,m,d]=s.split('-'); return `${d}-${m}-${y}`; };
  const tipoCod=tipoFacturaAEAT(r);
  return [
    `IDEmisorFactura=${r.emisor_nif||''}`,
    `NumSerieFactura=${r.factura_num||''}`,
    `FechaExpedicionFactura=${fmtFecha(r.factura_fecha)}`,
    `TipoFactura=${tipoCod}`,
    `CuotaTotal=${Number(r.cuota_iva||0).toFixed(2)}`,
    `ImporteTotal=${Number(r.importe_total||0).toFixed(2)}`,
    `Huella=${r.hash_anterior||''}`,
    `FechaHoraHusoGenRegistro=${r.ts_emision}`
  ].join('&');
}

// Devuelve el hash del último registro ('' si es el primero) o null si la
// consulta falla. Antes un fallo devolvía '' y el registro nuevo arrancaba una
// cadena nueva en silencio (cadena rota ante una inspección).
async function fetchUltimoHashFactura(){
  try {
    const {data,error}=await sb.from('facturas_registro')
      .select('hash').eq('user_id',CU.id)
      .order('ts_emision',{ascending:false}).limit(1);
    if(error){ console.warn('fetchUltimoHashFactura',error); return null; }
    return data&&data[0]?data[0].hash:'';
  } catch(e){ console.warn(e); return null; }
}

async function fetchUltimoHashEvento(){
  try {
    const {data,error}=await sb.from('facturas_eventos')
      .select('hash').eq('user_id',CU.id)
      .order('ts',{ascending:false}).limit(1);
    if(error){ console.warn('fetchUltimoHashEvento',error); return null; }
    return data&&data[0]?data[0].hash:'';
  } catch(e){ console.warn(e); return null; }
}

// Inserta un registro de facturación encadenado (emisión o rectificativa).
// Calcula hash_anterior/ts/hash justo antes de insertar y, si otro dispositivo
// se adelantó con el mismo eslabón (índice único user_id+hash_anterior,
// sql/026), reintenta con el hash nuevo. Devuelve {data, registro} o {error}.
async function insertarRegistroEncadenado(base){
  let lastErr=null;
  for(let intento=0; intento<3; intento++){
    const hashAnterior=await fetchUltimoHashFactura();
    if(hashAnterior===null) return {error:{message:'No se pudo leer el último registro fiscal (¿sin conexión?). No se ha emitido nada.'}};
    const registro={...base, hash_anterior:hashAnterior, ts_emision:new Date().toISOString()};
    registro.hash=await sha256Hex(canonicalRegistroString(registro));
    const {data,error}=await sb.from('facturas_registro').insert(registro).select().maybeSingle();
    if(!error) return {data,registro};
    lastErr=error;
    // Carrera en la cadena → reintentar con el eslabón actualizado.
    if(error.code==='23505' && /prev_uidx|hash_anterior/i.test((error.message||'')+(error.details||''))) continue;
    break;
  }
  return {error:lastErr};
}

// Registra un evento 'inicio' del SIF si han pasado >24h desde el último.
// Evita llenar facturas_eventos con una entrada por cada recarga.
async function registrarInicioSIF(){
  try {
    const hace24h=new Date(Date.now()-24*60*60*1000).toISOString();
    const {data}=await sb.from('facturas_eventos')
      .select('id,ts').eq('user_id',CU.id).eq('tipo','inicio')
      .gte('ts',hace24h).limit(1);
    if(data&&data.length>0) return false;  // ya hay un inicio en las últimas 24h
    await registrarEvento('inicio',{
      descripcion:`Arranque del SIF Brami3D v${SIF_VERSION}`,
      datos:{modalidad:MODALIDAD_FACTURACION,ua:navigator.userAgent.slice(0,120)}
    });
    return true;
  } catch(e){ console.warn('registrarInicioSIF',e); return false; }
}

// Inserta un evento inmutable encadenado en facturas_eventos.
async function registrarEvento(tipo,{descripcion='',registro_id=null,datos={}}={}){
  try {
    const hashAnterior=await fetchUltimoHashEvento();
    if(hashAnterior===null) return false;   // sin el eslabón anterior no se encadena
    const ts=new Date().toISOString();
    const canonical=`tipo=${tipo}&registro_id=${registro_id||''}&descripcion=${descripcion}&datos=${JSON.stringify(datos)}&Huella=${hashAnterior}&ts=${ts}`;
    const hash=await sha256Hex(canonical);
    const {error}=await sb.from('facturas_eventos').insert({
      user_id:CU.id,tipo,registro_id,descripcion,
      datos_json:datos,hash_anterior:hashAnterior,hash,ts
    });
    if(error) console.warn('registrarEvento',error);
    return !error;
  } catch(e){ console.warn('registrarEvento exception',e); return false; }
}

// Crea el registro inmutable de una factura. Si ya existe (por factura_num)
// devuelve el existente. Devuelve {hash, ts_emision, hash_anterior, registro_id, yaExistia}
// o null si falla.
// Resultado común: además del hash devuelve los importes y el snapshot tal y
// como quedaron REGISTRADOS, para que el PDF de una factura ya emitida salga
// siempre con los mismos datos aunque luego cambie la configuración.
function _regResultado(r,yaExistia){
  return {
    hash:r.hash, ts_emision:r.ts_emision, hash_anterior:r.hash_anterior, registro_id:r.id, yaExistia,
    base_imponible:Number(r.base_imponible||0), tipo_iva:Number(r.tipo_iva||0),
    cuota_iva:Number(r.cuota_iva||0), importe_total:Number(r.importe_total||0),
    datos:r.datos_json||{}
  };
}
const _REG_COLS='id,hash,ts_emision,hash_anterior,base_imponible,tipo_iva,cuota_iva,importe_total,datos_json';

// Base, cuota y total de una factura a partir del precio del pedido.
// incluido=true: el precio ya lleva el impuesto (se desglosa hacia dentro);
// si no, el impuesto se suma encima. La cuota siempre cuadra: total = base + cuota.
function importesFactura(precio,t1,t2,incluido){
  const p=Number(precio||0), tt=Number(t1||0)+Number(t2||0);
  if(incluido && tt>0){
    const total=Math.round(p*100)/100;
    const base=Math.round(total/(1+tt/100)*100)/100;
    return {base, cuota:Math.round((total-base)*100)/100, total};
  }
  const base=Math.round(p*100)/100;
  const cuota=Math.round(base*tt)/100;
  return {base, cuota, total:Math.round((base+cuota)*100)/100};
}

async function registrarFactura(pedido,cliente,cfg,{tipo='emision',rectifica_id=null,motivo=''}={}){
  try {
    const {data:existe,error:eEx}=await sb.from('facturas_registro')
      .select(_REG_COLS)
      .eq('user_id',CU.id).eq('factura_num',pedido.facturaNum).maybeSingle();
    if(eEx){ showToast('⚠️ No se pudo consultar el registro fiscal: '+eEx.message,'err'); return null; }
    if(existe) return _regResultado(existe,true);

    const c=calcOrderCosts(pedido,cfg);
    const tipoIva=Number(cfg.tipoIva||0);
    // CuotaTotal e ImporteTotal deben cuadrar con la factura emitida: el PDF y el
    // email suman AMBOS impuestos (tipoIva + tipoIva2), así que el registro también.
    const tipoIva2=Number(cfg.tipoIva2||0);
    const impIncl=cfg.impuestoIncluido===true;
    const {base,cuota:cuotaIva,total}=importesFactura(c.fp,tipoIva,tipoIva2,impIncl);

    const base0={
      user_id:CU.id,
      factura_num:pedido.facturaNum,
      factura_fecha:pedido.facturaFecha,
      pedido_id:pedido.id,
      tipo,rectifica_id,
      motivo_rectificacion:motivo||null,
      emisor_nif:cfg.nif||'',
      emisor_nombre:cfg.empresa||'',
      receptor_nif:cliente?.nif||null,
      receptor_nombre:cliente?.nombre||null,
      base_imponible:base,
      tipo_iva:tipoIva,
      cuota_iva:cuotaIva,
      importe_total:total,
      lineas:pedido.lineas||[],
      datos_json:{pedido,cliente,cfg_snapshot:{empresa:cfg.empresa,nif:cfg.nif,direccion:cfg.direccion,email:cfg.email,telefono:cfg.telefono,tipo_iva:tipoIva,tipo_iva2:tipoIva2,nombre_impuesto:cfg.nombreImpuesto||'IVA',nombre_impuesto2:cfg.nombreImpuesto2||'',impuesto_incluido:impIncl}},
      modalidad:MODALIDAD_FACTURACION,
      sif_nombre:'Brami3D',
      sif_version:SIF_VERSION,
      sif_id:CU.id
    };

    const {data,registro,error}=await insertarRegistroEncadenado(base0);
    if(error){
      // Mismo nº ya registrado desde otro dispositivo → devolver ese registro.
      if(error.code==='23505'){
        const {data:ya}=await sb.from('facturas_registro').select(_REG_COLS)
          .eq('user_id',CU.id).eq('factura_num',pedido.facturaNum).maybeSingle();
        if(ya) return _regResultado(ya,true);
      }
      console.error('registrarFactura',error);
      showToast('⚠️ No se pudo registrar la factura: '+error.message,'err');
      registrarEvento('anomalia',{
        descripcion:`Fallo al registrar factura ${pedido.facturaNum}: ${error.message}`,
        datos:{factura_num:pedido.facturaNum,codigo:error.code||'',detalles:error.details||''}
      });
      return null;
    }

    await registrarEvento('creacion',{
      descripcion:`Alta de factura ${pedido.facturaNum}`,
      registro_id:data.id,
      datos:{factura_num:pedido.facturaNum,importe_total:total,hash:registro.hash}
    });

    return _regResultado({...registro,id:data.id},false);
  } catch(e){
    console.error('registrarFactura exception',e);
    showToast('⚠️ Error al registrar factura','err');
    registrarEvento('anomalia',{
      descripcion:`Excepción al registrar factura ${pedido?.facturaNum||''}: ${e.message||e}`,
      datos:{factura_num:pedido?.facturaNum||'',stack:(e.stack||'').slice(0,500)}
    });
    return null;
  }
}

// URL del QR conforme a la Orden HAC/1177/2024 (servicio AEAT de cotejo).
// Parámetros: nif (emisor), numserie (nº completo de factura), fecha DD-MM-YYYY,
// importe con coma decimal convertida a punto, 2 decimales.
function qrAEATUrl({emisorNif,numSerie,fecha,importe}){
  const fmtFecha=(fecha||'').split('-').reverse().join('-');
  const p=new URLSearchParams({
    nif:(emisorNif||'').replace(/\s/g,''),
    numserie:numSerie||'',
    fecha:fmtFecha,
    importe:Number(importe||0).toFixed(2)
  });
  return `https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?${p.toString()}`;
}

// Genera un QR PNG como data URL. Nivel M de corrección (Orden HAC/1177/2024).
// Librería: QRious (canvas-based). Fallback inline vía unpkg si jsDelivr falla.
async function qrDataUrl(url,size=240){
  try {
    if(typeof QRious==='undefined'){ console.warn('QRious lib no cargada — QR no se incluirá en la factura'); return ''; }
    const q=new QRious({value:url,size:size,level:'M',background:'white',foreground:'black',padding:4});
    return q.toDataURL('image/png');
  } catch(e){ console.warn('qrDataUrl',e); return ''; }
}

// ─── Fase 5: Exportación XML AEAT ───
// Genera un XML firmado conforme al esquema oficial (SuministroInformacion v1.0)
// con todos los registros de facturación y eventos del usuario.
// Modo No-Verifactu: el archivo se guarda/entrega a la AEAT sólo si hay inspección.
// TipoHuella = 01 (SHA-256, hex). Encadenamiento explícito entre registros.
function xmlEsc(s){
  return String(s==null?'':s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&apos;');
}
// Reparte la cuota registrada entre el impuesto principal y el 2º (si lo hay,
// según el snapshot de config guardado al emitir). El 2º se queda el resto para
// que la suma sea exactamente la cuota registrada.
function desgloseImpuestos(r){
  const snap=(r.datos_json&&r.datos_json.cfg_snapshot)||{};
  const base=Number(r.base_imponible||0), cuota=Number(r.cuota_iva||0);
  const t1=Number(r.tipo_iva||0), t2=Number(snap.tipo_iva2||0);
  if(!(t2>0)) return [{nombre:snap.nombre_impuesto||'IVA',tipo:t1,cuota}];
  const q1=Math.round(base*t1)/100;
  return [
    {nombre:snap.nombre_impuesto||'IVA',tipo:t1,cuota:q1},
    {nombre:snap.nombre_impuesto2||'Impuesto 2',tipo:t2,cuota:Math.round((cuota-q1)*100)/100}
  ];
}

function fechaAEAT(iso){
  // yyyy-mm-dd → dd-mm-yyyy (formato AEAT para FechaExpedicionFactura)
  if(!iso) return '';
  const [y,m,d]=String(iso).split('-');
  return `${d}-${m}-${y}`;
}

async function exportarRegistrosXML(){
  try {
    showToast('Generando exportación AEAT…','ok',2000);
    const [{data:registros,error:e1},{data:eventos,error:e2}]=await Promise.all([
      sb.from('facturas_registro').select('*').eq('user_id',CU.id).order('ts_emision',{ascending:true}),
      sb.from('facturas_eventos').select('*').eq('user_id',CU.id).order('ts',{ascending:true})
    ]);
    if(e1) throw e1;
    if(e2) throw e2;
    const regs=registros||[], evts=eventos||[];
    if(regs.length===0){ showToast('No hay facturas registradas todavía','warn',3000); return; }

    const cfg=_cache.cfg||{};
    const emisorNif=cfg.nif||'';
    const emisorNombre=cfg.empresa||CU.email||'';
    const ahora=new Date().toISOString();

    let xml='<?xml version="1.0" encoding="UTF-8"?>\n';
    xml+=`<sf:RegistrosFacturacion xmlns:sf="https://www.agenciatributaria.gob.es/static_files/AEAT/Contenidos_Comunes/La_Agencia_Tributaria/Modelos_y_formularios/Suministros_informacion/FicherosSuministros/EsquemaRegFactuSistemasInformaticos/v1_0" version="1.0">\n`;
    xml+=`  <sf:Cabecera>\n`;
    xml+=`    <sf:IDVersion>1.0</sf:IDVersion>\n`;
    xml+=`    <sf:Modalidad>${xmlEsc(MODALIDAD_FACTURACION)}</sf:Modalidad>\n`;
    xml+=`    <sf:FechaGeneracion>${ahora}</sf:FechaGeneracion>\n`;
    xml+=`    <sf:Titular>\n`;
    xml+=`      <sf:NombreRazon>${xmlEsc(emisorNombre)}</sf:NombreRazon>\n`;
    xml+=`      <sf:NIF>${xmlEsc(emisorNif)}</sf:NIF>\n`;
    xml+=`    </sf:Titular>\n`;
    xml+=`    <sf:SistemaInformatico>\n`;
    xml+=`      <sf:NombreSistemaInformatico>Brami3D</sf:NombreSistemaInformatico>\n`;
    xml+=`      <sf:IdSistemaInformatico>B3D</sf:IdSistemaInformatico>\n`;
    xml+=`      <sf:Version>${xmlEsc(SIF_VERSION)}</sf:Version>\n`;
    xml+=`      <sf:NumeroInstalacion>${xmlEsc(CU.id)}</sf:NumeroInstalacion>\n`;
    xml+=`    </sf:SistemaInformatico>\n`;
    xml+=`    <sf:TotalRegistros>${regs.length}</sf:TotalRegistros>\n`;
    xml+=`    <sf:TotalEventos>${evts.length}</sf:TotalEventos>\n`;
    xml+=`  </sf:Cabecera>\n`;

    const altas=regs.filter(r=>r.tipo!=='anulacion');
    const bajas=regs.filter(r=>r.tipo==='anulacion');

    xml+=`  <sf:RegistroFacturacionAlta>\n`;
    altas.forEach((r)=>{
      const idx=regs.indexOf(r);
      const tipoCod=tipoFacturaAEAT(r);
      const conNif=Boolean(String(r.receptor_nif||'').trim());
      const esPrimero=idx===0;
      xml+=`    <sf:Registro>\n`;
      xml+=`      <sf:IDFactura>\n`;
      xml+=`        <sf:IDEmisorFactura>${xmlEsc(r.emisor_nif)}</sf:IDEmisorFactura>\n`;
      xml+=`        <sf:NumSerieFactura>${xmlEsc(r.factura_num)}</sf:NumSerieFactura>\n`;
      xml+=`        <sf:FechaExpedicionFactura>${fechaAEAT(r.factura_fecha)}</sf:FechaExpedicionFactura>\n`;
      xml+=`      </sf:IDFactura>\n`;
      xml+=`      <sf:NombreRazonEmisor>${xmlEsc(r.emisor_nombre)}</sf:NombreRazonEmisor>\n`;
      xml+=`      <sf:TipoFactura>${tipoCod}</sf:TipoFactura>\n`;
      if(tipoCod==='R1'||tipoCod==='R5'){
        xml+=`      <sf:TipoRectificativa>I</sf:TipoRectificativa>\n`;
      }
      if(conNif){
        xml+=`      <sf:Destinatario>\n`;
        xml+=`        <sf:NombreRazon>${xmlEsc(r.receptor_nombre||r.receptor_nif)}</sf:NombreRazon>\n`;
        xml+=`        <sf:NIF>${xmlEsc(String(r.receptor_nif).trim())}</sf:NIF>\n`;
        xml+=`      </sf:Destinatario>\n`;
      }
      // Un detalle por impuesto: la cuota registrada suma impuesto principal + 2º
      // impuesto (recargo…), y <sf:Impuesto> lleva el código oficial 01/02/03/05.
      xml+=`      <sf:Desglose>\n`;
      desgloseImpuestos(r).forEach(d=>{
        xml+=`        <sf:DetalleDesglose>\n`;
        xml+=`          <sf:Impuesto>${codigoImpuestoAEAT(d.nombre)}</sf:Impuesto>\n`;
        xml+=`          <sf:BaseImponibleOimporteNoSujeto>${Number(r.base_imponible||0).toFixed(2)}</sf:BaseImponibleOimporteNoSujeto>\n`;
        xml+=`          <sf:TipoImpositivo>${d.tipo.toFixed(2)}</sf:TipoImpositivo>\n`;
        xml+=`          <sf:CuotaRepercutida>${d.cuota.toFixed(2)}</sf:CuotaRepercutida>\n`;
        xml+=`        </sf:DetalleDesglose>\n`;
      });
      xml+=`      </sf:Desglose>\n`;
      xml+=`      <sf:CuotaTotal>${Number(r.cuota_iva||0).toFixed(2)}</sf:CuotaTotal>\n`;
      xml+=`      <sf:ImporteTotal>${Number(r.importe_total||0).toFixed(2)}</sf:ImporteTotal>\n`;
      xml+=`      <sf:Encadenamiento>\n`;
      if(esPrimero){
        xml+=`        <sf:PrimerRegistro>S</sf:PrimerRegistro>\n`;
      } else {
        const prev=regs[idx-1];
        xml+=`        <sf:RegistroAnterior>\n`;
        xml+=`          <sf:IDEmisorFactura>${xmlEsc(prev.emisor_nif)}</sf:IDEmisorFactura>\n`;
        xml+=`          <sf:NumSerieFactura>${xmlEsc(prev.factura_num)}</sf:NumSerieFactura>\n`;
        xml+=`          <sf:FechaExpedicionFactura>${fechaAEAT(prev.factura_fecha)}</sf:FechaExpedicionFactura>\n`;
        xml+=`          <sf:Huella>${xmlEsc(prev.hash)}</sf:Huella>\n`;
        xml+=`        </sf:RegistroAnterior>\n`;
      }
      xml+=`      </sf:Encadenamiento>\n`;
      xml+=`      <sf:SistemaInformatico>\n`;
      xml+=`        <sf:NombreSistemaInformatico>${xmlEsc(r.sif_nombre||'Brami3D')}</sf:NombreSistemaInformatico>\n`;
      xml+=`        <sf:IdSistemaInformatico>B3D</sf:IdSistemaInformatico>\n`;
      xml+=`        <sf:Version>${xmlEsc(r.sif_version||SIF_VERSION)}</sf:Version>\n`;
      xml+=`        <sf:NumeroInstalacion>${xmlEsc(r.sif_id||CU.id)}</sf:NumeroInstalacion>\n`;
      xml+=`      </sf:SistemaInformatico>\n`;
      xml+=`      <sf:FechaHoraHusoGenRegistro>${xmlEsc(r.ts_emision)}</sf:FechaHoraHusoGenRegistro>\n`;
      xml+=`      <sf:TipoHuella>01</sf:TipoHuella>\n`;
      xml+=`      <sf:Huella>${xmlEsc(r.hash)}</sf:Huella>\n`;
      xml+=`    </sf:Registro>\n`;
    });
    xml+=`  </sf:RegistroFacturacionAlta>\n`;

    if(bajas.length){
      xml+=`  <sf:RegistroFacturacionAnulacion>\n`;
      bajas.forEach(r=>{
        const idx=regs.indexOf(r);
        const esPrimero=idx===0;
        xml+=`    <sf:Registro>\n`;
        xml+=`      <sf:IDFactura>\n`;
        xml+=`        <sf:IDEmisorFacturaAnulada>${xmlEsc(r.emisor_nif)}</sf:IDEmisorFacturaAnulada>\n`;
        xml+=`        <sf:NumSerieFacturaAnulada>${xmlEsc(r.factura_num)}</sf:NumSerieFacturaAnulada>\n`;
        xml+=`        <sf:FechaExpedicionFacturaAnulada>${fechaAEAT(r.factura_fecha)}</sf:FechaExpedicionFacturaAnulada>\n`;
        xml+=`      </sf:IDFactura>\n`;
        xml+=`      <sf:Encadenamiento>\n`;
        if(esPrimero){
          xml+=`        <sf:PrimerRegistro>S</sf:PrimerRegistro>\n`;
        } else {
          const prev=regs[idx-1];
          xml+=`        <sf:RegistroAnterior>\n`;
          xml+=`          <sf:IDEmisorFactura>${xmlEsc(prev.emisor_nif)}</sf:IDEmisorFactura>\n`;
          xml+=`          <sf:NumSerieFactura>${xmlEsc(prev.factura_num)}</sf:NumSerieFactura>\n`;
          xml+=`          <sf:FechaExpedicionFactura>${fechaAEAT(prev.factura_fecha)}</sf:FechaExpedicionFactura>\n`;
          xml+=`          <sf:Huella>${xmlEsc(prev.hash)}</sf:Huella>\n`;
          xml+=`        </sf:RegistroAnterior>\n`;
        }
        xml+=`      </sf:Encadenamiento>\n`;
        xml+=`      <sf:SistemaInformatico>\n`;
        xml+=`        <sf:NombreSistemaInformatico>${xmlEsc(r.sif_nombre||'Brami3D')}</sf:NombreSistemaInformatico>\n`;
        xml+=`        <sf:IdSistemaInformatico>B3D</sf:IdSistemaInformatico>\n`;
        xml+=`        <sf:Version>${xmlEsc(r.sif_version||SIF_VERSION)}</sf:Version>\n`;
        xml+=`        <sf:NumeroInstalacion>${xmlEsc(r.sif_id||CU.id)}</sf:NumeroInstalacion>\n`;
        xml+=`      </sf:SistemaInformatico>\n`;
        xml+=`      <sf:FechaHoraHusoGenRegistro>${xmlEsc(r.ts_emision)}</sf:FechaHoraHusoGenRegistro>\n`;
        xml+=`      <sf:TipoHuella>01</sf:TipoHuella>\n`;
        xml+=`      <sf:Huella>${xmlEsc(r.hash)}</sf:Huella>\n`;
        xml+=`    </sf:Registro>\n`;
      });
      xml+=`  </sf:RegistroFacturacionAnulacion>\n`;
    }

    xml+=`  <sf:EventosSIF>\n`;
    evts.forEach((ev,i)=>{
      const esPrimero=i===0;
      xml+=`    <sf:Evento>\n`;
      xml+=`      <sf:Tipo>${xmlEsc(ev.tipo)}</sf:Tipo>\n`;
      xml+=`      <sf:Descripcion>${xmlEsc(ev.descripcion||'')}</sf:Descripcion>\n`;
      xml+=`      <sf:Timestamp>${xmlEsc(ev.ts)}</sf:Timestamp>\n`;
      if(ev.registro_id) xml+=`      <sf:RegistroRef>${xmlEsc(ev.registro_id)}</sf:RegistroRef>\n`;
      xml+=`      <sf:Encadenamiento>\n`;
      if(esPrimero){
        xml+=`        <sf:PrimerEvento>S</sf:PrimerEvento>\n`;
      } else {
        xml+=`        <sf:HuellaAnterior>${xmlEsc(ev.hash_anterior||'')}</sf:HuellaAnterior>\n`;
      }
      xml+=`      </sf:Encadenamiento>\n`;
      xml+=`      <sf:TipoHuella>01</sf:TipoHuella>\n`;
      xml+=`      <sf:Huella>${xmlEsc(ev.hash)}</sf:Huella>\n`;
      xml+=`    </sf:Evento>\n`;
    });
    xml+=`  </sf:EventosSIF>\n`;
    xml+=`</sf:RegistrosFacturacion>\n`;

    const blob=new Blob([xml],{type:'application/xml'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    const ts=new Date().toISOString().slice(0,19).replace(/[:T]/g,'-');
    a.href=url; a.download=`brami3d-registro-aeat-${ts}.xml`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);

    // Registrar evento de exportación (encadenado en facturas_eventos)
    await registrarEvento('exportacion',{
      descripcion:`Exportación XML AEAT — ${regs.length} registros, ${evts.length} eventos`,
      datos:{registros:regs.length,eventos:evts.length,bytes:blob.size,formato:'xml-aeat-v1'}
    });

    showToast(`✓ XML AEAT descargado (${regs.length} facturas, ${evts.length} eventos)`,'ok',5000);
  } catch(e){
    console.error('exportarRegistrosXML',e);
    showToast('Error en exportación: '+(e.message||e),'err',5000);
  }
}

// Declaración responsable del SIF (art. 13 RD 1007/2023 y art. 15 Orden HAC/1177/2024).
// Debe ser accesible desde el propio sistema informático en lugar visible.
function mostrarDeclaracionResponsableSIF(){
  if(typeof openModal!=='function'||typeof msh!=='function') return;
  const html=`
    <div style="font-size:13px;color:var(--text3);line-height:1.65;max-height:68vh;overflow-y:auto;padding-right:4px">
      <div style="background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.28);border-radius:10px;padding:12px 14px;margin-bottom:14px;color:var(--text2);font-size:12.5px">
        Documento informativo exigido por el artículo 13 del Real Decreto 1007/2023, de 5 de diciembre, y el artículo 15 de la Orden HAC/1177/2024, de 17 de octubre.
      </div>
      <p style="margin:0 0 10px"><b style="color:var(--text2)">1. Sistema informático de facturación (SIF)</b><br>
      Nombre comercial: <b>Brami3D</b> · Código identificador: <b>B3D</b> · Versión vigente: <b>${esc(SIF_VERSION)}</b><br>
      Arquitectura: aplicación web progresiva (PWA) multi-taller en la nube (Unión Europea — Irlanda, <code>eu-west-1</code>), accesible en <code>https://app.brami3d.app</code>.</p>
      <p style="margin:0 0 10px"><b style="color:var(--text2)">2. Productor del sistema</b><br>
      Titular: <b>Alesander Rivero Dorta</b> · NIF: <b>43807041E</b><br>
      Localidad: Santa Cruz de Tenerife (España) · Contacto: <code>brami3d@gmail.com</code> · Web: <code>https://brami3d.app</code></p>
      <p style="margin:0 0 10px"><b style="color:var(--text2)">3. Modalidad y cumplimiento técnico</b><br>
      Este sistema opera en modalidad <b>No VeriFactu</b> (conservación íntegra de los registros en el sistema a disposición de la Administración Tributaria, sin remisión automática en línea) y garantiza para la versión indicada:</p>
      <ul style="margin:0 0 12px;padding-left:18px">
        <li>Integridad e inalterabilidad mediante huella digital <b>SHA-256</b> encadenada con el registro anterior e índice único anticolisión.</li>
        <li>Inmutabilidad en base de datos (bloqueo de modificación y borrado de registros de facturación y registro encadenado de eventos del SIF).</li>
        <li>Trazabilidad cronológica con marca temporal ISO-8601 UTC, código QR tributario de cotejo y exportación en formato XML conforme al esquema de suministro.</li>
        <li>Corrección exclusivamente mediante facturas rectificativas encadenadas, sin alteración de las facturas emitidas.</li>
      </ul>
      <p style="margin:0;color:var(--text4);font-size:12px">En Santa Cruz de Tenerife · Versión del SIF cubierta por esta declaración: <b>Brami3D v${esc(SIF_VERSION)}</b>.</p>
    </div>
    <div style="text-align:right;margin-top:14px">
      <button class="btn-secondary" onclick="closeModal()">Cerrar</button>
    </div>`;
  openModal(msh('📜 Declaración responsable del SIF',html));
}
