/* Bazaar Mobile — clean connection/storage core.
 * One source of truth for connection routing and local cache.
 * AUTO always prefers a freshly discovered LAN endpoint; Cloud is fallback only.
 */
const DEMO_MODE=new URLSearchParams(location.search).get('demo')==='1'||location.hostname==='mobile-ui-preview-production.up.railway.app';
const DB_NAME='bazaar-mobile-clean-v1';
const DB_VERSION=7;
const $=id=>document.getElementById(id);
const ERROR_REPORT_URL='https://bazaar-error-relay-production.up.railway.app/api/report';
const MOBILE_APP_VERSION='2.1.8-safe-sync';
function getMobileDeviceInfo(){
  let nativeInfo={};
  try{
    const raw=window.AndroidAuth?.getDeviceInfo?.();
    if(raw)nativeInfo=JSON.parse(raw);
  }catch{}
  return {
    manufacturer:String(nativeInfo.manufacturer||'').slice(0,80),
    model:String(nativeInfo.model||'').slice(0,100),
    androidVersion:String(nativeInfo.androidVersion||nativeInfo.android||'').slice(0,40),
    sdk:Number(nativeInfo.sdk)||null,
    architecture:String(nativeInfo.architecture||'').slice(0,40),
    online:navigator.onLine===true
  };
}
const MOBILE_ERROR_QUEUE_KEY='bazaar_error_report_queue_v1';
const MOBILE_ERROR_QUEUE_LIMIT=40;
const MOBILE_ERROR_DEDUPE_MS=60*60*1000;
let mobileErrorFlushBusy=false;
let mobileErrorRetryTimer=null;
const mobileErrorBreadcrumbs=[];
function sanitizeDiagnosticText(value,max=1800){
  return String(value??'')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,' ')
    .replace(/(password|passwd|passcode|authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|secret|bot[_-]?token)\s*[:=]\s*[^\s,;]+/gi,'$1=[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,'Bearer [REDACTED]')
    .replace(/\b\d{8,}:[A-Za-z0-9_-]{20,}\b/g,'[REDACTED_BOT_TOKEN]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,'[REDACTED_EMAIL]')
    .replace(/\b\d{8,}\b/g,'[REDACTED_NUMBER]')
    .slice(0,max);
}
function mobileErrorFingerprint(payload){
  const source=[payload.type,payload.message,(payload.stack||'').split('\n').slice(0,2).join('\n'),payload.context?.section,payload.context?.operation].join('|');
  let hash=2166136261;
  for(let i=0;i<source.length;i++){hash^=source.charCodeAt(i);hash=Math.imul(hash,16777619);}
  return (hash>>>0).toString(16);
}
function readMobileErrorQueue(){
  try{const rows=JSON.parse(localStorage.getItem(MOBILE_ERROR_QUEUE_KEY)||'[]');return Array.isArray(rows)?rows:[];}catch{return [];}
}
function writeMobileErrorQueue(rows){
  try{localStorage.setItem(MOBILE_ERROR_QUEUE_KEY,JSON.stringify(rows.slice(-MOBILE_ERROR_QUEUE_LIMIT)));}catch{}
}
function recordMobileDiagnosticStep(path,method){
  const safePath=String(path||'').split('?')[0]
    .replace(/\/[0-9a-f-]{8,}(?=\/|$)/gi,'/:id')
    .replace(/\/\d+(?=\/|$)/g,'/:id')
    .slice(0,100);
  if(safePath==='/health')return;
  const verb=String(method||'GET').toUpperCase();
  const action=verb==='GET'?'عرض':verb==='POST'?'إضافة/تنفيذ':verb==='DELETE'?'حذف':'تعديل';
  const section=safePath.split('/').filter(Boolean)[0]||'النظام';
  const labels={
    sales:'الفواتير والمبيعات',products:'السلع',customers:'العملاء والديون',
    expenses:'المصاريف',inventory:'المخزون',suppliers:'الموردون',
    returns:'المرتجعات',auth:'المصادقة',catalog:'التصنيفات والوحدات',
    reports:'التقارير',users:'المستخدمون والصلاحيات'
  };
  mobileErrorBreadcrumbs.push({
    at:new Date().toISOString(),
    kind:'step',
    target:(action+' '+(labels[section]||safePath)).slice(0,80),
    screen:String(document.querySelector('[data-screen].active')?.id||document.querySelector('section:not([hidden])[id]')?.id||'').slice(0,60)
  });
  while(mobileErrorBreadcrumbs.length>4)mobileErrorBreadcrumbs.shift();
}
function enqueueMobileErrorReport(payload){
  const rows=readMobileErrorQueue(),now=Date.now(),fingerprint=mobileErrorFingerprint(payload);
  const existing=rows.find(row=>row.fingerprint===fingerprint&&now-Number(row.lastAt||row.createdAt||0)<MOBILE_ERROR_DEDUPE_MS);
  if(existing){existing.count=Math.min(9999,Number(existing.count||1)+1);existing.lastAt=now;writeMobileErrorQueue(rows);return;}
  rows.push({id:uid(),fingerprint,createdAt:now,lastAt:now,count:1,payload});
  writeMobileErrorQueue(rows);
}
async function flushMobileErrorQueue(){
  if(mobileErrorFlushBusy||!navigator.onLine)return;
  mobileErrorFlushBusy=true;
  try{
    let rows=readMobileErrorQueue();
    while(rows.length&&navigator.onLine){
      const item=rows[0];
      const payload={...item.payload,occurrenceCount:item.count,firstSeen:new Date(item.createdAt).toISOString(),lastSeen:new Date(item.lastAt).toISOString()};
      let response;
      try{
        response=await fetch(ERROR_REPORT_URL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),keepalive:true});
      }catch{
        if(!mobileErrorRetryTimer)mobileErrorRetryTimer=setTimeout(()=>{mobileErrorRetryTimer=null;void flushMobileErrorQueue();},60000);
        break;
      }
      if(!response.ok){
        if(!mobileErrorRetryTimer)mobileErrorRetryTimer=setTimeout(()=>{mobileErrorRetryTimer=null;void flushMobileErrorQueue();},60000);
        break;
      }
      rows=rows.filter(row=>row.id!==item.id);
      writeMobileErrorQueue(rows);
      if(rows.length)await new Promise(resolve=>setTimeout(resolve,3200));
    }
  }finally{mobileErrorFlushBusy=false;}
}
function reportMobileError(type,error,context={}){
  try{
    const payload={
      platform:'android',
      appVersion:MOBILE_APP_VERSION,
      deviceInfo:getMobileDeviceInfo(),
      type:String(type||'mobile_error').slice(0,60),
      message:sanitizeDiagnosticText(error?.message||error||'Unknown error',1800),
      stack:sanitizeDiagnosticText(error?.stack||'',2200),
      context:{
        section:sanitizeDiagnosticText(context.section||'',80),
        operation:sanitizeDiagnosticText(context.operation||'',40),
        status:Number.isFinite(Number(context.status))?Number(context.status):null,
        severity:String(context.severity||'error').slice(0,16),
        screen:String(document.querySelector('section:not([hidden])[id]')?.id||'').slice(0,60)
      },
      breadcrumbs:mobileErrorBreadcrumbs.filter(item=>Date.now()-Date.parse(item.at)<=10*60*1000).slice(-4)
    };
    enqueueMobileErrorReport(payload);
    if(type==='window_error'||type==='unhandled_rejection'){
      try{window.AndroidAuth?.recordDiagnosticError?.(payload.type,payload.message,payload.context.section,payload.context.operation);}catch{}
    }
    void flushMobileErrorQueue();
  }catch{}
}
window.addEventListener('error',event=>{
  reportMobileError('window_error',event.error||event.message||'Unknown window error',{severity:'high'});
});
window.addEventListener('unhandledrejection',event=>{
  reportMobileError('unhandled_rejection',event.reason,{severity:'high'});
});

const API_KEY='bazaar_api_url';
const CLOUD_API_KEY='bazaar_cloud_api_url';
const LOCAL_API_KEY='bazaar_local_api_url';
const WIFI_API_KEY='bazaar_wifi_api_url';
const TOKEN_KEY='bazaar_api_token';
const DEVICE_KEY='bazaar_device_id';
const CONNECTION_MODE_KEY='bazaar_connection_mode';
const MOBILE_MODULE_VISIBILITY_KEY='bazaar_mobile_module_visibility_v1';
const MOBILE_MODULES=Object.freeze([
  ['sale','saleScreen','showSaleModule'],
  ['connection','connectionScreen','showConnectionModule'],
  ['inventory','inventoryScreen','showInventoryModule'],
  ['customers','customersScreen','showCustomersModule'],
  ['salesManagement','salesManagementScreen','showSalesManagementModule'],
  ['expenses','expensesScreen','showExpensesModule'],
  ['reports','reportsScreen','showReportsModule'],
  ['movements','inventoryMovementsScreen','showMovementsModule'],
  ['inventoryHistory','inventoryHistoryScreen','showInventoryHistoryModule'],
  ['catalog','catalogScreen','showCatalogModule'],
  ['settings','settingsScreen','showSettingsModule'],
  ['users','usersScreen','showUsersModule'],
  ['zakat','zakatScreen','showZakatModule'],
  ['stocktake','stocktakeScreen','showStocktakeModule'],
  ['suppliers','suppliersScreen','showSuppliersModule'],
]);
const MOBILE_MODULE_DEFAULTS=Object.freeze(Object.fromEntries(MOBILE_MODULES.map(([key])=>[key,true])));
function mobileModuleVisibility(){
  try{
    const saved=JSON.parse(localStorage.getItem(MOBILE_MODULE_VISIBILITY_KEY)||'{}');
    return Object.fromEntries(MOBILE_MODULES.map(([key])=>[key,saved[key]!==false]));
  }catch{return {...MOBILE_MODULE_DEFAULTS}}
}
function saveMobileModuleVisibility(next){
  const clean=Object.fromEntries(MOBILE_MODULES.map(([key])=>[key,next[key]!==false]));
  localStorage.setItem(MOBILE_MODULE_VISIBILITY_KEY,JSON.stringify(clean));
  applyMobileModuleVisibility();
}
function mobileModuleEnabledForScreen(screenId){
  const entry=MOBILE_MODULES.find(([,id])=>id===screenId);
  return !entry||mobileModuleVisibility()[entry[0]]!==false;
}
function applyMobileModuleVisibility(){
  const visible=mobileModuleVisibility();
  for(const [key,screenId] of MOBILE_MODULES){
    document.querySelectorAll('[data-tab="'+screenId+'"]').forEach(el=>{el.hidden=!visible[key]});
  }
  const movementButton=$('moreMovementsBtn');
  if(movementButton){
    const card=movementButton.closest('.moduleCard')||movementButton;
    card.hidden=!visible.movements;
  }
  for(const [key,,inputId] of MOBILE_MODULES){
    const input=$(inputId);
    if(input)input.checked=visible[key];
  }
}
function initMobileModuleVisibilityControls(){
  applyMobileModuleVisibility();
  for(const [key,,inputId] of MOBILE_MODULES){
    const input=$(inputId);
    if(input)input.onchange=()=>{
      const next=mobileModuleVisibility();
      next[key]=!!input.checked;
      saveMobileModuleVisibility(next);
      const status=$('mobileModulesStatus');
      if(status)status.textContent='تم حفظ تفضيلات واجهة هذا الهاتف.';
    };
  }
  const reset=$('resetMobileModulesBtn');
  if(reset)reset.onclick=()=>{
    saveMobileModuleVisibility({...MOBILE_MODULE_DEFAULTS});
    const status=$('mobileModulesStatus');
    if(status)status.textContent='تمت استعادة إظهار جميع الأقسام.';
  };
}

const MOBILE_CONFIG=window.__BAZAAR_MOBILE_CONFIG__||{};

const normalizeApi=value=>{
  let v=String(value||'').trim().replace(/\/+$/,'');
  if(v && !v.endsWith('/api') && /\/api$/i.test(v)) v=v.replace(/\/api$/i,'/api');
  return v;
};
const apiBase=value=>{
  const v=normalizeApi(value);
  return v && v.endsWith('/api') ? v : (v ? `${v}/api` : '');
};
const connectionMode=()=>'cloud';
const SUPABASE_RELAY_API_BASE='https://sfkexloenuyjkofkrktl.supabase.co/functions/v1/payzina-sync-relay/api';
const configuredCloudApi=()=>SUPABASE_RELAY_API_BASE;
const uniqueCandidates=list=>[...new Set((list||[]).map(apiBase).filter(Boolean))];

const connectionLabel=base=>normalizeApi(base)===configuredCloudApi()?'سحابي':'غير متصل';
const localLabel=()=> 'سحابي';
const apiCandidates=()=>uniqueCandidates([configuredCloudApi()]);

const money=v=>{
  const n=Number(v||0);
  return Number.isFinite(n)?n.toFixed(2):'0.00';
};
const uid=()=>crypto.randomUUID?crypto.randomUUID():'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.random()*16|0;return(c==='x'?r:(r&3|8)).toString(16)});
const deviceId=()=>{
  let v=localStorage.getItem(DEVICE_KEY);
  if(!v){v=uid();localStorage.setItem(DEVICE_KEY,v)}
  return v;
};

let state={
  products:[],customers:[],sales:[],debtors:[],expenses:[],favorites:[],
  permissions:[],cash:null,user:null,
  online:false,connection:'غير متصل'
};
const can=code=>Array.isArray(state.permissions)&&state.permissions.includes(code);

let activeApiBase='';
let connectionFailureCount=0;
const CONNECTION_FAILURE_LIMIT=3;

const bazaarConnected=()=>{
  return state.online===true && !!activeApiBase;
};

const noteConnectionFailure=(reason='connection-failed')=>{
  connectionFailureCount++;
  if(connectionFailureCount>=CONNECTION_FAILURE_LIMIT){
    activeApiBase='';
    setConnection('غير متصل',false,reason);
  }
};

const noteConnectionSuccess=()=>{
  connectionFailureCount=0;
};

let bootstrapBusy=false;
// Identifies the cloud snapshot already applied by this page.
let lastSnapshotKey='',lastFullDownloadAt=0;
// The server copy this session holds, untouched by local edits. Later downloads
// carry only the rows that changed since its version.
let snapshotBase=null;
let recoveryBusy=null;
let statusTimer=null;
let lastConnectionLabel='';

function setConnection(connection,online=true,reason='state-change'){
  const nextOnline=!!online;
  if(state.connection===connection && state.online===nextOnline) return;
  console.log('[BAZAAR-CONNECTION]',{from:{connection:state.connection,online:state.online},to:{connection,online:nextOnline},reason,at:new Date().toISOString()});
  state.connection=connection;
  state.online=nextOnline;
  renderOnline?.();
}

function token(){
  if(DEMO_MODE)return 'demo-preview-session';
  // On Android, keep the bearer token in native memory/Keystore-backed storage;
  // never persist it in WebView localStorage.
  if(window.AndroidAuth?.getToken){
    try{
      // Purge any plaintext bearer token written by older app versions.
      localStorage.removeItem(TOKEN_KEY);
      return String(window.AndroidAuth.getToken()||'').trim();
    }catch{return ''}
  }
  return localStorage.getItem(TOKEN_KEY)||'';
}

// Register Android FCM tokens directly with Supabase. The access token is the
// existing short-lived mobile-sync-relay session token; no Firebase secret is shipped.
const SUPABASE_FCM_FUNCTION_URL='https://sfkexloenuyjkofkrktl.supabase.co/functions/v1/payzina-fcm';
window.__bazaarFcmToken = async function(fcmToken){
  const accessToken=token();
  if(!fcmToken || !accessToken || DEMO_MODE) return;
  try {
    const requestBody=JSON.stringify({action:'register',token:String(fcmToken)});
    const response=await fetch(SUPABASE_FCM_FUNCTION_URL,{
      method:'POST',
      headers:(()=>{
        const headers={'Content-Type':'application/json','Authorization':`Bearer ${accessToken}`};
        if(window.AndroidAuth?.signRequest){
          const fcmUrl=new URL(SUPABASE_FCM_FUNCTION_URL);
          const signed=window.AndroidAuth.signRequest('POST',fcmUrl.pathname+fcmUrl.search,requestBody);
          if(!signed)throw new Error('تعذر توقيع طلب تسجيل الإشعارات.');
          Object.assign(headers,JSON.parse(signed));
        }
        return headers;
      })(),
      body:requestBody
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok || result?.ok!==true) throw new Error(result?.error||`HTTP ${response.status}`);
  } catch(error) {
    console.warn('[BAZAAR-FCM] Token registration deferred:',error?.message||error);
  }
};
function requestFcmRegistration(){
  try { if(window.AndroidAuth?.getFcmToken) window.AndroidAuth.getFcmToken(); } catch(error){ console.warn('[BAZAAR-FCM] Token request failed:',error); }
}
function setStatus(msg,kind='info',options={}){
  const el=$('status'); if(!el)return;
  clearTimeout(statusTimer);
  el.textContent=msg;
  el.dataset.kind=kind;
  el.classList.toggle('actionStatus',!!options.action||kind==='ok');
  if(options.autoHide!==false&&(options.action||kind==='ok')){
    statusTimer=setTimeout(()=>{el.textContent='';el.dataset.kind='';el.classList.remove('actionStatus')},1800);
  }
}

// Local file handling: exports are saved through Android's document picker or shared
// through the Android share sheet. No file is uploaded to a file-hosting server.
let pendingMobileExport=null;
let fileActionsDialog=null;
function ensureFileActionsDialog(){
  if(fileActionsDialog)return fileActionsDialog;
  const overlay=document.createElement('div');overlay.className='fileActionsOverlay';overlay.hidden=true;
  overlay.innerHTML=`<section class="fileActionsDialog" role="dialog" aria-modal="true" aria-labelledby="fileActionsTitle"><h3 id="fileActionsTitle">ماذا تريد أن تفعل بالملف؟</h3><p id="fileActionsName" class="subtle"></p><div class="fileActionsButtons"><button type="button" class="primary" data-file-action="save">حفظ كملف Excel</button><button type="button" class="secondaryAction" data-file-action="share">مشاركة ملف</button><button type="button" class="smallAction" data-file-action="cancel">إلغاء</button></div></section>`;
  overlay.addEventListener('click',event=>{
    if(event.target===overlay){pendingMobileExport=null;overlay.hidden=true;return;}
    const action=event.target.closest('[data-file-action]')?.dataset.fileAction;
    if(action==='save')void savePendingMobileExport();
    else if(action==='share')void sharePendingMobileExport();
    else if(action==='cancel'){pendingMobileExport=null;overlay.hidden=true;}
  });
  document.body.append(overlay);fileActionsDialog=overlay;return overlay;
}
// Lightweight XLSX writer (OOXML + ZIP store) so exports work offline in WebView
// without a CDN, server upload, or an additional JavaScript dependency.
const XLSX_MIME_MOBILE='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
function csvParseMobile(text){
  text=String(text||'').replace(/^\uFEFF/,'');
  const first=text.split(/\r?\n/,1)[0]||'';
  const countDelimiter=delimiter=>{let n=0,quoted=false;for(let i=0;i<first.length;i++){if(first[i]==='"'){if(quoted&&first[i+1]==='"'){i++;continue;}quoted=!quoted;}else if(first[i]===delimiter&&!quoted)n++;}return n;};
  const delimiter=countDelimiter(';')>=countDelimiter(',')?';':',';
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='"'){
      if(quoted&&text[i+1]==='"'){cell+='"';i++;}
      else quoted=!quoted;
    }else if(ch===delimiter&&!quoted){row.push(cell);cell='';}
    else if((ch==='\n'||ch==='\r')&&!quoted){if(ch==='\r'&&text[i+1]==='\n')i++;row.push(cell);cell='';if(row.some(v=>v!==''))rows.push(row);row=[];}
    else cell+=ch;
  }
  if(cell!==''||row.length){row.push(cell);if(row.some(v=>v!==''))rows.push(row);}
  return rows;
}
function xlsxXmlEscapeMobile(value){return String(value??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');}
function xlsxColumnNameMobile(index){let n=index+1,out='';while(n){const r=(n-1)%26;out=String.fromCharCode(65+r)+out;n=Math.floor((n-1)/26);}return out;}
function xlsxCrc32Mobile(bytes){let crc=0xffffffff;for(let i=0;i<bytes.length;i++){crc^=bytes[i];for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function xlsxZipStoreMobile(files){
  const enc=new TextEncoder(),local=[],central=[];let offset=0;
  const u16=(v)=>[v&255,(v>>>8)&255],u32=(v)=>[v&255,(v>>>8)&255,(v>>>16)&255,(v>>>24)&255];
  const now=new Date(),dosTime=(now.getHours()<<11)|(now.getMinutes()<<5)|Math.floor(now.getSeconds()/2),dosDate=((Math.max(1980,now.getFullYear())-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
  for(const file of files){
    const name=enc.encode(file.name),data=enc.encode(file.data),crc=xlsxCrc32Mobile(data),localOffset=offset;
    const lh=new Uint8Array([0x50,0x4b,0x03,0x04,...u16(20),...u16(0x0800),...u16(0),...u16(dosTime),...u16(dosDate),...u32(crc),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0)]);
    local.push(lh,name,data);offset+=lh.length+name.length+data.length;
    const ch=new Uint8Array([0x50,0x4b,0x01,0x02,...u16(20),...u16(20),...u16(0x0800),...u16(0),...u16(dosTime),...u16(dosDate),...u32(crc),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...u16(0),...u16(0),...u16(0),...u32(0),...u32(localOffset)]);
    central.push(ch,name);
  }
  const centralSize=central.reduce((n,x)=>n+x.length,0),entryCount=files.length;
  const end=new Uint8Array([0x50,0x4b,0x05,0x06,...u16(0),...u16(0),...u16(entryCount),...u16(entryCount),...u32(centralSize),...u32(offset),...u16(0)]);
  return new Blob([...local,...central,end],{type:XLSX_MIME_MOBILE});
}
function csvRowsToXlsxMobile(rows){
  const maxCols=Math.max(1,...rows.map(r=>r.length)),lastCol=xlsxColumnNameMobile(maxCols-1),lastRow=Math.max(1,rows.length);
  const textHeader=/باركود|هاتف|موبايل|تاريخ|date|barcode|phone|username|اسم المستخدم/i;
  // Reports may start with title/summary rows before the actual table header.
  // Scan early rows per column so barcodes, dates and phone values remain text.
  const textColumns=Array.from({length:maxCols},(_,c)=>textHeader.test(rows.slice(0,Math.min(rows.length,30)).map(row=>String(row[c]||'')).join(' ')));
  const widths=Array.from({length:maxCols},(_,c)=>{const h=String(rows[0]?.[c]||'');let w=Math.max(12,Math.min(34,h.length+3));for(let r=1;r<Math.min(rows.length,80);r++)w=Math.max(w,Math.min(34,String(rows[r]?.[c]||'').length+2));return w;});
  let sheetRows='';
  rows.forEach((row,r)=>{
    let cells='';for(let c=0;c<maxCols;c++){
      const raw=String(row[c]??''),ref=xlsxColumnNameMobile(c)+(r+1);
      if(r===0){cells+=`<c r="${ref}" s="1" t="inlineStr"><is><t xml:space="preserve">${xlsxXmlEscapeMobile(raw)}</t></is></c>`;continue;}
      const numeric=!textColumns[c]&&raw.trim()!==''&&/^-?\d+(?:\.\d+)?$/.test(raw.trim());
      if(numeric)cells+=`<c r="${ref}" s="2"><v>${Number(raw.trim())}</v></c>`;
      else cells+=`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xlsxXmlEscapeMobile(raw)}</t></is></c>`;
    }
    sheetRows+=`<row r="${r+1}">${cells}</row>`;
  });
  const cols=widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('');
  const sheet=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="A1:${lastCol}${lastRow}"/><sheetViews><sheetView workbookViewId="0" rightToLeft="1"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>${cols}</cols><sheetData>${sheetRows}</sheetData>${rows.length>1?`<autoFilter ref="A1:${lastCol}${lastRow}"/>`:''}<pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.2" footer="0.2"/></worksheet>`;
  const contentTypes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
  const rootRels=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  const workbook=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="تقرير" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029"/></workbook>`;
  const workbookRels=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00;[Red]-#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Arial"/><family val="2"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Arial"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF24476B"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFD9E2F3"/></left><right style="thin"><color rgb="FFD9E2F3"/></right><top style="thin"><color rgb="FFD9E2F3"/></top><bottom style="thin"><color rgb="FFD9E2F3"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const now=new Date().toISOString();
  const core=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>Bazaar</dc:creator><cp:lastModifiedBy>Bazaar</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
  const app=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Bazaar</Application></Properties>`;
  return xlsxZipStoreMobile([{name:'[Content_Types].xml',data:contentTypes},{name:'_rels/.rels',data:rootRels},{name:'xl/workbook.xml',data:workbook},{name:'xl/_rels/workbook.xml.rels',data:workbookRels},{name:'xl/styles.xml',data:styles},{name:'xl/worksheets/sheet1.xml',data:sheet},{name:'docProps/core.xml',data:core},{name:'docProps/app.xml',data:app}]);
}
async function convertCsvExportToXlsxMobile(blob,fileName){
  const rows=csvParseMobile(await blob.text());if(!rows.length)throw new Error('لا توجد بيانات في الملف لإنشاء Excel.');
  const xlsx=csvRowsToXlsxMobile(rows),name=String(fileName||'تقرير.xlsx').replace(/\.csv$/i,'')+'.xlsx';
  return {blob:xlsx,fileName:name,csvBlob:blob,csvFileName:String(fileName||'تقرير.csv').replace(/\.xlsx$/i,'').replace(/\.csv$/i,'')+'.csv'};
}
function deliverFileMobile(blob,fileName){
  if(!(blob instanceof Blob))return setStatus('تعذر تجهيز الملف.','error');
  const originalName=String(fileName||'تقرير.csv');
  if(/\.csv$/i.test(originalName)||/text\/csv/i.test(blob.type)){
    setStatus('جاري تجهيز ملف Excel بصيغة XLSX…','info');
    void convertCsvExportToXlsxMobile(blob,originalName).then(item=>{
      pendingMobileExport=item;const dialog=ensureFileActionsDialog();
      const name=dialog.querySelector('#fileActionsName');if(name)name.textContent=item.fileName;
      dialog.hidden=false;setStatus('تم تجهيز ملف Excel بصيغة XLSX.','ok',{action:true});
    }).catch(error=>setStatus(error?.message||'تعذر إنشاء ملف Excel.','error'));
    return;
  }
  pendingMobileExport={blob,fileName:originalName};
  const dialog=ensureFileActionsDialog();
  const name=dialog.querySelector('#fileActionsName');if(name)name.textContent=pendingMobileExport.fileName;
  dialog.hidden=false;
}
function blobToBase64Mobile(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>{const value=String(reader.result||'');const comma=value.indexOf(',');resolve(comma>=0?value.slice(comma+1):'');};reader.onerror=()=>reject(reader.error||new Error('تعذرت قراءة الملف'));reader.readAsDataURL(blob);
  });
}
function fallbackDownloadMobile(blob,fileName){
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=fileName;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
  setStatus('بدأ تنزيل الملف. تحقق من مجلد التنزيلات في جهازك.','ok',{action:true});
}
async function savePendingMobileExport(){
  const item=pendingMobileExport;if(!item)return;
  const dialog=ensureFileActionsDialog();
  try{
    if(item.blob.size>20*1024*1024)throw new Error('حجم الملف يتجاوز 20 ميغابايت؛ قلّص الفترة أو عدد النتائج ثم أعد التصدير.');
    if(window.AndroidAuth?.saveFile){
      const base64=await blobToBase64Mobile(item.blob);
      const accepted=window.AndroidAuth.saveFile(item.fileName,item.blob.type||'application/octet-stream',base64);
      if(!accepted)throw new Error('تعذر فتح نافذة حفظ الملف. قد يكون الملف أكبر من الحد المسموح.');
      dialog.hidden=true;pendingMobileExport=null;setStatus('اختر مجلداً واسم الملف في نافذة الحفظ.','info');
    }else{
      dialog.hidden=true;pendingMobileExport=null;fallbackDownloadMobile(item.blob,item.fileName);
    }
  }catch(error){setStatus(error.message||'تعذر حفظ الملف.','error');}
}
async function savePendingMobileCsv(){
  const item=pendingMobileExport;if(!item?.csvBlob)return setStatus('لا توجد نسخة CSV لهذا التصدير.','warn');
  const dialog=ensureFileActionsDialog();
  try{
    if(item.csvBlob.size>20*1024*1024)throw new Error('حجم الملف يتجاوز 20 ميغابايت.');
    if(window.AndroidAuth?.saveFile){
      const base64=await blobToBase64Mobile(item.csvBlob);
      const accepted=window.AndroidAuth.saveFile(item.csvFileName||'export.csv','text/csv;charset=utf-8',base64);
      if(!accepted)throw new Error('تعذر فتح نافذة حفظ CSV.');
      dialog.hidden=true;pendingMobileExport=null;setStatus('اختر مكان حفظ نسخة CSV.','info');
    }else{
      dialog.hidden=true;pendingMobileExport=null;fallbackDownloadMobile(item.csvBlob,item.csvFileName||'export.csv');
    }
  }catch(error){setStatus(error.message||'تعذر حفظ نسخة CSV.','error');}
}
async function sharePendingMobileExport(){
  const item=pendingMobileExport;if(!item)return;
  const dialog=ensureFileActionsDialog();
  try{
    if(item.blob.size>20*1024*1024)throw new Error('حجم الملف يتجاوز 20 ميغابايت؛ قلّص الفترة أو عدد النتائج ثم أعد التصدير.');
    if(window.AndroidAuth?.shareFile){
      const base64=await blobToBase64Mobile(item.blob);
      const accepted=window.AndroidAuth.shareFile(item.fileName,item.blob.type||'application/octet-stream',base64);
      if(!accepted)throw new Error('تعذرت مشاركة الملف. قد يكون حجمه أكبر من الحد المسموح.');
      dialog.hidden=true;pendingMobileExport=null;
    }else if(navigator.share&&typeof File!=='undefined'){
      const file=new File([item.blob],item.fileName,{type:item.blob.type||'application/octet-stream'});
      if(navigator.canShare?.({files:[file]})){await navigator.share({files:[file],title:item.fileName});dialog.hidden=true;pendingMobileExport=null;setStatus('تم فتح مشاركة الملف.','ok',{action:true});}
      else{dialog.hidden=true;pendingMobileExport=null;fallbackDownloadMobile(item.blob,item.fileName);}
    }else{dialog.hidden=true;pendingMobileExport=null;fallbackDownloadMobile(item.blob,item.fileName);}
  }catch(error){if(error?.name!=='AbortError')setStatus(error.message||'تعذرت مشاركة الملف.','error');}
}
window.__nativeFileSaved=(success,message)=>setStatus(message|| (success?'تم حفظ الملف على الهاتف.':'لم يتم حفظ الملف.'),success?'ok':'warn',{action:!!success,autoHide:!success});
window.__nativeFileShared=(success,message)=>setStatus(message|| (success?'تم فتح قائمة مشاركة الملف.':'تعذرت مشاركة الملف.'),success?'ok':'error',{action:!!success});
const IN_APP_NOTIFICATIONS_KEY='bazaar_in_app_notifications_v1';
function readInAppNotifications(){
  try{const rows=JSON.parse(localStorage.getItem(IN_APP_NOTIFICATIONS_KEY)||'[]');return Array.isArray(rows)?rows:[]}catch{return []}
}
function writeInAppNotifications(rows){
  try{localStorage.setItem(IN_APP_NOTIFICATIONS_KEY,JSON.stringify(rows.slice(0,300)))}catch{}
  updateNotificationBell();
}
function escapeNotificationText(value){
  return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function addInAppNotification(title,message,eventId=''){
  const rows=readInAppNotifications();
  const key=String(eventId||'').trim();
  if(key&&rows.some(x=>x.eventId===key))return false;
  if(!key&&rows.some(x=>x.title===String(title||'')&&x.message===String(message||'')&&Date.now()-Number(x.createdAt||0)<5000))return false;
  rows.unshift({id:`${Date.now()}-${Math.random().toString(36).slice(2,8)}`,eventId:key,title:String(title||'إشعار'),message:String(message||''),createdAt:Date.now(),read:false});
  writeInAppNotifications(rows);
  return true;
}
function updateNotificationBell(){
  const btn=$('notificationsBtn');if(!btn)return;
  const unread=readInAppNotifications().filter(x=>!x.read).length;
  btn.dataset.unread=String(unread);
  btn.setAttribute('aria-label',unread?`الإشعارات، ${unread} غير مقروء`:'الإشعارات');
  btn.title=unread?`${unread} إشعار غير مقروء`:'الإشعارات';
}
function renderInAppNotifications(){
  const host=$('notificationList');if(!host)return;
  const rows=readInAppNotifications();
  const count=$('notificationUnreadCount');
  if(count)count.textContent=String(rows.filter(x=>!x.read).length);
  host.replaceChildren();
  if(!rows.length){const empty=document.createElement('div');empty.className='notificationEmpty';empty.textContent='لا توجد إشعارات حتى الآن';host.appendChild(empty);return;}
  for(const item of rows){
    const card=document.createElement('article');card.className='notificationItem'+(item.read?' read':'');
    const head=document.createElement('div');head.className='notificationItemHead';
    const title=document.createElement('strong');title.textContent=item.title||'إشعار';
    const date=document.createElement('time');date.textContent=new Date(item.createdAt).toLocaleString('ar-DZ');
    head.append(title,date);
    if(!item.read){
      const mark=document.createElement('button');mark.type='button';mark.className='notificationReadBtn';mark.textContent='مقروء';
      mark.setAttribute('aria-label','تحديد الإشعار كمقروء');
      mark.addEventListener('click',()=>{const all=readInAppNotifications();const found=all.find(x=>x.id===item.id);if(found)found.read=true;writeInAppNotifications(all);renderInAppNotifications();});
      head.appendChild(mark);
    }
    const body=document.createElement('p');body.textContent=item.message||'';
    card.append(head,body);host.appendChild(card);
  }
}
function openInAppNotifications(){
  const modal=$('notificationsPanel');if(!modal)return;
  renderInAppNotifications();modal.hidden=false;modal.setAttribute('aria-hidden','false');
}
function closeInAppNotifications(){
  const modal=$('notificationsPanel');if(!modal)return;
  modal.hidden=true;modal.setAttribute('aria-hidden','true');
}
function notifyNative(title,message,eventId=''){
  const added=addInAppNotification(title,message,eventId);
  if(!added)return false;
  try{window.AndroidAuth?.showNotification?.(String(title||''),String(message||''))}catch{}
  return true;
}

const SALE_NOTIFICATIONS_KEY='bazaar_sale_notifications_enabled';
function saleNotificationsEnabled(){return localStorage.getItem(SALE_NOTIFICATIONS_KEY)==='1'}
function notifyNewMobileSale(sale){
  // Remote changes from the computer must notify independently of the
  // optional local notification toggle. Android permission is still enforced
  // by the native bridge.
  if(!sale||sale.status==='cancelled')return;
  const invoice=String(sale.invoice_number||sale.invoiceNumber||sale.id||'').trim();
  const total=Number(sale.total??sale.grand_total??sale.amount??0);
  const body=[invoice?`فاتورة ${invoice}`:'عملية بيع جديدة',`المبلغ: ${money(total)} دج`].join(' — ');
  notifyNative('تم تسجيل عملية بيع جديدة',body,`sale:${sale.id||invoice}`);
}
function productNotificationFingerprint(product){
  if(!product)return '';
  return JSON.stringify({
    name:product.name??product.product_name??'',
    sku:product.sku??product.barcode??'',
    sale_price:product.sale_price??product.price??null,
    purchase_price:product.purchase_price??null,
    stock:product.stock??product.quantity??product.current_stock??null,
    active:product.active??true
  });
}
function notifyProductChange(product,isNew){
  // Notify for computer-originated product changes while the app is active.
  // The native Android bridge handles notification permission.
  if(!product||product.active===false)return;
  const name=String(product.name||product.product_name||'منتج').trim();
  notifyNative(isNew?'تمت إضافة منتج جديد':'تم تعديل منتج',name,`product:${product.id||product.sku||name}:${isNew?'new':productNotificationFingerprint(product)}`);
}

const AZERTY_BARCODE_MAP={"&":"1","é":"2","\"":"3","'":"4","(":"5","-":"6","è":"7","_":"8","ç":"9","à":"0"};
const normalizeScannerValue=value=>String(value??'')
  .replace(/[٠-٩]/g,ch=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)))
  .replace(/[۰-۹]/g,ch=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch)))
  .replace(/[&é"'(-è_çà]/g,ch=>AZERTY_BARCODE_MAP[ch]||ch)
  .replace(/\s+/g,'').replace(/[^0-9]/g,'');
const nativeInputValueSetter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
let barcodeScannerTarget='pos';
let barcodeScannerKeyBuffer='';
let barcodeScannerKeyTimer=null;
function normalizeScannerKey(ch){
  if(/[0-9]/.test(ch))return ch;
  if(/[٠-٩]/.test(ch))return String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch));
  if(/[۰-۹]/.test(ch))return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch));
  return AZERTY_BARCODE_MAP[ch]||'';
}
function installScannerKeyNormalization(){
  document.addEventListener('keydown',e=>{
    const el=e.target;
    if(!(el instanceof HTMLInputElement)||el.id!=='productBarcode')return;
    if(e.key==='Enter'){barcodeScannerKeyBuffer='';return}
    if(e.key.length!==1)return;
    const n=normalizeScannerKey(e.key); if(!n)return;
    const start=el.selectionStart??el.value.length,end=el.selectionEnd??el.value.length;
    const next=el.value.slice(0,start)+n+el.value.slice(end);
    if(next!==el.value){
      e.preventDefault();
      if(nativeInputValueSetter)nativeInputValueSetter.call(el,next);else el.value=next;
      el.setSelectionRange(start+1,start+1);
      el.dispatchEvent(new Event('input',{bubbles:true}));
    }
  },true);
}
function fixScannerInput(id){
  const el=$(id); if(!el)return;
  el.addEventListener('input',()=>{
    const value=String(el.value??'');
    if(!/[&é"'(-è_çà٠-٩۰-۹]/.test(value))return;
    const normalized=normalizeScannerValue(value);
    if(normalized===value)return;
    if(nativeInputValueSetter)nativeInputValueSetter.call(el,normalized);else el.value=normalized;
    el.dispatchEvent(new Event('input',{bubbles:true}));
  },true);
}

/* IndexedDB: fresh schema, explicit keys, and defensive writes.
 * This avoids the old object-store keyPath mismatch and the
 * "key path did not yield a value" error.
 */
const DB_STORES=['queue','products','customers','sales','debtors','expenses','favorites','meta','catalog','settings','inventoryMovements','inventoryHistory','relayInbox','customerPayments','returns','payments','cashSessions','cashMovements','suppliers','supplierDebts','supplierPayments','saleRevisions','productBarcodes','snapshotBase','relayPendingOps'];
let dbPromise=null;
let offlineDataCryptoFailure=false;
const encryptedStoreNames=new Set(DB_STORES);
const idbRequestResultDescriptor=Object.getOwnPropertyDescriptor(IDBRequest.prototype,'result');
const nativeObjectStorePut=IDBObjectStore.prototype.put;
const nativeObjectStoreAdd=IDBObjectStore.prototype.add;

function encryptOfflineRecord(storeName,record){
  if(offlineDataCryptoFailure)throw new Error('Offline data integrity check failed; refusing further IndexedDB access.');
  if(!record||typeof record!=='object'||Array.isArray(record)||record.id===undefined||record.id===null)
    throw new Error('Offline record has no stable key.');
  if(record.__bazaar_encrypted_v1===true)return record;
  const bridge=window.AndroidAuth;
  if(!bridge||typeof bridge.encryptOfflineRecord!=='function')
    throw new Error('Android Keystore encryption is unavailable; refusing plaintext IndexedDB write.');
  const id=String(record.id);
  const ciphertext=bridge.encryptOfflineRecord(String(storeName),id,JSON.stringify(record));
  if(typeof ciphertext!=='string'||!ciphertext.startsWith('v2.'))
    throw new Error('Android Keystore encryption failed; refusing plaintext IndexedDB write.');
  return {id,__bazaar_encrypted_v1:true,payload:ciphertext};
}
function decryptOfflineRecord(storeName,record,transaction){
  if(!record||typeof record!=='object'||record.__bazaar_encrypted_v1!==true)return record;
  const bridge=window.AndroidAuth;
  try{
    if(!bridge||typeof bridge.decryptOfflineRecord!=='function')throw new Error('Offline decryption bridge unavailable.');
    const plaintext=bridge.decryptOfflineRecord(String(storeName),String(record.id),String(record.payload||''));
    if(typeof plaintext!=='string'||!plaintext)throw new Error('Offline record decryption failed.');
    const value=JSON.parse(plaintext);
    if(!value||typeof value!=='object'||String(value.id)!==String(record.id))throw new Error('Offline record identity mismatch.');
    return value;
  }catch(error){
    offlineDataCryptoFailure=true;
    try{transaction?.abort?.()}catch{}
    return null;
  }
}

// Keep the IndexedDB API shape intact for the existing transactional relay applier:
// encryption/decryption happens synchronously through the native Keystore bridge.
IDBObjectStore.prototype.put=function(value,key){
  if(encryptedStoreNames.has(this.name))value=encryptOfflineRecord(this.name,value);
  return key===undefined?nativeObjectStorePut.call(this,value):nativeObjectStorePut.call(this,value,key);
};
IDBObjectStore.prototype.add=function(value,key){
  if(encryptedStoreNames.has(this.name))value=encryptOfflineRecord(this.name,value);
  return key===undefined?nativeObjectStoreAdd.call(this,value):nativeObjectStoreAdd.call(this,value,key);
};
Object.defineProperty(IDBRequest.prototype,'result',{
  configurable:true,
  enumerable:idbRequestResultDescriptor.enumerable,
  get(){
    const value=idbRequestResultDescriptor.get.call(this);
    const source=this.source;
    const storeName=source?.name||source?.objectStore?.name;
    if(!storeName||!encryptedStoreNames.has(storeName))return value;
    if(Array.isArray(value))return value.map(row=>decryptOfflineRecord(storeName,row,this.transaction));
    return decryptOfflineRecord(storeName,value,this.transaction);
  }
});

function idbRequestValue(request){
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error||new Error('IndexedDB read failed.'));
  });
}
function idbTransactionDone(tx){
  return new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error||new Error('IndexedDB migration aborted.'));
    tx.onerror=()=>reject(tx.error||new Error('IndexedDB migration failed.'));
  });
}
async function migrateLegacyOfflineRecords(db){
  if(DEMO_MODE)return;
  offlineDataCryptoFailure=false;
  const marker=await idbRequestValue(db.transaction('meta','readonly').objectStore('meta').get('offline-encryption-v1'));
  if(offlineDataCryptoFailure)throw new Error('Encrypted offline data could not be opened. Local data was left untouched.');
  if(marker?.version===1)return;
  for(const name of DB_STORES){
    const readTx=db.transaction(name,'readonly');
    const request=readTx.objectStore(name).getAll();
    const rows=await idbRequestValue(request);
    if(offlineDataCryptoFailure)throw new Error('Encrypted offline data could not be opened. Local data was left untouched.');
    const rawRows=idbRequestResultDescriptor.get.call(request)||[];
    const legacyRows=rawRows.filter(row=>row&&row.__bazaar_encrypted_v1!==true);
    if(!legacyRows.length)continue;
    const writeTx=db.transaction(name,'readwrite');
    const store=writeTx.objectStore(name);
    for(const row of legacyRows)store.put(row);
    await idbTransactionDone(writeTx);
  }
  const markerTx=db.transaction('meta','readwrite');
  markerTx.objectStore('meta').put({id:'offline-encryption-v1',version:1});
  await idbTransactionDone(markerTx);
}
function openDB(){
  if(dbPromise)return dbPromise;
  dbPromise=new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB_NAME,DB_VERSION);
    request.onupgradeneeded=()=>{
      const db=request.result;
      for(const name of DB_STORES){
        if(!db.objectStoreNames.contains(name))db.createObjectStore(name,{keyPath:'id'});
      }
    };
    request.onsuccess=()=>{
      const opened=request.result;
      migrateLegacyOfflineRecords(opened).then(()=>resolve(opened)).catch(error=>{
        opened.close();dbPromise=null;reject(error);
      });
    };
    request.onerror=()=>{dbPromise=null;reject(request.error)};
  });
  return dbPromise;
}
function recordWithKey(value){
  if(value&&typeof value==='object'&&!Array.isArray(value)){
    if(value.id!==undefined&&value.id!==null&&String(value.id)!=='')return value;
    return {...value,id:uid()};
  }
  return {id:uid(),value};
}
async function put(store,value){
  if(DEMO_MODE)return;
  const db=await openDB();
  const record=recordWithKey(value);
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,'readwrite');
    tx.objectStore(store).put(record);
    tx.oncomplete=resolve;
    tx.onerror=()=>reject(tx.error||new Error(`IndexedDB write failed: ${store}`));
    tx.onabort=()=>reject(tx.error||new Error(`IndexedDB transaction aborted: ${store}`));
  });
}
async function clear(store){
  if(DEMO_MODE)return;
  if(offlineDataCryptoFailure)throw new Error('Offline data integrity check failed; refusing IndexedDB clear.');
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,'readwrite');tx.objectStore(store).clear();
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
}
async function all(store){
  if(DEMO_MODE)return [];
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const request=db.transaction(store,'readonly').objectStore(store).getAll();
    request.onsuccess=()=>{
      if(offlineDataCryptoFailure)return reject(new Error('Offline data could not be authenticated; records were not returned.'));
      resolve(request.result||[]);
    };
    request.onerror=()=>reject(request.error);
  });
}
async function del(store,id){
  if(DEMO_MODE)return;
  if(offlineDataCryptoFailure)throw new Error('Offline data integrity check failed; refusing IndexedDB delete.');
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,'readwrite');tx.objectStore(store).delete(id);
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
}

async function clearOfflineDatabaseForLogout(){
  if(DEMO_MODE)return true;
  try{
    const opened=await openDB();
    opened.close();
    dbPromise=null;
    return await new Promise(resolve=>{
      const request=indexedDB.deleteDatabase(DB_NAME);
      request.onsuccess=()=>{
        try{
          const keyCleared=window.AndroidAuth?.clearOfflineDataKey?.()===true;
          resolve(keyCleared);
        }catch{resolve(false)}
      };
      request.onerror=()=>resolve(false);
      request.onblocked=()=>resolve(false);
    });
  }catch{return false}
}

const CACHE_DATA_STORES=['products','customers','sales','debtors','expenses','favorites','returns','customerPayments','inventoryMovements','payments','cashSessions','cashMovements','suppliers','supplierDebts','supplierPayments','saleRevisions','productBarcodes'];
// Replace a cached store in ONE transaction: if any write fails or the page is
// closed midway, IndexedDB rolls back and the previous rows stay intact.
async function replaceCacheRows(store,rows){
  if(DEMO_MODE||!Array.isArray(rows))return;
  if(offlineDataCryptoFailure)throw new Error('Offline data integrity check failed; refusing IndexedDB replace.');
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,'readwrite');
    const fail=error=>reject(error||tx.error||new Error(`IndexedDB replace failed: ${store}`));
    tx.oncomplete=resolve;
    tx.onerror=()=>fail();
    tx.onabort=()=>fail();
    try{
      const target=tx.objectStore(store);
      target.clear();
      for(const row of rows)if(row&&row.id!=null)target.put(recordWithKey({...row,id:row.id}));
    }catch(error){
      try{tx.abort()}catch{}
      fail(error);
    }
  });
}
function bootstrapRowMatchesPendingEdit(store,serverRow,localRow){
  const fields=store==='products'
    ? ['name','barcode','category_id','unit_id','purchase_price','sale_price','current_stock','minimum_stock','active']
    : store==='customers' ? ['name','phone','address','note'] : [];
  if(!fields.length||!fields.every(field=>{
    const a=serverRow?.[field],b=localRow?.[field];
    if(['purchase_price','sale_price','current_stock','minimum_stock'].includes(field))return Number(a||0)===Number(b||0);
    if(field==='active')return (a!==false)===(b!==false);
    return String(a??'')===String(b??'');
  }))return false;
  if(store==='products'&&Array.isArray(serverRow?.barcodes)&&Array.isArray(localRow?.barcodes)){
    const a=[...serverRow.barcodes].map(String).sort(),b=[...localRow.barcodes].map(String).sort();
    if(JSON.stringify(a)!==JSON.stringify(b))return false;
  }
  return true;
}
function bootstrapRowIsNewerOrEqual(serverRow,localRow){
  const serverAt=Date.parse(serverRow?.updated_at||serverRow?.updatedAt||serverRow?.created_at||'');
  const localAt=Date.parse(localRow?.updated_at||localRow?.updatedAt||localRow?.created_at||'');
  return Number.isFinite(serverAt)&&Number.isFinite(localAt)&&serverAt>=localAt;
}
async function mergeBootstrapWithPendingLocalRows(data){
  const merged={...data};
  // Keep an offline product create only while its create operation is still
  // outstanding. A pending edit/stock marker must never resurrect a product
  // that the authoritative Windows snapshot has deleted.
  const pendingOperations=[
    ...(await all('queue').catch(()=>[])),
    ...(await all('relayPendingOps').catch(()=>[]))
  ];
  const pendingProductCreates=new Set(pendingOperations
    .filter(row=>row?.entityType==='product')
    .map(row=>String(row?.payload?.id||''))
    .filter(Boolean));
  for(const store of CACHE_DATA_STORES){
    if(!Array.isArray(data?.[store]))continue;
    const cached=await all(store).catch(()=>[]);
    const pending=new Map(cached
      .filter(row=>row&&row.id!=null&&(row.local_pending===true||row.relay_pending===true))
      .map(row=>[String(row.id),row]));
    if(!pending.size)continue;
    const rows=data[store].map(serverRow=>{
      const local=pending.get(String(serverRow?.id));
      if(!local)return serverRow;
      pending.delete(String(serverRow.id));
      // A Windows deactivation/deletion is authoritative even if the phone
      // clock is ahead or a stale local edit is still marked pending.
      if(store==='products'&&serverRow?.active===false){
        const confirmed={...serverRow};
        delete confirmed.local_pending;
        delete confirmed.relay_pending;
        return confirmed;
      }
      // Once the Windows snapshot carries an equal/newer update timestamp,
      // it has incorporated the cloud event; clear the local pending markers.
      const pendingLocalReturn=store==='products'&&Array.isArray(local.local_return_operation_ids)&&local.local_return_operation_ids.length>0;
      if(!pendingLocalReturn&&(bootstrapRowIsNewerOrEqual(serverRow,local)||bootstrapRowMatchesPendingEdit(store,serverRow,local))){
        const confirmed={...serverRow,
          customer_previous_debt:serverRow.customer_previous_debt??serverRow.customerPreviousDebt??local.customer_previous_debt??local.customerPreviousDebt,
          customer_total_debt:serverRow.customer_total_debt??serverRow.customerTotalDebt??local.customer_total_debt??local.customerTotalDebt
        };
        delete confirmed.local_pending;
        delete confirmed.relay_pending;
        return confirmed;
      }
      return {...serverRow,...local};
    });
    for(const row of pending.values()){
      if(store==='products'&&!pendingProductCreates.has(String(row.id)))continue;
      rows.push(row);
    }
    merged[store]=rows;
  }
  return merged;
}
// A snapshot does not know about sales still waiting in the queue, so take their
// quantities off again. A sale the snapshot already lists is not counted twice.
function subtractQueuedSales(products,snapshotSales,queueRows){
  const known=new Set((snapshotSales||[]).map(sale=>String(sale?.id))),sold=new Map();
  for(const row of queueRows||[]){
    if(row?.entityType!=='sale'||known.has(String(row.id)))continue;
    for(const item of row.payload?.items||[]){
      const id=String(item?.productId||''),quantity=Number(item?.quantity||0);
      const product=(products||[]).find(value=>String(value.id)===id);
      const alreadyApplied=(product?.local_sale_operation_ids||[]).map(String).includes(String(row.id));
      if(id&&quantity>0&&!alreadyApplied)sold.set(id,(sold.get(id)||0)+quantity);
    }
  }
  if(!sold.size)return products;
  return (products||[]).map(product=>sold.has(String(product.id))
    ?{...product,current_stock:Number(product.current_stock||0)-sold.get(String(product.id))}:product);
}
async function cacheBootstrapData(data,{resetScopedData=false,identity=null,relaySnapshot=null,relayCredential=null,serverSnapshot=null,snapshotBaseSavedAt=0}={}){
  if(offlineDataCryptoFailure)throw new Error('Offline data integrity check failed; refusing IndexedDB snapshot replace.');
  const db=await openDB();
  const stores=[...CACHE_DATA_STORES,'catalog','settings','meta','relayInbox','snapshotBase'];
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(stores,'readwrite');
    const fail=error=>reject(error||tx.error||new Error('IndexedDB bootstrap transaction failed.'));
    tx.oncomplete=resolve;tx.onerror=()=>fail();tx.onabort=()=>fail();
    try{
      for(const store of CACHE_DATA_STORES){
        const target=tx.objectStore(store);
        if(resetScopedData||Array.isArray(data?.[store]))target.clear();
        if(Array.isArray(data?.[store]))for(const row of data[store])if(row&&row.id!=null)target.put(recordWithKey({...row,id:row.id}));
      }
      const catalog=tx.objectStore('catalog');
      if(resetScopedData||Array.isArray(data?.categories)||Array.isArray(data?.units)){
        catalog.clear();
        catalog.put({id:'catalog',categories:Array.isArray(data?.categories)?data.categories:[],units:Array.isArray(data?.units)?data.units:[]});
      }
      const settings=tx.objectStore('settings');
      if(resetScopedData||data?.settings&&typeof data.settings==='object'){
        settings.clear();
        if(data?.settings&&typeof data.settings==='object')settings.put({id:'settings',value:data.settings});
      }
      if(resetScopedData)tx.objectStore('relayInbox').clear();
      const meta=tx.objectStore('meta');
      if(resetScopedData)meta.clear();
      if(identity?.accountId&&identity?.storeId)meta.put({id:'mobile-store-identity',accountId:String(identity.accountId),storeId:String(identity.storeId),updatedAt:new Date().toISOString()});
      if(relayCredential?.relayUrl)meta.put({id:RELAY_TOKEN_META_ID,expiresAt:relayCredential.expiresAt,relayUrl:relayCredential.relayUrl,storeId:String(relayCredential.storeId||''),deviceId:String(relayCredential.deviceId||''),userId:String(relayCredential.userId||relayCredential.user?.id||'')});
      meta.put({id:'bootstrap',at:data?.serverTime||new Date().toISOString()});
      if(relaySnapshot){
        meta.put({id:RELAY_CURSOR_META_ID,sequence:relaySnapshot.sequence,storeId:String(relaySnapshot.storeId),source:'coordinated-bootstrap',updatedAt:relaySnapshot.createdAt||new Date().toISOString()});
        meta.put({id:'mobile-relay-bootstrap',version:1,storeId:String(relaySnapshot.storeId),sequence:relaySnapshot.sequence,completedAt:new Date().toISOString()});
      }
      const baseStore=tx.objectStore('snapshotBase');
      baseStore.clear();
      if(serverSnapshot&&typeof serverSnapshot==='object'&&String(serverSnapshot.snapshotKey||'')&&Number.isSafeInteger(Number(serverSnapshot.snapshotVersion))){
        const baseMeta={...serverSnapshot};
        for(const [name,value] of Object.entries(serverSnapshot))if(Array.isArray(value))delete baseMeta[name];
        baseStore.put({id:'__meta__',key:String(serverSnapshot.snapshotKey),version:Number(serverSnapshot.snapshotVersion),savedAt:Number(snapshotBaseSavedAt)||Date.now(),data:baseMeta});
        for(const [name,rows] of Object.entries(serverSnapshot)){
          if(!Array.isArray(rows))continue;
          for(const row of rows){
            if(!row||typeof row!=='object')continue;
            const rowKey=String(snapshotRowKey(name,row));
            baseStore.put({id:`${name}:${rowKey}`,collection:name,row});
          }
        }
      }
    }catch(error){try{tx.abort()}catch{}fail(error);}
  });
}
async function getSyncCursor(){
  try{
    const rows=await all('meta');
    return String(rows.find(x=>x.id==='bootstrap')?.at||'').trim();
  }catch{return ''}
}
function collectSaleProductIds(sales){
  const ids=new Set();
  const addLine=line=>{
    if(!line||typeof line!=='object')return;
    const product=line.product&&typeof line.product==='object'?line.product:null;
    const raw=[
      line.product_id,line.productId,line.item_id,line.itemId,
      product?.id,product?.product_id,product?.productId
    ].find(v=>v!==undefined&&v!==null&&String(v).trim()!=='');
    if(raw!==undefined)ids.add(String(raw));
  };
  for(const sale of (sales||[])){
    if(!sale||sale.status==='cancelled')continue;
    for(const key of ['items','lines','details','sale_items','saleItems','products']){
      const rows=sale[key];
      if(Array.isArray(rows))rows.forEach(addLine);
    }
  }
  return ids;
}
async function applyMobileChanges(data){
  if(!data||data.fullSyncRequired)return false;
  // A sale may update stock for several products in the same change batch.
  // Those stock updates belong to the sale event and must not create
  // separate "product modified" notifications.
  const existingSaleIds=new Set((state.sales||[]).map(x=>String(x.id)));
  const newSales=(data.sales||[]).filter(row=>row&&row.status!=='cancelled'&&!existingSaleIds.has(String(row.id)));
  const productsSoldByNewSales=collectSaleProductIds(newSales);
  for(const row of (data.products||[])){
    const id=String(row.id);
    if(row.active===false){state.products=(state.products||[]).filter(x=>String(x.id)!==id);await del('products',row.id);}
    else{
      const current=(state.products||[]).find(x=>String(x.id)===id)||null;
      const merged={...(current||{}),...row,id:row.id};
      const isPartOfNewSale=productsSoldByNewSales.has(id);
      if(!isPartOfNewSale){
        if(!current)notifyProductChange(merged,true);
        else if(productNotificationFingerprint(current)!==productNotificationFingerprint(merged))notifyProductChange(merged,false);
      }
      state.products=[merged,...(state.products||[]).filter(x=>String(x.id)!==id)];
      await put('products',merged);
    }
  }
  for(const row of (data.customers||[])){
    const id=String(row.id);
    if(row.active===false){state.customers=(state.customers||[]).filter(x=>String(x.id)!==id);await del('customers',row.id);}
    else{const current=(state.customers||[]).find(x=>String(x.id)===id)||{};const merged={...current,...row,id:row.id};state.customers=[merged,...(state.customers||[]).filter(x=>String(x.id)!==id)];await put('customers',merged);}
  }
  for(const row of (data.sales||[])){
    const id=String(row.id);
    const existed=(state.sales||[]).some(x=>String(x.id)===id);
    if(row.status==='cancelled'){state.sales=(state.sales||[]).filter(x=>String(x.id)!==id);await del('sales',row.id);}
    else{
      const previous=(state.sales||[]).find(x=>String(x.id)===id)||{};
      const mergedSale={...row,
        customer_previous_debt:row.customer_previous_debt??row.customerPreviousDebt??previous.customer_previous_debt??previous.customerPreviousDebt,
        customer_total_debt:row.customer_total_debt??row.customerTotalDebt??previous.customer_total_debt??previous.customerTotalDebt
      };
      state.sales=[mergedSale,...(state.sales||[]).filter(x=>String(x.id)!==id)];
      await put('sales',mergedSale);
      if(!existed)notifyNewMobileSale(row);
    }
  }
  for(const row of (data.expenses||[])){
    const id=String(row.id);
    if(row.status==='cancelled'){state.expenses=(state.expenses||[]).filter(x=>String(x.id)!==id);await del('expenses',row.id);}
    else{state.expenses=[row,...(state.expenses||[]).filter(x=>String(x.id)!==id)];await put('expenses',row);}
  }
  if(data.debtorsChanged && Array.isArray(data.debtors)){state.debtors=data.debtors;await replaceCacheRows('debtors',data.debtors);}
  if(Array.isArray(data.permissions))state.permissions=data.permissions;
  if(data.user)state.user=data.user;
  await put('meta',{id:'bootstrap',at:data.serverTime||new Date().toISOString()});
  return true;
}
async function pendingQueueReconciliationQuery(){
  const rows=[...(await all('queue')),...(await all('relayPendingOps'))]
    .sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||''))).slice(0,400);
  if(!rows.length)return '';
  const device=String(rows[0]?.deviceId||'').trim();
  if(!device||device.length>120)return '';
  const sameDevice=rows.filter(row=>String(row?.deviceId||'')===device&&String(row?.id||'').length<=160);
  const ids=[...new Set(sameDevice.map(row=>String(row.id)))].slice(0,200);
  return ids.length?'&deviceId='+encodeURIComponent(device)+'&pending='+encodeURIComponent(ids.join(',')):'';
}
async function reconcileAppliedQueueOperations(operationIds){
  const applied=new Set((Array.isArray(operationIds)?operationIds:[]).map(value=>String(value||'')).filter(Boolean));
  if(!applied.size)return 0;
  const queued=[...(await all('queue')).map(row=>({...row,__queueStore:'queue'})),...(await all('relayPendingOps')).map(row=>({...row,__queueStore:'relayPendingOps'}))];
  const matched=queued.filter(row=>applied.has(String(row.id)));
  if(!matched.length)return 0;
  const remaining=queued.filter(row=>!applied.has(String(row.id)));
  const updates=[];
  const add=(store,id)=>{if(id!==undefined&&id!==null&&String(id))updates.push({store,id:String(id)});};
  const touches=(row,store,id)=>{
    const p=row?.payload||{};
    if(store==='products')return (['product','product_update'].includes(row.entityType)&&String(p.id||p.localId||'')===id)||
      (['sale','return'].includes(row.entityType)&&(p.items||[]).some(item=>String(item.productId||'')===id));
    if(store==='customers')return ['customer','customer_update'].includes(row.entityType)&&String(p.id||p.localId||'')===id;
    if(store==='sales')return row.entityType==='sale'&&String(row.id)===id||row.entityType==='return'&&String(p.saleId||'')===id;
    if(store==='expenses')return row.entityType==='expense'&&String(row.id)===id||row.entityType==='expense_delete'&&String(p.expenseId||p.expense?.id||'')===id;
    if(store==='returns')return row.entityType==='return'&&String(p.returnId||p.return?.id||'')===id;
    if(store==='debtors')return (row.entityType==='customer_payment'||row.entityType==='sale')&&String(p.customerId||'')===id;
    if(store==='customerPayments')return row.entityType==='customer_payment'&&String(p.payment?.id||'')===id;
    return false;
  };
  for(const row of matched){
    const p=row.payload||{};
    if(row.entityType==='product'||row.entityType==='product_update')add('products',p.id||p.localId);
    else if(row.entityType==='customer'||row.entityType==='customer_update')add('customers',p.id||p.localId);
    else if(row.entityType==='sale'){add('sales',row.id);if(p.customerId)add('debtors',p.customerId);for(const item of p.items||[])add('products',item.productId);}
    else if(row.entityType==='expense')add('expenses',row.id);
    else if(row.entityType==='customer_payment'){add('debtors',p.customerId);add('customerPayments',p.payment?.id);}
    else if(row.entityType==='return'){
      add('returns',p.returnId||p.return?.id);add('sales',p.saleId);
      for(const item of p.items||[])add('products',item.productId);
    }
  }
  const unique=[...new Map(updates.map(item=>[item.store+'|'+item.id,item])).values()];
  const stores=new Set(['queue','relayPendingOps',...unique.map(item=>item.store)]);
  const db=await openDB(),tx=db.transaction([...stores],'readwrite');
  const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('Queue reconciliation transaction aborted.'));});
  for(const row of matched)tx.objectStore(row.__queueStore||'queue').delete(row.id);
  for(const update of unique){
    const stillPending=remaining.some(row=>touches(row,update.store,update.id));
    if(stillPending)continue;
    const request=tx.objectStore(update.store).get(update.id);
    request.onsuccess=()=>{
      const current=request.result;
      if(!current)return;
      const next={...current};
      delete next.local_pending;
      delete next.relay_pending;
      delete next.local_operation_ids;
      delete next.local_return_operation_ids;
      delete next.local_sale_operation_ids;
      tx.objectStore(update.store).put(recordWithKey(next));
    };
  }
  await done;
  for(const update of unique){
    if(remaining.some(row=>touches(row,update.store,update.id)))continue;
    state[update.store]=(state[update.store]||[]).map(row=>String(row.id)===update.id
      ?({...row,local_pending:undefined,relay_pending:undefined}):row);
  }
  return matched.length;
}
async function incrementalRefresh(silent=true){
  if(!token()||bootstrapBusy)return false;
  // The Android cloud relay speaks snapshot-version deltas (known + delta),
  // not the Windows API timestamp cursor. Keep the local-server path separate.
  if(connectionMode()==='cloud')return Boolean(await bootstrap(true,silent));
  const since=await getSyncCursor();
  if(!since){await bootstrap(true,silent);return true;}
  bootstrapBusy=true;
  try{
    const pending=await pendingQueueReconciliationQuery();
    const data=await api(`/mobile/bootstrap?since=${encodeURIComponent(since)}&limit=1000${pending}`,{preserveConnection:true,timeoutMs:15000});
    // bootstrap() ignores calls while busy, so release the flag before delegating.
    if(data?.fullSyncRequired){bootstrapBusy=false;await bootstrap(true,silent);return true;}
    await reconcileAppliedQueueOperations(data?.appliedOperationIds);
    await applyMobileChanges(data);
    renderAll();
    return true;
  }catch(e){await loadLocal().catch(()=>{});return false}
  finally{bootstrapBusy=false}
}
async function loadCachedAuxiliary(){
  try{
    const [catalog,settings]=await Promise.all([all('catalog'),all('settings')]);
    return {catalog:catalog[0]||null,settings:settings[0]?.value||null};
  }catch{return {catalog:null,settings:null}}
}

function localSaleFromPayload(op,payload){
  const items=Array.isArray(payload.items)?payload.items:[];
  const subtotal=items.reduce((sum,item)=>sum+Number(item.price||0)*Number(item.quantity||0),0);
  const total=Math.max(0,subtotal-Number(payload.discount||0));
  const now=new Date().toISOString();
  return {
    id:op.id,invoice_number:String(payload.invoiceNumber||('M-'+String(op.deviceId||'device').slice(-6)+'-'+String(op.id).slice(0,8))),
    customer_id:payload.customerId||null,customer_name:payload.customerName||'زبون',
    invoice_type:payload.invoiceType||'guest',
    items:items.map((item,index)=>({id:String(item.saleItemId||('local-item-'+op.id+'-'+index)),sale_item_id:String(item.saleItemId||''),product_id:item.productId,name:item.productName||state.products.find(p=>String(p.id)===String(item.productId))?.name||'سلعة',quantity:Number(item.quantity||0),price:Number(item.price||0),unit_price:Number(item.price||0),line_total:Number(item.price||0)*Number(item.quantity||0)})),
    subtotal,discount:Number(payload.discount||0),total,paid:Number(payload.paid||0),
    customer_invoice_debt:Math.max(0,total-Number(payload.paid||0)),
    customer_previous_debt:Number(payload.customerPreviousDebt||0),
    customer_debt_paid_from_overpayment:Math.min(Math.max(0,Number(payload.paid||0)-total),Math.max(0,Number(payload.customerPreviousDebt||0))),
    customer_total_debt:Math.max(0,Number(payload.customerPreviousDebt||0)-Math.max(0,Number(payload.paid||0)-total))+Math.max(0,total-Number(payload.paid||0)),
    payment_method:payload.paymentMethod||'cash',status:'local_pending',
    created_at:now,updated_at:now,local_pending:true
  };
}
function updateLocalDebt(customerId,delta,operationId=null){
  if(!customerId)return;
  const id=String(customerId),operation=String(operationId||'');
  const i=(state.debtors||[]).findIndex(d=>String(d.id)===id);
  const c=(state.customers||[]).find(x=>String(x.id)===id);
  const current=i>=0?state.debtors[i]:null;
  const operationIds=Array.isArray(current?.local_operation_ids)?current.local_operation_ids.map(String):[];
  if(operation&&operationIds.includes(operation))return;
  const next={...(current||{id,name:c?.name||'عميل',balance:0}),name:current?.name||c?.name||'عميل',balance:Math.max(0,Number(current?.balance||0)+Number(delta||0)),local_pending:true};
  if(operation)next.local_operation_ids=[...operationIds,operation].slice(-200);
  if(i>=0)state.debtors[i]=next;else state.debtors=[...(state.debtors||[]),next];
}
async function persistProductsState(){
  for(const p of state.products||[])if(p?.id!=null)await put('products',p);
}
async function reconcileLocalReferences(){
  const productMap=new Map(),customerMap=new Map(),pending=[...(await all('queue')).map(row=>({...row,__queueStore:'queue'})),...(await all('relayPendingOps')).map(row=>({...row,__queueStore:'relayPendingOps'}))];
  const products=state.products||[],customers=state.customers||[];
  for(const row of pending){
    const p=row.payload||{};
    if(row.entityType==='sale'){
      for(const item of p.items||[]){
        const id=String(item.productId||'');
        if(!id.startsWith('local-'))continue;
        const real=products.find(x=>(item.productBarcode&&String(x.barcode||'').trim()===String(item.productBarcode).trim())||(!item.productBarcode&&item.productName&&String(x.name||'').trim()===String(item.productName).trim()));
        if(real)productMap.set(id,String(real.id));
      }
      if(String(p.customerId||'').startsWith('local-')){
        const real=customers.find(x=>(p.customerPhone&&String(x.phone||'').trim()===String(p.customerPhone).trim())||(!p.customerPhone&&p.customerName&&String(x.name||'').trim()===String(p.customerName).trim()));
        if(real)customerMap.set(String(p.customerId),String(real.id));
      }
    }
    if(row.entityType==='product'&&String(p.localId||'').startsWith('local-')){
      const real=products.find(x=>String(x.barcode||'').trim()===String(p.barcode||'').trim()&&String(x.id)!==String(p.localId));
      if(real)productMap.set(String(p.localId),String(real.id));
    }
    if(row.entityType==='customer'&&String(p.localId||'').startsWith('local-')){
      const real=customers.find(x=>String(x.id)!==String(p.localId)&&String(x.name||'').trim()===String(p.name||'').trim()&&(p.phone==null||String(x.phone||'')===String(p.phone||'')));
      if(real)customerMap.set(String(p.localId),String(real.id));
    }
  }
  if(!productMap.size&&!customerMap.size)return false;
  const replace=(v,map)=>map.get(String(v))||v;
  for(const row of pending){
    if(row.entityType==='sale'){
      row.payload={...row.payload,customerId:replace(row.payload.customerId,customerMap),items:(row.payload.items||[]).map(i=>({...i,productId:replace(i.productId,productMap)}))};
      const targetStore=row.__queueStore||'queue';delete row.__queueStore;await put(targetStore,row);
    }else if(row.entityType==='customer_payment'){
      row.payload={...row.payload,customerId:replace(row.payload.customerId,customerMap)};
      const targetStore=row.__queueStore||'queue';delete row.__queueStore;await put(targetStore,row);
    }
  }
  return true;
}

async function recoverConnection(reason='connection-recovery'){
  if(recoveryBusy)return recoveryBusy;
  recoveryBusy=(async()=>{
    const cloud=configuredCloudApi();
    try{
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
      let response;
      try{response=await fetch(`${cloud}/health`,{cache:'no-store',signal:controller.signal});}
      finally{clearTimeout(timer);}
      const health=await response.json().catch(()=>({}));
      const service=health?.service||health?.data?.service;
      if(response.ok&&health?.ok===true&&service==='bazaar-cloud'){
        activeApiBase=cloud;noteConnectionSuccess();setConnection('سحابي',true,reason);return cloud;
      }
    }catch{}
    activeApiBase='';noteConnectionFailure(reason);return '';
  })().finally(()=>{recoveryBusy=null});
  return recoveryBusy;
}

async function api(path,options={}){
  if(DEMO_MODE)throw new Error('المعاينة التجريبية لا تتصل بأي خادم ولا تنفذ عمليات حقيقية.');
  const {preserveConnection=false,timeoutMs=20000,_retried=false}=options;
  const requestOptions={...options};delete requestOptions.preserveConnection;delete requestOptions.timeoutMs;delete requestOptions._retried;
  recordMobileDiagnosticStep(path,requestOptions.method||'GET');
  const mode=connectionMode();
  let candidates=[];
  const cloud=configuredCloudApi();
  if(cloud)candidates.push(cloud);
  candidates=uniqueCandidates(candidates);
  let lastError=null;

  for(const base of candidates){
    // The Supabase relay intentionally exposes one authenticated read endpoint
    // (/mobile/bootstrap), not the Windows REST resource routes. Reuse the
    // already synchronized snapshot for cloud list reads instead of issuing
    // unsupported GET /products, /customers, and /catalog/* requests.
    const requestMethod=String(requestOptions.method||'GET').toUpperCase();
    if(base===cloud && requestMethod==='GET'){
      const route=String(path).split('?')[0].replace(/\/+$/,'');
      if(route==='/products')return (state.products||[]).filter(row=>row&&row.active!==false);
      if(route==='/customers'){
        const status=new URLSearchParams(String(path).split('?')[1]||'').get('status')||'active';
        return (state.customers||[]).filter(row=>status==='inactive'?row.active===false:row.active!==false);
      }
      if(route==='/customers/debts')return Array.isArray(state.debtors)?state.debtors:[];
      const customerDetail=route.match(/^\/customers\/([^/]+)$/);
      if(customerDetail){
        const id=decodeURIComponent(customerDetail[1]);
        const customer=(state.customers||[]).find(row=>String(row.id)===id);
        if(!customer)return {customer:null,balance:0,sales:[],payments:[],ledger:[]};
        const sales=(state.sales||[]).filter(row=>String(row.customer_id||row.customerId||'')===id);
        const payments=(state.customerPayments||[]).filter(row=>String(row.customer_id||row.customerId||'')===id);
        return {customer,balance:debtFor(id),sales,payments,ledger:[]};
      }
      if(route==='/catalog/categories')return Array.isArray(state.categories)?state.categories:[];
      if(route==='/catalog/units')return Array.isArray(state.units)?state.units:[];
      if(route==='/sales')return (state.sales||[]).filter(row=>row&&row.status!=='cancelled');
      if(route==='/expenses'){
        const rows=(state.expenses||[]).filter(row=>row&&row.status!=='cancelled');
        const params=new URLSearchParams(String(path).split('?')[1]||''),from=params.get('from'),to=params.get('to');
        return rows.filter(row=>{
          const at=Date.parse(row.created_at||'');
          return (!from||at>=Date.parse(from))&&(!to||at<Date.parse(to));
        });
      }
      if(route==='/inventory/history')return Array.isArray(state.inventoryMovements)?state.inventoryMovements:[];
      if(route==='/suppliers'){
        const debts=Array.isArray(state.supplierDebts)?state.supplierDebts:[];
        const payments=Array.isArray(state.supplierPayments)?state.supplierPayments:[];
        return (state.suppliers||[]).filter(row=>row.active!==false).map(supplier=>{
          const total_debt=debts.filter(row=>String(row.supplier_id)===String(supplier.id)&&row.status!=='cancelled').reduce((sum,row)=>sum+Number(row.amount||0),0);
          const total_paid=payments.filter(row=>String(row.supplier_id)===String(supplier.id)&&row.status!=='cancelled').reduce((sum,row)=>sum+Number(row.amount||0),0);
          return {...supplier,total_debt,total_paid,balance:Math.max(0,total_debt-total_paid)};
        });
      }
      const supplierLedger=route.match(/^\/suppliers\/([^/]+)\/ledger$/);
      if(supplierLedger){
        const id=decodeURIComponent(supplierLedger[1]),supplier=(state.suppliers||[]).find(row=>String(row.id)===id&&row.active!==false);
        if(!supplier)return null;
        const debts=(state.supplierDebts||[]).filter(row=>String(row.supplier_id)===id&&row.status!=='cancelled').map(row=>({...row,type:'debt'}));
        const payments=(state.supplierPayments||[]).filter(row=>String(row.supplier_id)===id&&row.status!=='cancelled').map(row=>({...row,type:'payment'}));
        const entries=[...debts,...payments].sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at))||String(a.id).localeCompare(String(b.id)));
        const totalDebt=debts.reduce((sum,row)=>sum+Number(row.amount||0),0),totalPaid=payments.reduce((sum,row)=>sum+Number(row.amount||0),0);
        return {supplier,entries,totalDebt,totalPaid,balance:Math.max(0,totalDebt-totalPaid)};
      }
    }
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
    try{
      const headers={'Content-Type':'application/json',...(requestOptions.headers||{})};
      if(token())headers.Authorization=`Bearer ${token()}`;
      const requestUrl=`${base}${path}`;
      if(base===cloud&&window.AndroidAuth?.signRequest){
        const requestPath=new URL(requestUrl).pathname+new URL(requestUrl).search;
        const requestBody=typeof requestOptions.body==='string'?requestOptions.body:'';
        const signedText=window.AndroidAuth.signRequest(requestMethod,requestPath,requestBody);
        if(!signedText)throw Object.assign(new Error('تعذر توقيع طلب الهاتف بمفتاح هذا التثبيت.'),{authRejected:true,status:401});
        Object.assign(headers,JSON.parse(signedText));
      }
      const r=await fetch(requestUrl,{...requestOptions,headers,signal:controller.signal,cache:'no-store'});
      const data=await r.json().catch(()=>({}));
      if(!r.ok){
        const error=Object.assign(new Error(data.error||data.message||`HTTP ${r.status}`),{status:r.status});
        // Invalid credentials/token are authoritative responses. Trying another
        // endpoint would disclose the same credentials to a different server.
        if(r.status===401||r.status===403){
          if(r.status===401&&String(path).split('?')[0]==='/auth/login'){
            reportMobileError('auth_login_failed',new Error('Login credentials were rejected.'),{section:'/auth/login',operation:'POST',status:401,severity:'warning'});
          }
          throw Object.assign(error,{authRejected:true,status:r.status});
        }
        throw error;
      }
      activeApiBase=base;
      noteConnectionSuccess();
      const label=connectionLabel(base);
      setConnection(label,true,'api-success');
      lastConnectionLabel=label;
      return data.data;
    }catch(e){
      lastError=e?.name==='AbortError'?new Error('انتهت مهلة الاتصال بالخادم.'):e;
      if(e?.authRejected)break;
    }finally{clearTimeout(timer)}
  }

  if(!preserveConnection&&!_retried&&!lastError?.authRejected){
    const recovered=await recoverConnection('api-retry');
    if(recovered){
      return api(path,{...options,_retried:true});
    }
  }
  if(!preserveConnection)setConnection('غير متصل',false,'api-failed');
  if(!lastError?.authRejected){
    const route=String(path).split('?')[0].replace(/\/[0-9a-f-]{8,}(?=\/|$)/gi,'/:id').replace(/\/\d+(?=\/|$)/g,'/:id').slice(0,100);
    const safeFailure=new Error(lastError?.status?('HTTP '+lastError.status+' request failed'):(lastError?.name==='AbortError'?'Request timed out':'Network request failed'));
    reportMobileError('api_request_failed',safeFailure,{
      section:route||'api',
      operation:String(requestOptions.method||'GET').toUpperCase(),
      status:lastError?.status||0,
      severity:Number(lastError?.status)>=500?'high':'error'
    });
  }
  throw new Error(lastError?.message||'تعذر الاتصال بالخادم.');
}


// Must match rowKey() in the cloud function (snapshot-delta.js).
function snapshotRowKey(name,row){
  if(name==='productBarcodes')return row?.product_id+'|'+row?.barcode;
  if(name==='favoriteProducts')return row?.user_id+'|'+row?.product?.id;
  if(name==='favorites')return String(row?.id??row?.product?.id??JSON.stringify(row));
  const id=row?.id??row?.customer_id;
  return id==null?JSON.stringify(row):String(id);
}
// Rebuilds the full server copy from the base and the changes. Returns null when
// they do not fit together, so the caller downloads everything again.
function applySnapshotDelta(base,data){
  if(!data?.delta)return data;
  if(!base||base.version!==data.delta.from||!base.data||typeof base.data!=='object')return null;
  // A delta response contains metadata plus changed collections only. Start from
  // the immutable server base, then replace only the collections named by delta.
  const result={...base.data,...data};
  delete result.delta;
  for(const [name,change] of Object.entries(data.delta.collections||{})){
    if(!change||!Array.isArray(base.data[name])||!Array.isArray(change.upsert)||!Array.isArray(change.remove)||
      !Number.isSafeInteger(change.count)||change.count<0)return null;
    const rows=new Map(base.data[name].map(row=>[snapshotRowKey(name,row),row]));
    for(const key of change.remove)rows.delete(String(key));
    for(const row of change.upsert){
      if(!row||typeof row!=='object')return null;
      rows.set(snapshotRowKey(name,row),row);
    }
    if(rows.size!==change.count)return null;
    result[name]=[...rows.values()];
  }
  return result;
}

async function restoreSnapshotBase(){
  if(snapshotBase)return true;
  try{
    const rows=await all('snapshotBase');
    const meta=rows.find(row=>row?.id==='__meta__');
    if(!meta?.key||!Number.isSafeInteger(Number(meta.version))||!meta.data||typeof meta.data!=='object')return false;
    const data={...meta.data};
    for(const row of rows){
      if(!row||row.id==='__meta__'||!row.collection||!row.row)continue;
      if(!Array.isArray(data[row.collection]))data[row.collection]=[];
      data[row.collection].push(row.row);
    }
    snapshotBase={key:String(meta.key),version:Number(meta.version),data};
    lastSnapshotKey=snapshotBase.key;
    lastFullDownloadAt=Number(meta.savedAt)||Date.now();
    return true;
  }catch(error){
    console.warn('[BAZAAR-SYNC-MONITOR] Durable snapshot base unavailable:',error?.message||error);
    return false;
  }
}
async function clearSnapshotBase(){
  snapshotBase=null;
  lastSnapshotKey='';
  try{await clear('snapshotBase')}catch{}
}

async function bootstrap(force=false,silent=false){
  if(!token()||bootstrapBusy)return;
  requestFcmRegistration();
  bootstrapBusy=true;
  await restoreSnapshotBase();
  const monitorStartedAt=Date.now();
  let monitorRequestType='full';
  try{
    // A full snapshot is also used as a recovery path. Compare it with the
    // previously cached snapshot before replacing it, otherwise sales created
    // during the 30-second snapshot window are silently swallowed.
    // Foreground and background refreshes both use the persisted snapshot base.
    // A full snapshot is reserved for first sync, recovery, or an hourly refresh.
    let known='';
    if(snapshotBase&&Date.now()-lastFullDownloadAt<3600000){
      known=`&known=${encodeURIComponent(snapshotBase.key)}&delta=${snapshotBase.version}`;
    }else if(silent&&lastSnapshotKey&&Date.now()-lastFullDownloadAt<600000){
      const dirty=CACHE_DATA_STORES.some(s=>(state[s]||[]).some(row=>row?.local_pending===true||row?.relay_pending===true));
      if(!dirty&&!(await all('queue')).length)known=`&known=${encodeURIComponent(lastSnapshotKey)}`;
    }
    monitorRequestType=known.includes('&delta=')?'delta':known.includes('&known=')?'known':'full';
    const pendingQuery=await pendingQueueReconciliationQuery();
    let data=await api(`/mobile/bootstrap?limit=500${known}${pendingQuery}`,{preserveConnection:true,timeoutMs:15000});
    const monitorDeltaCounts=Object.fromEntries(Object.entries(data?.delta?.collections||{}).map(([name,change])=>[name,{upsert:Array.isArray(change?.upsert)?change.upsert.length:0,remove:Array.isArray(change?.remove)?change.remove.length:0}]));
    console.info('[BAZAAR-SYNC-MONITOR]',JSON.stringify({device:'phone',stage:'bootstrap_received',request:monitorRequestType,kind:data?.delta?'delta':data?.unchanged?'unchanged':'full',version:Number(data?.snapshotVersion||0),snapshotVersionRaw:data?.snapshotVersion??null,hasSnapshotKey:typeof data?.snapshotKey==='string'&&data.snapshotKey.length>0,snapshotKeyLength:String(data?.snapshotKey||'').length,responseKeys:Object.keys(data||{}).sort(),from:Number(data?.delta?.from||0),changed:monitorDeltaCounts,elapsedMs:Date.now()-monitorStartedAt,at:new Date().toISOString()}));
    let complete=!data?.delta;
    if(data?.unchanged===true){
      await reconcileAppliedQueueOperations(data?.appliedOperationIds);
      // lastSnapshotKey is cleared when local data must be rebuilt from the server copy.
      if(lastSnapshotKey||!snapshotBase)return false;
      data={...JSON.parse(JSON.stringify(snapshotBase.data))};
      complete=false;
    }else if(data?.delta){
      data=applySnapshotDelta(snapshotBase,data);
      if(!data){await clearSnapshotBase();return false;}
    }
    await reconcileAppliedQueueOperations(data?.appliedOperationIds);
    const serverCopy=JSON.stringify(data);
    const previousCursor=await getSyncCursor();
    const cachedSales=await all('sales').catch(()=>[]);
    const previousSaleIds=new Set([...(state.sales||[]),...(cachedSales||[])].map(x=>String(x?.id??'' )).filter(Boolean));
    const valid=CACHE_DATA_STORES.some(s=>Array.isArray(data?.[s]));
    if(!valid)throw new Error('استجابة البيانات من الخادم غير صالحة.');
    const relayMeta=(await all('meta')).find(row=>row.id===RELAY_TOKEN_META_ID)||{};
    const relayAuth=readNativeRelayCredentials()||relayAccessCredentialMemory||relayMeta;
    const accountId=String(data?.user?.id||'');
    const authAccountId=String(relayAuth?.userId||relayAuth?.user?.id||'');
    const storeId=String(relayAuth?.storeId||data?.relaySnapshot?.storeId||data?.storeId||'');
    if(!accountId||!storeId)throw new Error('رفض Bootstrap لأن هوية الحساب أو المحل غير مكتملة؛ لم يتم تغيير البيانات المحلية.');
    if(!Array.isArray(data.permissions))throw new Error('رفض Bootstrap لأن قائمة صلاحيات الحساب غير مكتملة.');
    if(authAccountId&&authAccountId!==accountId)throw new Error('رفض Bootstrap لأن حساب الاستجابة لا يطابق جلسة الهاتف الحالية.');
    if(data?.relaySnapshot?.storeId&&String(data.relaySnapshot.storeId)!==storeId)throw new Error('رفض Bootstrap لأن لقطة المزامنة تخص محلاً مختلفاً عن جلسة الهاتف.');
    const priorIdentity=(await all('meta')).find(row=>row.id==='mobile-store-identity');
    const priorCursor=(await all('meta')).find(row=>row.id===RELAY_CURSOR_META_ID);
    const priorBootstrap=(await all('meta')).find(row=>row.id==='bootstrap');
    const previousAccountId=String(priorIdentity?.accountId||relayMeta.userId||'');
    const previousStoreId=String(priorIdentity?.storeId||priorCursor?.storeId||relayMeta.storeId||'');
    const identityUnknown=Boolean(!priorIdentity&&!previousAccountId&&priorBootstrap);
    const identityChanged=Boolean((previousAccountId&&previousAccountId!==accountId)||(previousStoreId&&previousStoreId!==storeId)||(priorCursor?.storeId&&String(priorCursor.storeId)!==storeId)||identityUnknown);
    const identity={accountId,storeId};
    // A products array is an instruction to replace the local catalogue. Accept
    // it only from a complete, store-scoped snapshot with a matching independent
    // Windows row count. A missing array means the account lacks permission and
    // must leave the local catalogue untouched.
    if(Array.isArray(data.products)){
      const relaySnapshot=data?.relaySnapshot;
      const declaredProductCount=Number(data?.recordCounts?.products);
      if(relaySnapshot?.version!==1||relaySnapshot?.complete!==true||
        typeof relaySnapshot?.storeId!=='string'||!relaySnapshot.storeId.trim()||
        !Number.isSafeInteger(relaySnapshot?.sequence)||relaySnapshot.sequence<0||
        !Number.isSafeInteger(declaredProductCount)||declaredProductCount<0||
        declaredProductCount!==data.products.length){
        throw new Error('لقطة المنتجات غير مكتملة أو عدد سجلاتها غير مطابق؛ تم الاحتفاظ بالنسخة المحلية.');
      }
      const cachedProducts=await all('products');
      if(cachedProducts.length>0&&data.products.length===0){
        throw new Error('رفض استبدال قائمة المنتجات المحلية بقائمة سحابية فارغة.');
      }
      if(relaySnapshot?.storeId&&String(relaySnapshot.storeId)!==storeId){
        throw new Error('هوية المتجر في النسخة السحابية لا تطابق هوية جلسة الهاتف.');
      }
    }
    if(previousCursor && !identityChanged && Array.isArray(data.sales)){
      const cursorTime=Date.parse(previousCursor)||0;
      for(const sale of data.sales){
        if(!sale||sale.status==='cancelled'||previousSaleIds.has(String(sale.id)))continue;
        const createdAt=Date.parse(sale.created_at||sale.createdAt||'');
        // Do not turn the first-ever bootstrap into hundreds of historical alerts.
        // On subsequent snapshots, only alert for sales newer than the last cursor.
        if(createdAt>cursorTime)notifyNewMobileSale(sale);
      }
    }
    // Never merge pending rows across account/store boundaries. On an identity
    // transition, replace every scoped cache in one IndexedDB transaction while
    // preserving the separately scoped outbound queue for later matching login.
    let mergedData;
    if(identityChanged){
      mergedData={...data};
      for(const store of CACHE_DATA_STORES)if(!Array.isArray(mergedData[store]))mergedData[store]=[];
      mergedData.permissions=Array.isArray(data.permissions)?data.permissions:[];
      mergedData.cash=null;
    }else mergedData=await mergeBootstrapWithPendingLocalRows(data);
    const scopedQueueRows=[...(await all('queue')),...(await all('relayPendingOps'))].filter(row=>String(row.accountId||'')===accountId&&String(row.storeId||'')===storeId);
    if(Array.isArray(mergedData.products))
      mergedData.products=subtractQueuedSales(mergedData.products,data.sales,scopedQueueRows);
    const relaySnapshot=data?.relaySnapshot;
    const completeRelaySnapshot=relaySnapshot?.version===1 &&
      relaySnapshot?.complete===true &&
      String(relaySnapshot?.storeId||'')===storeId &&
      Number.isSafeInteger(relaySnapshot?.sequence) && relaySnapshot.sequence>=0 &&
      ['products','customers','sales','expenses','returns','customerPayments','inventoryMovements'].every(key=>Array.isArray(data?.[key]));
    const relaySnapshotToCommit=completeRelaySnapshot&&(identityChanged||!priorCursor)?relaySnapshot:null;
    const serverSnapshotData=JSON.parse(serverCopy);
    const nextFullSnapshotAt=complete?Date.now():lastFullDownloadAt;
    await cacheBootstrapData(mergedData,{resetScopedData:identityChanged,identity,relaySnapshot:relaySnapshotToCommit,relayCredential:relayAuth,serverSnapshot:serverSnapshotData,snapshotBaseSavedAt:nextFullSnapshotAt});
    if(identityChanged){
      for(const store of CACHE_DATA_STORES)state[store]=Array.isArray(mergedData[store])?mergedData[store]:[];
      state.permissions=mergedData.permissions;
      state.cash=null;
      state.debtors=mergedData.debtors||[];
      state.products=mergedData.products||[];
      state.customers=mergedData.customers||[];
      state.sales=mergedData.sales||[];
      state.expenses=mergedData.expenses||[];
      state.favorites=mergedData.favorites||[];
    }
    state={...state,...mergedData,user:data.user};
    lastSnapshotKey=String(data.snapshotKey||'');
    if(complete)lastFullDownloadAt=Date.now();
    snapshotBase=Number.isSafeInteger(data.snapshotVersion)&&lastSnapshotKey
      ?{key:lastSnapshotKey,version:data.snapshotVersion,data:JSON.parse(serverCopy)}:null;
    // A first-time relay cursor is valid only when the server supplies a
    // coordinated, complete historical snapshot and its matching relay
    // high-water sequence. A timestamp-only bootstrap is not such a boundary.
    if(completeRelaySnapshot){
      try{window.AndroidAuth?.saveRelayCursor?.(String(relaySnapshot.storeId),Number(relaySnapshot.sequence))}catch{}
    }
    // Cache a device/store-scoped relay token while Windows is reachable.
    // Outbound offline creates can then be appended even if a complete inbound
    // bootstrap cursor is not yet available on this device.
    if(activeApiBase)await getRelayToken().catch(error=>console.warn('[BAZAAR-RELAY] Token prefetch deferred:',error?.message||error));
    const pendingLocalOperations=[...(await all('queue')),...(await all('relayPendingOps'))];
    for(const row of pendingLocalOperations){
      if(String(row.accountId||'')!==accountId||String(row.storeId||'')!==storeId)continue;
      if(row.entityType==='sale'){
        const sale=localSaleFromPayload(row,row.payload||{});
        if(!(state.sales||[]).some(s=>String(s.id)===String(sale.id)))state.sales=[sale,...(state.sales||[])];
        if(sale.customer_id){
          const debtor=(state.debtors||[]).find(item=>String(item.id)===String(sale.customer_id));
          if(!debtor?.local_operation_ids?.includes(String(row.id)))updateLocalDebt(sale.customer_id,Math.max(0,sale.total-sale.paid),row.id);
        }
      }else if(row.entityType==='product'){
        const p=row.payload||{},id=String(p.id||'');
        if(id&&!state.products.some(item=>String(item.id)===id)){
          const product={...p,current_stock:p.stock,purchase_price:p.purchasePrice,sale_price:p.salePrice,minimum_stock:p.minimumStock,category_id:p.categoryId,unit_id:p.unitId,active:true,local_pending:true,relay_pending:true};
          state.products=[product,...state.products];await put('products',product);
        }
      }else if(row.entityType==='product_update'){
        const p=row.payload||{},id=String(p.id||'');
        const existing=state.products.find(item=>String(item.id)===id);
        if(existing){
          const updated={...existing,...p,current_stock:p.keepStock?existing.current_stock:p.stock,purchase_price:p.purchasePrice,sale_price:p.salePrice,minimum_stock:p.minimumStock,category_id:p.categoryId,unit_id:p.unitId,local_pending:true,relay_pending:true};
          state.products=state.products.map(item=>String(item.id)===id?updated:item);await put('products',updated);
        }
      }else if(row.entityType==='customer'){
        const id=String(row.payload?.id||row.payload?.localId||`local-${row.id}`);
        if(!(state.customers||[]).some(c=>String(c.id)===id))state.customers=[{id,...row.payload,active:true,local_pending:true},...(state.customers||[])];
      }else if(row.entityType==='customer_update'){
        const p=row.payload||{},id=String(p.id||'');
        const existing=state.customers.find(item=>String(item.id)===id);
        if(existing){
          const updated={...existing,...p,local_pending:true,relay_pending:true};
          state.customers=state.customers.map(item=>String(item.id)===id?updated:item);await put('customers',updated);
        }
      }else if(row.entityType==='customer_payment'){
        const p=row.payload||{},payment=p.payment||{},customerId=String(p.customerId||'');
        const debtor=(state.debtors||[]).find(item=>String(item.id)===customerId);
        if(!debtor?.local_operation_ids?.includes(String(row.id)))updateLocalDebt(customerId,-Number(payment.amount||0),row.id);
        if(payment.id&&!state.customerPayments.some(item=>String(item.id)===String(payment.id))){
          const localPayment={...payment,customer_id:customerId,local_pending:true,operation_id:row.id};
          state.customerPayments=[localPayment,...state.customerPayments];await put('customerPayments',localPayment);
        }
      }else if(row.entityType==='return'){
        const p=row.payload||{},ret=p.return||{},returnId=String(p.returnId||ret.id||'');
        if(returnId&&!state.returns.some(item=>String(item.id)===returnId)){
          const localReturn={...ret,id:returnId,items:p.items||[],local_pending:true,operation_id:row.id};
          state.returns=[localReturn,...state.returns];await put('returns',localReturn);
        }
        const saleId=String(p.saleId||'');
        const sale=state.sales.find(item=>String(item.id)===saleId);
        if(sale&&!sale.local_pending){
          const updated={...sale,status:'partially_returned',local_pending:true};
          state.sales=state.sales.map(item=>String(item.id)===saleId?updated:item);await put('sales',updated);
        }
        for(const item of p.items||[]){
          const productId=String(item.productId||''),product=state.products.find(value=>String(value.id)===productId);
          if(!product)continue;
          const applied=Array.isArray(product.local_return_operation_ids)?product.local_return_operation_ids.map(String):[];
          if(applied.includes(String(row.id)))continue;
          const updated={...product,current_stock:Number(product.current_stock||0)+Number(item.quantity||0),
            local_pending:true,relay_pending:true,local_return_operation_ids:[...applied,String(row.id)].slice(-100)};
          state.products=state.products.map(value=>String(value.id)===productId?updated:value);await put('products',updated);
        }
      }else if(row.entityType==='expense'){
        if(!(state.expenses||[]).some(x=>String(x.id)===String(row.id)))state.expenses=[{id:row.id,...row.payload,created_at:row.createdAt,local_pending:true},...(state.expenses||[])];
      }
    }
    await reconcileLocalReferences().catch(()=>{});
    console.info('[BAZAAR-SYNC-MONITOR]',JSON.stringify({device:'phone',stage:'bootstrap_applied',kind:complete?'full':'delta_or_cached',version:Number(data?.snapshotVersion||0),elapsedMs:Date.now()-monitorStartedAt,at:new Date().toISOString()}));
    if(!silent)setStatus('تم تحديث البيانات','ok',{action:true});
    return true;
  }catch(e){
    console.error('[BAZAAR-SYNC-MONITOR]',JSON.stringify({device:'phone',stage:'bootstrap_failed',request:monitorRequestType,elapsedMs:Date.now()-monitorStartedAt,error:String(e?.message||e).slice(0,180),at:new Date().toISOString()}));
    await loadLocal().catch(()=>{});
    const reachable=await recoverConnection('bootstrap-failed');
    if(!silent)setStatus(reachable?'تم الحفاظ على الاتصال بالخادم.':'لا يمكن الوصول للخادم — تم تشغيل البيانات المحلية.','warn');
    return null;
  }finally{bootstrapBusy=false}
}

async function importNativeRelayInbox(){
  try{
    if(!window.AndroidAuth?.takeRelayInbox)return 0;
    const batch=JSON.parse(window.AndroidAuth.takeRelayInbox()||'{}');
    const storeId=String(batch.storeId||''),cursorScope=String(batch.cursorScope||'');let sequence=Number(batch.sequence);
    if(batch.ready!==true||!storeId||!Number.isSafeInteger(sequence)||sequence<0||!Array.isArray(batch.events))return 0;
    const current=(await all('meta')).find(row=>row.id===RELAY_CURSOR_META_ID);
    if(current?.storeId&&String(current.storeId)!==storeId)return 0;
    const scopeChanged=Boolean(cursorScope&&current?.cursorScope!==cursorScope);
    if(scopeChanged)await clear('relayInbox');
    else sequence=Math.max(sequence,Number(current?.sequence)||0);
    const existing=await all('relayInbox');
    const known=new Set(existing.map(row=>String(row.id)));
    let saved=0;
    for(const event of batch.events){
      const eventSequence=Number(event?.sequence);
      if(String(event?.store_id||'')!==storeId||!String(event?.operation_id||'')||
        !Number.isSafeInteger(eventSequence)||eventSequence<=0||eventSequence>sequence||
        !event?.payload||typeof event.payload!=='object'||Array.isArray(event.payload))return 0;
      const id=storeId+':'+event.operation_id;
      if(known.has(id))continue;
      await put('relayInbox',{...event,id,receivedAt:new Date().toISOString(),applyStatus:'pending'});
      known.add(id);saved++;
    }
    await put('meta',{id:RELAY_CURSOR_META_ID,sequence,storeId,...(cursorScope?{cursorScope}:{}),updatedAt:new Date().toISOString(),source:'android-background'});
    try{window.AndroidAuth.acknowledgeRelayInbox?.(sequence)}catch{}
    // Import only; applying waits until the server confirms the current permission scope.
    return saved;
  }catch{return 0}
}
async function markRelayOperationPending(row){
  const p=row?.payload||{},updates=[];
  const add=(store,id)=>{if(id!==undefined&&id!==null&&String(id))updates.push({store,id:String(id)});};
  if(row.entityType==='product'||row.entityType==='product_update')add('products',p.id||p.localId);
  else if(row.entityType==='customer'||row.entityType==='customer_update')add('customers',p.id||p.localId);
  else if(row.entityType==='sale'){add('sales',row.id);if(p.customerId)add('debtors',p.customerId);for(const item of p.items||[])add('products',item.productId);}
  else if(row.entityType==='expense')add('expenses',row.id);
  else if(row.entityType==='expense_delete')add('expenses',p.expenseId||p.expense?.id);
  else if(row.entityType==='customer_payment'){add('debtors',p.customerId);add('customerPayments',p.payment?.id);}
  else if(row.entityType==='return'){add('returns',p.returnId||p.return?.id);add('sales',p.saleId);for(const item of p.items||[])add('products',item.productId);}
  const unique=[...new Map(updates.map(item=>[item.store+'|'+item.id,item])).values()];
  for(const update of unique){
    const current=(await all(update.store)).find(item=>String(item.id)===update.id);
    if(!current)continue;
    const next={...current,local_pending:true,relay_pending:true};
    if(row.entityType==='sale'&&update.store==='sales')next.cloud_relayed=true;
    if(row.entityType==='sale'&&update.store==='products')next.local_sale_operation_ids=[...new Set([...(next.local_sale_operation_ids||[]).map(String),String(row.id)])].slice(-100);
    await put(update.store,next);
    state[update.store]=(state[update.store]||[]).map(item=>String(item.id)===update.id?next:item);
  }
}
async function applyNativeRelayAcknowledgements(){
  try{
    if(!window.AndroidAuth?.takeRelayAcknowledgements)return 0;
    const ids=JSON.parse(window.AndroidAuth.takeRelayAcknowledgements()||'[]');
    if(!Array.isArray(ids))return 0;
    let accepted=0;
    for(const id of ids){
      const row=(await all('queue')).find(item=>String(item.id)===String(id));
      if(!row)continue;
      // Native ACK means accepted into the cloud relay outbox, not yet applied by Windows.
      await put('relayPendingOps',{...row,relayAccepted:true,acceptedAt:new Date().toISOString()});
      await del('queue',row.id);
      await markRelayOperationPending(row);
      accepted++;
    }
    return accepted;
  }catch{return 0}
}
async function loadLocal(){
  const metaRows=await all('meta');
  const storedIdentity=metaRows.find(row=>row.id==='mobile-store-identity');
  const storedRelay=metaRows.find(row=>row.id===RELAY_TOKEN_META_ID)||{};
  const auth=readNativeRelayCredentials()||relayAccessCredentialMemory||storedRelay;
  const activeAccountId=String(auth?.userId||auth?.user?.id||'');
  const activeStoreId=String(auth?.storeId||'');
  const cachedAccountId=String(storedIdentity?.accountId||storedRelay.userId||'');
  const cachedStoreId=String(storedIdentity?.storeId||storedRelay.storeId||metaRows.find(row=>row.id===RELAY_CURSOR_META_ID)?.storeId||'');
  const hasPriorSnapshot=Boolean(metaRows.some(row=>row.id==='bootstrap')||storedIdentity||storedRelay.storeId);
  const identityMismatch=Boolean(activeAccountId&&activeStoreId&&hasPriorSnapshot&&
    (cachedAccountId!==activeAccountId||cachedStoreId!==activeStoreId));
  if(identityMismatch){
    for(const store of CACHE_DATA_STORES)state[store]=[];
    state.permissions=[];state.cash=null;state.user=null;
    console.warn('[BAZAAR-IDENTITY] Local cache hidden until the active account/store bootstrap is verified.');
    return false;
  }
  for(const store of CACHE_DATA_STORES)state[store]=await all(store);
  await applyNativeRelayAcknowledgements();
  await importNativeRelayInbox();
  return true;
}

async function enqueue(entityType,payload){
  if(DEMO_MODE)throw new Error('هذه معاينة ببيانات وهمية؛ الحفظ والمزامنة معطّلان.');
  const native=readNativeRelayCredentials();
  const cached=(await all('meta')).find(item=>item.id===RELAY_TOKEN_META_ID)||{};
  const accountId=String(native?.userId||native?.user?.id||relayAccessCredentialMemory?.userId||cached.userId||state.user?.id||'');
  const storeId=String(native?.storeId||relayAccessCredentialMemory?.storeId||cached.storeId||'');
  if(!accountId||!storeId)throw new Error('تعذر حفظ العملية دون التحقق من هوية الحساب والمحل. أعد الاتصال بالمحل أولاً.');
  const row={id:uid(),entityType,payload,accountId,storeId,createdAt:new Date().toISOString(),deviceId:deviceId()};
  await put('queue',row);return row;
}

// Relay pulls are first persisted as typed inbox envelopes. Only event families
// with explicit transactional cache handlers are applied; unresolved events
// remain blocked in sequence rather than being skipped or force-applied.
const RELAY_TOKEN_META_ID='mobile-relay-token';
const RELAY_CURSOR_META_ID='mobile-relay-cursor';
let relayPullBusy=false;
let relayAccessCredentialMemory=null;

function isTrustedRelayUrl(value){try{const url=new URL(String(value||''));return url.protocol==='https:'&&url.hostname==='sfkexloenuyjkofkrktl.supabase.co'&&(url.pathname==='/functions/v1/payzina-sync-relay'||url.pathname==='/functions/v1/mobile-sync-relay')&&!url.username&&!url.password&&!url.search&&!url.hash;}catch{return false;}}
function readNativeRelayCredentials(){try{const raw=window.AndroidAuth?.getRelayCredentials?.();return raw?JSON.parse(raw):null;}catch{return null;}}
function persistNativeRelayCredentials(value){try{if(value&&value.token&&value.relayUrl&&value.expiresAt&&value.refreshToken&&window.AndroidAuth&&window.AndroidAuth.saveRelayCredentials)window.AndroidAuth.saveRelayCredentials(String(value.token),String(value.relayUrl),String(value.expiresAt),String(value.refreshToken),String(value.storeId||''),String(value.deviceId||''),String(value.userId||value.user?.id||''));}catch{}}
async function cacheRelayAccessCredential(value){if(!isTrustedRelayUrl(value?.relayUrl))throw new Error('Relay endpoint is not trusted.');const cached={id:RELAY_TOKEN_META_ID,expiresAt:value.expiresAt,relayUrl:value.relayUrl,storeId:String(value.storeId||''),deviceId:String(value.deviceId||''),userId:String(value.userId||value.user?.id||'')};await put('meta',cached);persistNativeRelayCredentials(value);relayAccessCredentialMemory={...value};return relayAccessCredentialMemory;}
async function refreshRelayCredentialOffline(source){
  if(!window.AndroidAuth?.refreshRelayCredentials)return null;
  const raw=window.AndroidAuth.refreshRelayCredentials();
  const issued=raw?JSON.parse(raw):null;
  if(!issued?.token||!issued?.relayUrl||!issued?.expiresAt)throw new Error('تعذر تجديد صلاحية المزامنة السحابية.');
  return cacheRelayAccessCredential({id:RELAY_TOKEN_META_ID,...issued});
}
// The relay rejects phone requests that lack the installation signature.
function relayRequestHeaders(auth,body){
  const headers={'Content-Type':'application/json',Authorization:`Bearer ${auth.token}`};
  if(window.AndroidAuth?.signRequest){
    const url=new URL(auth.relayUrl);
    const signed=window.AndroidAuth.signRequest('POST',url.pathname+url.search,body);
    if(!signed)throw new Error('تعذر توقيع طلب المزامنة بمفتاح هذا التثبيت.');
    Object.assign(headers,JSON.parse(signed));
  }
  return headers;
}
async function getRelayToken(forceRefresh=false){
  let cached=(await all('meta')).find(row=>row.id===RELAY_TOKEN_META_ID);
  if(cached?.token){const sanitized={...cached};delete sanitized.token;await put('meta',sanitized);cached=sanitized;}
  const native=readNativeRelayCredentials();
  const candidate=native?.token?native:(relayAccessCredentialMemory?.token?relayAccessCredentialMemory:cached);
  const source=candidate?.relayUrl&&isTrustedRelayUrl(candidate.relayUrl)?candidate:null;
  const expiresAt=Date.parse(source?.expiresAt||'')||0;
  if(!forceRefresh&&source?.token&&expiresAt>Date.now()&&source?.relayUrl){if(native?.refreshToken)persistNativeRelayCredentials(native);return source;}
  if(state.online&&activeApiBase&&token()){
    try{
      const issued=await api('/mobile/relay-token',{method:'POST',body:JSON.stringify({deviceId:deviceId()}),preserveConnection:true});
      if(!issued?.token||!issued?.relayUrl||!issued?.expiresAt||!issued?.refreshToken)throw new Error('Relay token response is incomplete.');
      return await cacheRelayAccessCredential({id:RELAY_TOKEN_META_ID,...issued});
    }catch(error){
      if(!window.AndroidAuth?.refreshRelayCredentials&&expiresAt<=Date.now())throw error;
    }
  }
  if(source?.token&&source?.relayUrl){
    try{return await refreshRelayCredentialOffline(source);}
    catch(error){if(expiresAt<=Date.now())throw error;}
  }
  if(source?.token&&expiresAt>Date.now())return source;
  return null;
}

const PHONE_HEARTBEAT_INTERVAL_MS=5*60*1000;
let phoneHeartbeatTimer=null,phoneHeartbeatBusy=false;
async function sendPhoneHeartbeat(){
  if(phoneHeartbeatBusy||!token()||!navigator.onLine||document.visibilityState==='hidden')return;
  phoneHeartbeatBusy=true;
  try{
    await api('/mobile/heartbeat',{method:'POST',body:'{}',preserveConnection:true,timeoutMs:12000});
  }catch(error){
    console.debug('[BAZAAR-HEARTBEAT] deferred:',error?.message||'unavailable');
  }finally{phoneHeartbeatBusy=false;}
}
function startPhoneHeartbeat(){
  if(phoneHeartbeatTimer)return;
  phoneHeartbeatTimer=setInterval(()=>{void sendPhoneHeartbeat();},PHONE_HEARTBEAT_INTERVAL_MS);
  setTimeout(()=>{void sendPhoneHeartbeat();},15000);
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='visible')void sendPhoneHeartbeat();
  });
  window.addEventListener('focus',()=>void sendPhoneHeartbeat());
}
startPhoneHeartbeat();

async function pullRelayInbox(){
  if(relayPullBusy||!token())return 0;
  relayPullBusy=true;
  let saved=0;
  try{
    await importNativeRelayInbox();
    let cursorRow=(await all('meta')).find(row=>row.id===RELAY_CURSOR_META_ID);
    // Never replay historical stock/financial events over a timestamp-only
    // snapshot. Existing devices retain their durable cursor; a new device
    // waits for the server's coordinated complete-snapshot contract.
    if(!cursorRow){
      console.warn('[BAZAAR-RELAY] Initial pull held: coordinated historical bootstrap is not available yet.');
      return 0;
    }
    const auth=await getRelayToken();
    if(!auth?.token||!auth?.relayUrl)return 0;
    if(cursorRow.storeId && String(cursorRow.storeId)!==String(auth.storeId))
      throw new Error('Relay bootstrap cursor belongs to a different store.');
    let cursor=Math.max(0,Number(cursorRow?.sequence)||0);
    for(let page=0;page<5;page++){
      const body=JSON.stringify({action:'pull',after:cursor,limit:100,cursorScope:String(cursorRow?.cursorScope||'')});
      const response=await fetch(auth.relayUrl,{method:'POST',cache:'no-store',headers:relayRequestHeaders(auth,body),body});
      const result=await response.json().catch(()=>null);
      if(!response.ok)throw new Error(result?.error||`Relay pull failed (${response.status}).`);
      if(!Array.isArray(result?.events)||!Number.isSafeInteger(result?.nextCursor)||
          !/^[0-9a-f]{64}$/i.test(String(result?.cursorScope||''))||
          !Number.isSafeInteger(result?.cursorBaseSequence)||result.cursorBaseSequence<0||
          typeof result?.scopeChanged!=='boolean')throw new Error('Relay returned an invalid event batch.');
      if(result.scopeChanged){
        cursor=Number(result.cursorBaseSequence);
        await clear('relayInbox');
        try{window.AndroidAuth?.saveRelayCursorScope?.(String(auth.storeId),cursor,String(result.cursorScope))}catch{}
      }
      if(Number(result.nextCursor)<cursor)throw new Error('Relay returned an invalid event cursor.');
      const events=result.events;
      let maxSequence=cursor;
      for(const event of events){
        const sequence=Number(event?.sequence);
        if(!Number.isSafeInteger(sequence)||sequence<=cursor||sequence>Number(result.nextCursor)||
            String(event?.store_id||'')!==String(auth.storeId)||
            !String(event?.operation_id||'')||!String(event?.event_type||'')||
            !event?.payload||typeof event.payload!=='object'||Array.isArray(event.payload)){
          throw new Error('Relay event envelope validation failed.');
        }
        const id=`${auth.storeId}:${event.operation_id}`;
        await put('relayInbox',{...event,id,receivedAt:new Date().toISOString(),applyStatus:'pending'});
        maxSequence=Math.max(maxSequence,sequence);
        saved++;
      }
      // Cursor advances only after every event in this batch has been durably
      // written. Empty/filtered pages may advance to the relay high-water mark.
      const nextCursor=Number(result.nextCursor);
      if(events.length&&maxSequence>nextCursor)throw new Error('Relay cursor precedes an event sequence.');
      if(events.length===100&&nextCursor<=cursor)throw new Error('Relay cursor did not advance.');
      await put('meta',{id:RELAY_CURSOR_META_ID,sequence:nextCursor,storeId:String(auth.storeId),cursorScope:String(result.cursorScope),updatedAt:new Date().toISOString()});
      try{window.AndroidAuth?.saveRelayCursorScope?.(String(auth.storeId),Number(nextCursor),String(result.cursorScope))}catch{}
      cursor=nextCursor;
      if(events.length<100)break;
    }
    const applied=await applyPendingRelayInbox(200);
    if(applied.conflicts)console.warn('[BAZAAR-RELAY] Events awaiting safe handlers:',applied.conflicts);
    return saved;
  }catch(error){
    console.warn('[BAZAAR-RELAY] Inbox pull deferred:',error?.message||error);
    return saved;
  }finally{relayPullBusy=false}
}

// Apply only event families whose complete snapshots and local cache semantics
// are validated. Each cache mutation and inbox status transition commits in one
// IndexedDB transaction. Missing dependencies or unsafe financial/stock deltas
// remain conflicted until an operator reconciles the source records.
const RELAY_APPLIER_STORES=['relayInbox','products','customers','expenses','sales','inventoryMovements','customerPayments','returns','debtors','catalog','suppliers','supplierDebts','supplierPayments'];
let relayApplyBusy=false;

function relayEventPatch(event){
  const type=String(event?.event_type||'');
  const payload=event?.payload||{};
  if(type.startsWith('category.')||type.startsWith('unit.')){
    const isCategory=type.startsWith('category.');
    const kind=isCategory?'category':'unit';
    const row=payload[kind];
    if(!row?.id||!row?.name)return {error:kind+' snapshot is incomplete.'};
    const allowed=[kind+'.created',kind+'.updated',kind+'.deactivated'];
    if(!allowed.includes(type))return {blocked:true,error:'Unsupported '+kind+' event.'};
    return {kind:'catalog',catalogType:isCategory?'categories':'units',
      row:{...row,active:type===kind+'.deactivated'?false:row.active!==false}};
  }
  if(type.startsWith('product.')){
    const row=payload.product;
    if(!row?.id||!row?.name)return {error:'Product snapshot is incomplete.'};
    const productRow={...row,barcodes:Array.isArray(payload.barcodes)?payload.barcodes:(Array.isArray(row.barcodes)?row.barcodes:[])};
    if(type==='product.deleted')return {store:'products',row:{...productRow,active:false,deleted:true}};
    if(!['product.created','product.updated','product.price_updated'].includes(type))
      return {error:'Unsupported product event.'};
    let openingStockMovement=null;
    if(type==='product.created'&&payload.openingStockMovement){
      const movement=payload.openingStockMovement,quantity=Number(movement.quantity);
      if(!movement.id||!Number.isFinite(quantity)||quantity<=0||Math.abs(quantity-Number(row.current_stock||0))>0.000001)
        return {error:'Product opening stock movement is incomplete or inconsistent.'};
      openingStockMovement={...movement,id:String(movement.id),product_id:String(row.id),type:'OPENING',quantity};
    }
    if(type==='product.updated'&&payload.keepStock===true)delete productRow.current_stock;
    return {store:'products',row:productRow,openingStockMovement};
  }
  if(type.startsWith('customer.')){
    const row=payload.customer;
    if(!row?.id||!row?.name)return {error:'Customer snapshot is incomplete.'};
    if(!['customer.created','customer.updated','customer.activated','customer.deactivated'].includes(type))
      return {error:'Unsupported customer event.'};
    return {store:'customers',row:{...row,active:type==='customer.deactivated'?false:
      (type==='customer.activated'?true:row.active!==false)}};
  }
  if(type==='expense.created'||type==='expense.cancelled'){
    const row=payload.expense;
    if(!row?.id)return {error:'Expense snapshot is incomplete.'};
    return {store:'expenses',row:{...row,status:type==='expense.cancelled'?'cancelled':(row.status||'active')}};
  }
  if(type==='stock.adjusted'){
    const movement=payload.movement||{};
    const productId=payload.productId||movement.product_id||movement.productId;
    const quantity=Number(payload.quantity??movement.quantity);
    const movementId=movement.id||event.entity_id;
    const movementType=movement.type||(quantity>0?'ADJUSTMENT_IN':'ADJUSTMENT_OUT');
    if(!productId||!movementId||!Number.isFinite(quantity)||quantity===0)
      return {error:'Stock event requires a stable movement ID, product ID and non-zero quantity.'};
    return {kind:'stock',productId,movementId:String(movementId),
      quantity,movement:{...movement,id:String(movementId),product_id:String(productId),type:movementType,quantity}};
  }
  if(type==='sale.created'){
    const sale=payload.sale,items=payload.items,generatedPayments=payload.generatedCustomerPayments;
    const paymentRows=payload.payments,paymentAllocations=payload.paymentAllocations;
    if(!sale?.id||!sale.invoice_number||!Array.isArray(items)||!items.length)
      return {error:'Sale event is missing its stable sale snapshot or items.'};
    if(items.some(item=>!(item.saleItemId||item.sale_item_id||item.id)))
      return {error:'Sale event is missing stable sale-item IDs.'};
    if(!Array.isArray(generatedPayments)||!Array.isArray(paymentRows)||!Array.isArray(paymentAllocations))
      return {blocked:true,error:'Sale event is missing stable payment or debt-allocation snapshots.'};
    const normalizedItems=items.map(item=>{
      const direct=item.itemType==='direct_amount'||item.item_type==='direct_amount'||!(item.productId||item.product_id);
      const productId=item.productId||item.product_id||null;
      const quantity=Number(item.quantity);
      if(!Number.isFinite(quantity)||quantity<=0)return null;
      return {...item,id:String(item.saleItemId||item.sale_item_id||item.id),product_id:direct?null:String(productId||''),quantity,item_type:direct?'direct_amount':'product'};
    });
    if(normalizedItems.some(item=>!item))return {error:'Sale contains an invalid item quantity.'};
    for(const payment of paymentRows){
      if(!payment?.id||String(payment.sale_id)!==String(sale.id)||!Number.isFinite(Number(payment.amount))||Number(payment.amount)<0)
        return {error:'Sale payment snapshot is invalid.'};
    }
    const paidTotal=Math.round(paymentRows.reduce((sum,row)=>sum+Number(row.amount||0),0)*100);
    if(paidTotal!==Math.round(Number(sale.paid||0)*100))return {error:'Sale payment rows do not reconcile with the invoice paid amount.'};
    for(const payment of generatedPayments){
      if(!payment?.id||String(payment.source_sale_id)!==String(sale.id)||
        String(payment.customer_id)!==String(sale.customer_id)||!Number.isFinite(Number(payment.amount))||Number(payment.amount)<=0)
        return {error:'Sale-generated customer payment has invalid sale/customer linkage or amount.'};
    }
    if(generatedPayments.length&&!sale.customer_id)return {error:'Guest sale cannot create customer-ledger payments.'};
    const normalizedGenerated=generatedPayments.map(payment=>({...payment,
      allocations:paymentAllocations.filter(row=>String(row.customer_payment_id)===String(payment.id))
        .map(row=>({saleId:row.sale_id,sale_id:row.sale_id,amount:Number(row.amount)}))
    }));
    return {kind:'sale',sale:{...sale,items:normalizedItems,payments:paymentRows},items:normalizedItems,
      payments:normalizedGenerated,paymentRows,paymentAllocations};
  }
  if(type==='sale.updated'){
    const revision=payload.revision, before=revision?.before, after=revision?.after;
    if(revision?.contractVersion!==1||!Number.isSafeInteger(Number(revision.revisionNo))||Number(revision.revisionNo)<1||
      !before?.sale?.id||!after?.sale?.id||String(before.sale.id)!==String(after.sale.id)||
      !Array.isArray(before.items)||!Array.isArray(after.items)||!Array.isArray(before.payments)||
      !Array.isArray(after.payments)||!Array.isArray(before.generatedCustomerPayments)||
      !Array.isArray(after.generatedCustomerPayments)||!Array.isArray(before.paymentAllocations)||
      !Array.isArray(after.paymentAllocations)||!before.customerLedger||!after.customerLedger||
      !Array.isArray(before.customerLedger.customerIds)||!Array.isArray(after.customerLedger.customerIds)||
      !Array.isArray(before.customerLedger.payments)||!Array.isArray(after.customerLedger.payments)||
      !Array.isArray(before.customerLedger.allocations)||!Array.isArray(after.customerLedger.allocations)||
      before.items.length>20000||after.items.length>20000||
      before.customerLedger.payments.length>20000||after.customerLedger.payments.length>20000||
      before.customerLedger.allocations.length>20000||after.customerLedger.allocations.length>20000)
      return {blocked:true,error:'Sale update revision contract is incomplete, oversized or unsupported.'};
    const normalizeItems=rows=>rows.map(item=>({...item,id:String(item.id||item.saleItemId||item.sale_item_id||''),
      product_id:item.product_id||item.productId||null,item_type:item.item_type||item.itemType||(item.product_id||item.productId?'product':'direct_amount')}));
    const normalizedBefore={...before,items:normalizeItems(before.items)};
    const normalizedAfter={...after,items:normalizeItems(after.items)};
    if(normalizedBefore.items.some(item=>!item.id||!Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0)||
      normalizedAfter.items.some(item=>!item.id||!Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0))
      return {error:'Sale revision contains invalid or unstable sale-item rows.'};
    return {kind:'sale-update',revision:{...revision,before:normalizedBefore,after:normalizedAfter}};
  }
  if(type==='sale.cancelled'){
    const sale=payload.sale;
    if(!sale?.id)return {error:'Sale cancellation is missing its sale identifier.'};
    return {kind:'sale-cancel',sale};
  }
  if(type==='return.created'){
    const ret=payload.return,saleId=payload.saleId||ret?.sale_id,items=payload.items;
    if(!ret?.id||!saleId||!Array.isArray(items)||!items.length)return {error:'Return event is missing its return and item snapshots.'};
    if(!Number.isFinite(Number(ret.total))||Number(ret.total)<0)
      return {error:'Return total must be a valid non-negative amount.'};
    if(items.some(item=>!item.saleItemId||!item.productId||!Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0||
      !Number.isFinite(Number(item.refundTotal??item.refund_total??0))||Number(item.refundTotal??item.refund_total??0)<0))
      return {error:'Return item requires stable IDs, a positive quantity and a valid refund amount.'};
    return {kind:'return',return:{...ret,sale_id:saleId,items},saleId,items};
  }
  if(type==='product.returned'){
    const returns=payload.return?.returns;
    if(!Array.isArray(returns)||!returns.length)return {error:'Product return event is missing return snapshots.'};
    const patches=returns.map(ret=>({return:ret,saleId:ret.sale_id,items:ret.items}));
    if(patches.some(x=>!x.return?.id||!x.saleId||!Array.isArray(x.items)||!x.items.length||
      !Number.isFinite(Number(x.return.total))||Number(x.return.total)<0||
      x.items.some(item=>!item.saleItemId||!item.productId||!Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0||
        !Number.isFinite(Number(item.refundTotal??item.refund_total??0))||Number(item.refundTotal??item.refund_total??0)<0)))
      return {error:'Product return contains an incomplete return or item snapshot.'};
    return {kind:'returns',returns:patches};
  }
  if(type==='supplier.created'){
    const row=payload.supplier;
    if(!row?.id||String(row.id)!==String(event?.entity_id||'')||!String(row.name||'').trim())
      return {error:'Supplier event is missing its stable ID or name.'};
    return {kind:'supplier-create',store:'suppliers',row:{
      ...row,id:String(row.id),name:String(row.name).trim(),phone:row.phone||null,
      active:row.active!==false,created_at:row.created_at||event.created_at||null,
      updated_at:row.updated_at||event.created_at||null
    }};
  }
  if(type==='supplier.debt.created'||type==='supplier.payment.created'){
    const isDebt=type==='supplier.debt.created';
    const source=isDebt?payload.debt:payload.payment;
    const supplierId=String(payload.supplierId||'');
    const amount=Number(source?.amount);
    if(!source?.id||String(source.id)!==String(event?.entity_id||'')||!supplierId||
       !Number.isFinite(amount)||amount<=0)
      return {error:'Supplier ledger event has invalid IDs or amount.'};
    return {kind:'supplier-entry',store:isDebt?'supplierDebts':'supplierPayments',
      supplierId,row:{...source,id:String(source.id),supplier_id:supplierId,amount,
        note:source.note||null,status:source.status||'active',
        created_at:source.created_at||event.created_at||null}};
  }
  if(type.startsWith('customer_payment.')){
    const payment=payload.payment,customerId=payload.customerId;
    if(!customerId||!payment?.id)return {error:'Customer payment event is missing stable IDs.'};
    if(type!=='customer_payment.deleted'&&(!Number.isFinite(Number(payment.amount))||Number(payment.amount)<=0))
      return {error:'Customer payment amount must be positive.'};
    if(type==='customer_payment.deleted'&&!payload.deleted)return {error:'Customer payment deletion is missing its tombstone.'};
    if(!['customer_payment.created','customer_payment.updated','customer_payment.deleted'].includes(type))
      return {blocked:true,error:'Unsupported customer payment event.'};
    return {kind:'customer-payment',eventType:type,customerId,payment};
  }
  return {blocked:true,error:'This event requires a dedicated transactional handler.'};
}


function relaySnapshotValue(value,kind){
  if(value===undefined||value===null)return null;
  if(kind==='number'){const number=Number(value);return Number.isFinite(number)?number:'invalid:'+String(value);}
  if(kind==='date'){const time=new Date(value).getTime();return Number.isFinite(time)?time:'invalid:'+String(value);}
  return String(value);
}
function relaySnapshotRowsEqual(actual,expected,fields){
  if(!Array.isArray(actual)||!Array.isArray(expected))return false;
  const normalize=row=>fields.map(([field,kind])=>relaySnapshotValue(row?.[field],kind));
  const sort=rows=>rows.map(normalize).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify(sort(actual))===JSON.stringify(sort(expected));
}
function relaySaleDebtContribution(sale,generatedPayments,customer){
  if(!sale?.customer_id||customer?.is_default)return 0;
  const invoiceDebt=Math.max(0,Number(sale.total||0)-Number(sale.paid||0));
  const generated=(generatedPayments||[]).reduce((sum,row)=>sum+Number(row.amount||0),0);
  return Math.round((invoiceDebt-generated)*100)/100;
}

function adjustRelayDebtorTx(tx,customerId,delta){
  if(!customerId||!Number.isFinite(Number(delta))||Number(delta)===0)return;
  const store=tx.objectStore('debtors');
  const req=store.get(customerId);
  req.onsuccess=()=>{
    const current=req.result||null;
    const customer=(state.customers||[]).find(row=>String(row.id)===String(customerId));
    const balance=Math.max(0,Number(current?.balance||0)+Number(delta));
    store.put({...(current||{}),id:customerId,name:current?.name||customer?.name||'عميل',balance});
  };
}

async function applyOneRelayInboxEvent(event){
  const patch=relayEventPatch(event);
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(RELAY_APPLIER_STORES,'readwrite');
    const inbox=tx.objectStore('relayInbox');
    const target=patch.store?tx.objectStore(patch.store):null;
    const get=inbox.get(event.id);
    let outcome='pending';
    get.onsuccess=()=>{
      const current=get.result;
      if(!current||current.applyStatus==='applied'||current.applyStatus==='duplicate'){
        outcome='applied';return;
      }
      if(current.applyStatus==='conflict') {outcome='conflict';return;}
      if(patch.error){
        inbox.put({...current,applyStatus:patch.blocked?'blocked':'conflict',applyError:patch.error,
          appliedAt:new Date().toISOString()});
        outcome=patch.blocked?'blocked':'conflict';return;
      }
      if(patch.kind==='catalog'){
        const catalogStore=tx.objectStore('catalog');
        const catalogReq=catalogStore.get('catalog');
        catalogReq.onsuccess=()=>{
          const catalog=catalogReq.result||{id:'catalog',categories:[],units:[]};
          const rows=Array.isArray(catalog[patch.catalogType])?[...catalog[patch.catalogType]]:[];
          const index=rows.findIndex(row=>String(row.id)===String(patch.row.id));
          if(patch.row.active===false){
            if(index>=0)rows.splice(index,1);
          }else if(index>=0)rows[index]={...rows[index],...patch.row};
          else rows.push(patch.row);
          catalogStore.put({...catalog,[patch.catalogType]:rows});
          inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});
          outcome='applied';
        };
        return;
      }
      if(patch.kind==='stock'){
        const movementStore=tx.objectStore('inventoryMovements');
        const movementReq=movementStore.get(patch.movementId);
        movementReq.onsuccess=()=>{
          const existingMovement=movementReq.result||null;
          if(existingMovement){
            if(String(existingMovement.product_id)!==String(patch.productId)||
              String(existingMovement.type)!==String(patch.movement.type)||
              Number(existingMovement.quantity)!==patch.quantity){
              inbox.put({...current,applyStatus:'conflict',applyError:'Stock movement ID already exists with different data.',appliedAt:new Date().toISOString()});
              outcome='conflict';return;
            }
            inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});
            outcome='applied';return;
          }
          const productReq=tx.objectStore('products').get(patch.productId);
          productReq.onsuccess=()=>{
            const product=productReq.result;
            if(!product){
              inbox.put({...current,applyStatus:'conflict',applyError:'Stock adjustment references a product not present locally.',appliedAt:new Date().toISOString()});
              outcome='conflict';return;
            }
            const eventAt=Date.parse(event.created_at||patch.movement.created_at||'');
            const productAt=Date.parse(product.updated_at||product.updatedAt||'');
            if(Number.isFinite(eventAt)&&Number.isFinite(productAt)&&productAt>=eventAt){
              inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString(),
                applyNote:'Stock snapshot is at least as recent as this movement.'});
              outcome='applied';return;
            }
            const stock=Number(product.current_stock??product.currentStock??0);
            const next=stock+patch.quantity;
            if(!Number.isFinite(stock)||next<0){
              inbox.put({...current,applyStatus:'conflict',applyError:'Stock adjustment would make local stock negative.',appliedAt:new Date().toISOString()});
              outcome='conflict';return;
            }
            tx.objectStore('products').put({...product,current_stock:next});
            movementStore.put({...patch.movement,appliedAt:new Date().toISOString()});
            inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});
            outcome='applied';
          };
        };
        return;
      }
      if(patch.kind==='customer-payment'){
        const customerReq=tx.objectStore('customers').get(patch.customerId);
        const paymentStore=tx.objectStore('customerPayments');
        const paymentReq=paymentStore.get(patch.payment.id);
        let customerRow=null,oldPayment=null;
        customerReq.onsuccess=()=>{customerRow=customerReq.result||null;};
        paymentReq.onsuccess=()=>{oldPayment=paymentReq.result||null;};
        const settle=()=>{
          if(customerReq.readyState!=='done'||paymentReq.readyState!=='done')return;
          if(!customerRow){
            inbox.put({...current,applyStatus:'conflict',applyError:'Payment references a customer not present locally.',appliedAt:new Date().toISOString()});
            outcome='conflict';return;
          }
          if(patch.eventType==='customer_payment.created'){
            if(oldPayment){
              if(String(oldPayment.customer_id)!==String(patch.customerId)||Number(oldPayment.amount)!==Number(patch.payment.amount)||oldPayment.source_sale_id){
                inbox.put({...current,applyStatus:'conflict',applyError:'Customer payment ID already exists with different financial data.',appliedAt:new Date().toISOString()});outcome='conflict';return;
              }
              inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});outcome='applied';return;
            }
            const row={...patch.payment,customer_id:patch.customerId};
            paymentStore.put(row);
            adjustRelayDebtorTx(tx,patch.customerId,-Number(row.amount));
          }else if(patch.eventType==='customer_payment.updated'){
            if(!oldPayment||String(oldPayment.customer_id)!==String(patch.customerId)||oldPayment.source_sale_id){
              inbox.put({...current,applyStatus:'conflict',applyError:'Manual customer payment to update is missing or is sale-generated.',appliedAt:new Date().toISOString()});outcome='conflict';return;
            }
            const row={...oldPayment,...patch.payment,customer_id:patch.customerId};
            paymentStore.put(row);
            adjustRelayDebtorTx(tx,patch.customerId,Number(oldPayment.amount)-Number(row.amount));
          }else{
            if(!oldPayment){
              inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString(),applyNote:'Payment already deleted.'});outcome='applied';return;
            }
            if(String(oldPayment.customer_id)!==String(patch.customerId)||oldPayment.source_sale_id){
              inbox.put({...current,applyStatus:'conflict',applyError:'Cannot delete a missing, mismatched, or sale-generated customer payment.',appliedAt:new Date().toISOString()});outcome='conflict';return;
            }
            paymentStore.delete(patch.payment.id);
            adjustRelayDebtorTx(tx,patch.customerId,Number(oldPayment.amount));
          }
          inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});outcome='applied';
        };
        customerReq.onsuccess=()=>{customerRow=customerReq.result||null;settle();};
        paymentReq.onsuccess=()=>{oldPayment=paymentReq.result||null;settle();};
        return;
      }
      if(patch.kind==='supplier-create'||patch.kind==='supplier-entry'){
        const row=patch.row;
        const existingReq=target.get(row.id);
        existingReq.onsuccess=()=>{
          const existing=existingReq.result||null;
          const finishApplied=note=>{
            inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString(),...(note?{applyNote:note}:{})});
            outcome='applied';
          };
          if(patch.kind==='supplier-create'){
            if(existing){
              if(String(existing.name||'').trim()!==row.name||
                 String(existing.phone||'')!==String(row.phone||'')){
                inbox.put({...current,applyStatus:'conflict',applyError:'Supplier ID already exists with different identity data.',appliedAt:new Date().toISOString()});
                outcome='conflict';return;
              }
              finishApplied('Supplier already exists with matching data.');return;
            }
            target.put(row);
            finishApplied();return;
          }
          const supplierReq=tx.objectStore('suppliers').get(patch.supplierId);
          supplierReq.onsuccess=()=>{
            const supplier=supplierReq.result||null;
            if(!supplier||supplier.active===false){
              inbox.put({...current,applyStatus:'conflict',applyError:'Supplier ledger event references a supplier not present locally.',appliedAt:new Date().toISOString()});
              outcome='conflict';return;
            }
            if(existing){
              if(String(existing.supplier_id)!==patch.supplierId||
                 Number(existing.amount)!==row.amount||
                 String(existing.note||'')!==String(row.note||'')){
                inbox.put({...current,applyStatus:'conflict',applyError:'Supplier ledger ID already exists with different financial data.',appliedAt:new Date().toISOString()});
                outcome='conflict';return;
              }
              finishApplied('Supplier ledger entry already exists with matching data.');return;
            }
            target.put(row);
            finishApplied();
          };
        };
        return;
      }
      if(patch.kind==='sale-cancel'){
        const salesStore=tx.objectStore('sales');
        const saleReq=salesStore.get(patch.sale.id);
        saleReq.onsuccess=()=>{
          const sale=saleReq.result;
          if(!sale){
            inbox.put({...current,applyStatus:'conflict',applyError:'Cannot cancel a sale that is not present locally.',appliedAt:new Date().toISOString()});outcome='conflict';return;
          }
          if(sale.status==='cancelled'){
            inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString(),applyNote:'Sale already cancelled.'});outcome='applied';return;
          }
          if(sale.status==='returned'||sale.status==='partially_returned'){
            inbox.put({...current,applyStatus:'conflict',applyError:'Sale snapshot already records returns; local return history is required before cancellation.',appliedAt:new Date().toISOString()});outcome='conflict';return;
          }
          const returnsReq=tx.objectStore('returns').getAll();
          returnsReq.onsuccess=()=>{
            if(returnsReq.result.some(row=>String(row.sale_id)===String(sale.id))){
              inbox.put({...current,applyStatus:'conflict',applyError:'Cannot cancel a sale after a return has been recorded.',appliedAt:new Date().toISOString()});outcome='conflict';return;
            }
            const items=Array.isArray(sale.items)?sale.items:[];
            const productLines=items.filter(item=>(item.item_type||item.itemType)!=='direct_amount'&&(item.product_id||item.productId));
            const productRows=new Map();let remaining=productLines.length;let invalid='';
            const finish=()=>{
              if(remaining!==0)return;
              if(invalid){
                inbox.put({...current,applyStatus:'conflict',applyError:invalid,appliedAt:new Date().toISOString()});outcome='conflict';return;
              }
              for(const item of productLines){
                const productId=item.product_id||item.productId,product=productRows.get(String(productId));
                const quantity=Number(item.quantity);
                const movementId='sale-cancel:'+sale.id+':'+String(item.id||item.sale_item_id||item.saleItemId);
                tx.objectStore('products').put({...product,current_stock:Number(product.current_stock??product.currentStock??0)+quantity});
                tx.objectStore('inventoryMovements').put({id:movementId,product_id:productId,type:'CANCEL',quantity,reference_type:'sale',reference_id:sale.id,created_at:new Date().toISOString()});
              }
              const paymentsReq=tx.objectStore('customerPayments').getAll();
              paymentsReq.onsuccess=()=>{
                let removedAmount=0;
                for(const payment of paymentsReq.result){
                  if(String(payment.source_sale_id||'')===String(sale.id)){
                    removedAmount+=Number(payment.amount||0);tx.objectStore('customerPayments').delete(payment.id);
                  }
                }
                const updated={...sale,status:'cancelled',cancelled_at:patch.sale.cancelled_at||new Date().toISOString(),cancel_reason:patch.sale.cancel_reason||'إلغاء الفاتورة'};
                salesStore.put(updated);
                if(sale.customer_id)adjustRelayDebtorTx(tx,sale.customer_id,-Math.max(0,Number(sale.total||0)-Number(sale.paid||0))+removedAmount);
                inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});outcome='applied';
              };
            };
            for(const item of productLines){
              const productId=item.product_id||item.productId;
              const req=tx.objectStore('products').get(productId);
              req.onsuccess=()=>{
                if(!req.result)invalid='Cannot restore sale stock because product '+productId+' is missing.';
                else productRows.set(String(productId),req.result);
                remaining--;finish();
              };
            }
            finish();
          };
        };
        return;
      }
      if(patch.kind==='return'||patch.kind==='returns'){
        const patches=patch.kind==='return'?[patch]:patch.returns;
        let index=0,failed=false;
        const fail=message=>{
          if(failed)return;failed=true;
          inbox.put({...current,applyStatus:'conflict',applyError:message,appliedAt:new Date().toISOString()});outcome='conflict';
        };
        const nextReturn=()=>{
          if(failed)return;
          if(index>=patches.length){
            inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});outcome='applied';return;
          }
          const itemPatch=patches[index++];
          const ret=itemPatch.return,saleId=itemPatch.saleId;
          const saleReq=tx.objectStore('sales').get(saleId);
          saleReq.onsuccess=()=>{
            const sale=saleReq.result;
            if(!sale||sale.status==='cancelled'){fail('Return references a missing or cancelled sale.');return;}
            const returnStore=tx.objectStore('returns');
            const existingReq=returnStore.get(ret.id);
            existingReq.onsuccess=()=>{
              if(existingReq.result){
                const priorReturn=existingReq.result;
                const same=String(priorReturn.sale_id)===String(saleId)&&
                  Number(priorReturn.total)===Number(ret.total)&&
                  JSON.stringify((priorReturn.items||[]).map(x=>[String(x.saleItemId||x.sale_item_id),Number(x.quantity)]).sort())===
                  JSON.stringify((itemPatch.items||[]).map(x=>[String(x.saleItemId||x.sale_item_id),Number(x.quantity)]).sort());
                if(!same){fail('Return ID already exists with different sale, total, or returned quantities.');return;}
                nextReturn();return;
              }
              const allReturnsReq=returnStore.getAll();
              allReturnsReq.onsuccess=()=>{
                const previous=allReturnsReq.result;
                const saleItems=Array.isArray(sale.items)?sale.items:[];
                const validated=[];
                for(const item of itemPatch.items){
                  const sold=saleItems.find(line=>String(line.id||line.sale_item_id||line.saleItemId)===String(item.saleItemId));
                  if(!sold||(sold.item_type||sold.itemType)==='direct_amount'||
                    String(sold.product_id||sold.productId)!==String(item.productId)){
                    fail('Return item does not match a product line in the original sale.');return;
                  }
                  const prior=previous.filter(row=>String(row.sale_id)===String(saleId))
                    .flatMap(row=>row.items||[]).filter(line=>String(line.saleItemId||line.sale_item_id)===String(item.saleItemId))
                    .reduce((sum,line)=>sum+Number(line.quantity||0),0);
                  const quantity=Number(item.quantity),soldQuantity=Number(sold.quantity);
                  if(!Number.isFinite(quantity)||quantity<=0||prior+quantity>soldQuantity){
                    fail('Return quantity exceeds the remaining quantity sold.');return;
                  }
                  validated.push({...item,quantity,product_id:item.productId,
                    unit_price:Number(item.unitPrice??item.unit_price??sold.unit_price??sold.price??0),
                    line_total:Number(item.lineTotal??item.line_total??0),
                    refund_total:Number(item.refundTotal??item.refund_total??0)});
                }
                const productRows=new Map();let remaining=validated.length;let bad='';
                const commitReturn=()=>{
                  if(remaining!==0||failed)return;
                  if(bad){fail(bad);return;}
                  for(const item of validated){
                    const product=productRows.get(String(item.product_id));
                    tx.objectStore('products').put({...product,current_stock:Number(product.current_stock??product.currentStock??0)+item.quantity});
                    const movementId='return:'+ret.id+':'+String(item.saleItemId);
                    tx.objectStore('inventoryMovements').put({id:movementId,product_id:item.product_id,type:'RETURN',quantity:item.quantity,reference_type:'return',reference_id:ret.id,created_at:new Date().toISOString()});
                  }
                  returnStore.put({...ret,id:ret.id,sale_id:saleId,customer_id:sale.customer_id||null,items:validated,total:Number(ret.total||0)});
                  const totalReturned=previous.filter(row=>String(row.sale_id)===String(saleId)).reduce((sum,row)=>sum+Number(row.total||0),0)+Number(ret.total||0);
                  const soldProductLines=saleItems.filter(line=>(line.item_type||line.itemType)!=='direct_amount'&&(line.product_id||line.productId));
                  const allReturned=soldProductLines.length>0&&soldProductLines.every(line=>{
                    const soldId=String(line.id||line.sale_item_id||line.saleItemId);
                    const amount=previous.filter(row=>String(row.sale_id)===String(saleId)).flatMap(row=>row.items||[])
                      .filter(x=>String(x.saleItemId||x.sale_item_id)===soldId).reduce((sum,x)=>sum+Number(x.quantity||0),0)
                      +validated.filter(x=>String(x.saleItemId)===soldId).reduce((sum,x)=>sum+x.quantity,0);
                    return amount>=Number(line.quantity||0);
                  });
                  salesStore.put({...sale,status:allReturned?'returned':'partially_returned'});
                  if(sale.customer_id)adjustRelayDebtorTx(tx,sale.customer_id,-Number(ret.total||0));
                  nextReturn();
                };
                for(const item of validated){
                  const req=tx.objectStore('products').get(item.product_id);
                  req.onsuccess=()=>{if(!req.result)bad='Returned product '+item.product_id+' is missing.';else productRows.set(String(item.product_id),req.result);remaining--;commitReturn();};
                }
              };
            };
          };
        };
        nextReturn();
        return;
      }
      if(patch.kind==='sale'){
        const sale=patch.sale;
        const salesStore=tx.objectStore('sales');
        const existingSaleReq=salesStore.get(sale.id);
        existingSaleReq.onsuccess=()=>{
          const existingSale=existingSaleReq.result||null;
          if(existingSale){
            inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString(),applyNote:'Sale ID already exists.'});
            outcome='applied';return;
          }
          const allSalesReq=salesStore.getAll();
          allSalesReq.onsuccess=()=>{
            if(allSalesReq.result.some(row=>String(row.invoice_number||'')===String(sale.invoice_number)&&String(row.id)!==String(sale.id))){
              inbox.put({...current,applyStatus:'conflict',applyError:'Invoice number already belongs to a different local sale.',appliedAt:new Date().toISOString()});
              outcome='conflict';return;
            }
            const existingPaymentsReq=tx.objectStore('customerPayments').getAll();
            existingPaymentsReq.onsuccess=()=>{
              const paymentRows=new Map(existingPaymentsReq.result.map(row=>[String(row.id),row]));
              for(const payment of patch.payments){
                const prior=paymentRows.get(String(payment.id));
                if(prior&&(String(prior.customer_id)!==String(payment.customer_id)||
                  String(prior.source_sale_id)!==String(sale.id)||Number(prior.amount)!==Number(payment.amount))){
                  inbox.put({...current,applyStatus:'conflict',applyError:'Generated customer payment ID already exists with different data.',appliedAt:new Date().toISOString()});
                  outcome='conflict';return;
                }
              }
              const productIds=[...new Set(patch.items.filter(item=>item.item_type==='product').map(item=>item.product_id))];
            const productRows=new Map();
            let remaining=productIds.length+(sale.customer_id?1:0);
            let invalid='';
            const finish=()=>{
              if(--remaining!==0)return;
              if(invalid){
                inbox.put({...current,applyStatus:'conflict',applyError:invalid,appliedAt:new Date().toISOString()});
                outcome='conflict';return;
              }
              const decrements=new Map();
              for(const item of patch.items){
                if(item.item_type!=='product')continue;
                decrements.set(item.product_id,(decrements.get(item.product_id)||0)+item.quantity);
              }
              for(const [id,quantity] of decrements){
                const product=productRows.get(id);
                const stock=Number(product.current_stock??product.currentStock??0);
                if(!Number.isFinite(stock)||stock<quantity){
                  invalid='Sale rejected: local stock is insufficient for product '+id+'.';break;
                }
              }
              if(invalid){
                inbox.put({...current,applyStatus:'conflict',applyError:invalid,appliedAt:new Date().toISOString()});
                outcome='conflict';return;
              }
              for(const [id,quantity] of decrements){
                const product=productRows.get(id);
                tx.objectStore('products').put({...product,current_stock:Number(product.current_stock??product.currentStock??0)-quantity});
                for(const item of patch.items.filter(line=>line.item_type==='product'&&line.product_id===id)){
                  const movementId='sale:'+sale.id+':'+item.id;
                  tx.objectStore('inventoryMovements').put({id:movementId,product_id:id,type:'SALE',quantity:-item.quantity,reference_type:'sale',reference_id:sale.id,created_at:sale.created_at||null});
                }
              }
              salesStore.put({...sale,items:patch.items,payments:patch.paymentRows||[]});
              let generatedAmount=0;
              for(const payment of patch.payments){
                const prior=paymentRows.get(String(payment.id));
                if(!prior)tx.objectStore('customerPayments').put(payment);
                generatedAmount+=Number(payment.amount||0);
              }
              if(sale.customer_id)adjustRelayDebtorTx(tx,sale.customer_id,Math.max(0,Number(sale.total||0)-Number(sale.paid||0))-generatedAmount);
              inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});
              outcome='applied';
            };
            for(const id of productIds){
              const req=tx.objectStore('products').get(id);
              req.onsuccess=()=>{
                if(!req.result)invalid='Sale references product '+id+' that is not present locally.';
                else productRows.set(id,req.result);
                finish();
              };
            }
            if(sale.customer_id){
              const req=tx.objectStore('customers').get(sale.customer_id);
              req.onsuccess=()=>{if(!req.result)invalid='Sale references a customer not present locally.';finish();};
            }
            if(remaining===0){remaining=1;finish();}
            };
          };
        };
        return;
      }

      if(patch.kind==='sale-update'){
        const revision=patch.revision,before=revision.before,after=revision.after;
        const saleId=String(after.sale.id),salesStore=tx.objectStore('sales');
        const saleReq=salesStore.get(saleId),customerPaymentsStore=tx.objectStore('customerPayments');
        const allPaymentsReq=customerPaymentsStore.getAll(),returnsReq=tx.objectStore('returns').getAll();
        let saleRow=null,allPaymentRows=null,returnRows=null;
        const applyFailure=message=>{
          inbox.put({...current,applyStatus:'conflict',applyError:message,appliedAt:new Date().toISOString()});
          outcome='conflict';
        };
        const startApply=()=>{
          if(saleReq.readyState!=='done'||allPaymentsReq.readyState!=='done'||returnsReq.readyState!=='done')return;
          if(!saleRow){applyFailure('Sale revision references a sale that is not present locally.');return;}
          if(saleRow.status==='cancelled'){applyFailure('Cannot revise a cancelled sale.');return;}
          if(Number(saleRow.sync_revision_no||0)+1!==Number(revision.revisionNo)){
            applyFailure('Sale revision is out of order; local revision is '+Number(saleRow.sync_revision_no||0)+'.');return;
          }
          if(String(saleRow.invoice_number)!==String(after.sale.invoice_number)){
            applyFailure('Sale revision cannot change the invoice number.');return;
          }
          if((returnRows||[]).some(row=>String(row.sale_id)===saleId)){
            applyFailure('Sale update is blocked because return history exists for this invoice.');return;
          }
          const saleFields=[['id','id'],['invoice_number','text'],['customer_id','text'],['payment_method','text'],
            ['subtotal','number'],['discount','number'],['total','number'],['paid','number'],['change_amount','number'],
            ['status','text'],['created_at','date']];
          if(!relaySnapshotRowsEqual([saleRow],[before.sale],saleFields)){
            applyFailure('Sale header differs from the revision before-snapshot.');return;
          }
          const normalizeItem=row=>({...row,id:String(row.id||row.saleItemId||row.sale_item_id||''),
            sale_id:String(row.sale_id||saleId),product_id:row.product_id||row.productId||null,
            product_name:row.product_name||row.name||'',unit_price:row.unit_price??row.unitPrice??row.price??0,
            purchase_price:row.purchase_price??row.purchasePrice??0,line_total:row.line_total??row.lineTotal??0,
            item_type:row.item_type||row.itemType||((row.product_id||row.productId)?'product':'direct_amount')});
          const currentItems=(Array.isArray(saleRow.items)?saleRow.items:[]).map(normalizeItem);
          const beforeItems=before.items.map(normalizeItem);
          const itemFields=[['id','id'],['sale_id','id'],['product_id','text'],['product_name','text'],['barcode','text'],
            ['unit_price','number'],['purchase_price','number'],['quantity','number'],['line_total','number'],['item_type','text']];
          if(!relaySnapshotRowsEqual(currentItems,beforeItems,itemFields)){
            applyFailure('Sale items differ from the revision before-snapshot.');return;
          }
          const paymentFields=[['id','id'],['sale_id','id'],['method','text'],['amount','number'],['created_at','date']];
          if(!relaySnapshotRowsEqual(saleRow.payments||[],before.payments,paymentFields)){
            applyFailure('Sale payment rows differ from the revision before-snapshot.');return;
          }
          const currentGenerated=(allPaymentRows||[]).filter(row=>String(row.source_sale_id||'')===saleId);
          const generatedFields=[['id','id'],['customer_id','text'],['amount','number'],['note','text'],['source_sale_id','id'],['created_at','date']];
          if(!relaySnapshotRowsEqual(currentGenerated,before.generatedCustomerPayments,generatedFields)){
            applyFailure('Generated customer payments differ from the revision before-snapshot.');return;
          }
          const oldCustomerScope=saleRow.customer_id?String(saleRow.customer_id):null;
          const newCustomerScope=after.sale.customer_id?String(after.sale.customer_id):null;
          const expectedCustomerScope=[...new Set([oldCustomerScope,newCustomerScope].filter(Boolean))].sort();
          if(JSON.stringify(before.customerLedger.customerIds.map(String).sort())!==JSON.stringify(expectedCustomerScope)||
            JSON.stringify(after.customerLedger.customerIds.map(String).sort())!==JSON.stringify(expectedCustomerScope)){
            applyFailure('Sale revision customer-ledger scope is inconsistent.');return;
          }
          const currentLedgerPayments=(allPaymentRows||[]).filter(row=>expectedCustomerScope.includes(String(row.customer_id)));
          const currentLedgerPaymentIds=new Set(currentLedgerPayments.map(row=>String(row.id)));
          const allPaymentsById=new Map((allPaymentRows||[]).map(row=>[String(row.id),row]));
          if(!relaySnapshotRowsEqual(currentLedgerPayments,before.customerLedger.payments,generatedFields)){
            applyFailure('Affected customer ledger payments differ from the revision before-snapshot.');return;
          }
          const allocationFields=[['customer_payment_id','id'],['sale_id','id'],['amount','number']];
          // Older Android clients may have applied payment events without a full
          // allocation refresh. Verify the complete payment rows above, then
          // replace allocations from the authoritative after-ledger snapshot.

          const newCustomerId=after.sale.customer_id?String(after.sale.customer_id):null;
          const customersReq=tx.objectStore('customers').getAll(),productsReq=tx.objectStore('products').getAll(),
            salesReq=tx.objectStore('sales').getAll();
          let customersRows=null,productsRows=null,salesRows=null,lookups=0;
          const finishLookups=()=>{
            if(++lookups!==3)return;
            const customers=new Map((customersRows||[]).map(row=>[String(row.id),row]));
            const products=new Map((productsRows||[]).map(row=>[String(row.id),row]));
            const newCustomer=newCustomerId?customers.get(newCustomerId):null;
            const oldCustomerId=saleRow.customer_id?String(saleRow.customer_id):null;
            const oldCustomer=oldCustomerId?customers.get(oldCustomerId):null;
            if(newCustomerId&&!newCustomer){applyFailure('Sale revision references a customer not present locally.');return;}
            if(oldCustomerId&&!oldCustomer){applyFailure('Existing sale customer is missing from the local ledger.');return;}
            const quantityMap=items=>{
              const map=new Map();
              for(const item of items){
                const row=normalizeItem(item),productId=row.product_id;
                if(row.item_type!=='product'||!productId)continue;
                const quantity=Number(row.quantity);
                if(!Number.isFinite(quantity)||quantity<=0)return null;
                map.set(String(productId),(map.get(String(productId))||0)+quantity);
              }
              return map;
            };
            const oldQuantities=quantityMap(before.items),newQuantities=quantityMap(after.items);
            if(!oldQuantities||!newQuantities){applyFailure('Sale revision contains an invalid product quantity.');return;}
            const productIds=[...new Set([...oldQuantities.keys(),...newQuantities.keys()])];
            const stockDeltas=new Map();
            for(const productId of productIds){
              const product=products.get(productId);
              if(!product){applyFailure('Sale revision references product '+productId+' not present locally.');return;}
              const delta=(oldQuantities.get(productId)||0)-(newQuantities.get(productId)||0);
              const stock=Number(product.current_stock??product.currentStock??0);
              if(!Number.isFinite(stock)||stock+delta<0){applyFailure('Sale revision would make stock negative for product '+productId+'.');return;}
              stockDeltas.set(productId,delta);
            }
            const cents=value=>Math.round(Number(value||0)*100);
            if(after.sale.status!=='completed'||!Number.isFinite(Number(after.sale.subtotal))||
              cents(after.sale.subtotal)<0||!Number.isFinite(Number(after.sale.discount))||
              cents(after.sale.discount)<0||cents(after.sale.discount)>cents(after.sale.subtotal)||
              cents(after.sale.total)!==cents(after.sale.subtotal)-cents(after.sale.discount)||
              !Number.isFinite(Number(after.sale.paid))||cents(after.sale.paid)<0){
              applyFailure('Sale revision after-header totals or status are invalid.');return;
            }
            const afterItems=after.items.map(normalizeItem),afterItemIds=new Set();
            for(const item of afterItems){
              if(!item.id||afterItemIds.has(String(item.id))||String(item.sale_id)!==saleId||
                !Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0||
                !Number.isFinite(Number(item.line_total))||cents(item.line_total)<0||
                !['product','direct_amount'].includes(item.item_type)||
                (item.item_type==='product'&&!item.product_id)){
                applyFailure('Sale revision after-items are invalid or missing stable IDs.');return;
              }
              afterItemIds.add(String(item.id));
            }
            if(afterItems.reduce((sum,item)=>sum+cents(item.line_total),0)!==cents(after.sale.subtotal)){
              applyFailure('Sale revision line totals do not reconcile to the invoice subtotal.');return;
            }
            const afterPaymentIds=new Set();
            for(const payment of after.payments){
              if(!payment?.id||afterPaymentIds.has(String(payment.id))||String(payment.sale_id)!==saleId||
                !Number.isFinite(Number(payment.amount))||Number(payment.amount)<0||!String(payment.method||'').trim()){
                applyFailure('Sale revision after-payment rows are invalid.');return;
              }
              afterPaymentIds.add(String(payment.id));
            }
            const afterGeneratedIdsCheck=new Set();
            for(const payment of after.generatedCustomerPayments){
              if(!payment?.id||afterGeneratedIdsCheck.has(String(payment.id))||!newCustomerId||
                String(payment.source_sale_id)!==saleId||String(payment.customer_id)!==newCustomerId||
                !Number.isFinite(Number(payment.amount))||Number(payment.amount)<=0){
                applyFailure('Sale revision generated debt-settlement rows are invalid.');return;
              }
              afterGeneratedIdsCheck.add(String(payment.id));
            }
            if(after.payments.reduce((sum,row)=>sum+cents(row.amount),0)!==cents(after.sale.paid)){
              applyFailure('Sale payment rows do not reconcile with the paid amount.');return;
            }
            const generatedTotal=after.generatedCustomerPayments.reduce((sum,row)=>sum+cents(row.amount),0);
            if(generatedTotal>Math.max(0,cents(after.sale.paid)-cents(after.sale.total))){
              applyFailure('Generated debt settlement exceeds invoice overpayment.');return;
            }
            const generatedIds=new Set(after.generatedCustomerPayments.map(row=>String(row.id))),allocated=new Map();
            for(const allocation of after.paymentAllocations){
              if(!generatedIds.has(String(allocation.customer_payment_id))||
                !Number.isFinite(Number(allocation.amount))||Number(allocation.amount)<=0){
                applyFailure('Sale revision contains an invalid debt allocation.');return;
              }
              const key=String(allocation.customer_payment_id);
              allocated.set(key,(allocated.get(key)||0)+cents(allocation.amount));
            }
            for(const payment of after.generatedCustomerPayments){
              if((allocated.get(String(payment.id))||0)>cents(payment.amount)){
                applyFailure('Sale revision allocates more than the generated payment amount.');return;
              }
            }
            for(const payment of after.generatedCustomerPayments){
              const prior=(allPaymentRows||[]).find(row=>String(row.id)===String(payment.id));
              if(prior&&!currentGenerated.some(row=>String(row.id)===String(payment.id))){
                applyFailure('Generated customer payment ID is already used by another payment.');return;
              }
            }
            const afterSale={...after.sale,id:saleId,items:afterItems,payments:after.payments,
              sync_revision_no:Number(revision.revisionNo)};
            const affectedCustomerIds=[...new Set([oldCustomerId,newCustomerId].filter(Boolean))];
            const salesAfter=(salesRows||[]).map(row=>String(row.id)===saleId?afterSale:row);
            const afterLedgerPayments=after.customerLedger.payments;
            const afterLedgerPaymentIds=new Set(afterLedgerPayments.map(row=>String(row.id)));
            const afterLedgerPaymentsById=new Map(afterLedgerPayments.map(row=>[String(row.id),row]));
            if(afterLedgerPaymentIds.size!==afterLedgerPayments.length||
              afterLedgerPayments.some(payment=>!payment?.id||!affectedCustomerIds.includes(String(payment.customer_id))||
                !Number.isFinite(Number(payment.amount))||Number(payment.amount)<=0)){
              applyFailure('Sale revision after-customer ledger payment rows are invalid.');return;
            }
            const beforeLedgerManualIds=before.customerLedger.payments
              .filter(payment=>String(payment.source_sale_id||'')!==saleId).map(payment=>String(payment.id)).sort();
            const expectedAfterLedgerIds=[...beforeLedgerManualIds,
              ...after.generatedCustomerPayments.map(payment=>String(payment.id))].sort();
            if(JSON.stringify(afterLedgerPayments.map(payment=>String(payment.id)).sort())!==JSON.stringify(expectedAfterLedgerIds)){
              applyFailure('Sale revision after-customer ledger omitted or introduced unrelated customer payments.');return;
            }
            const generatedFromLedger=afterLedgerPayments.filter(payment=>String(payment.source_sale_id||'')===saleId);
            if(!relaySnapshotRowsEqual(generatedFromLedger,after.generatedCustomerPayments,generatedFields)){
              applyFailure('Sale-generated payments do not match the complete after-customer ledger.');return;
            }
            const afterGeneratedIds=new Set(after.generatedCustomerPayments.map(row=>String(row.id)));
            const afterGeneratedAllocations=after.customerLedger.allocations.filter(row=>afterGeneratedIds.has(String(row.customer_payment_id)));
            if(!relaySnapshotRowsEqual(afterGeneratedAllocations,after.paymentAllocations,allocationFields)){
              applyFailure('Sale-generated allocations do not match the complete after-customer ledger.');return;
            }
            const salesById=new Map(salesAfter.map(row=>[String(row.id),row]));
            const returnedBySale=new Map();
            for(const ret of (returnRows||[])){
              const key=String(ret.sale_id);
              returnedBySale.set(key,(returnedBySale.get(key)||0)+Number(ret.total||0));
            }
            const allocatedByPayment=new Map(),allocatedBySale=new Map(),allocationKeys=new Set();
            for(const allocation of after.customerLedger.allocations){
              const paymentId=String(allocation.customer_payment_id),saleKey=String(allocation.sale_id);
              const amount=Number(allocation.amount),key=paymentId+':'+saleKey;
              const paymentRow=afterLedgerPaymentsById.get(paymentId);
              const saleRowForAllocation=salesById.get(saleKey);
              if(!afterLedgerPaymentIds.has(paymentId)||!saleRowForAllocation||
                String(saleRowForAllocation.customer_id||'')!==String(paymentRow?.customer_id||'')||
                saleRowForAllocation.status==='cancelled'||
                !Number.isFinite(amount)||amount<=0||allocationKeys.has(key)){
                applyFailure('Sale revision contains an invalid or duplicate customer ledger allocation.');return;
              }
              allocationKeys.add(key);
              allocatedByPayment.set(paymentId,(allocatedByPayment.get(paymentId)||0)+cents(amount));
              allocatedBySale.set(saleKey,(allocatedBySale.get(saleKey)||0)+cents(amount));
            }
            for(const payment of afterLedgerPayments){
              if((allocatedByPayment.get(String(payment.id))||0)>cents(payment.amount)){
                applyFailure('Sale revision allocates more than a customer payment amount.');return;
              }
              const prior=allPaymentsById.get(String(payment.id));
              if(prior&&!currentLedgerPaymentIds.has(String(payment.id))){
                applyFailure('Customer payment ID is already used outside the affected customer ledger.');return;
              }
            }
            for(const [saleKey,allocatedAmount] of allocatedBySale){
              const sale=salesById.get(saleKey);
              const outstanding=Math.max(0,cents(sale.total)-cents(sale.paid)-cents(returnedBySale.get(saleKey)||0));
              if(allocatedAmount>outstanding){
                applyFailure('Sale revision allocates more than the outstanding customer debt.');return;
              }
            }
            const allocationRowsByPayment=new Map();
            for(const allocation of after.customerLedger.allocations){
              const key=String(allocation.customer_payment_id);
              if(!allocationRowsByPayment.has(key))allocationRowsByPayment.set(key,[]);
              allocationRowsByPayment.get(key).push({saleId:String(allocation.sale_id),sale_id:String(allocation.sale_id),amount:Number(allocation.amount)});
            }
            const nextLedgerPayments=afterLedgerPayments.map(payment=>({...payment,
              allocations:allocationRowsByPayment.get(String(payment.id))||[]
            }));
            for(const row of currentLedgerPayments)customerPaymentsStore.delete(row.id);
            for(const payment of nextLedgerPayments)customerPaymentsStore.put(payment);
            for(const [productId,delta] of stockDeltas){
              if(delta===0)continue;
              const product=products.get(productId);
              tx.objectStore('products').put({...product,current_stock:Number(product.current_stock??product.currentStock??0)+delta});
              const movementId='sale-update:'+String(event.operation_id)+':'+productId;
              tx.objectStore('inventoryMovements').put({id:movementId,product_id:productId,type:'EDIT_SYNC',
                quantity:delta,reference_type:'sale',reference_id:saleId,created_at:event.created_at||new Date().toISOString()});
            }
            salesStore.put(afterSale);
            const oldContribution=relaySaleDebtContribution(saleRow,currentGenerated,oldCustomer);
            const newContribution=relaySaleDebtContribution(afterSale,after.generatedCustomerPayments,newCustomer);
            if(oldCustomerId===newCustomerId){
              if(oldCustomerId)adjustRelayDebtorTx(tx,oldCustomerId,newContribution-oldContribution);
            }else{
              if(oldCustomerId)adjustRelayDebtorTx(tx,oldCustomerId,-oldContribution);
              if(newCustomerId)adjustRelayDebtorTx(tx,newCustomerId,newContribution);
            }
            inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});
            outcome='applied';
          };
          customersReq.onsuccess=()=>{customersRows=customersReq.result||[];finishLookups();};
          productsReq.onsuccess=()=>{productsRows=productsReq.result||[];finishLookups();};
          salesReq.onsuccess=()=>{salesRows=salesReq.result||[];finishLookups();};
        };
        saleReq.onsuccess=()=>{saleRow=saleReq.result||null;startApply();};
        allPaymentsReq.onsuccess=()=>{allPaymentRows=allPaymentsReq.result||[];startApply();};
        returnsReq.onsuccess=()=>{returnRows=returnsReq.result||[];startApply();};
        return;
      }

            const row=patch.row;
      const existingReq=target.get(row.id);
      existingReq.onsuccess=()=>{
        const existing=existingReq.result||null;
        let next={...(existing||{}),...row,id:row.id,local_pending:false,relay_pending:false};
        // Absolute stock values from ordinary product edits are not authoritative
        // for mobile stock. Stock moves only through separately validated events.
        const incomingAt=Date.parse(row.updated_at||row.updatedAt||event.created_at||'');
        const existingAt=Date.parse(existing?.updated_at||existing?.updatedAt||existing?.created_at||'');
        if(existing&&Number.isFinite(incomingAt)&&Number.isFinite(existingAt)&&incomingAt<existingAt){
          // A snapshot fetched from the Windows API may be newer than an older
          // relay event still present on the server. Keep the newer local row.
          inbox.put({...current,applyStatus:'applied',applyError:null,
            appliedAt:new Date().toISOString(),applyNote:'Older than the cached snapshot.'});
          outcome='applied';return;
        }
        if(patch.store==='products'&&existing){
          // Stock is never overwritten by product metadata events, including
          // delayed product.created events after a full bootstrap.
          next.current_stock=existing.current_stock;
        }
        if(patch.store==='products'&&patch.openingStockMovement){
          const movement=patch.openingStockMovement;
          const movementStore=tx.objectStore('inventoryMovements');
          const movementReq=movementStore.get(movement.id);
          movementReq.onsuccess=()=>{
            const oldMovement=movementReq.result||null;
            if(oldMovement&&(String(oldMovement.product_id)!==String(row.id)||
                String(oldMovement.type)!=='OPENING'||Number(oldMovement.quantity)!==Number(movement.quantity))){
              inbox.put({...current,applyStatus:'conflict',applyError:'Opening stock movement ID already exists with different data.',appliedAt:new Date().toISOString()});
              outcome='conflict';return;
            }
            target.put(next);
            if(!oldMovement)movementStore.put({...movement,appliedAt:new Date().toISOString()});
            inbox.put({...current,applyStatus:'applied',applyError:null,appliedAt:new Date().toISOString()});
            outcome='applied';
          };
          return;
        }
        target.put(next);
        inbox.put({...current,applyStatus:'applied',applyError:null,
          appliedAt:new Date().toISOString()});
        outcome='applied';
      };
    };
    tx.oncomplete=()=>resolve(outcome);
    tx.onerror=()=>reject(tx.error||new Error('Relay event transaction failed.'));
    tx.onabort=()=>reject(tx.error||new Error('Relay event transaction aborted.'));
  });
}

async function applyPendingRelayInbox(limit=100){
  if(relayApplyBusy)return {applied:0,conflicts:0};
  relayApplyBusy=true;
  let applied=0,conflicts=0;
  try{
    const rows=(await all('relayInbox'))
      .filter(row=>row.applyStatus==='pending'||row.applyStatus==='blocked'||row.applyStatus==='conflict')
      .sort((a,b)=>Number(a.sequence)-Number(b.sequence))
      .slice(0,Math.max(1,Math.min(500,Number(limit)||100)));
    for(const row of rows){
      const outcome=await applyOneRelayInboxEvent(row);
      if(outcome==='applied')applied++;
      else{
        // Relay order is authoritative. A blocked/conflicted earlier event
        // must stop later events from mutating stock or financial cache state.
        conflicts++;
        break;
      }
    }
    if(applied){
      const cachedCatalog=await get('catalog');
      if(cachedCatalog)catalogCache={categories:cachedCatalog.categories||[],units:cachedCatalog.units||[]};
      if(rows.some(row=>/^category\.|^unit\./.test(String(row.event_type||'')))){
        await loadCatalogMobile().catch(()=>{});
        await loadCatalogs().catch(()=>{});
      }
      state.products=await all('products');
      state.customers=await all('customers');
      state.expenses=await all('expenses');
      state.sales=await all('sales');
      state.debtors=await all('debtors');
      state.suppliers=await all('suppliers');
      state.supplierDebts=await all('supplierDebts');
      state.supplierPayments=await all('supplierPayments');
    }
    // A relay event may repeat what the snapshot already holds; re-download to reconcile.
    if(applied>0)lastSnapshotKey='';
    return {applied,conflicts};
  }finally{relayApplyBusy=false}
}

function relayClaims(tokenValue){
  try{const part=String(tokenValue||'').split('.')[1];if(!part)return null;const value=part.replace(/-/g,'+').replace(/_/g,'/');return JSON.parse(atob(value+'='.repeat((4-value.length%4)%4)))}catch{return null}
}
function relayEventForQueueRow(row,auth){
  const payload=row?.payload||{},userId=String(auth?.userId||auth?.user?.id||'');
  const invalid=reason=>{lastRelayQueueInvalidReason=reason;return null;};
  lastRelayQueueInvalidReason='';
  if(!userId)return invalid('missing_user');
  if(!auth?.storeId)return invalid('missing_store');
  if(!auth?.deviceId)return invalid('missing_device');
  if(!row?.accountId||String(row.accountId)!==userId)return invalid('account_scope_mismatch');
  if(!row?.storeId||String(row.storeId)!==String(auth.storeId))return invalid('store_scope_mismatch');
  const queuedDeviceId=String(row.deviceId||'');
  if(!queuedDeviceId)return invalid('missing_origin_device');
  let eventType='',entityType='',entityId='',eventPayload={};
  if(row.entityType==='customer' || row.entityType==='customer_update'){
    if(!payload.id||!String(payload.name||'').trim())return invalid('customer_fields');
    eventType=row.entityType==='customer_update'?'customer.updated':'customer.created';entityType='customer';entityId=String(payload.id);
    const existing=(state.customers||[]).find(item=>String(item.id)===entityId)||{};
    eventPayload={customer:{id:String(payload.id),name:String(payload.name).trim(),phone:payload.phone||null,address:payload.address||null,note:payload.note||null,is_default:Boolean(existing.is_default),active:existing.active!==false,created_at:existing.created_at||row.createdAt,updated_at:row.createdAt}};
  }else if(row.entityType==='sale'){
    const items=Array.isArray(payload.items)?payload.items:[];
    if(!items.length||!payload.invoiceNumber||!Array.isArray(payload.payments)||!payload.payments.length)return invalid('sale_fields');
    const subtotal=items.reduce((sum,item)=>sum+Number(item.price||0)*Number(item.quantity||0),0);
    const discount=Number(payload.discount||0),total=Math.max(0,subtotal-discount),paid=Number(payload.paid||0);
    if(!Number.isFinite(subtotal)||!Number.isFinite(discount)||discount<0||discount>subtotal||!Number.isFinite(paid)||paid<0||(!payload.customerId&&paid<total))return invalid('sale_amounts');
    const saleId=String(row.id);
    const normalizedItems=items.map(item=>{const quantity=Number(item.quantity),price=Number(item.price||0),purchasePrice=Number(item.productPurchasePrice||0);if(!item.productId||!item.saleItemId||!Number.isFinite(quantity)||quantity<=0||!Number.isFinite(price)||price<0||!Number.isFinite(purchasePrice)||purchasePrice<0)return null;return {saleItemId:String(item.saleItemId),productId:String(item.productId),name:String(item.productName||'سلعة'),barcode:item.productBarcode||null,unitPrice:price,purchasePrice,quantity,lineTotal:Math.round(price*quantity*100)/100,itemType:'product'};});
    if(normalizedItems.some(item=>!item)||normalizedItems.some(item=>item.productId.startsWith('local-')))return null;
    const paymentRows=payload.payments.map(payment=>({id:String(payment.id),sale_id:saleId,method:String(payment.method||payload.paymentMethod||'cash'),amount:Number(payment.amount),created_at:row.createdAt}));
    if(paymentRows.some(payment=>!payment.id||!Number.isFinite(payment.amount)||payment.amount<0)||Math.round(paymentRows.reduce((sum,payment)=>sum+payment.amount,0)*100)!==Math.round(paid*100))return null;
    eventType='sale.created';entityType='sale';entityId=saleId;
    eventPayload={sale:{id:saleId,invoice_number:String(payload.invoiceNumber),customer_id:payload.customerId||null,created_at:row.createdAt,payment_method:String(payload.paymentMethod||'cash'),subtotal,discount,total,paid,change_amount:Math.max(0,paid-total),status:'completed'},items:normalizedItems,payments:paymentRows,generatedCustomerPayments:[],paymentAllocations:[]};
  }else if(row.entityType==='expense'){
    const amount=Number(payload.amount);
    if(!Number.isFinite(amount)||amount<=0)return invalid('expense_fields');
    eventType='expense.created';entityType='expense';entityId=String(row.id);
    eventPayload={expense:{id:entityId,amount,category:payload.category||'عام',note:payload.note||payload.description||null,status:'active',created_at:row.createdAt}};
  }else if(row.entityType==='expense_delete'){
    const expense=payload.expense||{};
    const expenseId=String(payload.expenseId||expense.id||'');
    const amount=Number(expense.amount);
    if(!expenseId||!Number.isFinite(amount)||amount<=0)return invalid('expense_delete_fields');
    eventType='expense.cancelled';entityType='expense';entityId=expenseId;
    eventPayload={expense:{id:expenseId,amount,category:expense.category||'عام',note:expense.note||expense.description||null,status:'cancelled',created_at:expense.created_at||row.createdAt,updated_at:row.createdAt,cancelled_at:row.createdAt}};
  }else if(row.entityType==='return'){
    const ret=payload.return,saleId=String(payload.saleId||ret?.sale_id||'');
    const items=Array.isArray(payload.items)?payload.items:[];
    if(!ret?.id||!saleId||!items.length)return null;
    if(!Number.isFinite(Number(ret.total))||Number(ret.total)<0||items.some(item=>!item.saleItemId||!item.productId||!Number.isFinite(Number(item.quantity))||Number(item.quantity)<=0||!Number.isFinite(Number(item.unitPrice))||Number(item.unitPrice)<0||!Number.isFinite(Number(item.lineTotal))||Number(item.lineTotal)<0||!Number.isFinite(Number(item.refundTotal))||Number(item.refundTotal)<0)||Math.round(items.reduce((sum,item)=>sum+Number(item.refundTotal),0)*100)!==Math.round(Number(ret.total)*100))return null;
    eventType='return.created';entityType='return';entityId=String(ret.id);
    eventPayload={saleId,return:{...ret,sale_id:saleId},items};
  }else if(row.entityType==='customer_payment'){
    const payment=payload.payment||{};
    if(!payload.customerId||!payment.id||!Number.isFinite(Number(payment.amount))||Number(payment.amount)<=0)return invalid('payment_fields');
    eventType='customer_payment.created';entityType='customer_payment';entityId=String(payment.id);
    eventPayload={customerId:String(payload.customerId),payment:{id:String(payment.id),amount:Number(payment.amount),note:payment.note||null,user_id:null,created_at:row.createdAt}};
  }else if(row.entityType==='settings_update'){
    if(payload.section==='store'){
      const store=payload.store||{},fields=['shopName','phone','address','currency','invoiceFooter'];
      if(!fields.every(field=>typeof store[field]==='string'))return invalid('settings_store_fields');
      eventType='settings.store.updated';entityType='settings';entityId='';
      eventPayload={store:Object.fromEntries(fields.map(field=>[field,store[field]]))};
    }else if(payload.section==='stagnant'){
      const stagnant=payload.stagnant||{},ranges={days:[30,3650],minProfitPercent:[0,100],discountFirst:[0,100],discountSecond:[0,100],discountThird:[0,100]};
      if(!Object.entries(ranges).every(([field,range])=>Number.isFinite(Number(stagnant[field]))&&Number(stagnant[field])>=range[0]&&Number(stagnant[field])<=range[1]))return invalid('settings_stagnant_fields');
      eventType='settings.stagnant.updated';entityType='settings';entityId='';
      eventPayload={stagnant:Object.fromEntries(Object.keys(ranges).map(field=>[field,Number(stagnant[field])]))};
    }else return invalid('settings_section');
  }else if(row.entityType==='product' || row.entityType==='product_update'){
    const stock=Number(payload.stock??payload.current_stock??0);
    if(!payload.id)return invalid('product_id_missing');
     if(!String(payload.name||'').trim())return invalid('product_name_missing');
     if(!Number.isFinite(stock)||stock<0)return invalid('product_stock_invalid');
    eventType=row.entityType==='product_update'?'product.updated':'product.created';entityType='product';entityId=String(payload.id);
    const barcode=payload.barcode||null;
    const barcodes=[...new Set([barcode,...(Array.isArray(payload.barcodes)?payload.barcodes:[])].map(x=>String(x||'').trim()).filter(Boolean))];
    eventPayload={product:{id:String(payload.id),barcode,name:String(payload.name).trim(),category_id:payload.categoryId||null,unit_id:payload.unitId||null,purchase_price:Number(payload.purchasePrice||0),sale_price:Number(payload.salePrice||0),current_stock:stock,minimum_stock:Number(payload.minimumStock||0),active:payload.active!==false,created_at:row.createdAt,updated_at:row.createdAt},barcodes};
    if(row.entityType==='product_update'&&payload.keepStock===true)eventPayload.keepStock=true;
    if(row.entityType==='product'&&stock>0){
      const movementId=String(payload.openingStockMovementId||'');if(!movementId)return invalid('opening_stock_id_missing');
      eventPayload.openingStockMovement={id:movementId,quantity:stock,type:'OPENING',note:'رصيد افتتاحي',created_at:row.createdAt};
    }
  }else return invalid('unsupported_entity');
  return {store_id:String(auth.storeId),device_id:String(auth.deviceId),operation_id:String(row.id),entity_type:entityType,entity_id:entityId,event_type:eventType,schema_version:1,aggregate_version:null,payload:eventPayload,actor_user_id:userId,created_at:row.createdAt};
}
let lastRelayQueueDiagnostic='not_checked';
let lastRelayQueueRows=0;
let lastRelayQueueInvalidReason='';
async function appendRelayQueueRow(row){
  if(!['product','product_update','customer','customer_update','sale','customer_payment','return','expense','expense_delete','settings_update'].includes(row?.entityType)){lastRelayQueueDiagnostic='unsupported_type';return false;}
  const auth=await getRelayToken();if(!auth?.token||!auth?.relayUrl){lastRelayQueueDiagnostic='auth_missing';return false;}
  const event=relayEventForQueueRow(row,auth);if(!event){lastRelayQueueDiagnostic='event_invalid:'+lastRelayQueueInvalidReason;return false;}
  // On Android, the native WorkManager outbox is the sole network sender.
  // Keep the IndexedDB operation pending until its durable native ACK returns;
  // never race a WebView POST against the background worker.
  if(window.AndroidAuth?.enqueueRelayEvent){
    let accepted=false;
    try{accepted=window.AndroidAuth.enqueueRelayEvent(JSON.stringify(event))===true}catch{}
    if(!accepted){lastRelayQueueDiagnostic='native_rejected';throw new Error('تعذر حفظ العملية في طابور المزامنة الآمن؛ ستبقى محفوظة محليًا.');}
    lastRelayQueueDiagnostic='native_enqueued';
    return false;
  }
  lastRelayQueueDiagnostic='webview_post';
  const body=JSON.stringify({action:'append',event});
  const response=await fetch(auth.relayUrl,{method:'POST',cache:'no-store',headers:relayRequestHeaders(auth,body),body});
  const result=await response.json().catch(()=>null);
  if(!response.ok||String(result?.event?.operation_id||'')!==String(row.id)||String(result?.event?.event_type||'')!==event.event_type||String(result?.event?.store_id||'')!==String(auth.storeId))throw new Error(result?.error||'Cloud relay did not confirm the queued operation.');
  await put('relayPendingOps',{...row,relayAccepted:true,acceptedAt:new Date().toISOString()});
  await del('queue',row.id);
  lastRelayQueueDiagnostic='relay_ack';
  try{window.AndroidAuth?.acknowledgeRelayEvent?.(String(row.id))}catch{}
  await markRelayOperationPending(row);
  return true;
}
async function syncQueue(silent=false){
  await applyNativeRelayAcknowledgements();
  let totalOk=0;
  const priorities={settings_update:1,product:1,product_update:1,customer:1,customer_update:1,customer_payment:2,sale:3,expense:4,expense_delete:4};
  const rows=(await all('queue')).sort((a,b)=>(priorities[a.entityType]||9)-(priorities[b.entityType]||9)||String(a.createdAt).localeCompare(String(b.createdAt)));
  lastRelayQueueRows=rows.length;
  lastRelayQueueDiagnostic=rows.length?'processing':'indexeddb_empty';
  // The desktop REST API is only a LAN transport. The Supabase Cloud route
  // accepts relay actions, not /api/sync; sending REST operations there yields
  // 400s and can mask the durable native relay outbox.
  const cloudRoute=connectionMode()==='cloud' ||
    (activeApiBase && normalizeApi(activeApiBase)===normalizeApi(configuredCloudApi()));
  for(const row of rows){
    let applied=false;
    if(activeApiBase && !cloudRoute){
      try{const result=await api('/sync',{method:'POST',body:JSON.stringify({deviceId:row.deviceId,operationId:row.id,entityType:row.entityType,payload:row.payload}),preserveConnection:true});if(result?.applied||result?.duplicate)applied=true}catch{}
    }
    if(!applied){try{applied=await appendRelayQueueRow(row)}catch(error){console.warn('[BAZAAR-RELAY] Outbound queue item deferred:',error?.message||error)}}
    if(applied){if((await all('queue')).some(item=>String(item.id)===String(row.id)))await del('queue',row.id);totalOk++}
  }
  await reconcileLocalReferences().catch(()=>{});
  await renderQueue();return totalOk;
}

function nativeRelayDiagnosticSuffix(){
  try{
    if(!window.AndroidAuth?.getRelaySyncStatus)return '';
    const d=JSON.parse(window.AndroidAuth.getRelaySyncStatus()||'{}');
    const stage=String(d.stage||'not_run');
    const status=Number(d.httpStatus||0);
    const queued=Number(d.queuedEvents??-1);
    return ` | Relay: ${stage}${status?' / HTTP '+status:''}${queued>=0?' / queue '+queued:''} | Local queue: ${lastRelayQueueRows} / ${lastRelayQueueDiagnostic}`;
  }catch{return ''}
}
async function syncNow(){
  const reachable=await recoverConnection('manual-sync');
  const sent=await syncQueue(true);
  try{
    window.AndroidAuth?.runRelaySyncNow?.();
    await new Promise(resolve=>setTimeout(resolve,1800));
  }catch{} 
  if(!reachable){
    const received=await pullRelayInbox();
    if(received||sent){renderAll();return setStatus(sent?'تم إرسال العمليات المتاحة إلى السحابة.':'تم استلام تحديثات جديدة وحفظها محليًا.','ok',{action:true});}
    return setStatus('لا يمكن الوصول إلى Supabase حاليًا. ستبقى العمليات محفوظة محليًا حتى عودة الاتصال.'+nativeRelayDiagnosticSuffix(),'warn');
  }
  await bootstrap(false,true);
  const received=await pullRelayInbox();
  renderAll();
  setStatus((received?'تم استلام وتطبيق التحديثات المتاحة.':'اكتملت محاولة المزامنة السحابية.')+nativeRelayDiagnosticSuffix(),{action:true});
}
function renderAll(){
  // Preserve the debt-payment form while background sync refreshes the data.
  const paymentCustomer=$('paymentCustomer')?.value||'';
  const paymentAmount=$('paymentAmount')?.value??'';
  const paymentNote=$('paymentNote')?.value??'';
  renderProducts();renderFavoriteProducts();renderInventory();renderCustomers();renderSales();renderDebtors();renderHomeExtras();renderExpenses();renderQueue();renderOnline();renderStats();populateSelectors();applyPermissionVisibility();applyMobileModuleVisibility();
  if($('paymentCustomer') && paymentCustomer && [...$('paymentCustomer').options].some(o=>o.value===paymentCustomer)) $('paymentCustomer').value=paymentCustomer;
  if($('paymentAmount')) $('paymentAmount').value=paymentAmount;
  if($('paymentNote')) $('paymentNote').value=paymentNote;
}

function renderHomeExtras(){
  const rows=inventoryProductsSnapshot().filter(p=>p.__status!=='ok').sort((a,b)=>a.__stock-b.__stock).slice(0,5);
  const alert=$('homeLowStock');
  if(alert) alert.innerHTML=rows.length
    ? rows.map(p=>`<div class="lowStockHomeItem"><span>${esc(p.name)}</span><b>${Number(p.current_stock||0)<=0?'نفذ':`متبقي ${Number(p.current_stock||0)}`}</b></div>`).join('')
    : 'لا توجد تنبيهات.';

  const today=todaySales();
  const salesTotal=today.reduce((s,x)=>s+Number(x.total||0),0);
  const debtTotal=(state.debtors||[]).reduce((s,x)=>s+Math.max(0,Number(x.balance||0)),0);
  if($('homeSalesTotal')) $('homeSalesTotal').textContent=`${money(salesTotal)} دج`;
  if($('homeInvoiceTotal')) $('homeInvoiceTotal').textContent=String(today.length);
  if($('homeDebtTotal')) $('homeDebtTotal').textContent=`${money(debtTotal)} دج`;
}

function renderWeeklySalesPerformance(){
  const chart=$('weeklySalesChart'),growthEl=$('weeklySalesGrowth');
  if(!chart||!growthEl)return;
  const now=new Date(),start=new Date(now);start.setHours(0,0,0,0);start.setDate(start.getDate()-6);
  const dayKey=date=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  const totals=Array(7).fill(0),previous=Array(7).fill(0);
  for(const sale of (state.sales||[])){
    const date=new Date(sale.created_at||sale.createdAt||0);
    if(!Number.isFinite(date.getTime()))continue;
    date.setHours(0,0,0,0);
    const diff=Math.round((date-start)/86400000);
    if(diff>=0&&diff<7)totals[diff]+=Number(sale.total||0);
    else if(diff>=-7&&diff<0)previous[diff+7]+=Number(sale.total||0);
  }
  const max=Math.max(1,...totals),left=12,right=308,top=12,bottom=112;
  const points=totals.map((value,index)=>{
    const x=left+(right-left)*index/6,y=bottom-(value/max)*(bottom-top);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const grid=[0,1,2,3].map(i=>{
    const y=top+(bottom-top)*i/3;
    return `<line x1="8" y1="${y}" x2="312" y2="${y}" stroke="#e9eef3" stroke-width="1" stroke-dasharray="3 5"/>`;
  }).join('');
  const labels=totals.map((_,index)=>{
    const date=new Date(start);date.setDate(start.getDate()+index);
    return `<span>${date.toLocaleDateString('ar-DZ',{weekday:'short'})}</span>`;
  }).join('');
  chart.innerHTML=`<svg class="weeklySalesSvg" viewBox="0 0 320 124" preserveAspectRatio="none" aria-hidden="true">${grid}<polyline points="${points}" fill="none" stroke="#2877a7" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="weeklyChartDays" dir="ltr">${labels}</div>`;
  const currentTotal=totals.reduce((sum,value)=>sum+value,0),previousTotal=previous.reduce((sum,value)=>sum+value,0);
  if(previousTotal>0){
    const growth=((currentTotal-previousTotal)/previousTotal)*100;
    growthEl.textContent=`${growth>0?'+':''}${growth.toFixed(1)}٪`;
    growthEl.classList.toggle('is-positive',growth>=0);
    growthEl.classList.toggle('is-negative',growth<0);
  }else{
    growthEl.textContent=currentTotal>0?'جديد':'0.0٪';
    growthEl.classList.toggle('is-positive',currentTotal>0);
    growthEl.classList.remove('is-negative');
  }
}
function renderStats(){
  const set=(id,v)=>{const el=$(id);if(el)el.textContent=String(v)};
  const todayTotal=todaySales().reduce((sum,s)=>sum+Number(s.total||0),0);
  set('statSales',money(todayTotal));
  set('statProducts',inventoryProductsSnapshot().length);
  set('statCustomers',state.customers.length);
  const low=inventoryProductsSnapshot().filter(p=>p.__status==='low').length;
  set('statLowStock',low);
  const lowStockCard=$('statLowStock')?.closest('.statCard');
  if(lowStockCard) lowStockCard.classList.toggle('is-danger',low>0);
  const todayKey=new Date().toLocaleDateString('en-CA');
  const sameDay=value=>{const d=new Date(value||0);return Number.isFinite(d.getTime())&&d.toLocaleDateString('en-CA')===todayKey};
  const todayRows=todaySales();
  const salesCost=todayRows.reduce((sum,sale)=>sum+(Array.isArray(sale.items)?sale.items.reduce((n,item)=>{const product=state.products.find(p=>String(p.id)===String(item.product_id||item.productId));return n+Number(product?.purchase_price||0)*Number(item.quantity||0)},0):0),0);
  const todayExpenses=(state.expenses||[]).filter(e=>sameDay(e.created_at||e.createdAt)).reduce((sum,e)=>sum+Number(e.amount||0),0);
  const netProfit=todayRows.reduce((sum,sale)=>sum+Number(sale.total||0),0)-salesCost-todayExpenses;
  set('statNetProfit',money(netProfit));
  set('inventoryCount',inventoryProductsSnapshot().length);
  renderWeeklySalesPerformance();
}

// Shop name from the store settings, cached so it is still shown while offline.
function showShopName(name){if($('shopNameLabel'))$('shopNameLabel').textContent=name;}
showShopName(localStorage.getItem('shopName')||'');
async function loadShopHeader(){try{const x=await api('/settings',{preserveConnection:true});const name=String(x?.store?.store_name||x?.store?.name||'').trim();if(x?.store){localStorage.setItem('shopName',name);showShopName(name);}}catch{}}

function renderOnline(){
  const demo=state.connection==='معاينة تجريبية';
  const connected=!!state.online&&!demo;
  const label=demo?'معاينة تجريبية':connected
    ? (state.connection==='سحابي'?'متصل بالسحابة':state.connection==='شبكي'?'متصل بالشبكة':'متصل محلياً')
    : 'غير متصل';
  const indicator=$('online');
  if(indicator){
    indicator.textContent='';
    indicator.className=`topConnection connectionDot ${demo?'demo':connected?'isOnline':'isOffline'}`;
    indicator.setAttribute('role','img');
    indicator.setAttribute('aria-label',label);
    indicator.setAttribute('title',label);
  }
  if($('connectionModeLabel')) $('connectionModeLabel').textContent='الاتصال السحابي عبر Supabase فقط';
}
async function renderQueue(){const el=$('queueCount');if(el)el.textContent=String((await all('queue')).length)}
function favoriteIds(){return new Set((state.favorites||[]).map(x=>String(x.product_id??x.productId??x.id)));}
function getPosProductMatches(query){
  const raw=String(query??'').trim();
  if(!raw)return [];
  const q=raw.toLocaleLowerCase('ar');
  const digits=normalizeScannerValue(raw);
  return (state.products||[]).filter(p=>{
    if(!p||p.active===false)return false;
    const codes=[p.barcode,...(Array.isArray(p.barcodes)?p.barcodes:[])].filter(Boolean).map(x=>String(x).trim());
    const text=[p.name,p.category,p.unit,p.barcode,...codes].filter(Boolean).join(' ').toLocaleLowerCase('ar');
    if(text.includes(q))return true;
    return digits.length>0&&codes.some(code=>{
      const codeDigits=normalizeScannerValue(code);
      return codeDigits&&codeDigits.includes(digits);
    });
  });
}
function renderProducts(){
  const el=$('productsList');if(!el)return;
  const query=$('productSearch')?.value||'';
  const raw=String(query).trim();
  if(!raw){el.innerHTML='';return;}
  const rows=getPosProductMatches(raw);
  const shown=rows.slice(0,8);
  const favIds=favoriteIds();
  el.innerHTML=shown.length?'<div class="posResultsHeader" aria-hidden="true"><span>السلعة</span><span>السعر</span><span>المخزون</span><span></span></div>':'';
  el.innerHTML+=shown.map(p=>{
    const stock=Number(p.current_stock||0);
    const out=stock<=0;
    const isFavorite=favIds.has(String(p.id));
    return `<div class="row productRow" data-product-row="${esc(p.id)}"><button class="productRowAdd" data-add-product="${esc(p.id)}" type="button" ${out?'disabled aria-disabled="true"':''}><span class="productRowName">${esc(p.name||'سلعة')}</span><strong class="productRowPrice">${money(p.sale_price)} دج</strong><span class="productRowStock ${out?'low':stock<=Number(p.minimum_stock||0)?'low':'available'}">${out?'نفد':`المخزون ${stock}`}</span></button><button class="productFavoriteToggle ${isFavorite?'active':''}" data-favorite-product="${esc(p.id)}" type="button" aria-label="${isFavorite?'إزالة من المفضلة':'إضافة إلى المفضلة'}" aria-pressed="${isFavorite?'true':'false'}" title="${isFavorite?'إزالة من المفضلة':'إضافة إلى المفضلة'}">${isFavorite?'★':'☆'}</button></div>`;
  }).join('')||'<p class="empty">لا توجد سلع مطابقة للبحث.</p>';
  if(rows.length>shown.length)el.insertAdjacentHTML('beforeend',`<p class="subtle">يتم عرض أول ${shown.length} نتيجة من أصل ${rows.length}. أضف أحرفاً لتضييق البحث.</p>`);
}
function renderFavoriteProducts(){
  const el=$('favoriteProducts');if(!el)return;
  const ids=favoriteIds();const rows=(state.products||[]).filter(p=>ids.has(String(p.id))&&p.active!==false);
  el.innerHTML=rows.map(p=>{
    const stock=Number(p.current_stock||0),out=stock<=0;
    return `<button class="favoriteProductChip" data-id="${esc(p.id)}" type="button" ${out?'disabled aria-disabled="true"':''} aria-label="إضافة ${esc(p.name||'السلعة')} إلى السلة">
      <span class="favoriteProductName">${esc(p.name||'سلعة')}</span>
      <b class="favoriteProductPrice">${money(p.sale_price)} دج</b>
      <small class="favoriteProductStock ${out?'out':''}">${out?'نفد المخزون':`المتوفر: ${stock}`}</small>
      <span class="favoriteProductAdd">${out?'غير متوفر':'＋ إضافة إلى السلة'}</span>
    </button>`;
  }).join('')||'<p class="empty favoriteEmpty">لا توجد منتجات في المفضلة بعد. أضف المنتجات بالضغط على النجمة بجانبها.</p>';
  const count=$('favoriteProductsCount');if(count)count.textContent=String(rows.length);
}
async function toggleFavoriteMobile(productId){
  if(!can('products.view'))return setStatus('ليس لديك صلاحية عرض السلع.','warn');
  try{await api('/favorites/toggle',{method:'POST',body:JSON.stringify({productId})});await incrementalRefresh(true);renderProducts();renderFavoriteProducts();renderInventory();setStatus('تم تحديث المفضلة','ok',{action:true})}catch(e){setStatus(e.message,'error')}
}
let inventoryFilter='all';
let selectedInventoryProducts=new Set();
let inventoryLastRefreshAt='';
function inventoryNumber(...values){
  for(const value of values){
    if(value===undefined||value===null||String(value).trim()==='')continue;
    const normalized=String(value).replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g,d=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/,/g,'.').trim();
    const number=Number(normalized);
    if(Number.isFinite(number))return number;
  }
  return 0;
}
function inventoryStockOf(p){return inventoryNumber(p?.current_stock,p?.currentStock,p?.stock);}
function inventoryMinimumOf(p){return inventoryNumber(p?.minimum_stock,p?.minimumStock,p?.min);}
function inventoryStatusOf(p){
  const stock=inventoryStockOf(p),minimum=inventoryMinimumOf(p);
  if(stock<=0)return 'out';
  if(minimum>0&&stock<=minimum)return 'low';
  return 'ok';
}
function inventoryProductsSnapshot(){
  const seen=new Set();
  return (state.products||[]).filter(p=>{
    if(!p||p.active===false)return false;
    const id=String(p.id??'').trim();
    if(!id)return true;
    if(seen.has(id))return false;
    seen.add(id);
    return true;
  }).map(p=>({...p,__stock:inventoryStockOf(p),__minimum:inventoryMinimumOf(p),__status:inventoryStatusOf(p)}));
}
async function inventoryCacheRowsMobile(){
  if(!can('products.view'))throw new Error('ليس لديك صلاحية عرض المنتجات.');
  // Restore through the account/store identity barrier before reading IndexedDB.
  // This prevents a previous account's catalogue from appearing after a switch.
  if(!Array.isArray(state.products)||state.products.length===0){
    const restored=await loadLocal();
    if(!restored)return [];
  }
  const cached=await all('products').catch(()=>[]);
  // Merge the durable cache with current in-memory rows; in-memory values win so
  // recent local edits are not overwritten by an older IndexedDB snapshot.
  const merged=new Map();
  for(const row of Array.isArray(cached)?cached:[])if(row?.id!=null)merged.set(String(row.id),row);
  for(const row of Array.isArray(state.products)?state.products:[])if(row?.id!=null)merged.set(String(row.id),row);
  state.products=[...merged.values()];
  return inventoryProductsSnapshot();
}
async function loadInventoryProductsMobile(silent=false){
  if(!can('products.view'))return setStatus('ليس لديك صلاحية عرض المنتجات.','warn');
  try{
    const products=await inventoryCacheRowsMobile();
    inventoryLastRefreshAt=new Date().toISOString();
    renderInventory();renderStats();renderHomeExtras();
    if(!silent)setStatus(`تم تحميل ${products.length} سلعة من النسخة المحفوظة على الهاتف.`,'ok',{action:true});
    return true;
  }catch(error){
    renderInventory();
    if(!silent)setStatus(`تعذر قراءة مخزون الهاتف المحفوظ. ${error?.message||''}`,'error',{autoHide:false});
    return false;
  }
}
function renderInventory(){
  const q=($('inventorySearch')?.value||'').trim().toLocaleLowerCase('ar');
  const products=inventoryProductsSnapshot();
  const validIds=new Set(products.map(p=>String(p.id)));
  selectedInventoryProducts=new Set([...selectedInventoryProducts].filter(id=>validIds.has(String(id))));
  const favIds=favoriteIds();
  const counts={all:products.length,low:products.filter(p=>p.__status==='low').length,out:products.filter(p=>p.__status==='out').length,favorites:products.filter(p=>favIds.has(String(p.id))).length};
  const summary=$('inventorySummary');
  if(summary)summary.textContent=`إجمالي ${counts.all} سلعة · منخفض المخزون ${counts.low} · نافد ${counts.out} · آخر تحديث ${inventoryLastRefreshAt?new Date(inventoryLastRefreshAt).toLocaleTimeString('ar-DZ',{hour:'2-digit',minute:'2-digit'}):'من البيانات المحفوظة'}`;
  document.querySelectorAll('[data-inventory-filter]').forEach(b=>{
    const key=b.dataset.inventoryFilter||'all',label=b.dataset.filterLabel||({all:'الكل',low:'مخزون منخفض',out:'نافد'}[key]||key);
    b.innerHTML=`<span class="inventoryFilterLabel">${label}</span><strong class="inventoryFilterCount">${key==='all'?counts.all:(counts[key]||0)}</strong>`;
    b.classList.toggle('active',key===inventoryFilter);
  });
  const rows=products.filter(p=>{
    const codes=[p.barcode,...(Array.isArray(p.barcodes)?p.barcodes:[])].filter(Boolean).join(' ');
    const matches=!q||`${p.name||''} ${codes} ${p.category||''} ${p.unit||''}`.toLocaleLowerCase('ar').includes(q);
    const stockMatches=inventoryFilter==='all'||(inventoryFilter==='favorites'?favIds.has(String(p.id)):p.__status===inventoryFilter);
    return matches&&stockMatches;
  });
  const el=$('productsListInventory');if(!el)return;
  el.innerHTML=rows.map(p=>{
    const id=String(p.id), codes=[p.barcode,...(Array.isArray(p.barcodes)?p.barcodes:[])].filter(Boolean);
    const uniqueCodes=[...new Set(codes.map(String))];
    const statusLabel=p.__status==='out'?'نافد':p.__status==='low'?'مخزون منخفض':'متوفر';
    const stockClass=p.__status==='out'?'out':p.__status==='low'?'low':'available';
    const favorite=favIds.has(id);
    return `<div class="row inventoryProductRow"><button class="inventoryProductMain" data-edit-id="${esc(p.id)}" type="button"><b class="inventoryProductName">${esc(p.name)}</b><strong class="inventoryProductPrice">${money(p.sale_price)} دج</strong><small class="inventoryStockValue ${stockClass}">المتوفر: ${p.__stock}</small></button><div class="inventoryRowActions"><button class="inventorySelectBtn" data-select-product="${esc(p.id)}" type="button" aria-pressed="${selectedInventoryProducts.has(id)}" title="تحديد للحذف الجماعي">${selectedInventoryProducts.has(id)?'☑':'□'}</button><button class="smallAction inventoryFavoriteBtn ${favorite?'active':''}" data-favorite-product="${esc(p.id)}" type="button" aria-label="${favorite?'إزالة من المفضلة':'إضافة إلى المفضلة'}" aria-pressed="${favorite?'true':'false'}" title="${favorite?'إزالة من المفضلة':'إضافة إلى المفضلة'}">${favorite?'★':'☆'}</button><button class="inventoryEditBtn" data-edit-id="${esc(p.id)}" type="button" title="تعديل">✎</button><button class="inventoryDeleteBtn" data-delete-product="${esc(p.id)}" type="button" title="حذف">⌫</button></div></div>`;
  }).join('')||`<p class="empty">${inventoryFilter==='low'?'لا توجد سلع منخفضة المخزون حسب الحد الأدنى المحدد.':inventoryFilter==='out'?'لا توجد سلع نافدة.':inventoryFilter==='favorites'?'لا توجد سلع مفضلة.':'لا توجد منتجات مطابقة.'}</p>`;
  const bulk=$('bulkDeleteProductsBtn');if(bulk){bulk.disabled=selectedInventoryProducts.size===0;bulk.textContent=String(selectedInventoryProducts.size);bulk.setAttribute('aria-label',`حذف ${selectedInventoryProducts.size} سلعة محددة`);bulk.title=`حذف ${selectedInventoryProducts.size} سلعة محددة`;}
  const selectedSummary=$('selectedProductsSummary');if(selectedSummary)selectedSummary.textContent=selectedInventoryProducts.size?`تم تحديد ${selectedInventoryProducts.size} سلعة. سيتم حذف المحدد من جميع الفلاتر بعد التأكيد.`:'لم يتم تحديد منتجات.';
  const selectVisible=$('selectVisibleProductsBtn');if(selectVisible){const selectable=rows.filter(p=>!String(p.id).startsWith('local-'));const allVisibleSelected=selectable.length>0&&selectable.every(p=>selectedInventoryProducts.has(String(p.id)));selectVisible.disabled=!selectable.length;selectVisible.textContent=allVisibleSelected?'إلغاء التحديد':'تحديد';selectVisible.onclick=event=>{event.preventDefault();event.stopPropagation();selectVisibleInventoryProductsMobile();};}
  el.querySelectorAll('[data-select-product]').forEach(button=>{button.onclick=event=>{event.preventDefault();event.stopPropagation();const id=String(button.getAttribute('data-select-product')||'');if(!id)return;if(selectedInventoryProducts.has(id))selectedInventoryProducts.delete(id);else selectedInventoryProducts.add(id);renderInventory();};});
}
function exportProductsMobile(){
  if(!can('products.view'))return setStatus('ليس لديك صلاحية تصدير المنتجات.','warn');
  void (async()=>{
    try{
      const rows=await inventoryCacheRowsMobile();
      const exportSource='النسخة المحفوظة على الهاتف';
      if(!Array.isArray(rows)||!rows.length)return setStatus('لا توجد منتجات محفوظة لتصديرها. نفّذ المزامنة أولاً.','warn');
      const headers=['اسم السلعة','الباركود الرئيسي','الباركودات الإضافية','التصنيف','الوحدة','سعر الشراء','سعر البيع','المخزون الحالي','الحد الأدنى','الحالة','قيمة المخزون بسعر الشراء'];
      const safeText=value=>{const text=String(value??'');return /^[\s]*[=+@\-]/.test(text)?`'${text}`:text;};
      const cell=value=>`"${String(value??'').replace(/"/g,'""')}"`;
      const lines=[headers,...rows.filter(p=>p&&p.active!==false).map(p=>{
        const stock=inventoryStockOf(p),minimum=inventoryMinimumOf(p),status=inventoryStatusOf(p);
        return [safeText(p.name),safeText(p.barcode),safeText((Array.isArray(p.barcodes)?p.barcodes:[]).filter(code=>String(code)!==String(p.barcode||'')).join(' ; ')),safeText(p.category),safeText(p.unit),inventoryNumber(p.purchase_price,p.purchasePrice),inventoryNumber(p.sale_price,p.salePrice),stock,minimum,status==='out'?'نافد':status==='low'?'منخفض':'متوفر',stock*inventoryNumber(p.purchase_price,p.purchasePrice)];
      }).map(row=>row.map(cell).join(','))];
      const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
      const fileName=`المنتجات-والمخزون-${new Date().toISOString().slice(0,10)}.csv`;
      const exportedCount=rows.filter(p=>p&&p.active!==false).length;
      deliverFileMobile(blob,fileName);
      setStatus(`تم تجهيز ${exportedCount} سلعة للتصدير. مصدر البيانات: ${exportSource}.`,'ok',{action:true});
    }catch(error){setStatus(error?.message||'تعذر تصدير المنتجات.','error')}
  })();
}
function exportStockAlertsMobile(kind){
  if(!['low','out'].includes(kind))return;
  if(!can('products.view'))return setStatus('ليس لديك صلاحية تصدير المنتجات.','warn');
  void (async()=>{
    try{
      const source='النسخة المحفوظة على الهاتف';
      const products=(await inventoryCacheRowsMobile()).filter(p=>p.__status===kind);
      if(!products.length){const message=kind==='low'?'لا توجد سلع منخفضة المخزون لتصديرها.':'لا توجد سلع نافدة حسب بيانات المخزون الحالية.';setStatus(message,'warn',{autoHide:false});alert(message);return;}
      const headers=['اسم السلعة','الباركود الرئيسي','الباركودات الإضافية','التصنيف','الوحدة','الكمية الحالية','الحد الأدنى','الحالة'];
      const safeText=value=>{const text=String(value??'');return /^[\s]*[=+@\-]/.test(text)?"'"+text:text;};
      const cell=value=>'"'+String(value??'').replace(/"/g,'""')+'"';
      const lines=[headers,...products.map(p=>[
        safeText(p.name),safeText(p.barcode),
        safeText((Array.isArray(p.barcodes)?p.barcodes:[]).filter(code=>String(code)!==String(p.barcode||'')).join(' ; ')),
        safeText(p.category),safeText(p.unit),p.__stock,p.__minimum,kind==='out'?'نافد':'منخفض'
      ])].map(row=>row.map(cell).join(';'));
      const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
      const label=kind==='out'?'السلع-النافدة':'السلع-منخفضة-المخزون';
      const fileName=label+'-'+new Date().toISOString().slice(0,10)+'.csv';
      deliverFileMobile(blob,fileName);
      setStatus('تم تجهيز '+products.length+' سلعة للتصدير إلى Excel. مصدر البيانات: '+source+'.','ok',{action:true});
    }catch(error){setStatus(error?.message||'تعذر تصدير قائمة المخزون.','error');}
  })();
}
function selectVisibleInventoryProductsMobile(){
  const q=($('inventorySearch')?.value||'').trim().toLocaleLowerCase('ar');
  const products=inventoryProductsSnapshot(),favIds=favoriteIds();
  const visible=products.filter(p=>{
    const id=String(p.id);
    const codes=[p.barcode,...(Array.isArray(p.barcodes)?p.barcodes:[])].filter(Boolean).join(' ');
    const matches=!q||`${p.name||''} ${codes} ${p.category||''} ${p.unit||''}`.toLocaleLowerCase('ar').includes(q);
    const filterMatches=inventoryFilter==='all'||
      (inventoryFilter==='favorites'?favIds.has(id):p.__status===inventoryFilter);
    return matches&&filterMatches&&!id.startsWith('local-');
  });
  const allSelected=visible.length>0&&visible.every(p=>selectedInventoryProducts.has(String(p.id)));
  for(const p of visible){const id=String(p.id);if(allSelected)selectedInventoryProducts.delete(id);else selectedInventoryProducts.add(id);}
  renderInventory();
}
function clearSelectedInventoryProductsMobile(){selectedInventoryProducts.clear();renderInventory();}
async function bulkDeleteProductsMobile(){
  const ids=[...selectedInventoryProducts].map(String);
  if(!ids.length)return setStatus('حدد سلعة واحدة على الأقل أولاً.','warn');
  if(!bazaarConnected())return setStatus('الحذف الجماعي يحتاج اتصالًا بالخادم.','warn');
  const localIds=ids.filter(id=>id.startsWith('local-'));
  if(localIds.length)return setStatus('توجد سلع محلية لم تتم مزامنتها؛ أزل تحديدها أو انتظر المزامنة.','warn');
  if(!confirm(`سيتم حذف ${ids.length} سلعة. لا يمكن التراجع عن هذه العملية. هل تريد المتابعة؟`))return;
  const failed=[];let deleted=0;
  for(const id of ids){
    try{
      await api(`/products/${encodeURIComponent(id)}`,{method:'DELETE',body:JSON.stringify({operationId:uid()})});
      state.products=(state.products||[]).filter(p=>String(p.id)!==id);
      await del('products',id);
      deleted++;
    }catch(error){failed.push({id,message:error?.message||'تعذر الحذف'});}
  }
  selectedInventoryProducts=new Set(failed.map(x=>x.id));
  await replaceCacheRows('products',state.products||[]).catch(()=>{});
  renderAll();
  const detail=failed.length?` فشل حذف ${failed.length}: ${failed.slice(0,3).map(x=>x.id).join('، ')}.`:'';
  setStatus(failed.length?`تم حذف ${deleted} من ${ids.length} سلعة.${detail}`:`تم حذف ${deleted} سلعة بنجاح.`,failed.length?'warn':'ok',{action:true,autoHide:!failed.length});
}
function renderCustomers(){
  const q=($('customerSearch')?.value||'').trim().toLowerCase();
  const source=customerDirectoryLoaded?customerDirectoryRows:(state.customers||[]).filter(c=>customerDirectoryMode==='inactive'?c.active===false:c.active!==false);
  const rows=source.filter(c=>!q||`${c.name||''} ${c.phone||''} ${c.address||''}`.toLowerCase().includes(q));
  const knownBalances=rows.filter(c=>c.balance!=null||customerDirectoryMode==='active');
  const debtTotal=knownBalances.reduce((sum,c)=>sum+Math.max(0,Number((c.balance??debtFor(c.id))||0)),0);
  const summary=$('customerDirectorySummary');
  if(summary)summary.innerHTML=`<b>${rows.length}</b> عميل في هذه القائمة · إجمالي الأرصدة ${knownBalances.length===rows.length?'المستحقة':'المتاحة'}: <b>${money(debtTotal)} دج</b>`;
  document.querySelectorAll('[data-customer-status]').forEach(b=>b.classList.toggle('active',b.dataset.customerStatus===customerDirectoryMode));
  $('customersList').innerHTML=rows.map(c=>`<button class="row customerRow" data-id="${esc(c.id)}" type="button"><span class="customerMainInfo"><b>${esc(c.name||'عميل')}${c.active===false?'<i class="customerInactiveBadgeMobile">معطّل</i>':''}</b><small>${esc(c.phone||'')}</small><small>${esc(c.address||'')}</small><small class="customerDebtLine">الدين: ${c.balance==null&&customerDirectoryMode==='inactive'?'—':`${money(c.balance??debtFor(c.id))} دج`}</small></span></button>`).join('')||`<p class="empty">${customerDirectoryMode==='inactive'?'لا يوجد عملاء معطّلون.':'لا يوجد عملاء نشطون.'}</p>`;
}
async function loadCustomerDirectoryMobile(){
  if(bazaarConnected()){
    try{
      const inactive=customerDirectoryMode==='inactive';
      const rows=await api(`/customers?status=${inactive?'inactive':'active'}`);
      if(inactive){
        // The current server's listDebtors() only returns active customers;
        // use the existing customer-detail endpoint for inactive balances.
        customerDirectoryRows=await Promise.all((Array.isArray(rows)?rows:[]).map(async c=>{
          try{const detail=await api(`/customers/${encodeURIComponent(c.id)}`);return {...c,balance:Number(detail?.balance||0)};}
          catch{return {...c,balance:null};}
        }));
      }else{
        const debts=await api('/customers/debts');
        const debtMap=new Map((Array.isArray(debts)?debts:[]).map(x=>[String(x.id),Number(x.balance||0)]));
        customerDirectoryRows=(Array.isArray(rows)?rows:[]).map(c=>({...c,balance:debtMap.get(String(c.id))||0}));
      }
      customerDirectoryLoaded=true;
    }catch(e){
      customerDirectoryLoaded=false;
      setStatus(e.message||'تعذر تحديث قائمة العملاء؛ يتم عرض البيانات المحلية.','warn');
    }
  }else{
    customerDirectoryRows=(state.customers||[]).filter(c=>customerDirectoryMode==='inactive'?c.active===false:c.active!==false);
    customerDirectoryLoaded=true;
  }
  renderCustomers();
}
async function setCustomerDirectoryMode(mode){
  if(!['active','inactive'].includes(mode))return;
  customerDirectoryMode=mode;customerDirectoryLoaded=false;
  if($('customerSearch'))$('customerSearch').value='';
  await loadCustomerDirectoryMobile();
}
async function toggleCustomerStatusMobile(id){
  const detail=window.mobileCustomerDetailData;
  const c=customerDirectoryRows.find(x=>String(x.id)===String(id))||(state.customers||[]).find(x=>String(x.id)===String(id))||(detail&&String(detail.id)===String(id)?detail:null);
  if(!c||c.is_default)return;
  if(!bazaarConnected())return setStatus('تغيير حالة العميل يحتاج اتصالًا بالخادم.','warn');
  const nextActive=c.active===false;
  const promptText=nextActive?`هل تريد إعادة تفعيل العميل «${c.name}»؟ سيظهر مجددًا في شاشة المبيعات.`:`هل تريد تعطيل العميل «${c.name}»؟ ستبقى فواتيره ودفعاته وديونه محفوظة، ولن يظهر في شاشة المبيعات.`;
  if(!confirm(promptText))return;
  try{
    await api(`/customers/${encodeURIComponent(id)}/status`,{method:'PATCH',body:JSON.stringify({active:nextActive})});
    c.active=nextActive;
    if(window.mobileCustomerDetailData&&String(window.mobileCustomerDetailData.id)===String(id))window.mobileCustomerDetailData.active=nextActive;
    setStatus(nextActive?'تمت إعادة تفعيل العميل.':'تم تعطيل العميل مع الاحتفاظ بسجلاته.','ok',{action:true});
    await bootstrap(true,true);
    await loadCustomerDirectoryMobile();
    if(customerDetailId===String(id)){
      const button=$('toggleCustomerStatusBtn');
      if(button){button.textContent=nextActive?'تعطيل العميل':'إعادة تفعيل العميل';button.classList.toggle('primary',!nextActive);button.classList.toggle('dangerText',nextActive);}
      const heading=$('customerDetailContent')?.querySelector('.customerDetailHead h2');
      if(heading){const badge=heading.querySelector('.customerInactiveBadgeMobile');if(!nextActive&&!badge){const tag=document.createElement('i');tag.className='customerInactiveBadgeMobile';tag.textContent='معطّل';heading.appendChild(tag);}else if(nextActive&&badge)badge.remove();}
    }
  }catch(e){setStatus(e.message||(nextActive?'تعذر تفعيل العميل.':'تعذر تعطيل العميل.'),'error')}
}
function debtFor(id){return Number((state.debtors||[]).find(x=>String(x.id)===String(id))?.balance||0)}
function todaySales(){
  const now=new Date();
  const y=now.getFullYear(),m=now.getMonth(),d=now.getDate();
  return (state.sales||[]).filter(s=>{
    const timestamp=mobileSaleCreatedAtTimestamp(s);
    if(!timestamp)return false;
    const dt=new Date(timestamp);
    return dt.getFullYear()===y&&dt.getMonth()===m&&dt.getDate()===d;
  }).slice().sort((a,b)=>{
    const difference=mobileSaleCreatedAtTimestamp(b)-mobileSaleCreatedAtTimestamp(a);
    return difference||String(b.id||'').localeCompare(String(a.id||''));
  });
}
let invoiceFilterMode='all';
function renderSales(){
  const recentList=$('homeRecentInvoicesList');
  if(recentList){
    const recent=(state.sales||[]).filter(s=>s&&s.status!=='cancelled').slice().sort((a,b)=>{
      const difference=mobileSaleCreatedAtTimestamp(b)-mobileSaleCreatedAtTimestamp(a);
      return difference||String(b.id||'').localeCompare(String(a.id||''));
    }).slice(0,5);
    recentList.innerHTML=recent.map(s=>{
      const timestamp=mobileSaleCreatedAtTimestamp(s);
      const date=new Date(timestamp||NaN);
      const dateLabel=Number.isFinite(date.getTime())?date.toLocaleString('ar-DZ',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
      const kind=(s.customer_id||s.customerId)?'عميل':'زبون';
      return `<div class="homeRecentInvoiceRow"><button class="viewInvoice" data-invoice-id="${esc(s.id)}" data-invoice-number="${esc(s.invoice_number||'')}" type="button" aria-label="عرض الفاتورة">⌕</button><div class="homeRecentInvoiceMeta"><strong>#${esc(s.invoice_number||s.id)}</strong><small>${esc(kind)} · ${esc(s.customer_name||'زبون')} · ${esc(dateLabel)}</small></div><b class="homeRecentInvoiceAmount">${money(s.total)} دج</b></div>`;
    }).join('')||'<p class="empty">لا توجد فواتير بعد.</p>';
  }
  const allRows=todaySales();
  const search=($('invoiceSearch')?.value||'').trim().toLowerCase();
  const rows=allRows.filter(s=>{
    const customerId=s.customer_id||s.customerId;
    const kind=customerId?'customer':'guest';
    if(invoiceFilterMode!=='all' && kind!==invoiceFilterMode)return false;
    if(!search)return true;
    return `${s.invoice_number||s.id||''} ${s.customer_name||'زبون'}`.toLowerCase().includes(search);
  });
  const count=$('todayInvoiceCount');if(count)count.textContent=String(rows.length);
  const label=$('invoiceCountLabel');if(label)label.textContent=`${rows.length} فاتورة`;
  const salesList=$('salesList');
  if(salesList) salesList.innerHTML=allRows.slice(0,30).map(s=>`<div class="row"><span><b>#${esc(s.invoice_number||s.id)}</b><small>${esc(s.customer_name||'زبون')}</small></span><span>${money(s.total)} دج<br><small>${money(s.paid)} مدفوع</small></span></div>`).join('')||'<p class="empty">لا توجد مبيعات محلية.</p>';
  const list=$('todayInvoicesList');
  if(list) list.innerHTML=rows.map(s=>{
    const kind=(s.customer_id||s.customerId)?'عميل':'زبون';
    return `<div class="invoiceRow"><button class="viewInvoice" data-invoice-id="${esc(s.id)}" data-invoice-number="${esc(s.invoice_number||'')}" type="button">⌕</button><div class="invoiceMeta"><strong>#${esc(s.invoice_number||s.id)}</strong><small>${esc(kind)} · ${esc(s.customer_name||'زبون')}</small></div><div class="invoiceAmount">${money(s.total)} دج</div></div>`
  }).join('')||'<p class="empty">لا توجد فواتير مطابقة.</p>';
}
function openInvoiceList(){
  showScreen('todayInvoicesScreen');renderSales();
}
function formatInvoiceNumberMobile(value){
  const digits=String(value??'').replace(/\D/g,'');
  return digits?digits.slice(-6).padStart(6,'0'):String(value??'');
}
function countDistinctInvoiceProductsMobile(items){
  const keys=new Set();
  for(const item of Array.isArray(items)?items:[]){
    const key=item?.product_id??item?.productId??item?.id??item?.barcode??item?.name;
    if(key!=null&&String(key).trim())keys.add(String(key).trim());
  }
  return keys.size;
}
function invoiceMoneyMobile(value){return `<bdi class="desktopInvoiceMoney" dir="rtl">${money(value)}دج</bdi>`;}
function saleStatusMetaMobile(sale){
  const status=String(sale?.status||'').trim().toLowerCase();
  if(status==='cancelled')return {key:'cancelled',label:'ملغاة',note:'هذه الفاتورة ملغاة ولا تمثل مبيعاً صافياً.',canEdit:false,canCancel:false,canReturn:false};
  if(status==='returned')return {key:'returned',label:'مرتجعة بالكامل',note:'تم إرجاع الفاتورة بالكامل. المبالغ المطبوعة هي بيانات الفاتورة الأصلية.',canEdit:false,canCancel:false,canReturn:false};
  if(status==='partially_returned')return {key:'partially_returned',label:'مرتجع جزئي',note:'تم تسجيل مرتجع جزئي. لا يمكن إلغاء الفاتورة بعد تسجيل مرتجع؛ يمكنك إرجاع الكمية المتبقية فقط.',canEdit:false,canCancel:false,canReturn:true};
  return {key:'completed',label:'مكتملة',note:'',canEdit:true,canCancel:true,canReturn:true};
}
async function openInvoiceDetail(id){
  let s=state.sales.find(x=>String(x.id)===String(id));
  // Fetch the current invoice while online: its status may have changed after a return/cancellation.
  if(bazaarConnected()){
    try{
      const invoiceNo=s?.invoice_number||s?.invoiceNumber||'';
      const search=invoiceNo||String(id||'');
      const rows=await api(`/sales?limit=500&search=${encodeURIComponent(search)}`);
      const fresh=(rows||[]).find(x=>String(x.id)===String(id)||(invoiceNo&&String(x.invoice_number||x.invoiceNumber)===String(invoiceNo)));
      if(fresh){s=fresh;state.sales=(state.sales||[]).map(x=>String(x.id)===String(id)?fresh:x);}
    }catch(e){}
  }
  if(!s)return setStatus('الفاتورة غير موجودة.','error');
  const items=Array.isArray(s.items)?s.items:[];
  const card=$('invoiceDetailCard');
  const customerName=s.customer_name||s.customer?.name||s.customer||'زبون';
  const customerPhone=String(s.customer_phone??s.customerPhone??s.customer?.phone??s.customer?.phone_number??'').trim();
  const isDefaultCustomer=Boolean(s.customer_is_default??s.customerIsDefault??s.is_default_customer??s.isDefaultCustomer??(customerName==='زبون'||customerName==='زبون نقدي'));
  const invoiceTitle=isDefaultCustomer?'زبون':'عميل';
  const saleStatus=saleStatusMetaMobile(s);
  const invoiceStatusHtml=`<div class="desktopInvoiceStatus ${saleStatus.key}"><b>حالة الفاتورة: ${saleStatus.label}</b>${saleStatus.note?`<small>${esc(saleStatus.note)}</small>`:''}</div>`;
  const invoiceNo=formatInvoiceNumberMobile(s.invoice_number||s.invoiceNumber||s.id||'');
  const total=Number(s.total??0),subtotal=Number(s.subtotal??total),paid=Number(s.paid??0),remaining=Math.max(0,total-paid);
  const previousDebt=Math.max(0,Number(s.customer_previous_debt??s.customerPreviousDebt??0));
  const totalDebt=previousDebt+remaining;
  const createdAt=s.created_at||s.createdAt||new Date().toISOString();
  const date=new Date(createdAt);
  const dateText=Number.isNaN(date.getTime())?'':`${date.toLocaleDateString('ar-DZ')} ${date.toLocaleTimeString('ar-DZ',{hour:'2-digit',minute:'2-digit'})}`;
  const productCount=countDistinctInvoiceProductsMobile(items);
  const rows=items.map(item=>{
    const qty=Number(item.quantity)||1;
    const price=Number(item.price??item.unit_price)||0;
    return `<tr><td class="desktopInvoiceProduct">${esc(item.name||'سلعة')}</td><td>${qty}</td><td>${money(price)}</td><td>${money(price*qty)}</td></tr>`;
  }).join('');
  const meta=`<div><span>رقم الفاتورة:</span><b>${esc(invoiceNo)}</b></div><div><span>التاريخ:</span><b>${esc(dateText)}</b></div>${!isDefaultCustomer?`<div><span>العميل:</span><b>${esc(customerName)}</b></div>`:''}${customerPhone?`<div><span>الهاتف:</span><b>${esc(customerPhone)}</b></div>`:''}`;
  const totals=isDefaultCustomer
    ? `<div class="desktopInvoiceGrand"><span>المجموع النهائي:</span>${invoiceMoneyMobile(total)}</div>`
    : `<div><span>المجموع الفرعي:</span>${invoiceMoneyMobile(subtotal)}</div>
       <div><span>المبلغ المدفوع:</span>${invoiceMoneyMobile(paid)}</div>
       <div><span>المتبقي:</span>${invoiceMoneyMobile(remaining)}</div>
       <div class="desktopInvoiceGrand"><span>المجموع النهائي:</span>${invoiceMoneyMobile(total)}</div>
       <div><span>الدين السابق:</span>${invoiceMoneyMobile(previousDebt)}</div>
       <div class="desktopInvoiceDebtNew"><span>الدين الجديد:</span>${invoiceMoneyMobile(totalDebt|| (previousDebt+remaining))}</div>`;
  card.innerHTML=`<div class="desktopReceipt80" dir="rtl">
    <header class="desktopInvoiceHeader"><div class="desktopInvoiceShop">فاتورة Bazaar</div></header>
    <div class="desktopInvoiceDash"></div><div class="desktopInvoiceTitle">${invoiceTitle}</div>
    ${invoiceStatusHtml}
    <section class="desktopInvoiceMeta">${meta}</section>
    <div class="desktopInvoiceDash"></div><table class="desktopInvoiceTable"><thead><tr><th>المنتج</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="desktopInvoiceCount">عدد المنتجات: ${productCount}</div><div class="desktopInvoiceDash"></div>
    <section class="desktopInvoiceTotals">${totals}</section>
  </div>
  <div class="invoiceDetailActions"><button class="smallAction" data-print-invoice="${esc(s.id)}" type="button">طباعة</button>${saleStatus.canEdit?`<button class="smallAction" data-detail-edit-sale="${esc(s.id)}" type="button">تعديل</button>`:''}${saleStatus.canReturn?`<button class="smallAction" data-detail-return-sale="${esc(s.id)}" type="button">مرتجع</button>`:''}${saleStatus.canCancel?`<button class="smallAction dangerText" data-detail-cancel-sale="${esc(s.id)}" type="button">إلغاء</button>`:''}<button class="smallAction" data-share-invoice="${esc(s.id)}" type="button">مشاركة</button></div>`;
  showScreen('invoiceDetailScreen');
}
function printInvoiceMobile(id){
  if(!can('sales.view'))return setStatus('ليس لديك صلاحية عرض الفواتير.','warn');
  const invoice=(state.sales||[]).find(row=>String(row.id)===String(id));
  if(!invoice)return setStatus('الفاتورة غير موجودة للطباعة.','warn');
  const started=window.AndroidAuth?.printCurrentPage?.('PayZina - Invoice '+String(invoice.invoice_number||invoice.id).slice(0,40));
  if(started)setStatus('تم فتح خدمة الطباعة في Android.','ok',{action:true});
  else setStatus('خدمة الطباعة الأصلية غير متاحة في هذا الإصدار.','warn',{autoHide:false});
}
function printBarcodeLabelsMobile(){
  if(!can('products.view'))return setStatus('ليس لديك صلاحية عرض المنتجات.','warn');
  const selected=inventoryProductsSnapshot().filter(p=>selectedInventoryProducts.has(String(p.id))&&p.active!==false);
  if(!selected.length)return setStatus('حدد سلعة واحدة على الأقل لطباعة ملصقاتها.','warn');
  const labels=[];
  for(const product of selected){
    const codes=[product.barcode,...(Array.isArray(product.barcodes)?product.barcodes:[])].map(v=>String(v||'').trim()).filter(Boolean);
    for(const code of [...new Set(codes)]){
      const svg=window.AndroidAuth?.barcodeSvg?.(code)||'';
      if(svg)labels.push({name:String(product.name||'سلعة'),code,svg});
    }
  }
  if(!labels.length)return setStatus('السلع المحددة لا تحتوي على باركود صالح للطباعة.','warn');
  let sheet=document.getElementById('barcodePrintSheet');
  if(!sheet){sheet=document.createElement('section');sheet.id='barcodePrintSheet';document.body.appendChild(sheet);}
  sheet.innerHTML=labels.map(label=>'<article class="barcodePrintLabel"><b>'+esc(label.name)+'</b>'+label.svg+'<small>'+esc(label.code)+'</small></article>').join('');
  document.body.classList.add('printBarcodeLabels');
  const started=window.AndroidAuth?.printCurrentPage?.('PayZina - Barcode Labels');
  if(started)setStatus('تم تجهيز '+labels.length+' ملصقاً وفتح خدمة طباعة Android.','ok',{action:true});
  else{document.body.classList.remove('printBarcodeLabels');sheet.remove();setStatus('خدمة الطباعة الأصلية غير متاحة في هذا الإصدار.','warn',{autoHide:false});}
}
window.addEventListener('afterprint',()=>{
  document.body.classList.remove('printBarcodeLabels');
  document.getElementById('barcodePrintSheet')?.remove();
});
async function shareInvoiceMobile(id){
  const s=(state.sales||[]).find(x=>String(x.id)===String(id)); if(!s)return;
  const text=`فاتورة #${s.invoice_number||s.id}\n${s.customer_name||'زبون'}\nالإجمالي: ${money(s.total)} دج\nالمدفوع: ${money(s.paid)} دج`;
  try{if(navigator.share){await navigator.share({title:`فاتورة #${s.invoice_number||s.id}`,text});setStatus('تم فتح المشاركة.','ok',{action:true});}else if(navigator.clipboard){await navigator.clipboard.writeText(text);setStatus('تم نسخ ملخص الفاتورة.','ok',{action:true});}else setStatus(text,'ok',{autoHide:false});}catch(e){if(e?.name!=='AbortError')setStatus(e.message||'تعذر مشاركة الفاتورة.','warn')}}

// Refresh the data source owned by the currently visible screen.
// Shared entities are refreshed by bootstrap; this covers screens backed by
// dedicated endpoints so every data page follows the same automatic cycle.
async function refreshActiveScreenMobile(){
  const screen=document.querySelector('.screen:not([hidden])')?.id||'';
  switch(screen){
    case 'homeScreen': await loadReportsMobile(); break;
    case 'inventoryScreen': await loadInventoryProductsMobile(true); break;
    case 'inventoryMovementsScreen': await loadInventoryMovementsMobile(); break;
    case 'inventoryHistoryScreen': await loadInventoryHistoryMobile(); break;
    case 'salesManagementScreen': await loadSalesManagement(); break;
    case 'customersScreen': await loadCustomerDirectoryMobile(); break;
    case 'catalogScreen': await loadCatalogMobile(); break;
    case 'zakatScreen': await loadZakatMobile(); break;
    case 'stocktakeScreen': await loadStocktakeMobile(); break;
    case 'suppliersScreen': await loadSuppliersMobile(); break;
  }
}

function showScreen(id,push=true){
  if(!mobileModuleEnabledForScreen(id)){id='homeScreen';setStatus('هذا القسم مخفي من إعدادات واجهة الهاتف.','warn')}
  document.querySelectorAll('.screen').forEach(x=>x.hidden=true);
  const target=$(id);if(target)target.hidden=false;
  const home=id==='homeScreen';document.body.classList.toggle('nonHomeView',!home);
  document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('active',x.dataset.tab===id));
  if(push&&history.pushState)history.pushState({screen:id},'',`#${id}`);
  window.scrollTo({top:0,behavior:'smooth'});
  if(id==='homeScreen'){renderReportPeriods();void loadReportsMobile();}
  if(id==='inventoryScreen')void loadInventoryProductsMobile(true);
  if(id==='inventoryMovementsScreen')void loadInventoryMovementsMobile();
  if(id==='inventoryHistoryScreen')void loadInventoryHistoryMobile();
  if(id==='salesManagementScreen')void loadSalesManagement();
  if(id==='customersScreen')void loadCustomerDirectoryMobile();
  if(id==='catalogScreen')void loadCatalogMobile();
  if(id==='settingsScreen')void loadSettingsMobile();
  if(id==='usersScreen')void loadUsersMobile();
  if(id==='connectionScreen'){renderConnectionModes();void refreshMobileBackupRequests();}
  if(id==='zakatScreen')void loadZakatMobile();
  if(id==='stocktakeScreen'){renderStocktakeRange();void loadStocktakeMobile();}
  if(id==='suppliersScreen')void loadSuppliersMobile();
}
window.addEventListener('popstate',()=>{const id=location.hash.slice(1)||'homeScreen';showScreen($(id)?id:'homeScreen',false)});
let inventoryHistoryRowsMobile=[];
let inventoryHistoryPageMobile=1;
const INVENTORY_HISTORY_PAGE_SIZE=20;
function inventoryHistoryDirection(row){
  const type=String(row?.type||'').toUpperCase(),qty=Number(row?.quantity??row?.change_quantity??row?.delta??0);
  return ['ADJUSTMENT_IN','OPENING','RETURN'].includes(type)||qty>0?'in':'out';
}
function filteredInventoryHistoryMobile(){
  const q=($('inventoryHistorySearch')?.value||'').trim().toLocaleLowerCase('ar');
  const from=$('inventoryHistoryFrom')?.value||'',to=$('inventoryHistoryTo')?.value||'',kind=$('inventoryHistoryType')?.value||'all';
  return inventoryHistoryRowsMobile.filter(r=>{
    const name=r.product_name||r.name||'',note=r.note||'',barcode=r.barcode||'',date=expenseDateKey(r.created_at||r.createdAt);
    return (!q||`${name} ${barcode} ${note} ${r.type||''}`.toLocaleLowerCase('ar').includes(q))&&(!from||(date&&date>=from))&&(!to||(date&&date<=to))&&(kind==='all'||inventoryHistoryDirection(r)===kind);
  });
}
function renderInventoryHistoryMobile(){
  const el=$('inventoryHistoryList');if(!el)return;
  const list=filteredInventoryHistoryMobile(),pages=Math.max(1,Math.ceil(list.length/INVENTORY_HISTORY_PAGE_SIZE));
  inventoryHistoryPageMobile=Math.min(Math.max(1,inventoryHistoryPageMobile),pages);
  const start=(inventoryHistoryPageMobile-1)*INVENTORY_HISTORY_PAGE_SIZE,rows=list.slice(start,start+INVENTORY_HISTORY_PAGE_SIZE);
  const totalIn=list.filter(r=>inventoryHistoryDirection(r)==='in').reduce((sum,r)=>sum+Math.abs(Number(r.quantity??r.change_quantity??r.delta??0)),0);
  const totalOut=list.filter(r=>inventoryHistoryDirection(r)==='out').reduce((sum,r)=>sum+Math.abs(Number(r.quantity??r.change_quantity??r.delta??0)),0);
  if($('inventoryHistorySummary'))$('inventoryHistorySummary').textContent=`${list.length} حركة · إجمالي الإدخال ${money(totalIn)} · إجمالي الإخراج ${money(totalOut)} · المعروض ${list.length?start+1:0}–${Math.min(start+rows.length,list.length)}`;
  el.innerHTML=rows.map(r=>{const dir=inventoryHistoryDirection(r),qty=Math.abs(Number(r.quantity??r.change_quantity??r.delta??0));return `<div class="row inventoryHistoryRow"><span><b>${esc(r.product_name||r.name||'سلعة')}</b><small>${esc(r.type|| (dir==='in'?'إدخال':'إخراج'))} · ${esc(r.note||'بدون ملاحظة')} · ${fmtDate(r.created_at||r.createdAt)}</small></span><strong class="${dir==='in'?'historyIn':'historyOut'}">${dir==='in'?'+':'−'}${money(qty)}</strong></div>`}).join('')||'<p class="empty">لا توجد حركات مطابقة للفلاتر.</p>';
  const pager=$('inventoryHistoryPagination');if(pager)pager.innerHTML=pages>1?`<button class="smallAction" data-history-page="prev" ${inventoryHistoryPageMobile<=1?'disabled':''}>السابق</button><span>صفحة ${inventoryHistoryPageMobile} من ${pages}</span><button class="smallAction" data-history-page="next" ${inventoryHistoryPageMobile>=pages?'disabled':''}>التالي</button>`:'';
}
async function loadInventoryHistoryMobile(){
  const el=$('inventoryHistoryList');if(!el)return;
  try{inventoryHistoryRowsMobile=await api('/inventory/history?limit=2000',{preserveConnection:true});inventoryHistoryRowsMobile=Array.isArray(inventoryHistoryRowsMobile)?inventoryHistoryRowsMobile:[];inventoryHistoryPageMobile=1;renderInventoryHistoryMobile();}
  catch(e){el.innerHTML=`<p class="empty">تعذر تحميل سجل المخزون: ${esc(e.message)}</p>`;}
}
function exportInventoryHistoryMobile(){
  const rows=filteredInventoryHistoryMobile();if(!rows.length)return setStatus('لا توجد حركات مطابقة للتصدير.','warn');
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const lines=[['رقم','السلعة','الباركود','نوع الحركة','الكمية','الملاحظة','التاريخ'].map(cell).join(';')];
  rows.forEach((r,i)=>{const dir=inventoryHistoryDirection(r);lines.push([i+1,r.product_name||r.name||'',r.barcode||'',r.type|| (dir==='in'?'إدخال':'إخراج'),Math.abs(Number(r.quantity??r.change_quantity??r.delta??0)),r.note||'',r.created_at||r.createdAt||''].map(cell).join(';'))});
  const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});deliverFileMobile(blob,'سجل-حركات-المخزون.csv');setStatus(`تم تجهيز ${rows.length} حركة للتصدير.`,'ok',{action:true});
}

function renderDebtors(){$('debtorsList').innerHTML=(state.debtors||[]).map(d=>`<div class="row"><span><b>${esc(d.name)}</b></span><strong>${money(d.balance)} دج</strong></div>`).join('')||'<p class="empty">لا توجد ديون.</p>'}
function expenseDateKey(value){
  if(!value)return '';
  const d=new Date(value);
  if(Number.isNaN(d.getTime()))return String(value).slice(0,10);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function getFilteredExpensesMobile(){
  const rows=Array.isArray(state.expenses)?state.expenses:[];
  const q=($('expenseSearchMobile')?.value||'').trim().toLocaleLowerCase('ar');
  const from=$('expenseFromMobile')?.value||'',to=$('expenseToMobile')?.value||'';
  return rows.filter(e=>{
    if(String(e.status||'active')!=='active')return false;
    const searchable=`${e.description||''} ${e.category||''} ${e.note||''}`.toLocaleLowerCase('ar');
    const date=expenseDateKey(e.created_at);
    return (!q||searchable.includes(q))&&(!from||(date&&date>=from))&&(!to||(date&&date<=to));
  });
}
function exportExpensesMobile(){
  const rows=getFilteredExpensesMobile();
  if(!rows.length)return setStatus('لا توجد مصاريف مطابقة للتصدير.','warn');
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const lines=[['رقم','الوصف','التصنيف','المبلغ','التاريخ'].map(cell).join(';')];
  rows.forEach((e,i)=>lines.push([i+1,e.description||e.note||'مصروف',e.category||'عام',Number(e.amount||0),e.created_at||''].map(cell).join(';')));
  const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
  deliverFileMobile(blob,'سجل-المصاريف.csv');
  setStatus(`تم تجهيز ${rows.length} مصروف للتصدير.`, 'ok',{action:true});
}
function renderExpenses(){
  const el=$('expensesList');if(!el)return;
  const rows=getFilteredExpensesMobile();
  const total=rows.reduce((sum,e)=>sum+Number(e.amount||0),0);
  const now=new Date(),monthTotal=rows.filter(e=>{const d=new Date(e.created_at);return !Number.isNaN(d.getTime())&&d.getMonth()===now.getMonth()&&d.getFullYear()===now.getFullYear();}).reduce((sum,e)=>sum+Number(e.amount||0),0);
  if($('expensesTotalMobile'))$('expensesTotalMobile').textContent=`${money(total)} دج`;
  if($('expensesCountMobile'))$('expensesCountMobile').textContent=String(rows.length);
  if($('expensesMonthMobile'))$('expensesMonthMobile').textContent=`${money(monthTotal)} دج`;
  el.innerHTML=rows.map(e=>`<div class="row expenseMobileRow"><span><b>${esc(e.description||e.category||e.note||'مصروف')}</b><small>${esc(e.category||'عام')} · ${fmtDate(e.created_at)}</small></span><strong>${money(e.amount)} دج</strong>${can('expenses.delete')?`<button class="expenseDeleteBtn" data-delete-expense="${esc(e.id)}" type="button" title="حذف">⌫</button>`:''}</div>`).join('')||'<p class="empty">لا توجد مصاريف مطابقة للفلاتر.</p>';
}

// The desktop POS exposes five temporary carts. They belong to the current
// POS session and are deliberately not persisted across application restarts.
const CART_COUNT=5;
let carts=Array.from({length:CART_COUNT},()=>[]);
let activeCart=0;
let cart=[];
let saleSubmitting=false;
let editingSaleId=null;
function syncActiveCart(){cart=carts[activeCart]||[];}
function selectCart(index){
  const i=Math.max(0,Math.min(CART_COUNT-1,Number(index)||0));
  carts[activeCart]=cart; activeCart=i; syncActiveCart(); renderCart(); renderCartTabs();
}
function renderCartTabs(){
  const el=$('cartTabs');if(!el)return;
  el.innerHTML=carts.map((c,i)=>`<button type="button" class="cartTab ${i===activeCart?'active':''}" data-cart-tab="${i}">السلة ${i+1}<b>${c.reduce((n,x)=>n+Number(x.quantity||0),0)||''}</b></button>`).join('');
}
function clearActiveCart(){carts[activeCart]=[];cart=[];renderCart();renderCartTabs();setStatus('تم مسح السلة الحالية.','ok',{action:true});}
function openExtraAmountModal(){
  $('extraAmountName').value='';$('extraAmountValue').value='';
  $('extraAmountModal').hidden=false;
  setTimeout(()=>$('extraAmountValue').focus(),50);
}
function closeExtraAmountModal(){$('extraAmountModal').hidden=true}
function saveExtraAmount(){
  const amount=Number($('extraAmountValue').value||0);
  if(!Number.isFinite(amount)||amount<=0)return setStatus('أدخل مبلغاً صحيحاً أكبر من صفر.','error');
  const label=$('extraAmountName').value.trim()||'مبلغ إضافي';
  cart.push({productId:null,name:label,price:amount,quantity:1,isExtraAmount:true});
  carts[activeCart]=cart;renderCart();closeExtraAmountModal();
  setStatus('تمت إضافة المبلغ الإضافي إلى السلة.','ok');
}
function addToCart(productId){
  const p=state.products.find(x=>String(x.id)===String(productId));if(!p)return;
  if(Number(p.current_stock)<=0)return setStatus(`المخزون غير كافٍ للمنتج: ${p.name}`,'warn');
  const item=cart.find(x=>String(x.productId)===String(productId));
  if(item){if(item.quantity>=Number(p.current_stock))return setStatus(`المخزون غير كافٍ للمنتج: ${p.name}`,'warn');item.quantity+=1;}
  else cart.push({productId:p.id,name:p.name,price:Number(p.sale_price),quantity:1});
  carts[activeCart]=cart; renderCart(); renderCartTabs();
}
function renderCart(){
  syncActiveCart();
  const total=cart.reduce((s,x)=>s+Number(x.quantity||0)*Number(x.price||0),0),count=cart.reduce((s,x)=>s+(x.isExtraAmount?0:Number(x.quantity||0)),0);
  $('cartList').innerHTML=cart.length?``+cart.map((x,i)=>`<div class="cartItem">
    <div class="cartProductName"><b>${esc(x.name)}</b></div>
    ${x.isExtraAmount?'<span class="cartQtyFixed">1</span>':`<button class="cartQtyEdit" data-inline-cart-quantity="${i}" type="button" aria-label="الكمية ${x.quantity}"><strong>${x.quantity}</strong></button>`}
    <div class="cartUnitPrice">${money(Number(x.quantity||0)*Number(x.price||0))} دج</div>
    <button class="cartRemoveBtn" data-remove-cart="${i}" type="button" title="حذف المنتج" aria-label="حذف ${esc(x.name)}">×</button>
  </div>`).join(''):'';
  $('cartTotal').textContent=`${money(total)} دج`; $('cartCount').textContent=String(count);
  const empty=$('cartEmpty');if(empty)empty.hidden=cart.length>0; renderCartTabs();
}
let quantityEditIndex=null;
function openQuantityModal(index){
  const item=cart[index];if(!item||item.isExtraAmount)return;
  const row=$('cartList').querySelector(`[data-inline-cart-quantity="${index}"]`);
  if(!row)return;
  const input=document.createElement('input');
  input.type='number';input.min='1';input.step='1';input.inputMode='numeric';
  input.className='cartQtyInlineInput';input.value=String(item.quantity);
  input.setAttribute('aria-label',`الكمية لـ ${item.name}`);
  let finished=false;
  const finish=(save)=>{
    if(finished)return;finished=true;
    const qty=Math.floor(Number(input.value||0));
    if(save){
      const product=state.products.find(x=>String(x.id)===String(item.productId));
      const max=Math.max(0,Number(product?.current_stock||0));
      if(qty<1){setStatus('أدخل كمية صحيحة.','error');renderCart();return}
      if(qty>max){setStatus(`المخزون المتاح: ${max}.`,'warn');renderCart();return}
      item.quantity=qty;carts[activeCart]=cart;
    }
    renderCart();
  };
  input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();finish(true)}else if(e.key==='Escape'){e.preventDefault();finish(false)}});
  input.addEventListener('blur',()=>finish(true));
  row.replaceWith(input);input.focus();input.select();
}
function closeQuantityModal(){quantityEditIndex=null;$('quantityModal').hidden=true}
function saveQuantity(){
  if(quantityEditIndex===null)return;
  const item=cart[quantityEditIndex];if(!item)return closeQuantityModal();
  const p=state.products.find(x=>String(x.id)===String(item.productId));
  const max=Math.max(0,Number(p?.current_stock||0));
  const qty=Math.floor(Number($('quantityInput').value||0));
  if(qty<1)return setStatus('أدخل كمية صحيحة.','error');
  if(qty>max)return setStatus(`المخزون المتاح: ${max}.`,'warn');
  item.quantity=qty;carts[activeCart]=cart;renderCart();closeQuantityModal();
}
function clearCart(){clearActiveCart();}
function removeCartItem(index){const i=Number(index);if(!Number.isInteger(i)||i<0||i>=cart.length)return;cart.splice(i,1);carts[activeCart]=cart;renderCart();setStatus('تم حذف السلعة من السلة.','ok',{action:true});}
function removeQuantityItem(){if(quantityEditIndex===null)return;removeCartItem(quantityEditIndex);closeQuantityModal();}
function openPaymentModal(){
  if(!cart.length)return setStatus('أضف منتجًا إلى السلة.','error');
  const total=cart.reduce((sum,x)=>sum+x.quantity*x.price,0);
  $('salePaid').value=money(total).replace('.00','');
  $('saleDiscount').value='';
  $('saleMethod').value='cash';
  $('paymentModal').hidden=false;
}
function closePaymentModal(){$('paymentModal').hidden=true}
async function createSale(){
  if(saleSubmitting)return;
  if(!cart.length)return setStatus('أضف منتجًا إلى السلة.','error');
  saleSubmitting=true;
  const confirmBtn=$('confirmSaleBtn'); if(confirmBtn)confirmBtn.disabled=true;
  try{
    const customerId=$('saleCustomer').value||null, paid=Number($('salePaid').value||0);
    const saleCustomer=customerId?state.customers.find(c=>String(c.id)===String(customerId)):null;
    // Capture the ledger balance before this sale changes it, so the invoice can show
    // the cumulative customer debt for both unpaid and partially/fully paid sales.
    const customerPreviousDebt=customerId&&!saleCustomer?.is_default?debtFor(customerId):0;
    const payload={customerId,customerPreviousDebt,customerName:saleCustomer?.name||'زبون',customerPhone:saleCustomer?.phone||null,invoiceType:customerId?'customer':'guest',items:cart.map(x=>{const p=state.products.find(v=>String(v.id)===String(x.productId));return {productId:x.productId,productBarcode:p?.barcode||null,productName:p?.name||x.name||'سلعة',productPurchasePrice:Number(p?.purchase_price||0),quantity:x.quantity,price:x.price}}),discount:Number($('saleDiscount').value||0),paid,paymentMethod:$('saleMethod').value||'cash'};
    const wasEditing=!!editingSaleId;
    if(wasEditing){
      if(!bazaarConnected())throw new Error('تعديل الفاتورة يحتاج اتصالًا بالخادم.');
      await api(`/sales/${encodeURIComponent(editingSaleId)}`,{method:'PATCH',body:JSON.stringify(payload)});
    }else{
      payload.invoiceNumber='M-'+String(deviceId()).slice(-6)+'-'+String(uid()).slice(0,8);
      payload.items=payload.items.map(item=>({...item,saleItemId:uid()}));
      payload.payments=[{id:uid(),method:payload.paymentMethod||'cash',amount:Number(payload.paid||0)}];
      const op=await enqueue('sale',payload);
      const localSale=localSaleFromPayload(op,payload);
      state.sales=[localSale,...(state.sales||[])];
      await put('sales',localSale);
      for(const item of payload.items){
        const p=state.products.find(x=>String(x.id)===String(item.productId));
        if(p){
          p.current_stock=Math.max(0,Number(p.current_stock)-Number(item.quantity));
          p.local_pending=true;p.relay_pending=true;
          p.local_sale_operation_ids=[...new Set([...(p.local_sale_operation_ids||[]).map(String),String(op.id)])].slice(-100);
          await put('products',p);
        }
      }
      if(customerId)updateLocalDebt(customerId,Math.max(0,localSale.total-localSale.paid)-Math.min(Math.max(0,localSale.paid-localSale.total),customerPreviousDebt),op.id);
      if(customerId)await replaceCacheRows('debtors',state.debtors||[]);
    }
    const saleTotal=payload.items.reduce((sum,item)=>sum+Number(item.price||0)*Number(item.quantity||0),0)-Number(payload.discount||0);
    carts[activeCart]=[];cart=[];editingSaleId=null;renderCart();renderAll();
    setStatus(wasEditing?'تم تعديل الفاتورة.':'تم البيع — محفوظ محليًا.','ok',{action:true});
    notifyNative(wasEditing?'تعديل فاتورة':'تم البيع', `${wasEditing?'تم تعديل':'تم تسجيل'} العملية بقيمة ${money(Math.max(0,saleTotal))} دج.`);
    if(!wasEditing){
      await syncQueue(true);
      if(bazaarConnected()){await incrementalRefresh(true);renderAll();}
    }
  }catch(e){setStatus(e.message||'تعذر إتمام البيع.','error')}
  finally{saleSubmitting=false;if(confirmBtn)confirmBtn.disabled=false;}
}
async function addCustomer(){
  const name=$('newCustomerName').value.trim();if(!name)return;
  const phone=$('newCustomerPhone').value.trim()||null;
  const payload={id:uid(),name,phone,address:null,note:null};
  const op=await enqueue('customer',payload);
  const localId=payload.id;
  const customer={id:localId,name,phone,address:null,note:null,active:true,local_pending:true};
  state.customers=[customer,...(state.customers||[])];
  await put('customers',customer);
  $('newCustomerName').value='';$('newCustomerPhone').value='';
  populateSelectors();renderCustomers();
  setStatus('تمت إضافة العميل محليًا. ستتم مزامنته تلقائيًا.','ok',{action:true});
  notifyNative('عميل جديد', `تمت إضافة ${name}.`);
  customerDirectoryLoaded=false;
  await syncQueue(true);
  if(bazaarConnected()){await bootstrap(true,true);renderAll();await loadCustomerDirectoryMobile();}
  else renderCustomers();
}
async function payDebt(){
  const customerId=$('paymentCustomer').value, amount=Number($('paymentAmount').value||0);
  if(!customerId||amount<=0)return setStatus('اختر العميل وأدخل مبلغًا صحيحًا.','error');
  const payment={id:uid(),amount,note:$('paymentNote').value.trim()||null,customer_id:customerId,created_at:new Date().toISOString(),local_pending:true};
  const paymentOperation=await enqueue('customer_payment',{customerId,payment});
  updateLocalDebt(customerId,-amount,paymentOperation.id);
  state.customerPayments=[payment,...(state.customerPayments||[]).filter(row=>String(row.id)!==String(payment.id))];
  await put('customerPayments',payment);
  await replaceCacheRows('debtors',state.debtors||[]);
  $('paymentAmount').value='';$('paymentNote').value='';
  setStatus('تم تسجيل الدفع محليًا. ستتم المزامنة تلقائيًا.','ok',{action:true});
  notifyNative('دفعة دين', `تم تسجيل دفعة بقيمة ${money(amount)} دج.`);
  await syncQueue(true);
  if(bazaarConnected())await bootstrap(true,true);
  customerDirectoryLoaded=false;
  renderAll();
  if($('customersScreen')&&!$('customersScreen').hidden)await loadCustomerDirectoryMobile();
}
async function addExpense(){
  const amount=Number($('expenseAmount').value||0),description=$('expenseDescription').value.trim();
  if(amount<=0||!description)return setStatus('أدخل وصفًا ومبلغًا صحيحًا.','error');
  const category=$('expenseCategory')?.value||'عام';
  const op=await enqueue('expense',{amount,description,category,note:description});
  const item={id:op.id,amount,description,category,note:description,created_at:op.createdAt,local_pending:true};
  state.expenses=[item,...(state.expenses||[])];await put('expenses',item);
  $('expenseAmount').value='';$('expenseDescription').value='';
  setStatus('تم تسجيل المصروف محليًا. ستتم المزامنة تلقائيًا.','ok',{action:true});
  notifyNative('مصروف جديد', `تم تسجيل مصروف بقيمة ${money(amount)} دج.`);
  await syncQueue(true);
  if(bazaarConnected())await bootstrap(true,true);
  renderAll();
}
let productEditId=null;
let productStockAtOpen='';
async function loadCatalogs(){
  await refreshCatalogCacheFromBootstrap();
  $('productCategory').innerHTML='<option value="">بدون تصنيف</option>'+(catalogCache.categories||[]).map(x=>`<option value="${x.id}">${esc(x.name)}</option>`).join('');
  $('productUnit').innerHTML='<option value="">بدون وحدة</option>'+(catalogCache.units||[]).map(x=>`<option value="${x.id}">${esc(x.name)}${x.symbol?` (${esc(x.symbol)})`:''}</option>`).join('');
}
function resetProductForm(){
  productEditId=null;
  $('productFormTitle').textContent='إضافة سلعة';
  $('productSaveBtn').textContent='حفظ السلعة';
  ['productName','productBarcode','productBarcodesExtra','productPurchase','productSale','productStock','productMinimum','productCategory','productUnit'].forEach(id=>{if($(id))$(id).value='';});
  $('productForm').hidden=true;
  document.body.style.overflow='';
}
async function openProductForm(id=null){
  await loadCatalogs();
  productEditId=id?String(id):null;
  const p=id?state.products.find(x=>String(x.id)===String(id)):null;
  $('productFormTitle').textContent=p?'تعديل السلعة':'إضافة سلعة';
  $('productSaveBtn').textContent=p?'حفظ التعديل':'حفظ السلعة';
  $('productName').value=p?.name||'';
  $('productBarcode').value=p?.barcode||p?.barcodes?.[0]||'';
  if($('productBarcodesExtra'))$('productBarcodesExtra').value=(Array.isArray(p?.barcodes)?p.barcodes.slice(1):[]).join('\n');
  $('productPurchase').value=p?.purchase_price??'';
  $('productSale').value=p?.sale_price??'';
  $('productStock').value=p?.current_stock??'';
  productStockAtOpen=$('productStock').value;
  $('productMinimum').value=p?.minimum_stock??'';
  $('productCategory').value=p?.category_id||'';
  $('productUnit').value=p?.unit_id||'';
  $('productForm').hidden=false;
  document.body.style.overflow='hidden';
  setTimeout(()=>$('productName')?.focus(),50);
}
async function saveProduct(){
  const name=$('productName').value.trim();
  if(!name)return setStatus('أدخل اسم السلعة.','error');
  const payload={
    id:productEditId||uid(),name,barcode:$('productBarcode').value.trim()||null,
    barcodes:[...new Set([$('productBarcode').value.trim(),...String($('productBarcodesExtra')?.value||'').split(/[\n,;]+/).map(x=>x.trim())].filter(Boolean))],
    categoryId:$('productCategory').value||null,unitId:$('productUnit').value||null,
    purchasePrice:Number($('productPurchase').value||0),salePrice:Number($('productSale').value||0),
    stock:Number($('productStock').value||0),minimumStock:Number($('productMinimum').value||0),
    openingStockMovementId:productEditId?null:(Number($('productStock').value||0)>0?uid():null),active:true
  };
  try{
    if(productEditId){
      const existing=state.products.find(x=>String(x.id)===String(productEditId));
      if(!existing)throw new Error('السلعة غير موجودة في النسخة المحلية. حدّث البيانات ثم أعد المحاولة.');
      // Untouched stock field: the PC keeps its own figure.
      const keepStock=$('productStock').value===productStockAtOpen;
      await enqueue('product_update',{...payload,keepStock});
      const updated={...existing,...payload,current_stock:keepStock?existing.current_stock:payload.stock,purchase_price:payload.purchasePrice,sale_price:payload.salePrice,minimum_stock:payload.minimumStock,category_id:payload.categoryId,unit_id:payload.unitId,updated_at:new Date().toISOString(),local_pending:true,relay_pending:true};
      state.products=state.products.map(x=>String(x.id)===String(productEditId)?updated:x);
      await put('products',updated);
      setStatus('تم حفظ التعديل محليًا وسيُرسل إلى السحابة تلقائيًا.','ok',{action:true});
      notifyNative('تعديل سلعة', `تم تعديل ${name}.`);
      await syncQueue(true);
    }else{
      const op=await enqueue('product',payload);
      const temp={...payload,current_stock:payload.stock,purchase_price:payload.purchasePrice,sale_price:payload.salePrice,minimum_stock:payload.minimumStock,category_id:payload.categoryId,unit_id:payload.unitId,category:'',unit:'',active:true,local_pending:true,relay_pending:true};
      state.products=[temp,...state.products];await put('products',temp);
      setStatus('تم','ok',{action:true});
      if(bazaarConnected())await syncQueue(true);
    }
    resetProductForm();renderAll();
  }catch(e){setStatus(e.message,'error')}
}

async function deleteProductMobile(id){
  const p=state.products.find(x=>String(x.id)===String(id));
  if(!p)return;
  if(!bazaarConnected())return setStatus('حذف السلعة يحتاج اتصالًا ببرنامج سطح المكتب.','warn');
  if(!confirm(`هل تريد حذف السلعة «${p.name}»؟`))return;
  try{
    await api(`/products/${encodeURIComponent(id)}`,{method:'DELETE',body:JSON.stringify({operationId:uid()})});
    state.products=state.products.filter(x=>String(x.id)!==String(id));
    selectedInventoryProducts.delete(String(id));
    await del('products',id);
    renderAll();
    setStatus('تم حذف السلعة.','ok',{action:true});
    notifyNative('حذف سلعة',`تم حذف ${p.name}.`);
  }catch(e){setStatus(e.message||'تعذر حذف السلعة.','error')}
}

async function deleteExpenseMobile(id){
  const item=(state.expenses||[]).find(x=>String(x.id)===String(id));
  if(!item||!can('expenses.delete'))return;
  if(!confirm('هل تريد إلغاء هذا المصروف؟'))return;
  try{
    if(connectionMode()!=='cloud'&&bazaarConnected()){
      await api(`/expenses/${encodeURIComponent(id)}`,{method:'DELETE'});
      state.expenses=(state.expenses||[]).filter(x=>String(x.id)!==String(id));
      await del('expenses',id);
    }else{
      const op=await enqueue('expense_delete',{expenseId:String(id),expense:{...item,status:'cancelled'}});
      const cancelled={...item,status:'cancelled',updated_at:op.createdAt,local_pending:true,relay_pending:true};
      state.expenses=(state.expenses||[]).map(row=>String(row.id)===String(id)?cancelled:row);
      await put('expenses',cancelled);
      await syncQueue(true);
    }
    renderExpenses();renderStats();
    setStatus('تم إلغاء المصروف.','ok',{action:true});
  }catch(e){setStatus(e.message||'تعذر إلغاء المصروف.','error')}
}

let reportPeriod='today';
let reportFrom='';
let reportTo='';
function reportRange(period){
  if(period==='all')return {from:null,to:null};
  const now=new Date();
  const end=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1);
  const start=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  if(period==='7')start.setDate(start.getDate()-6);
  else if(period==='30')start.setDate(start.getDate()-29);
  return {from:start.toISOString(),to:end.toISOString()};
}
function reportSuffix(period){
  const q=new URLSearchParams();
  if(period==='custom'){if(reportFrom)q.set('from',new Date(reportFrom+'T00:00:00').toISOString());if(reportTo){const d=new Date(reportTo+'T00:00:00');d.setDate(d.getDate()+1);q.set('to',d.toISOString());}}
  else {const r=reportRange(period);if(r.from)q.set('from',r.from);if(r.to)q.set('to',r.to);}
  return q.toString()?`?${q.toString()}`:''
}
function renderReportPeriods(){document.querySelectorAll('[data-report-period]').forEach(b=>b.classList.toggle('active',b.dataset.reportPeriod===reportPeriod))}
function loadReportsFromLocal(){
  const sales=Array.isArray(state.sales)?state.sales:[];
  const expenses=Array.isArray(state.expenses)?state.expenses:[];
  const products=Array.isArray(state.products)?state.products:[];
  const from=reportPeriod==='custom'&&reportFrom?new Date(reportFrom+'T00:00:00'):null;
  const to=reportPeriod==='custom'&&reportTo?new Date(reportTo+'T23:59:59'):null;
  const now=new Date(), start=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  if(reportPeriod==='7')start.setDate(start.getDate()-6);
  if(reportPeriod==='30')start.setDate(start.getDate()-29);
  const inRange=s=>{
    const d=new Date(s.created_at||s.createdAt||0);
    if(reportPeriod==='all')return true;
    if(reportPeriod==='custom')return (!from||d>=from)&&(!to||d<=to);
    return d>=start&&d<new Date(now.getFullYear(),now.getMonth(),now.getDate()+1);
  };
  const rows=sales.filter(inRange);
  const netSales=rows.reduce((n,s)=>n+Number(s.total||0),0);
  const paid=rows.reduce((n,s)=>n+Number(s.paid||0),0);
  const debt=rows.reduce((n,s)=>n+Math.max(0,Number(s.total||0)-Number(s.paid||0)),0);
  const exp=expenses.filter(inRange).reduce((n,e)=>n+Number(e.amount||0),0);
  const cost=rows.reduce((n,s)=>n+(Array.isArray(s.items)?s.items.reduce((m,i)=>{const p=products.find(x=>String(x.id)===String(i.product_id||i.productId));return m+Number(p?.purchase_price||0)*Number(i.quantity||0)},0):0),0);
  const gross=netSales-cost;
  const set=(id,v)=>{const el=$(id);if(el)el.textContent=money(v)};
  set('reportNetSales',netSales);set('reportNetProfit',gross-exp);set('reportExpenses',exp);set('reportDebt',debt);set('reportGrossProfit',gross);set('reportPaid',paid);
  const expEl=$('reportExpenseBreakdown');if(expEl)expEl.innerHTML=expenses.filter(inRange).slice(0,8).map(x=>`<div class="simpleReportRow"><span><b>${esc(x.category||'عام')}</b></span><strong>${money(x.amount||0)} دج</strong></div>`).join('')||'<p class="empty">لا توجد مصاريف.</p>';
  const debtEl=$('reportDebtors');if(debtEl)debtEl.innerHTML=(state.debtors||[]).slice(0,8).map(x=>`<div class="simpleReportRow"><span><b>${esc(x.name||'عميل')}</b></span><strong>${money(x.balance||0)} دج</strong></div>`).join('')||'<p class="empty">لا توجد ديون.</p>';
  const counts={};for(const s of rows)for(const i of (s.items||[])){const k=String(i.product_id||i.productId||i.name);counts[k]=(counts[k]||0)+Number(i.quantity||0)}
  const top=Object.entries(counts).sort((a,b)=>b[1]-a[1]).slice(0,8).map(([id,q])=>({product_name:products.find(p=>String(p.id)===id)?.name||id,quantity:q}));
  const dailyTotals=new Map();
  for(const sale of rows){const date=new Date(sale.created_at||sale.createdAt||0);if(Number.isNaN(date.getTime()))continue;const key=date.toISOString().slice(0,10);dailyTotals.set(key,(dailyTotals.get(key)||0)+Number(sale.total||0));}
  const dailyRows=[...dailyTotals.entries()].sort((a,b)=>a[0].localeCompare(b[0])).slice(-14);
  const dailyEl=$('reportDailySales');
  if(dailyEl){
    if(!dailyRows.length)dailyEl.innerHTML='<p class="empty">لا توجد بيانات مبيعات ضمن الفترة المحددة.</p>';
    else{
      const values=dailyRows.map(x=>x[1]),maxValue=Math.max(1,...values);
      const points=values.map((v,i)=>({x:28+(i*(584/Math.max(1,values.length-1))),y:166-(v/maxValue*128),v,label:dailyRows[i][0].slice(5)}));
      const line=points.map((p,i)=>`${i?'L':'M'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
      const area=`${line} L ${points[points.length-1].x.toFixed(1)} 178 L ${points[0].x.toFixed(1)} 178 Z`;
      dailyEl.innerHTML=`<div class="reportChartSummary"><span>اتجاه المبيعات (بيانات محلية تجريبية)</span><strong>${money(values.reduce((a,b)=>a+b,0))} دج</strong></div><svg class="reportLineChart" viewBox="0 0 640 220" role="img" aria-label="منحنى المبيعات التجريبية"><defs><linearGradient id="reportAreaFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#159aa0" stop-opacity=".30"/><stop offset="100%" stop-color="#159aa0" stop-opacity=".02"/></linearGradient></defs><path class="chartGridLine" d="M28 38H612 M28 102H612 M28 166H612"/><path class="chartArea" d="${area}"/><path class="chartCurve" d="${line}"/>${points.map(p=>`<circle class="chartPoint" cx="${p.x}" cy="${p.y}" r="4"><title>${esc(p.label)}: ${money(p.v)} دج</title></circle>`).join('')}${points.filter((p,i)=>i===0||i===points.length-1||i===Math.floor(points.length/2)).map(p=>`<text class="chartAxisLabel" x="${p.x}" y="202" text-anchor="middle">${esc(p.label)}</text>`).join('')}</svg><div class="chartLegend"><span><i></i> المبيعات اليومية</span><small>القيمة بالدينار الجزائري</small></div>`;
    }
  }
  const topEl=$('reportTopProducts');if(topEl)topEl.innerHTML=top.map((x,i)=>`<div class="reportListRow"><span class="reportRank">${i+1}</span><div><b>${esc(x.product_name)}</b><small>${x.quantity} وحدة</small></div></div>`).join('')||'<p class="empty">لا توجد مبيعات.</p>';
  const status=$('reportsStatus');if(status)status.textContent='التحليل المحلي — قد لا يتضمن عمليات لم تُخزّن على الهاتف.';
}
async function loadReportsMobile(){
  const status=$('reportsStatus');
  if(reportPeriod==='custom'&&reportFrom&&reportTo&&reportFrom>reportTo){
    if(status)status.textContent='تاريخ البداية يجب أن يسبق تاريخ النهاية.';
    return setStatus('فترة التقرير غير صحيحة: راجع تاريخ البداية والنهاية.','warn');
  }
  if(status)status.textContent='جاري تحميل التحليل…';
  try{
    const suffix=reportSuffix(reportPeriod);
    const q=suffix.slice(1);
    const [dash,top,daily,expenses,debtorRows,stagnant]=await Promise.all([
      api(`/reports/dashboard${suffix}`),
      api(`/reports/top-products?limit=10${q?`&${q}`:''}`),
      api(`/reports/daily-sales${suffix}`),
      api(`/reports/expense-summary${suffix}`),
      api('/reports/debtors?limit=10'),
      api('/reports/stagnant-products?limit=20')
    ]);
    window.mobileReportData={dash,top,daily,expenses,debtors:debtorRows,stagnant,period:reportPeriod,from:reportFrom,to:reportTo};
    if($('reportNetSales'))$('reportNetSales').textContent=money(dash?.netSales||0);
    if($('reportNetProfit'))$('reportNetProfit').textContent=money(dash?.netProfit||0);
    if($('reportExpenses'))$('reportExpenses').textContent=money(dash?.expenses||0);
    if($('reportDebt'))$('reportDebt').textContent=money(dash?.debt||0);
    if($('reportGrossProfit'))$('reportGrossProfit').textContent=money(dash?.grossProfit ?? dash?.profit ?? 0);
    if($('reportPaid'))$('reportPaid').textContent=money(dash?.totalPaid||0);
    const expEl=$('reportExpenseBreakdown');if(expEl)expEl.innerHTML=(expenses||[]).slice(0,8).map(x=>`<div class="simpleReportRow"><span><b>${esc(x.category||'عام')}</b><small>${Number(x.count||0)} عملية</small></span><strong>${money(x.amount||0)} دج</strong></div>`).join('')||'<p class="empty">لا توجد مصاريف في الفترة.</p>';
    const debtEl=$('reportDebtors');if(debtEl)debtEl.innerHTML=(debtorRows||[]).slice(0,8).map(x=>`<div class="simpleReportRow"><span><b>${esc(x.name||'عميل')}</b></span><strong>${money(x.balance||0)} دج</strong></div>`).join('')||'<p class="empty">لا توجد ديون.</p>';
    const topMax=Math.max(1,...(top||[]).map(x=>Number(x.quantity||0)));
    const topEl=$('reportTopProducts');if(topEl)topEl.innerHTML=(top||[]).slice(0,8).map((x,i)=>`<div class="reportListRow"><span class="reportRank">${i+1}</span><div><b>${esc(x.product_name||'سلعة')}</b><small>${Number(x.quantity||0)} وحدة · ${money(x.revenue||0)} دج</small><i style="width:${Math.max(5,Number(x.quantity||0)/topMax*100)}%"></i></div></div>`).join('')||'<p class="empty">لا توجد مبيعات ضمن الفترة.</p>';
    const dailyRows=(daily||[]).slice(-14);
    const dailyEl=$('reportDailySales');
    if(dailyEl){
      if(!dailyRows.length){dailyEl.innerHTML='<p class="empty">لا توجد بيانات مبيعات ضمن الفترة المحددة.</p>';}
      else{
        const values=dailyRows.map(x=>Number(x.total||0));
        const maxValue=Math.max(1,...values);
        const points=values.map((v,i)=>({x:28+(i*(584/Math.max(1,values.length-1))),y:166-(v/maxValue*128),v,label:(()=>{const d=new Date(dailyRows[i].sale_day);return Number.isNaN(d.getTime())?String(dailyRows[i].sale_day||''):d.toLocaleDateString('ar-DZ',{day:'numeric',month:'numeric'})})()}));
        const line=points.map((p,i)=>`${i?'L':'M'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
        const area=`${line} L ${points[points.length-1].x.toFixed(1)} 178 L ${points[0].x.toFixed(1)} 178 Z`;
        dailyEl.innerHTML=`<div class="reportChartSummary"><span>اتجاه المبيعات</span><strong>${money(values.reduce((a,b)=>a+b,0))} دج</strong></div><svg class="reportLineChart" viewBox="0 0 640 220" role="img" aria-label="منحنى المبيعات خلال الفترة"><defs><linearGradient id="reportAreaFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#159aa0" stop-opacity=".30"/><stop offset="100%" stop-color="#159aa0" stop-opacity=".02"/></linearGradient></defs><path class="chartGridLine" d="M28 38H612 M28 102H612 M28 166H612"/><path class="chartArea" d="${area}"/><path class="chartCurve" d="${line}"/>${points.map(p=>`<circle class="chartPoint" cx="${p.x}" cy="${p.y}" r="4"><title>${esc(p.label)}: ${money(p.v)} دج</title></circle>`).join('')}${points.filter((p,i)=>i===0||i===points.length-1||i===Math.floor(points.length/2)).map(p=>`<text class="chartAxisLabel" x="${p.x}" y="202" text-anchor="middle">${esc(p.label)}</text>`).join('')}</svg><div class="chartLegend"><span><i></i> المبيعات اليومية</span><small>القيمة بالدينار الجزائري</small></div>`;
      }
    }
    const alerts=[...(state.products||[]).filter(p=>Number(p.current_stock||0)<=Number(p.minimum_stock||0))].sort((a,b)=>Number(a.current_stock||0)-Number(b.current_stock||0)).slice(0,8);
    const alertEl=$('reportInventoryAlerts');if(alertEl)alertEl.innerHTML=alerts.map(p=>`<div class="simpleReportRow"><span><b>${esc(p.name)}</b><small>${Number(p.current_stock||0)<=0?'نافدة':'مخزون منخفض'}</small></span><strong>${Number(p.current_stock||0)}</strong></div>`).join('')||'<p class="empty">لا توجد تنبيهات مخزون.</p>';
    const stEl=$('reportStagnant');if(stEl)stEl.innerHTML=(stagnant||[]).slice(0,12).map(p=>`<div class="simpleReportRow stagnantMobileRow"><span><b>${esc(p.name)}</b><small>${p.days_since_sale==null?'لم تبع بعد':`آخر بيع منذ ${Number(p.days_since_sale)} يوم`} · ${Number(p.current_stock||0)} ${esc(p.unit||'')}</small></span><strong>${money(p.sale_price||0)} دج<br><small>اقتراح ${money(p.suggested_sale_price||p.sale_price||0)} دج</small></strong><button class="smallAction" data-apply-stagnant="${esc(p.id)}" data-suggested-price="${Number(p.suggested_sale_price||p.sale_price||0)}">تطبيق</button></div>`).join('')||'<p class="empty">لا توجد سلع راكدة.</p>';
    if(status)status.textContent=`تم التحديث ${new Date().toLocaleTimeString('ar-DZ',{hour:'2-digit',minute:'2-digit'})}`;
  }catch(e){
    loadReportsFromLocal();
    setStatus('تم عرض التحليل من البيانات المحلية.','warn');
  }
}

function exportMobileReports(){
  const data=window.mobileReportData;
  if(!data)return setStatus('حدّث التقارير أولاً قبل التصدير.','warn');
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const lines=[];
  const add=(...values)=>lines.push(values.map(cell).join(';'));
  add('تقرير Bazaar','القيمة','ملاحظات');
  add('الفترة',data.period==='today'?'اليوم':data.period==='7'?'7 أيام':data.period==='30'?'30 يوم':data.period==='all'?'الكل':'فترة مخصصة',data.from||data.to?`${data.from||'البداية'} إلى ${data.to||'النهاية'}`:'');
  add('صافي المبيعات',data.dash?.netSales??0,'دج');
  add('صافي الربح',data.dash?.netProfit??0,'دج');
  add('مجمل الربح',data.dash?.grossProfit??data.dash?.profit??0,'دج');
  add('المصاريف',data.dash?.expenses??0,'دج');
  add('الديون',data.dash?.debt??0,'دج');
  add('المدفوع',data.dash?.totalPaid??0,'دج');
  add('','','');
  add('المبيعات اليومية','المبلغ','');
  (data.daily||[]).forEach(r=>add(r.sale_day,r.total,'دج'));
  add('','','');
  add('المنتجات الأكثر مبيعاً','الكمية','الإيراد');
  (data.top||[]).forEach(r=>add(r.product_name,r.quantity,r.revenue));
  add('','','');
  add('المصاريف حسب التصنيف','عدد العمليات','المبلغ');
  (data.expenses||[]).forEach(r=>add(r.category,r.count,r.amount));
  add('','','');
  add('أعلى المدينين','الرصيد','');
  (data.debtors||[]).forEach(r=>add(r.name,r.balance,'دج'));
  add('','','');
  add('السلع الراكدة','أيام منذ آخر بيع','الكمية الحالية');
  (data.stagnant||[]).forEach(r=>add(r.name,r.days_since_sale??'لم تبع بعد',r.current_stock));
  const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
  deliverFileMobile(blob,'تقرير-الأداء-Bazaar.csv');
  setStatus('تم تجهيز ملخص التقارير بصيغة Excel XLSX.','ok',{action:true});
}
async function applySuggestedPriceMobile(id,price){
  const p=state.products.find(x=>String(x.id)===String(id));
  if(!p)return;
  if(!confirm(`تطبيق السعر المقترح ${money(price)} دج على «${p.name}»؟`))return;
  try{await api(`/products/${encodeURIComponent(id)}/suggested-price`,{method:'POST',body:JSON.stringify({suggestedSalePrice:Number(price),reason:'تصريف مخزون راكد من تطبيق Android'})});setStatus('تم تطبيق السعر المقترح.','ok',{action:true});await bootstrap(true,true);await loadReportsMobile();renderAll();}catch(e){setStatus(e.message||'تعذر تطبيق السعر المقترح.','error')}
}

function inventoryMovementDateKey(value){
  if(!value)return '';
  const d=new Date(value);
  if(Number.isNaN(d.getTime()))return String(value).slice(0,10);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function getFilteredInventoryMovements(){
  const rows=Array.isArray(window.mobileInventoryMovements)?window.mobileInventoryMovements:[];
  const q=($('inventoryMovementsSearch')?.value||'').trim().toLocaleLowerCase('ar');
  const from=$('inventoryMovementsFrom')?.value||'';
  const to=$('inventoryMovementsTo')?.value||'';
  return rows.filter(m=>{
    const name=m.product_name||m.product||'سلعة';
    const type=m.type||'';
    const searchable=`${name} ${m.barcode||''} ${m.note||''} ${type} ${m.quantity??''}`.toLocaleLowerCase('ar');
    const date=inventoryMovementDateKey(m.created_at);
    return (!q||searchable.includes(q))&&(!from||(date&&date>=from))&&(!to||(date&&date<=to));
  });
}
function renderInventoryMovementsMobile(){
  const el=$('inventoryMovementsList');if(!el)return;
  const rows=Array.isArray(window.mobileInventoryMovements)?window.mobileInventoryMovements:[];
  const filtered=getFilteredInventoryMovements();
  el.innerHTML=filtered.map(m=>`<div class="row movementRow"><span><b>${esc(m.product_name||m.product||'سلعة')}</b><small>${fmtDate(m.created_at)} · ${esc(m.note||m.type||'حركة مخزون')}</small></span><strong class="${Number(m.quantity||0)<0?'negativeQty':'positiveQty'}">${Number(m.quantity||0)>0?'+':''}${Number(m.quantity||0)}</strong></div>`).join('')||'<p class="empty">لا توجد حركات مخزون مطابقة للفترة المحددة.</p>';
  const count=$('inventoryMovementsCount');if(count)count.textContent=`الحركات المعروضة: ${filtered.length} من ${rows.length}`;
}
async function loadInventoryMovementsMobile(){
  const el=$('inventoryMovementsList');if(!el)return;
  el.innerHTML='<p class="empty">جاري تحميل حركات المخزون المحفوظة…</p>';
  // Inventory movements arrive with the authenticated cloud bootstrap snapshot.
  // The relay intentionally has no standalone GET /inventory/movements route.
  window.mobileInventoryMovements=await all('inventoryMovements');
  renderInventoryMovementsMobile();
}
function exportInventoryMovementsMobile(){
  const filtered=getFilteredInventoryMovements();
  if(!filtered.length)return setStatus('لا توجد حركات مطابقة للفترة المحددة لتصديرها.','warn');
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const lines=[['رقم','السلعة','الباركود','نوع الحركة','الكمية','الملاحظة','التاريخ'].map(cell).join(';')];
  filtered.forEach((m,i)=>{
    const n=Number(m.quantity||0),type=n>0?'إدخال':n<0?'إخراج':(m.type||'حركة');
    lines.push([i+1,m.product_name||m.product||'سلعة',m.barcode||'',type,n,m.note||'',m.created_at||''].map(cell).join(';'));
  });
  const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
  deliverFileMobile(blob,'حركات-المخزون.csv');
  setStatus(`تم تجهيز ${filtered.length} حركة مخزون للفترة المحددة.`, 'ok',{action:true});
}

let selectedExcelBase64='';
let latestExcelPreview=null;
async function fileToBase64(file){
  const buf=await file.arrayBuffer();
  let binary='';const bytes=new Uint8Array(buf);const chunk=0x8000;
  for(let i=0;i<bytes.length;i+=chunk)binary+=String.fromCharCode(...bytes.subarray(i,Math.min(i+chunk,bytes.length)));
  return btoa(binary);
}
function downloadExcelImportErrors(){
  const errors=latestExcelPreview?.errors||[];
  if(!errors.length)return setStatus('لا توجد أخطاء في المعاينة.','warn');
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const lines=[['السطر','الأخطاء'].map(cell).join(';')];
  errors.forEach(e=>lines.push([e.row,(e.errors||[]).join(' | ')].map(cell).join(';')));
  const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
  deliverFileMobile(blob,'اخطاء-استيراد-المنتجات.csv');
}
function renderExcelPreviewMobile(preview){
  const host=$('excelPreviewDetails');
  if(!host)return;
  host.replaceChildren();
  const summary=document.createElement('div');
  summary.className='excelPreviewSummary';
  [
    ['عدد الصفوف',preview.rows??0],
    ['صفوف صالحة',preview.validRows??0],
    ['صفوف بها أخطاء',preview.errorCount??0]
  ].forEach(([label,value])=>{
    const item=document.createElement('div');
    const strong=document.createElement('strong');strong.textContent=String(value);
    const caption=document.createElement('span');caption.textContent=label;
    item.append(strong,caption);summary.append(item);
  });
  host.append(summary);

  const errors=Array.isArray(preview.errors)?preview.errors:[];
  if(errors.length){
    const panel=document.createElement('section');panel.className='excelImportErrors';
    const heading=document.createElement('div');heading.className='excelImportErrorsHeading';
    const title=document.createElement('strong');title.textContent=`تعذر الاستيراد: يوجد ${errors.length} صف به أخطاء. صحّح الملف ثم أعد المعاينة.`;
    const download=document.createElement('button');download.type='button';download.className='smallAction';download.textContent='تنزيل تقرير الأخطاء';download.onclick=downloadExcelImportErrors;
    heading.append(title,download);panel.append(heading);
    errors.slice(0,10).forEach(e=>{
      const row=document.createElement('p');row.textContent=`السطر ${e.row}: ${(e.errors||[]).join('، ')}`;panel.append(row);
    });
    if(errors.length>10){const more=document.createElement('p');more.textContent=`و ${errors.length-10} أخطاء أخرى؛ حمّل التقرير لعرضها.`;panel.append(more)}
    host.append(panel);
  }

  const rows=Array.isArray(preview.preview)?preview.preview:[];
  if(rows.length){
    const wrap=document.createElement('div');wrap.className='excelPreviewTableWrap';
    const table=document.createElement('table');table.className='excelPreviewTable';
    const headers=['السطر','السلعة','الباركود','باركودات إضافية','التصنيف','الوحدة','الشراء','البيع','المخزون','الحد الأدنى','النتيجة'];
    const thead=document.createElement('thead'),trh=document.createElement('tr');
    headers.forEach(label=>{const th=document.createElement('th');th.textContent=label;trh.append(th)});
    thead.append(trh);table.append(thead);
    const tbody=document.createElement('tbody');
    rows.forEach(r=>{
      const tr=document.createElement('tr');if(!r.valid)tr.className='invalid';
      const values=[r.row,r.name,r.barcode,(r.additionalBarcodes||[]).join('؛ '),r.category,r.unit,r.purchase,r.price,r.stock,r.min,r.valid?'صالح':'خطأ'];
      values.forEach((value,index)=>{
        const td=document.createElement('td');td.textContent=value===null||value===undefined||value===''?'—':String(value);
        if(index===10)td.className=r.valid?'excelValid':'excelInvalid';
        tr.append(td);
      });
      tbody.append(tr);
    });
    table.append(tbody);wrap.append(table);host.append(wrap);
    if((preview.rows||0)>rows.length){
      const note=document.createElement('p');note.className='subtle';note.textContent=`تعرض المعاينة ${rows.length} صفاً من أصل ${preview.rows}.`;host.append(note);
    }
  }
}
function excelZipU16Mobile(view,offset){return view.getUint16(offset,true);}
function excelZipU32Mobile(view,offset){return view.getUint32(offset,true);}
async function readXlsxEntriesMobile(file){
  const buffer=await file.arrayBuffer(),view=new DataView(buffer),bytes=new Uint8Array(buffer);
  let end=-1;
  for(let i=Math.max(0,bytes.length-65557);i<=bytes.length-22;i++){
    if(excelZipU32Mobile(view,i)===0x06054b50)end=i;
  }
  if(end<0)throw new Error('ملف Excel غير صالح أو تالف.');
  const entries=excelZipU16Mobile(view,end+10),directoryOffset=excelZipU32Mobile(view,end+16);
  const files=new Map();let offset=directoryOffset;
  for(let i=0;i<entries;i++){
    if(excelZipU32Mobile(view,offset)!==0x02014b50)throw new Error('بنية ملف Excel غير مدعومة.');
    const flags=excelZipU16Mobile(view,offset+8),method=excelZipU16Mobile(view,offset+10);
    const compressedSize=excelZipU32Mobile(view,offset+20),nameLength=excelZipU16Mobile(view,offset+28);
    const extraLength=excelZipU16Mobile(view,offset+30),commentLength=excelZipU16Mobile(view,offset+32);
    const localOffset=excelZipU32Mobile(view,offset+42);
    const name=new TextDecoder().decode(bytes.slice(offset+46,offset+46+nameLength));
    offset+=46+nameLength+extraLength+commentLength;
    if(!['xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/sharedStrings.xml'].includes(name)&&!/^xl\/worksheets\/sheet\d+\.xml$/.test(name))continue;
    if(flags&1)throw new Error('لا يمكن قراءة ملف Excel محمي بكلمة مرور.');
    if(excelZipU32Mobile(view,localOffset)!==0x04034b50)throw new Error('تعذر قراءة أحد أجزاء ملف Excel.');
    const dataOffset=localOffset+30+excelZipU16Mobile(view,localOffset+26)+excelZipU16Mobile(view,localOffset+28);
    const compressed=bytes.slice(dataOffset,dataOffset+compressedSize);
    let data;
    if(method===0)data=compressed;
    else if(method===8){
      if(typeof DecompressionStream==='undefined')throw new Error('إصدار WebView لا يدعم قراءة ملفات Excel المضغوطة.');
      const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data=new Uint8Array(await new Response(stream).arrayBuffer());
    }else throw new Error('طريقة ضغط ملف Excel غير مدعومة.');
    files.set(name,new TextDecoder().decode(data));
  }
  if(!files.has('xl/workbook.xml')||!files.has('xl/_rels/workbook.xml.rels'))throw new Error('الملف لا يحتوي على ورقة Excel قابلة للقراءة.');
  return files;
}
function excelXmlDocMobile(source){
  const doc=new DOMParser().parseFromString(source,'application/xml');
  if(doc.getElementsByTagName('parsererror').length)throw new Error('تعذر تحليل محتوى ملف Excel.');
  return doc;
}
function excelColumnIndexMobile(reference){
  const letters=String(reference||'').match(/^[A-Z]+/i)?.[0]?.toUpperCase()||'A';
  let value=0;for(const ch of letters)value=value*26+ch.charCodeAt(0)-64;
  return value-1;
}
async function readXlsxRowsMobile(file){
  const files=await readXlsxEntriesMobile(file);
  const workbook=excelXmlDocMobile(files.get('xl/workbook.xml'));
  const relationships=excelXmlDocMobile(files.get('xl/_rels/workbook.xml.rels'));
  const sheet=workbook.getElementsByTagNameNS('*','sheet')[0];
  if(!sheet)throw new Error('ملف Excel لا يحتوي على ورقة بيانات.');
  const relationId=sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id')||sheet.getAttribute('r:id');
  const relation=[...relationships.getElementsByTagNameNS('*','Relationship')].find(item=>item.getAttribute('Id')===relationId);
  if(!relation)throw new Error('تعذر تحديد ورقة البيانات داخل ملف Excel.');
  let target=String(relation.getAttribute('Target')||'');
  if(target.startsWith('/'))target=target.slice(1);else if(!target.startsWith('xl/'))target='xl/'+target;
  const sheetXml=files.get(target);
  if(!sheetXml)throw new Error('ورقة البيانات المطلوبة غير موجودة داخل الملف.');
  const shared=[];
  if(files.has('xl/sharedStrings.xml')){
    const sharedDoc=excelXmlDocMobile(files.get('xl/sharedStrings.xml'));
    for(const item of sharedDoc.getElementsByTagNameNS('*','si')){
      shared.push([...item.getElementsByTagNameNS('*','t')].map(node=>node.textContent||'').join(''));
    }
  }
  const doc=excelXmlDocMobile(sheetXml),rows=[];
  for(const rowNode of doc.getElementsByTagNameNS('*','row')){
    const row=[];
    for(const cellNode of rowNode.getElementsByTagNameNS('*','c')){
      const index=excelColumnIndexMobile(cellNode.getAttribute('r'));
      const type=cellNode.getAttribute('t');
      let value='';
      if(type==='inlineStr')value=[...cellNode.getElementsByTagNameNS('*','t')].map(node=>node.textContent||'').join('');
      else{
        const node=cellNode.getElementsByTagNameNS('*','v')[0];
        value=node?.textContent||'';
        if(type==='s')value=shared[Number(value)]??'';
        else if(type==='b')value=value==='1'?'TRUE':'FALSE';
      }
      row[index]=String(value??'');
    }
    rows.push(row.map(value=>value??''));
  }
  return rows;
}
function normalizeImportHeaderMobile(value){
  return String(value??'').normalize('NFKD').replace(/[\u064B-\u065F\u0670]/g,'').replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').toLocaleLowerCase('ar').replace(/[^\p{L}\p{N}]/gu,'');
}
function parseImportNumberMobile(value,label,row,errors){
  if(value===undefined||value===null||String(value).trim()==='')return 0;
  const normalized=String(value).replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g,d=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٬،]/g,'.').replace(/,/g,'.').trim();
  const number=Number(normalized);
  if(!Number.isFinite(number)||number<0)errors.push(`${label} غير صالح`);
  return Number.isFinite(number)&&number>=0?number:0;
}
async function buildExcelImportPreviewMobile(file){
  await inventoryCacheRowsMobile();
  await loadCatalogs().catch(()=>{});
  const rows=await readXlsxRowsMobile(file);
  if(!rows.length)throw new Error('ملف Excel فارغ.');
  const aliases={
    name:['اسمالسلعة','اسمالسلعه','اسم المنتج','اسمالمنتج','السلعة','السلعه','المنتج','name','productname','product'],
    barcode:['الباركودالرئيسي','الباركود','barcode','mainbarcode','code'],
    additional:['الباركوداتالاضافية','باركوداتاضافية','additionalbarcodes','barcodes'],
    category:['التصنيف','الصنف','category'],
    unit:['الوحدة','unit'],
    purchase:['سعرالشراء','سعرالتكلفة','purchaseprice','cost'],
    price:['سعرالبيع','السعر','saleprice','price'],
    stock:['المخزونالحالي','المخزون','الكمية','stock','currentstock'],
    minimum:['الحدالادنى','minimumstock','minstock']
  };
  const headerAt=rows.slice(0,12).reduce((best,row,index)=>{
    const normalized=row.map(normalizeImportHeaderMobile);
    const score=Object.values(aliases).filter(values=>normalized.some(cell=>values.some(alias=>normalizeImportHeaderMobile(alias)===cell))).length;
    return score>(best.score??0)?{index,score}:best;
  },{index:-1,score:0});
  if(headerAt.index<0||headerAt.score<3)throw new Error('لم أتعرف على عناوين الأعمدة. استخدم ملف تصدير السلع من التطبيق ثم عدّل بياناته.');
  const headers=rows[headerAt.index].map(normalizeImportHeaderMobile),columns={};
  for(const [key,values] of Object.entries(aliases))columns[key]=headers.findIndex(cell=>values.some(alias=>normalizeImportHeaderMobile(alias)===cell));
  if(columns.name<0)throw new Error('عمود اسم السلعة مطلوب في ملف Excel.');
  const dataRows=rows.slice(headerAt.index+1).filter(row=>row.some(value=>String(value??'').trim()!==''));
  const seenBarcodes=new Set(),items=[],errors=[],preview=[];
  const matchName=(list,value)=>{const normalized=normalizeImportHeaderMobile(value);return normalized?(list||[]).find(item=>normalizeImportHeaderMobile(item.name)===normalized):null;};
  for(let index=0;index<dataRows.length;index++){
    const row=dataRows[index],line=headerAt.index+index+2,rowErrors=[];
    const value=key=>columns[key]>=0?String(row[columns[key]]??'').trim():'';
    const name=value('name'),barcode=value('barcode');
    if(!name)rowErrors.push('اسم السلعة مطلوب');
    if(barcode&&seenBarcodes.has(barcode))rowErrors.push('الباركود مكرر داخل الملف');
    if(barcode)seenBarcodes.add(barcode);
    const purchase=parseImportNumberMobile(value('purchase'),'سعر الشراء',line,rowErrors);
    const price=parseImportNumberMobile(value('price'),'سعر البيع',line,rowErrors);
    const stock=parseImportNumberMobile(value('stock'),'المخزون',line,rowErrors);
    const minimum=parseImportNumberMobile(value('minimum'),'الحد الأدنى',line,rowErrors);
    const additional=value('additional').split(/[\n,;؛]+/).map(code=>code.trim()).filter(Boolean);
    const allCodes=[...new Set([barcode,...additional].filter(Boolean))];
    let existing=null;
    if(allCodes.length){
      const matches=(state.products||[]).filter(product=>[product.barcode,...(Array.isArray(product.barcodes)?product.barcodes:[])].filter(Boolean).some(code=>allCodes.includes(String(code))));
      if(matches.length>1)rowErrors.push('الباركود يطابق أكثر من سلعة موجودة');
      else existing=matches[0]||null;
    }
    const category=columns.category>=0?matchName(state.categories,value('category')):null;
    const unit=columns.unit>=0?matchName(state.units,value('unit')):null;
    if(value('category')&&!category)rowErrors.push('التصنيف غير موجود في قائمة الأصناف');
    if(value('unit')&&!unit)rowErrors.push('الوحدة غير موجودة في قائمة الوحدات');
    for(const code of additional){if(seenBarcodes.has(code))rowErrors.push('باركود إضافي مكرر داخل الملف');seenBarcodes.add(code);}
    if(rowErrors.length)errors.push({row:line,errors:rowErrors});
    const item={row:line,name,barcode:barcode||null,additionalBarcodes:additional,category:value('category'),unit:value('unit'),purchase,price,stock,minimum,categoryId:category?.id||null,unitId:unit?.id||null,existingId:existing?.id||null,existingName:existing?.name||'',hasStock:columns.stock>=0,hasMinimum:columns.minimum>=0,hasPurchase:columns.purchase>=0,hasPrice:columns.price>=0,hasCategory:columns.category>=0&&Boolean(value('category')),hasUnit:columns.unit>=0&&Boolean(value('unit')),valid:rowErrors.length===0};
    items.push(item);
    if(preview.length<20)preview.push(item);
  }
  return {rows:dataRows.length,validRows:items.filter(item=>item.valid).length,errorCount:errors.length,errors,preview,items};
}
async function chooseExcel(file){
  if(!file)return;
  selectedExcelBase64='';latestExcelPreview=null;
  $('excelPreview').textContent='';$('excelPreviewDetails')?.replaceChildren();
  if(!/\.xlsx$/i.test(file.name))return setStatus('اختر ملف Excel بصيغة XLSX.','error');
  try{
    setStatus('جارٍ قراءة ملف Excel على الهاتف…');
    const preview=await buildExcelImportPreviewMobile(file);
    latestExcelPreview=preview;
    $('excelFileName').textContent=file.name;
    $('excelPreview').textContent=`المعاينة: ${preview.rows} صف · ${preview.validRows} صالح · ${preview.errorCount} أخطاء`;
    renderExcelPreviewMobile(preview);
    if(preview.errorCount)setStatus(`المعاينة اكتملت: ${preview.errorCount} صف به أخطاء. نزّل تقرير الأخطاء وصحح الملف قبل الاستيراد.`,'warn');
    else setStatus(`المعاينة جاهزة: ${preview.validRows} صف صالح ويمكن استيرادها.`,'ok');
  }catch(error){selectedExcelBase64='';latestExcelPreview=null;setStatus(error?.message||'تعذر قراءة ملف Excel.','error')}
}
async function importExcel(){
  const preview=latestExcelPreview;
  if(!preview){$('excelFile').click();return;}
  if(Number(preview.errorCount||0)>0)return setStatus('لا يمكن الاستيراد قبل تصحيح أخطاء الملف وإعادة المعاينة.','error');
  if(!preview.items?.length)return setStatus('لا توجد صفوف صالحة للاستيراد.','warn');
  const creates=preview.items.filter(item=>!item.existingId).length,updates=preview.items.length-creates;
  if(creates&&!can('products.create'))return setStatus('لا تملك صلاحية إضافة السلع.','warn');
  if(updates&&!can('products.update'))return setStatus('لا تملك صلاحية تعديل السلع.','warn');
  if(!confirm(`استيراد ${preview.items.length} سلعة؟ سيتم تحديث ${updates} مطابقة للباركود وإضافة ${creates} جديدة.`))return;
  try{
    $('excelImportBtn').disabled=true;setStatus('جارٍ تجهيز عمليات استيراد السلع…');
    let created=0,updated=0;
    for(const item of preview.items){
      const existing=item.existingId?(state.products||[]).find(product=>String(product.id)===String(item.existingId)):null;
      const categoryId=item.hasCategory?item.categoryId:(existing?.category_id||null);
      const unitId=item.hasUnit?item.unitId:(existing?.unit_id||null);
      const purchasePrice=item.hasPurchase?item.purchase:Number(existing?.purchase_price||0);
      const salePrice=item.hasPrice?item.price:Number(existing?.sale_price||0);
      const stock=item.hasStock?item.stock:Number(existing?.current_stock||0);
      const minimumStock=item.hasMinimum?item.minimum:Number(existing?.minimum_stock||0);
      const barcode=item.barcode||existing?.barcode||null;
      const barcodes=[...new Set([barcode,...(item.additionalBarcodes||[]),...(existing?.barcodes||[])].filter(Boolean).map(String))];
      const payload={id:String(existing?.id||uid()),name:item.name,barcode,barcodes,categoryId,unitId,purchasePrice,salePrice,stock,minimumStock,active:true,keepStock:Boolean(existing&&!item.hasStock)};
      if(existing){
        await enqueue('product_update',payload);
        const updatedProduct={...existing,...payload,current_stock:stock,purchase_price:purchasePrice,sale_price:salePrice,minimum_stock:minimumStock,category_id:categoryId,unit_id:unitId,local_pending:true,relay_pending:true,updated_at:new Date().toISOString()};
        state.products=state.products.map(product=>String(product.id)===String(existing.id)?updatedProduct:product);
        await put('products',updatedProduct);updated++;
      }else{
        if(stock>0)payload.openingStockMovementId=uid();
        await enqueue('product',payload);
        const product={...payload,current_stock:stock,purchase_price:purchasePrice,sale_price:salePrice,minimum_stock:minimumStock,category_id:categoryId,unit_id:unitId,category:item.category,unit:item.unit,local_pending:true,relay_pending:true};
        state.products=[product,...state.products];await put('products',product);created++;
      }
    }
    await syncQueue(true);
    $('excelPreview').textContent=`تم تجهيز الاستيراد: ${created} جديدة · ${updated} محدثة · محفوظة في طابور المزامنة.`;
    $('excelPreviewDetails')?.replaceChildren();
    setStatus(`تم حفظ ${created+updated} عملية استيراد محلياً وستتم مزامنتها تلقائياً.`,'ok',{action:true});
    latestExcelPreview=null;selectedExcelBase64='';$('excelFile').value='';$('excelImportBtn').disabled=false;
    renderAll();
  }catch(error){$('excelImportBtn').disabled=false;setStatus(error?.message||'تعذر استيراد السلع.','error')}
}

let salesManagementPeriod='all';
let customerDetailId=null;
let customerDetailTab='invoices';
let customerDetailQuery='';
let customerDirectoryRows=[];
let customerDirectoryLoaded=false;
let customerDirectoryMode='active';
let catalogCache={categories:[],units:[]};
let editingUserId=null;

function mobileSaleCreatedAtTimestamp(row){
  const raw=row?.created_at??row?.createdAt??row?.created_at_ms??row?.createdAtMs;
  if(raw===null||raw===undefined||raw==='')return 0;
  if(typeof raw==='number'||(/^[0-9]{10,13}$/.test(String(raw).trim()))){
    const numeric=Number(raw);
    if(!Number.isFinite(numeric))return 0;
    const milliseconds=numeric<1e12?numeric*1000:numeric;
    return Number.isFinite(milliseconds)?milliseconds:0;
  }
  const timestamp=Date.parse(String(raw).trim());
  return Number.isFinite(timestamp)?timestamp:0;
}
function mobileSaleCreatedAtValue(row){
  const timestamp=mobileSaleCreatedAtTimestamp(row);
  return timestamp>0?timestamp:null;
}
function renderSalesManagement(){
  const el=$('salesManagementList'); if(!el)return;
  const q=($('salesManagementSearch')?.value||'').trim().toLowerCase();
  const now=Date.now();
  let rows=[...(state.sales||[])].sort((a,b)=>{
    const difference=mobileSaleCreatedAtTimestamp(b)-mobileSaleCreatedAtTimestamp(a);
    return difference||String(b.id||'').localeCompare(String(a.id||''));
  });
  rows=rows.filter(s=>{
    const timestamp=mobileSaleCreatedAtTimestamp(s);
    const d=timestamp||0;
    if(salesManagementPeriod==='today' && (!timestamp||new Date(timestamp).toDateString()!==new Date().toDateString()))return false;
    if(salesManagementPeriod==='7' && (!timestamp||now-d>7*86400000))return false;
    if(salesManagementPeriod==='30' && (!timestamp||now-d>30*86400000))return false;
    if(!q)return true;
    return `${s.invoice_number||s.id} ${s.customer_name||'زبون'} ${s.status||''}`.toLowerCase().includes(q);
  });
  el.innerHTML=rows.map(s=>{
    const meta=saleStatusMetaMobile(s);
    return `<div class="row salesManageRow"><button class="rowMainButton" data-invoice-id="${esc(s.id)}" type="button"><span><b>#${esc(s.invoice_number||s.id)}</b><small>${esc(s.customer_name||'زبون')} · ${esc((mobileSaleCreatedAtValue(s)?fmtDate(mobileSaleCreatedAtValue(s)):'—'))}</small></span><strong>${money(s.total)} دج<br><small class="saleStatusText ${meta.key}">${meta.label}</small></strong></button><div class="rowActions">${meta.canEdit?`<button type="button" class="smallAction" data-edit-sale="${esc(s.id)}">تعديل</button>`:''}${meta.canCancel?`<button type="button" class="smallAction" data-cancel-sale="${esc(s.id)}">إلغاء</button>`:''}${meta.canReturn?`<button type="button" class="smallAction" data-return-sale="${esc(s.id)}">مرتجع</button>`:''}</div></div>`;
  }).join('')||'<p class="empty">لا توجد فواتير.</p>';
}
async function loadSalesManagement(){
  try{
    if(bazaarConnected()){
      state.sales=await api('/sales?limit=500');
      await replaceCacheRows('sales',state.sales||[]);
    }else{
      await loadLocal();
    }
    renderSalesManagement();
  }catch{
    await loadLocal();
    renderSalesManagement();
  }
}
async function cancelSaleMobile(id){
  const s=(state.sales||[]).find(x=>String(x.id)===String(id)); if(!s)return;
  const status=saleStatusMetaMobile(s);
  if(!status.canCancel)return setStatus('لا يمكن إلغاء فاتورة ملغاة أو مرتجعة بالكامل.','warn');
  if(!confirm(`هل تريد إلغاء الفاتورة #${s.invoice_number||s.id}؟ سيتم إعادة المخزون.`))return;
  try{await api(`/sales/${encodeURIComponent(id)}/cancel`,{method:'POST',body:JSON.stringify({reason:'إلغاء من تطبيق Android'})});setStatus('تم إلغاء الفاتورة وإعادة المخزون','ok',{action:true});await bootstrap(true,true);renderAll();renderSalesManagement();}
  catch(e){setStatus(e.message,'error')}
}
async function editSaleMobile(id){
  if(!bazaarConnected())return setStatus('تعديل الفاتورة يحتاج اتصالًا بالخادم.','warn');
  const s=(state.sales||[]).find(x=>String(x.id)===String(id));
  if(!s)return;
  if(!saleStatusMetaMobile(s).canEdit)return setStatus('لا يمكن تعديل فاتورة مرتجعة أو ملغاة.','warn');
  try{
    const rows=await api(`/sales?limit=500&search=${encodeURIComponent(s.invoice_number||s.id)}`);
    const full=(rows||[]).find(x=>String(x.id)===String(id))||s;
    const items=Array.isArray(full.items)?full.items:[];
    if(!items.length)return setStatus('لا توجد تفاصيل لهذه الفاتورة لتعديلها.','error');
    const next=items.map(it=>({productId:it.product_id||it.productId,name:it.name||'سلعة',price:Number(it.price??it.unit_price??0),quantity:Number(it.quantity||1)})).filter(it=>it.productId);
    if(!next.length)return setStatus('تعذر تجهيز منتجات الفاتورة للتعديل.','error');
    carts[activeCart]=next;cart=next;editingSaleId=String(id);
    $('saleCustomer').value=full.customer_id||'';$('saleDiscount').value=Number(full.discount||0);$('salePaid').value=Number(full.paid||0);$('saleMethod').value=full.payment_method||'cash';
    showScreen('saleScreen');renderCart();setStatus(`جاري تعديل الفاتورة #${full.invoice_number||id}.`,'ok',{action:true});
  }catch(e){setStatus(e.message||'تعذر فتح الفاتورة للتعديل.','error')}
}

function mobileReturnRefundMethodForChoice(choice){return ({cash:'cash',customer_balance:'customer_balance'})[String(choice).trim()]||'';}
function showMobileReturnDialog(content){
  const modal=$('mobileReturnDialog'),body=$('mobileReturnDialogBody');
  if(!modal||!body)return Promise.resolve(null);
  body.innerHTML=content;modal.hidden=false;modal.setAttribute('aria-hidden','false');
  return new Promise(resolve=>{
    const finish=value=>{modal.hidden=true;modal.setAttribute('aria-hidden','true');body.innerHTML='';modal.removeEventListener('click',onClick);resolve(value);};
    const onClick=e=>{
      if(e.target===modal||e.target.closest('[data-return-cancel]')){finish(null);return;}
      const quantities=e.target.closest('[data-return-quantities]');
      if(quantities){finish({quantities:[...body.querySelectorAll('[data-return-quantity]')].map(input=>input.value)});return;}
      const method=e.target.closest('[data-refund-method]');
      if(method)finish({refundMethod:method.dataset.refundMethod});
    };
    modal.addEventListener('click',onClick);
  });
}
async function returnSaleMobile(id){
  const sale=(state.sales||[]).find(x=>String(x.id)===String(id));if(!sale)return;
  if(!saleStatusMetaMobile(sale).canReturn)return setStatus('لا يمكن إرجاع فاتورة ملغاة أو مرتجعة بالكامل.','warn');
  const connected=bazaarConnected();
  const direct=connected&&connectionMode()!=='cloud'&&normalizeApi(activeApiBase)!==normalizeApi(configuredCloudApi());
  const unsent=!sale.cloud_relayed&&(await all('queue')).some(row=>row.entityType==='sale'&&String(row.id)===String(sale.id));
  if(!direct&&unsent)return setStatus('انتظر إرسال هذه الفاتورة قبل تسجيل مرتجعها.','warn');
  let full=sale;
  if(connected){
    try{
      const rows=await api('/sales?limit=500&search='+encodeURIComponent(sale.invoice_number||sale.id));
      full=(rows||[]).find(x=>String(x.id)===String(id))||sale;
      state.sales=(state.sales||[]).map(x=>String(x.id)===String(id)?full:x);
    }catch{}
  }
  if(!saleStatusMetaMobile(full).canReturn)return setStatus('حالة الفاتورة لا تسمح بتسجيل مرتجع جديد.','warn');
  const items=Array.isArray(full.items)?full.items:[];
  if(!items.length)return setStatus('لا توجد تفاصيل للمرتجع في الفاتورة.','error');
  const alreadyReturned=new Map();
  for(const prior of state.returns||[])if(String(prior.sale_id||prior.saleId)===String(full.id))for(const row of prior.items||[]){const key=String(row.saleItemId||row.sale_item_id);alreadyReturned.set(key,(alreadyReturned.get(key)||0)+Number(row.quantity||0));}
  const quantityDialog=await showMobileReturnDialog('<div class="scannerHead"><strong>كميات المرتجع</strong><button type="button" data-return-cancel aria-label="إغلاق">×</button></div><p class="subtle">أدخل الكمية المراد إرجاعها لكل سلعة. العناصر النقدية غير قابلة للإرجاع.</p><div class="returnQuantityList">'+items.map(item=>{const product=item.item_type!=='direct_amount'&&item.itemType!=='direct_amount'&&(item.product_id||item.productId);const key=String(item.saleItemId||item.sale_item_id||item.id);const remaining=product?Math.max(0,Number(item.quantity||0)-(alreadyReturned.get(key)||0)):0;return '<label class="quantityLabel"><span>'+esc(item.name||item.product_name||'سلعة')+' — '+(product?'المتبقي: '+remaining:'غير قابل للإرجاع')+'</span><input data-return-quantity type="number" min="0" max="'+remaining+'" step="1" inputmode="numeric" value="0" '+(!product||remaining===0?'disabled':'')+'></label>';}).join('')+'<button type="button" class="primary bigBtn" data-return-quantities>متابعة</button><button type="button" class="bigBtn" data-return-cancel>إلغاء</button></div>');
  if(!quantityDialog)return;
  const quantities=quantityDialog.quantities.map(value=>Math.max(0,Math.floor(Number(value)||0)));
  const selected=items.map((item,index)=>{const product=item.item_type!=='direct_amount'&&item.itemType!=='direct_amount'&&(item.product_id||item.productId);const key=String(item.saleItemId||item.sale_item_id||item.id);const remaining=product?Math.max(0,Number(item.quantity||0)-(alreadyReturned.get(key)||0)):0;return {item,quantity:Math.min(quantities[index]||0,remaining)}}).filter(row=>row.quantity>0);
  if(!selected.length)return setStatus('لم تحدد كمية مرتجعة.','warn');
  const methodDialog=await showMobileReturnDialog('<div class="scannerHead"><strong>طريقة تسوية المرتجع</strong><button type="button" data-return-cancel aria-label="إغلاق">×</button></div><p class="subtle">يُخصم المرتجع من دين الفاتورة أولاً إن وُجد، ثم يُردّ الباقي بالطريقة المختارة. </p><div class="formStack"><button type="button" class="bigBtn" data-refund-method="cash">رد نقدي من الصندوق</button><button type="button" class="bigBtn" data-refund-method="customer_balance">تخفيض دين العميل</button></div>');
  if(!methodDialog)return;
  const refundMethod=mobileReturnRefundMethodForChoice(methodDialog.refundMethod);
  if(!direct){
    const subtotal=Number(full.subtotal||0),saleTotal=Number(full.total||0);
    const discountFactor=subtotal>0?Math.max(0,Math.min(1,saleTotal/subtotal)):0;
    const returnItems=selected.map(({item,quantity})=>{
      const saleItemId=String(item.saleItemId||item.sale_item_id||item.id||'');
      const productId=String(item.productId||item.product_id||'');
      const unitPrice=Number(item.unitPrice??item.unit_price??item.price);
      const lineTotal=Number((unitPrice*quantity).toFixed(2));
      const refundTotal=Number((lineTotal*discountFactor).toFixed(2));
      if(!saleItemId||!productId||productId.startsWith('local-')||!Number.isFinite(unitPrice)||unitPrice<0)return null;
      return {saleItemId,productId,quantity,unitPrice,lineTotal,refundTotal};
    });
    if(returnItems.some(item=>!item))return setStatus('بيانات الفاتورة المحلية غير مكتملة؛ لم نسجل المرتجع لتجنب تغيير المخزون خطأً.','error');
    const total=Number(returnItems.reduce((sum,item)=>sum+item.refundTotal,0).toFixed(2));
    const returnId=uid(),reason='مرتجع من تطبيق Android';
    const ret={id:returnId,sale_id:String(full.id),total,reason,refund_method:refundMethod,created_at:new Date().toISOString()};
    const operation=await enqueue('return',{saleId:String(full.id),return:ret,items:returnItems,refundMethod,returnId});
    const returnedByItem=new Map();
    for(const prior of state.returns||[])for(const row of prior.items||[])if(String(prior.sale_id||prior.saleId)===String(full.id))returnedByItem.set(String(row.saleItemId||row.sale_item_id),(returnedByItem.get(String(row.saleItemId||row.sale_item_id))||0)+Number(row.quantity||0));
    for(const item of returnItems){
      returnedByItem.set(item.saleItemId,(returnedByItem.get(item.saleItemId)||0)+item.quantity);
      const product=(state.products||[]).find(row=>String(row.id)===item.productId);
      if(product){const applied=Array.isArray(product.local_return_operation_ids)?product.local_return_operation_ids.map(String):[];product.current_stock=Number(product.current_stock||0)+item.quantity;product.local_pending=true;product.relay_pending=true;product.local_return_operation_ids=[...applied,String(operation.id)].slice(-100);await put('products',product);}
    }
    const productItems=items.filter(item=>item.item_type!=='direct_amount'&&item.itemType!=='direct_amount'&&(item.product_id||item.productId));
    const complete=productItems.length>0&&productItems.every(item=>(returnedByItem.get(String(item.saleItemId||item.sale_item_id||item.id))||0)>=Number(item.quantity||0));
    const updatedSale={...full,status:complete?'returned':'partially_returned',local_pending:true};
    state.sales=(state.sales||[]).map(row=>String(row.id)===String(full.id)?updatedSale:row);
    await put('sales',updatedSale);
    const cachedReturn={...ret,items:returnItems,local_pending:true,operation_id:operation.id};
    state.returns=[cachedReturn,...(state.returns||[])];await put('returns',cachedReturn);
    await syncQueue(true);
    renderAll();renderSalesManagement();
    setStatus('تم حفظ المرتجع محليًا وسيُرسل إلى السحابة عند توفر الإنترنت.','ok',{action:true});
    return;
  }
  try{
    await api('/sales/'+encodeURIComponent(id)+'/return',{method:'POST',body:JSON.stringify({items:selected.map(({item,quantity})=>({saleItemId:item.id,quantity})),reason:'مرتجع من تطبيق Android',refundMethod})});
    setStatus('تم تسجيل المرتجع وإعادة الكمية للمخزون','ok',{action:true});
    await bootstrap(true,true);renderAll();renderSalesManagement();
  }catch(error){setStatus(error.message,'error')}
}
async function deleteCustomerMobile(id){
  const c=(state.customers||[]).find(x=>String(x.id)===String(id)); if(!c)return;
  if(!bazaarConnected())return setStatus('حذف العميل يحتاج اتصالًا بالخادم.','warn');
  if(!confirm(`هل تريد حذف العميل «${c.name}»؟ إذا كان مرتبطًا بفواتير قد يرفض الخادم العملية.`))return;
  try{await api(`/customers/${encodeURIComponent(id)}`,{method:'DELETE'});state.customers=state.customers.filter(x=>String(x.id)!==String(id));await del('customers',id);renderAll();showScreen('customersScreen');setStatus('تم حذف العميل.','ok',{action:true});}catch(e){setStatus(e.message||'تعذر حذف العميل.','error')}}


function exportCustomerStatementMobile(){
  const d=window.mobileCustomerDetailData;
  const rows=Array.isArray(d?.ledger)?d.ledger:[];
  if(!rows.length)return setStatus('لا توجد حركات في كشف حساب العميل لتصديرها.','warn');
  const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const lines=[['التاريخ','نوع الحركة','البيان','مدين','دائن','الرصيد'].map(q).join(';')];
  for(const row of rows){
    const kind=row.type==='payment'?'دفعة':'فاتورة';
    const description=row.status==='cancelled'?'فاتورة ملغاة':(row.description||kind);
    lines.push([fmtDate(row.created_at),kind,description,Number(row.debit||0),Number(row.credit||0),Number(row.balance||0)].map(q).join(';'));
  }
  const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
  const customerName=d.customer?.name||'عميل';
  const fileName=`كشف-حساب-${customerName.replace(/[^\p{L}\p{N}-]/gu,'_')}.csv`;
  deliverFileMobile(blob,fileName);
  setStatus('تم تجهيز كشف حساب العميل بصيغة Excel XLSX.','ok',{action:true});
}
async function recordInactiveCustomerPaymentMobile(customerId,balance){
  if(!bazaarConnected())return setStatus('تسجيل دفعة لعميل معطّل يحتاج اتصالًا بالخادم.','warn');
  const raw=prompt('مبلغ الدفعة:', '');
  if(raw===null)return;
  const amount=Number(raw);
  if(!Number.isFinite(amount)||amount<=0)return setStatus('أدخل مبلغًا صحيحًا أكبر من صفر.','error');
  if(amount>Number(balance||0)+0.009)return setStatus('مبلغ الدفعة أكبر من الدين المستحق.','error');
  const note=prompt('بيان الدفعة:', '');
  if(note===null)return;
  try{
    await api(`/customers/${encodeURIComponent(customerId)}/payments`,{method:'POST',body:JSON.stringify({amount,note:note.trim()||null})});
    setStatus('تم تسجيل دفعة العميل.','ok',{action:true});
    await bootstrap(true,true);await loadCustomerDirectoryMobile();await openCustomerDetail(customerId);
  }catch(e){setStatus(e.message||'تعذر تسجيل دفعة العميل.','error')}
}
async function editCustomerPaymentMobile(paymentId){
  const d=window.mobileCustomerDetailData;
  const p=(d?.payments||[]).find(x=>String(x.id)===String(paymentId));
  if(!p||!customerDetailId)return;
  if(!bazaarConnected())return setStatus('تعديل الدفعات يحتاج اتصالًا بالخادم.','warn');
  const amountText=prompt('المبلغ الجديد للدفعة:',String(p.amount??''));
  if(amountText===null)return;
  const amount=Number(amountText);
  const maxAllowed=Math.max(0,Number(d?.balance||0))+Number(p.amount||0);
  if(!Number.isFinite(amount)||amount<=0)return setStatus('أدخل مبلغًا صحيحًا أكبر من صفر.','error');
  if(amount>maxAllowed+0.009)return setStatus('مبلغ الدفعة أكبر من الدين المسموح به.','error');
  const note=prompt('بيان الدفعة:',String(p.note||''));
  if(note===null)return;
  try{
    await api(`/customers/${encodeURIComponent(customerDetailId)}/payments/${encodeURIComponent(paymentId)}`,{
      method:'PATCH',body:JSON.stringify({amount,note:note.trim()||null})
    });
    setStatus('تم تعديل دفعة العميل.','ok',{action:true});
    await bootstrap(true,true);await openCustomerDetail(customerDetailId);
  }catch(e){setStatus(e.message||'تعذر تعديل الدفعة.','error')}
}
async function deleteCustomerPaymentMobile(paymentId){
  const d=window.mobileCustomerDetailData;
  const p=(d?.payments||[]).find(x=>String(x.id)===String(paymentId));
  if(!p||!customerDetailId)return;
  if(!bazaarConnected())return setStatus('حذف الدفعات يحتاج اتصالًا بالخادم.','warn');
  if(!confirm(`هل تريد حذف دفعة ${money(p.amount||0)} دج؟`))return;
  try{
    await api(`/customers/${encodeURIComponent(customerDetailId)}/payments/${encodeURIComponent(paymentId)}`,{method:'DELETE'});
    setStatus('تم حذف دفعة العميل.','ok',{action:true});
    await bootstrap(true,true);await openCustomerDetail(customerDetailId);
  }catch(e){setStatus(e.message||'تعذر حذف الدفعة.','error')}
}

async function openCustomerDetail(id){
  customerDetailId=String(id);customerDetailTab='invoices';customerDetailQuery='';showScreen('customerDetailScreen');
  const el=$('customerDetailContent');el.innerHTML='<div class="card"><p>جارٍ تحميل ملف العميل…</p></div>';
  const c=(state.customers||[]).find(x=>String(x.id)===String(id))||customerDirectoryRows.find(x=>String(x.id)===String(id));
  try{
    const d=bazaarConnected()?await api(`/customers/${encodeURIComponent(id)}`):null;
    const customer=d?.customer||(d&&d.id?d:c)||{};
    const balance=Math.max(0,Number(d?.balance??debtFor(id)));
    const sales=Array.isArray(d?.sales)?[...d.sales]:(state.sales||[]).filter(x=>String(x.customer_id||x.customerId||'')===String(id));
    const payments=Array.isArray(d?.payments)?[...d.payments]:[];
    const ledger=Array.isArray(d?.ledger)?[...d.ledger]:[];
    window.mobileCustomerDetailData=d||null;
    const activeSales=sales.filter(x=>x.status!=='cancelled');
    const totalSales=activeSales.reduce((n,x)=>n+Number(x.total||0),0);
    const invoicePaid=activeSales.reduce((n,x)=>n+Number(x.paid||0),0);
    const paymentTotal=payments.reduce((n,x)=>n+Number(x.amount||0),0);
    const canChangeStatus=!customer.is_default&&bazaarConnected();
    const renderActivity=()=>{
      const q=customerDetailQuery.trim().toLowerCase();
      const match=row=>!q||[row.invoice_number,row.id,row.status,row.created_at,row.total,row.paid,row.remaining,row.amount,row.note,row.description,row.type].some(v=>String(v??'').toLowerCase().includes(q));
      let html='';
      if(customerDetailTab==='invoices'){
        const rows=sales.filter(match).sort((a,b)=>new Date(b.created_at||0)-new Date(a.created_at||0));
        html=rows.map(x=>`<button class="row customerActivityInvoice" data-customer-invoice="${esc(x.id)}" type="button"><span><b>#${esc(x.invoice_number||x.id)}</b><small>${fmtDate(x.created_at)} · ${x.status==='cancelled'?'ملغاة':x.status==='returned'?'مرتجعة':x.status==='partially_returned'?'مرتجع جزئي':'مكتملة'}</small></span><strong>${money(x.total)} دج<br><small>مدفوع ${money(x.paid||0)} · متبقٍ ${money(x.remaining??Math.max(0,Number(x.total||0)-Number(x.paid||0)))}</small></strong></button>`).join('')||'<p class="empty">لا توجد فواتير مطابقة.</p>';
      }else if(customerDetailTab==='payments'){
        const rows=payments.filter(match).sort((a,b)=>new Date(b.created_at||0)-new Date(a.created_at||0));
        html=rows.map(x=>`<div class="row"><span><b>${money(x.amount||0)} دج</b><small>${fmtDate(x.created_at)} · ${esc(x.note||'دفعة')}</small></span><div class="rowActions"><button class="smallAction" type="button" data-customer-payment-edit="${esc(x.id)}">تعديل</button><button class="smallAction dangerText" type="button" data-customer-payment-delete="${esc(x.id)}">حذف</button></div></div>`).join('')||'<p class="empty">لا توجد دفعات مطابقة.</p>';
      }else{
        const rows=ledger.filter(match).sort((a,b)=>new Date(b.created_at||0)-new Date(a.created_at||0));
        html=rows.map(x=>`<div class="row customerLedgerRow"><span><b>${x.type==='payment'?'دفعة':'فاتورة'} · ${esc(x.description|| (x.type==='payment'?'تسديد':'بيع'))}</b><small>${fmtDate(x.created_at)}${x.note?' · '+esc(x.note):''}${x.status==='cancelled'?' · ملغاة':''}</small></span><strong>${x.type==='payment'?'-':'+'}${money(x.type==='payment'?x.credit||x.amount||0:x.debit||0)} دج<br><small>الرصيد ${money(x.balance||0)}</small></strong></div>`).join('')||'<p class="empty">لا توجد حركات في كشف الحساب.</p>';
      }
      const target=$('customerActivityRows');if(target)target.innerHTML=html;
      document.querySelectorAll('[data-customer-activity-tab]').forEach(b=>b.classList.toggle('active',b.dataset.customerActivityTab===customerDetailTab));
      const count=$('customerActivityCount');if(count)count.textContent=customerDetailTab==='invoices'?`${sales.length} فاتورة`:customerDetailTab==='payments'?`${payments.length} دفعة`:`${ledger.length} حركة`;
      target?.querySelectorAll('[data-customer-payment-edit]').forEach(b=>b.onclick=()=>void editCustomerPaymentMobile(b.dataset.customerPaymentEdit));
      target?.querySelectorAll('[data-customer-payment-delete]').forEach(b=>b.onclick=()=>void deleteCustomerPaymentMobile(b.dataset.customerPaymentDelete));
      target?.querySelectorAll('[data-customer-invoice]').forEach(b=>b.onclick=()=>void openInvoiceDetail(b.dataset.customerInvoice));
    };
    el.innerHTML=`<div class="card customerDetailCard">
      <div class="customerDetailHead"><div><h2>${esc(customer.name||'العميل')}${customer.active===false?'<i class="customerInactiveBadgeMobile">معطّل</i>':''}</h2><p>${esc(customer.phone||'')}${customer.address?' · '+esc(customer.address):''}</p><small>${esc(customer.note||'')}</small></div><strong>${money(balance)} دج<br><small>الرصيد المستحق</small></strong></div>
      <div class="customerDetailMetrics"><div class="customerDetailMetric"><small>إجمالي الفواتير النشطة</small><b>${money(totalSales)} دج</b></div><div class="customerDetailMetric"><small>المدفوع على الفواتير</small><b>${money(invoicePaid)} دج</b></div><div class="customerDetailMetric"><small>إجمالي الدفعات المسجلة</small><b>${money(paymentTotal)} دج</b></div><div class="customerDetailMetric"><small>عدد الفواتير / الدفعات</small><b>${sales.length} / ${payments.length}</b></div></div>
      <div class="formStack"><input id="editCustomerName" value="${esc(customer.name||'')}" placeholder="اسم العميل"><input id="editCustomerPhone" value="${esc(customer.phone||'')}" placeholder="الهاتف"><input id="editCustomerAddress" value="${esc(customer.address||'')}" placeholder="العنوان"><textarea id="editCustomerNote" placeholder="ملاحظة">${esc(customer.note||'')}</textarea><div class="grid2"><button class="primary bigBtn" id="saveCustomerEditBtn" type="button">حفظ بيانات العميل</button><button class="bigBtn" id="customerPaymentFromDetailBtn" type="button" ${balance<=0?'disabled':''}>تسجيل دفعة</button></div>${customer.is_default?'':`<button class="bigBtn ${customer.active===false?'primary':'dangerText'}" id="toggleCustomerStatusBtn" type="button" ${canChangeStatus?'':'disabled'}>${customer.active===false?'إعادة تفعيل العميل':'تعطيل العميل'}</button>`}</div>
      </div>
      <div class="card"><div class="sectionTitle"><h3>كشف حساب العميل</h3><button class="smallAction" id="exportCustomerStatementBtn" type="button">تصدير Excel</button></div><div class="customerActivityTabs"><button class="customerActivityTab active" data-customer-activity-tab="invoices" type="button">الفواتير</button><button class="customerActivityTab" data-customer-activity-tab="payments" type="button">الدفعات</button><button class="customerActivityTab" data-customer-activity-tab="ledger" type="button">كشف الحساب</button></div><div class="sectionTitle"><b id="customerActivityCount">${sales.length} فاتورة</b></div><input id="customerActivitySearch" type="search" placeholder="بحث في الفواتير والدفعات والحركات"><div id="customerActivityRows" class="list"></div></div>`;
    $('saveCustomerEditBtn').onclick=async()=>{
      const payload={name:$('editCustomerName').value.trim(),phone:$('editCustomerPhone').value.trim()||null,address:$('editCustomerAddress').value.trim()||null,note:$('editCustomerNote').value.trim()||null};
      if(!payload.name)return setStatus('أدخل اسم العميل.','error');
      const existing=(state.customers||[]).find(row=>String(row.id)===String(id));
      if(!existing)return setStatus('العميل غير موجود في النسخة المحلية. حدّث البيانات ثم أعد المحاولة.','warn');
      try{
        await enqueue('customer_update',{id:String(id),...payload});
        const updated={...existing,...payload,updated_at:new Date().toISOString(),local_pending:true,relay_pending:true};
        state.customers=state.customers.map(row=>String(row.id)===String(id)?updated:row);
        await put('customers',updated);
        customerDirectoryRows=customerDirectoryRows.map(row=>String(row.id)===String(id)?updated:row);
        setStatus('تم حفظ بيانات العميل محليًا وستُرسل إلى السحابة تلقائيًا.','ok',{action:true});
        await syncQueue(true);
        await loadCustomerDirectoryMobile();
        await openCustomerDetail(id);
      }catch(e){setStatus(e.message,'error')}
    };
    $('customerPaymentFromDetailBtn').onclick=()=>{
      if(customer.active===false){void recordInactiveCustomerPaymentMobile(id,balance);return;}
      showScreen('customersScreen');$('paymentCustomer').value=String(id);$('paymentAmount').focus();
    };
    if($('toggleCustomerStatusBtn'))$('toggleCustomerStatusBtn').onclick=()=>void toggleCustomerStatusMobile(id);
    $('exportCustomerStatementBtn').onclick=exportCustomerStatementMobile;
    $('customerActivitySearch').oninput=e=>{customerDetailQuery=e.target.value||'';renderActivity()};
    el.querySelectorAll('[data-customer-activity-tab]').forEach(b=>b.onclick=()=>{customerDetailTab=b.dataset.customerActivityTab;renderActivity()});
    renderActivity();
  }catch(e){el.innerHTML=`<div class="card"><p class="errorText">${esc(e.message||'تعذر فتح ملف العميل.')}</p></div>`}
}
async function refreshCatalogCacheFromBootstrap(){
  const cached=await loadCachedAuxiliary();
  catalogCache={categories:Array.isArray(cached.catalog?.categories)?cached.catalog.categories:[],units:Array.isArray(cached.catalog?.units)?cached.catalog.units:[]};
  return catalogCache;
}
async function loadCatalogMobile(){
  try{
    // Android receives catalog data in /mobile/bootstrap and relay catalog events.
    // The separate /catalog/* routes are Windows-local API routes, not Cloud Relay routes.
    await refreshCatalogCacheFromBootstrap();
    $('categoriesList').innerHTML=(catalogCache.categories||[]).map(x=>`<div class="row"><span><b>${esc(x.name)}</b></span><div class="rowActions"><button class="smallAction" data-edit-category="${esc(x.id)}">تعديل</button><button class="smallAction dangerText" data-delete-category="${esc(x.id)}">حذف</button></div></div>`).join('')||'<p class="empty">لا توجد تصنيفات.</p>';
    $('unitsList').innerHTML=(catalogCache.units||[]).map(x=>`<div class="row"><span><b>${esc(x.name)}</b><small>${esc(x.symbol||'')}</small></span><div class="rowActions"><button class="smallAction" data-edit-unit="${esc(x.id)}">تعديل</button><button class="smallAction dangerText" data-delete-unit="${esc(x.id)}">حذف</button></div></div>`).join('')||'<p class="empty">لا توجد وحدات.</p>';
  }catch(e){setStatus(e.message,'warn')}
}
async function catalogAction(path,method,body,msg){try{await api(path,{method,body:body?JSON.stringify(body):undefined});setStatus(msg,'ok',{action:true});await loadCatalogMobile();await loadCatalogs()}catch(e){setStatus(e.message,'error')}}
async function approveCloudInstallationRekey(){
 const input=$('cloudRekeyCode'),status=$('cloudRekeyStatus'),button=$('approveCloudRekeyBtn');
 const code=String(input?.value||'').replace(/\D/g,'');
 const ownerConfirm=$('cloudRekeyOwnerConfirm');
 if(!ownerConfirm?.checked){if(status)status.textContent='أكد أولاً أنك بدأت الطلب من جهاز Windows الذي تملكه.';return;}
 if(code.length!==8){if(status)status.textContent='أدخل الرمز المكوّن من 8 أرقام.';return;}
 if(connectionMode()!=='cloud'){if(status)status.textContent='يجب أن يكون الهاتف متصلاً بالسحابة للموافقة.';return;}
 if(button)button.disabled=true;
 if(status)status.textContent='جارٍ التحقق من جلسة المالك والرمز...';
 try{
  await api('/mobile/installation-rekey/approve',{method:'POST',body:JSON.stringify({code}),preserveConnection:true,timeoutMs:20000});
  if(input)input.value='';
  if(ownerConfirm)ownerConfirm.checked=false;
  if(status)status.textContent='تم اعتماد تثبيت Windows. ستعود مزامنة الكمبيوتر بعد إعادة المحاولة.';
  setStatus('تمت الموافقة على إعادة اعتماد Windows.','ok',{action:true});
 }catch(error){
  if(status)status.textContent=error?.message||'تعذر اعتماد تثبيت Windows.';
 }finally{if(button)button.disabled=false;}
}

function renderMobileDiagnosticChecks(checks){
  const list=$('mobileDiagnosticsList');if(!list)return;
  list.replaceChildren();
  for(const check of checks){
    const item=document.createElement('li');
    item.className='mobileDiagnosticRow '+(check.status||'warning');
    const label=document.createElement('b');label.textContent=check.name;
    const value=document.createElement('span');value.textContent=check.text;
    item.append(label,value);list.appendChild(item);
  }
}
async function runMobileDiagnostics(){
  const button=$('runMobileDiagnosticsBtn');if(button)button.disabled=true;
  const checks=[];
  try{
    const online=navigator.onLine===true;
    checks.push({name:'اتصال الإنترنت',status:online?'ok':'error',text:online?'الجهاز متصل بالشبكة':'لا يوجد اتصال بالشبكة'});
    let cloudOk=false;
    try{await api('/health',{timeoutMs:8000});cloudOk=true;}catch{}
    checks.push({name:'خدمة Relay السحابية',status:cloudOk?'ok':'error',text:cloudOk?'الخدمة تستجيب':'تعذر الوصول إلى Relay حالياً'});
    let queueCount=-1;
    try{queueCount=(await all('queue')).length;}catch{}
    const nativeStatus=(()=>{try{return JSON.parse(window.AndroidAuth?.getRelaySyncStatus?.()||'{}')}catch{return {}}})();
    const stage=String(nativeStatus.stage||'not_run');
    const http=Number(nativeStatus.httpStatus||0);
    const queued=Number(nativeStatus.queuedEvents??queueCount);
    const at=Number(nativeStatus.at||0);
    const stageText=stage==='success'||stage==='idle'?'مزامنة سليمة':stage==='not_run'?'لم تُنفّذ مزامنة بعد':stage;
    const syncStatus=http>=500||stage.includes('failed')?'warning':'ok';
    checks.push({name:'حالة Relay على Android',status:syncStatus,text:stageText+(http?' · HTTP '+http:'')+(queued>=0?' · عمليات معلّقة '+queued:'')+(at?' · '+new Date(at).toLocaleString('ar-DZ'):'')});
    checks.push({name:'قاعدة PostgreSQL على الكمبيوتر',status:'warning',text:'لا يفحص الهاتف قاعدة الكمبيوتر مباشرة؛ الكمبيوتر هو مصدر البيانات ويجب فحصها من تشخيص Windows.'});
    if(lastRelayQueueDiagnostic&&lastRelayQueueDiagnostic!=='not_checked')checks.push({name:'آخر عملية إرسال محلية',status:lastRelayQueueDiagnostic.includes('invalid')||lastRelayQueueDiagnostic.includes('rejected')?'warning':'ok',text:lastRelayQueueDiagnostic.slice(0,100)});
    renderMobileDiagnosticChecks(checks);
  }catch(error){
    renderMobileDiagnosticChecks([{name:'الفحص',status:'error',text:sanitizeDiagnosticText(error?.message||'تعذر إكمال الفحص',180)}]);
  }finally{if(button)button.disabled=false;}
}
let mobileStoreInvoiceFooter='';
function mobileBackupStatusLabel(row){
  if(!row)return 'لا يوجد طلب حديث.';
  if(row.status==='pending')return 'الطلب في الانتظار. سيعالجه الكمبيوتر عند اتصاله بالإنترنت.';
  if(row.status==='processing')return 'الكمبيوتر ينشئ النسخة الاحتياطية الآن…';
  if(row.status==='completed'){
    const file=String(row.result?.fileName||'نسخة احتياطية');
    const size=Math.max(0,Number(row.result?.size||0));
    const date=row.completedAt?new Date(row.completedAt).toLocaleString('ar-DZ'):'';
    return 'تم إنشاء النسخة على الكمبيوتر: '+file+' · '+(size/1024/1024).toFixed(2)+' MB'+(date?' · '+date:'');
  }
  if(row.status==='failed')return row.errorMessage||'تعذر إنشاء النسخة الاحتياطية على الكمبيوتر.';
  return 'حالة الطلب غير معروفة.';
}
async function refreshMobileBackupRequests(){
  const card=$('mobileBackupRequestCard');
  if(!card)return;
  const allowed=can('backup.manage');
  card.hidden=!allowed;
  if(!allowed)return;
  try{
    const rows=await api('/mobile/backup/requests');
    const latest=Array.isArray(rows)?rows[0]:null;
    $('desktopBackupRequestStatus').textContent=mobileBackupStatusLabel(latest);
  }catch(error){
    $('desktopBackupRequestStatus').textContent=error?.message||'تعذر قراءة حالة طلب النسخ الاحتياطي.';
  }
}
async function requestDesktopBackupMobile(){
  if(!can('backup.manage'))return setStatus('ليس لديك صلاحية طلب نسخة احتياطية.','warn');
  const button=$('requestDesktopBackupBtn');
  if(button)button.disabled=true;
  try{
    const request=await api('/mobile/backup/request',{method:'POST',body:JSON.stringify({})});
    $('desktopBackupRequestStatus').textContent='تم إرسال الطلب. سينشئ الكمبيوتر النسخة محلياً عند اتصاله بالسحابة.';
    setStatus('تم إرسال طلب النسخ الاحتياطي إلى الكمبيوتر.','ok',{action:true});
    await refreshMobileBackupRequests();
  }catch(error){
    setStatus(error?.message||'تعذر إرسال طلب النسخ الاحتياطي.','error');
  }finally{if(button)button.disabled=false;}
}
async function loadSettingsMobile(){try{let x=null;if(bazaarConnected()){x=await api('/settings',{preserveConnection:true});await put('settings',{id:'settings',value:x});}else{x=(await loadCachedAuxiliary()).settings;}const s=x?.store||{};const st=x?.stagnant||{};$('settingsShopName').value=s.store_name||'';$('settingsPhone').value=s.phone||'';$('settingsAddress').value=s.address||'';$('settingsCurrency').value=s.currency==='DZD'?'دج':(s.currency||'دج');mobileStoreInvoiceFooter=String(s.invoice_footer||'');$('stagnantDays').value=st.days??30;$('stagnantProfit').value=st.minProfitPercent??5;$('stagnantDiscount1').value=st.discountFirst??10;$('stagnantDiscount2').value=st.discountSecond??15;$('stagnantDiscount3').value=st.discountThird??20;void refreshMobileBackupRequests();}catch(e){$('settingsStatus').textContent='لا توجد إعدادات محلية محفوظة.'}}
async function saveSettingsMobile(){
 try{
  const store={shopName:$('settingsShopName').value.trim(),phone:$('settingsPhone').value.trim(),address:$('settingsAddress').value.trim(),currency:$('settingsCurrency').value.trim()||'دج',invoiceFooter:mobileStoreInvoiceFooter};
  if(connectionMode()==='cloud'){
   await enqueue('settings_update',{section:'store',store});
   await syncQueue(true);
   $('settingsStatus').textContent='تم وضع إعدادات المحل في طابور المزامنة؛ ستُعتمد عند اتصال Windows.';
   setStatus('إعدادات المحل بانتظار المزامنة','ok',{action:true});
   return;
  }
  await api('/settings',{method:'PUT',body:JSON.stringify(store)});
  $('settingsStatus').textContent='تم حفظ إعدادات المحل.';
  await loadShopHeader();setStatus('تم الحفظ','ok',{action:true});
 }catch(e){$('settingsStatus').textContent=e.message}
}
async function saveStagnantMobile(){
 try{
  const stagnant={days:Number($('stagnantDays').value||30),minProfitPercent:Number($('stagnantProfit').value||5),discountFirst:Number($('stagnantDiscount1').value||10),discountSecond:Number($('stagnantDiscount2').value||15),discountThird:Number($('stagnantDiscount3').value||20)};
  if(connectionMode()==='cloud'){
   await enqueue('settings_update',{section:'stagnant',stagnant});
   await syncQueue(true);
   $('settingsStatus').textContent='تم وضع إعدادات المخزون الراكد في طابور المزامنة؛ ستُعتمد عند اتصال Windows.';
   setStatus('إعدادات المخزون الراكد بانتظار المزامنة','ok',{action:true});
   return;
  }
  await api('/settings/stagnant',{method:'PUT',body:JSON.stringify({stagnant})});
  $('settingsStatus').textContent='تم حفظ إعدادات المخزون الراكد.';
  setStatus('تم الحفظ','ok',{action:true});
 }catch(e){$('settingsStatus').textContent=e.message}
}
let mobileUsersRows=[];
let mobileUsersPage=1;
const MOBILE_USERS_PAGE_SIZE=8;
function getFilteredUsersMobile(){
 const q=($('usersSearch')?.value||'').trim().toLocaleLowerCase('ar');
 const role=$('usersRoleFilter')?.value||'all';
 const status=$('usersStatusFilter')?.value||'all';
 return mobileUsersRows.filter(u=>{
  const userRole=(Array.isArray(u.roles)?u.roles[0]:'')||'موظف';
  const matchesText=!q||`${u.name||''} ${u.username||''} ${userRole}`.toLocaleLowerCase('ar').includes(q);
  const matchesRole=role==='all'||userRole===role;
  const matchesStatus=status==='all'||(status==='active'?u.active===true:u.active===false);
  return matchesText&&matchesRole&&matchesStatus;
 });
}
function renderUsersMobile(){
 const list=$('usersList');if(!list)return;
 const rows=getFilteredUsersMobile();
 const active=mobileUsersRows.filter(u=>u.active===true).length;
 const inactive=mobileUsersRows.filter(u=>u.active===false).length;
 if($('usersSummary'))$('usersSummary').textContent=`الإجمالي: ${mobileUsersRows.length} · نشط: ${active} · متوقف: ${inactive}`;
 const pages=Math.max(1,Math.ceil(rows.length/MOBILE_USERS_PAGE_SIZE));
 mobileUsersPage=Math.min(Math.max(1,mobileUsersPage),pages);
 const start=(mobileUsersPage-1)*MOBILE_USERS_PAGE_SIZE;
 const pageRows=rows.slice(start,start+MOBILE_USERS_PAGE_SIZE);
 list.innerHTML=pageRows.map(u=>`<div class="row"><span><b>${esc(u.name)}</b><small>${esc(u.username)} · ${(u.roles||[]).map(esc).join('، ')||'موظف'} · ${u.active?'نشط':'متوقف'}</small></span><div class="rowActions"><button class="smallAction" data-edit-user="${esc(u.id)}">تعديل</button><button class="smallAction" data-toggle-user="${esc(u.id)}">${u.active?'إيقاف':'تفعيل'}</button></div></div>`).join('')||'<p class="empty">لا توجد نتائج مطابقة.</p>';
 if($('usersResultCount'))$('usersResultCount').textContent=`${rows.length} نتيجة`;
 if($('usersPagination'))$('usersPagination').innerHTML=rows.length> MOBILE_USERS_PAGE_SIZE?`<button class="smallAction" data-users-page="prev" ${mobileUsersPage<=1?'disabled':''}>السابق</button><span>صفحة ${mobileUsersPage} من ${pages}</span><button class="smallAction" data-users-page="next" ${mobileUsersPage>=pages?'disabled':''}>التالي</button>`:'';
}
async function loadUsersMobile(){try{const rows=await api('/users');mobileUsersRows=Array.isArray(rows)?rows:[];mobileUsersPage=1;renderUsersMobile()}catch(e){setStatus(e.message,'warn')}}
function exportUsersMobile(){
 const rows=getFilteredUsersMobile();if(!rows.length)return setStatus('لا توجد نتائج لتصديرها.','warn');
 const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
 const lines=[['الاسم','اسم المستخدم','الأدوار','الحالة'].map(cell).join(';')];
 rows.forEach(u=>lines.push([u.name,u.username,(u.roles||[]).join('، ')||'موظف',u.active?'نشط':'متوقف'].map(cell).join(';')));
 const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
 deliverFileMobile(blob,'المستخدمون.csv');
 setStatus(`تم تجهيز ${rows.length} مستخدم للتصدير دون تضمين كلمات المرور أو بيانات الجلسات.`,'ok',{action:true});
}
async function saveUserMobile(){
 const payload={name:$('userName').value.trim(),username:$('userUsername').value.trim(),role:$('userRole').value,password:$('userPassword').value.trim()};
 if(!payload.name||!payload.username)return setStatus('أدخل اسم المستخدم والاسم.','error');
 if(!editingUserId&&!payload.password)return setStatus('كلمة المرور مطلوبة عند إنشاء المستخدم.','error');
 if(payload.password&&!/^\d{4,15}$/.test(payload.password))return setStatus('كلمة المرور يجب أن تتكون من 4 إلى 15 رقماً فقط.','error');
 try{const u=await api('/users',{method:'POST',body:JSON.stringify({...payload,id:editingUserId||undefined})});await api(`/users/${u.id}/roles`,{method:'POST',body:JSON.stringify({roles:[payload.role]})});editingUserId=null;$('saveUserBtn').textContent='إضافة مستخدم';$('cancelUserEditBtn').hidden=true;$('userName').value='';$('userUsername').value='';$('userPassword').value='';await loadUsersMobile();setStatus('تم حفظ المستخدم','ok',{action:true})}catch(e){setStatus(e.message,'error')}
}
async function editUserMobile(id){try{const u=(await api('/users')).find(x=>String(x.id)===String(id));if(!u)return;editingUserId=String(id);$('userName').value=u.name||'';$('userUsername').value=u.username||'';$('userRole').value=(u.roles||[])[0]||'موظف';$('userPassword').value='';$('saveUserBtn').textContent='حفظ التعديل';$('cancelUserEditBtn').hidden=false;showScreen('usersScreen');}catch(e){setStatus(e.message,'error')}}
async function toggleUserMobile(id){try{const u=(await api('/users')).find(x=>String(x.id)===String(id));if(!u)return;await api('/users',{method:'POST',body:JSON.stringify({id:u.id,name:u.name,username:u.username,active:!u.active})});await loadUsersMobile();setStatus('تم تغيير حالة المستخدم','ok',{action:true})}catch(e){setStatus(e.message,'error')}}
const MOBILE_PERMISSION_CATALOG = [
  {code:'backup.manage',description:'إدارة النسخ الاحتياطي'},
  {code:'customers.create',description:'إضافة عميل'},
  {code:'customers.payment',description:'تسجيل دفعة عميل'},
  {code:'customers.update',description:'تعديل عميل'},
  {code:'customers.view',description:'عرض العملاء'},
  {code:'expenses.create',description:'إضافة مصروف'},
  {code:'expenses.delete',description:'إلغاء مصروف'},
  {code:'expenses.view',description:'عرض المصاريف'},
  {code:'inventory.adjust',description:'تعديل المخزون'},
  {code:'inventory.view',description:'عرض المخزون'},
  {code:'permissions.manage',description:'إدارة الصلاحيات'},
  {code:'products.create',description:'إضافة المنتجات'},
  {code:'products.delete',description:'حذف المنتجات'},
  {code:'products.import',description:'استيراد المنتجات من Excel'},
  {code:'products.update',description:'تعديل المنتجات'},
  {code:'products.view',description:'عرض المنتجات وقراءة QR والباركود'},
  {code:'reports.view',description:'عرض التقارير'},
  {code:'sales.cancel',description:'إلغاء فاتورة'},
  {code:'sales.create',description:'إنشاء فاتورة'},
  {code:'sales.return',description:'إرجاع مبيعات'},
  {code:'sales.update',description:'تعديل فاتورة'},
  {code:'sales.view',description:'عرض المبيعات'},
  {code:'settings.manage',description:'إدارة إعدادات المتجر'},
  {code:'users.manage',description:'إدارة المستخدمين'}
];
let permissionRows=[],permissionUsers=[],selectedPermissionUserId='';
async function loadPermissionsMobile(){
  try{
    const [catalog,users]=await Promise.all([api('/permissions'),api('/users')]);
    const remoteCatalog=Array.isArray(catalog)?catalog:(Array.isArray(catalog?.data)?catalog.data:[]);
    permissionRows=remoteCatalog.length?remoteCatalog:MOBILE_PERMISSION_CATALOG;
    permissionUsers=Array.isArray(users)?users:[];
    const ownId=String(state.user?.id||'');
    const previous=String(selectedPermissionUserId||'');
    selectedPermissionUserId=permissionUsers.some(u=>String(u.id)===previous)?previous:
      (permissionUsers.some(u=>String(u.id)===ownId)?ownId:String(permissionUsers[0]?.id||''));
    renderPermissionsMobile();
  }catch(e){if($('permissionsList'))$('permissionsList').innerHTML=`<p class="empty">${esc(e.message)}</p>`;}
}
function renderPermissionsMobile(){
  const user=permissionUsers.find(u=>String(u.id)===String(selectedPermissionUserId));
  const current=new Set((user?.permissions||[]).map(String));
  const selector=$('permissionUserSelect');
  if(selector){
    selector.innerHTML=permissionUsers.map(u=>`<option value="${esc(u.id)}">${esc(u.name||u.username||u.id)}</option>`).join('');
    selector.value=selectedPermissionUserId;
    selector.disabled=permissionUsers.length<2||!canManageUserPermissions();
  }
  if($('permissionRoleLabel'))$('permissionRoleLabel').textContent=user?`صلاحيات المستخدم: ${user.name||user.username}`:'لا يوجد مستخدم';
  if($('permissionCount'))$('permissionCount').textContent=`${permissionRows.filter(p=>current.has(p.code)).length} / ${permissionRows.length}`;
  if($('permissionsList'))$('permissionsList').innerHTML=permissionRows.map(p=>`<label class="permissionMobileRow"><span><b>${esc(p.code==='products.view'?'عرض المنتجات وقراءة QR والباركود':(p.description||p.code))}</b><small>${esc(p.code)}</small></span><input type="checkbox" data-permission-code="${esc(p.code)}" ${current.has(p.code)?'checked':''} ${!canManageUserPermissions()?'disabled':''}></label>`).join('')||'<p class="empty">لا توجد صلاحيات.</p>';
  const save=$('savePermissionsBtn');if(save)save.hidden=!canManageUserPermissions();
}
function canManageUserPermissions(){const own=permissionUsers.find(u=>String(u.id)===String(state.user?.id||''));return (Array.isArray(own?.roles)&&own.roles.includes('مدير'))||own?.isStoreOwner===true;}
async function savePermissionsMobile(){
  try{
    if(!canManageUserPermissions())throw new Error('لا تملك صلاحية إدارة المستخدمين.');
    if(!selectedPermissionUserId)throw new Error('اختر مستخدماً أولاً.');
    const codes=[...document.querySelectorAll('[data-permission-code]:checked')].map(el=>el.dataset.permissionCode);
    await api(`/users/${encodeURIComponent(selectedPermissionUserId)}/permissions`,{method:'POST',body:JSON.stringify({permissions:codes})});
    setStatus('تم حفظ صلاحيات المستخدم','ok',{action:true});
    await loadPermissionsMobile();await bootstrap(true,true);applyPermissionVisibility();
  }catch(e){setStatus(e.message,'error')}
}
function applyPermissionVisibility(){const rules={sales:'sales.view',reports:'reports.view',movements:'inventory.view',history:'inventory.view',catalog:'products.view',settings:'settings.manage',users:'users.manage',permissions:'',expenses:'expenses.view',inventory:'products.view',customers:'customers.view'};document.querySelectorAll('[data-more-action]').forEach(el=>{const code=rules[el.dataset.moreAction];if(code)el.hidden=!can(code)});const hide=(id,code)=>{const el=$(id);if(el)el.hidden=!can(code)};hide('saleBtn','sales.create');hide('expenseBtn','expenses.create');hide('addCategoryBtn','products.create');hide('addUnitBtn','products.create');hide('barcodeBtn','products.view');hide('productBarcodeScanBtn','products.view');hide('printBarcodeLabelsBtn','products.view');hide('requestDesktopBackupBtn','backup.manage');const backupCard=$('mobileBackupRequestCard');if(backupCard)backupCard.hidden=!can('backup.manage');const diagnosticsCard=$('mobileDiagnosticsCard');if(diagnosticsCard)diagnosticsCard.hidden=!can('settings.manage');}
let activeSupplierId=null;
const fmtMoney=v=>`${money(Number(v||0))} دج`;
function zakatDateLabel(value){
 if(!value)return 'غير محدد';
 const d=new Date(`${String(value).slice(0,10)}T12:00:00`);
 return Number.isNaN(d.getTime())?String(value):d.toLocaleDateString('ar-DZ',{year:'numeric',month:'long',day:'numeric'});
}
function renderZakatMobile(){
 const el=$('zakatSummary'),data=window.mobileZakatOverview;if(!el||!data)return;
 const v=data.valuation||{},sc=data.schedule||{},c=data.calculation||{},st=data.settings||{};
 const status={not_started:'لم يبدأ الحول',counting:'الحول قيد المتابعة',approaching:'اقترب موعد المراجعة',eligible:'اكتمل الحول وتحقق النصاب',below_nisab:'اكتمل الحول ولم يتحقق النصاب'}[sc.status]||'بيانات الزكاة';
 const days=Number.isFinite(Number(sc.daysRemaining))?Number(sc.daysRemaining):null;
 const scheduleText=sc.status==='not_started'?'حدّد تاريخ بداية الحول لمتابعة المدة.':days!==null&&days>0?`متبقي ${days} يومًا على موعد المراجعة.`:sc.status==='eligible'?'يمكن حساب الزكاة وفق النسبة المحددة.':sc.status==='below_nisab'?'الوعاء الحالي أقل من النصاب المحدد.':'اكتمل الحول أو اقترب موعد المراجعة.';
 const canCalculate=c.canCalculate===true;
 const showResult=window.mobileZakatCalculationVisible===true&&canCalculate;
 el.innerHTML=`
  <div class="zakatMobileStatus"><b>${esc(status)}</b><p>${esc(scheduleText)}</p><small>تاريخ المراجعة المتوقع: ${esc(zakatDateLabel(sc.dueDate))}</small></div>
  <div class="zakatMobileMetrics">
   <div><small>قيمة المخزون بسعر البيع</small><b>${fmtMoney(v.stockValue)}</b></div>
   <div><small>ديون العملاء القابلة للتحصيل</small><b>${fmtMoney(v.customerReceivables)}</b></div>
   <div><small>ديون الموردين المستحقة</small><b>${fmtMoney(v.supplierPayables)}</b></div>
   <div class="zakatMobileNet"><small>صافي الوعاء الزكوي</small><b>${fmtMoney(v.netBase)}</b></div>
  </div>
  <h4 class="zakatMobileSectionTitle">متابعة النصاب والحول</h4>
  <div class="row"><span>قيمة النصاب</span><b>${fmtMoney(st.nisab)}</b></div>
  <div class="row"><span>حالة النصاب</span><b>${sc.nisabReached?'متحقق':'غير متحقق'}</b></div>
  <div class="row"><span>نسبة الزكاة</span><b>${esc(st.rate??2.5)}%</b></div>
  <div class="row"><span>مدة الحول</span><b>${esc(st.hawlDays??354)} يومًا</b></div>
  <div class="row"><span>بداية الحول</span><b>${esc(zakatDateLabel(st.startDate))}</b></div>
  <div class="row"><span>تاريخ الحساب</span><b>${esc(zakatDateLabel(sc.today))}</b></div>
  <h4 class="zakatMobileSectionTitle">طريقة احتساب الوعاء</h4>
  <div class="row"><span>المخزون بسعر البيع</span><b>${fmtMoney(v.stockValue)}</b></div>
  <div class="row"><span>+ مستحقات العملاء</span><b>${fmtMoney(v.customerReceivables)}</b></div>
  <div class="row"><span>− ديون الموردين</span><b>${fmtMoney(v.supplierPayables)}</b></div>
  <div class="row"><span>صافي الوعاء</span><b>${fmtMoney(v.netBase)}</b></div>
  <p class="zakatMobileNote">يعتمد التقييم على المخزون الحالي بسعر البيع والديون المسجلة في النظام. راجع قابلية تحصيل ديون العملاء واستحقاق ديون الموردين قبل اعتماد الحساب الشرعي النهائي.</p>
  ${canCalculate?`<button id="toggleZakatCalculationBtn" class="primary" type="button">${showResult?'إخفاء نتيجة الحساب':'حساب الزكاة'}</button>${showResult?`<div class="zakatMobileResult"><small>مبلغ الزكاة المستحق وفق النسبة المحددة (${esc(st.rate??2.5)}%)</small><strong>${fmtMoney(c.zakatAmount)}</strong><p>الحساب مبني على صافي الوعاء بتاريخ ${esc(zakatDateLabel(sc.today))}.</p></div>`:''}`:`<div class="zakatMobileLocked">لن يتاح حساب الزكاة حتى اكتمال الحول وتحقق النصاب.</div>`}`;
 const exportBtn=$('exportZakatBtn');
 if(exportBtn)exportBtn.disabled=false;
}
async function loadZakatMobile(){
 const el=$('zakatSummary');if(!el)return;
 try{
  el.textContent='جارٍ تحميل بيانات الزكاة…';
  const x=await api('/zakat/overview');window.mobileZakatOverview=x||{};window.mobileZakatCalculationVisible=false;
  const st=x.settings||{};
  $('zakatNisab').value=st.nisab??1800000;$('zakatRate').value=st.rate??2.5;$('zakatHawl').value=st.hawlDays??354;$('zakatStart').value=st.startDate||'';
  renderZakatMobile();
 }catch(e){el.textContent=e.message||'تعذر تحميل بيانات الزكاة.';}
}
async function saveZakatMobile(){
 const nisab=Number($('zakatNisab').value),rate=Number($('zakatRate').value),hawlDays=Number($('zakatHawl').value),startDate=$('zakatStart').value||'';
 if(!Number.isFinite(nisab)||nisab<=0)return setStatus('قيمة النصاب يجب أن تكون أكبر من صفر.','warn');
 if(!Number.isFinite(rate)||rate<=0||rate>10)return setStatus('نسبة الزكاة يجب أن تكون أكبر من صفر ولا تتجاوز 10٪.','warn');
 if(!Number.isInteger(hawlDays)||hawlDays<300||hawlDays>400)return setStatus('مدة الحول يجب أن تكون بين 300 و400 يوم.','warn');
 try{await api('/settings/zakat',{method:'PUT',body:JSON.stringify({nisab,rate,hawlDays,startDate:startDate||null})});if(window.mobileZakatOverview){window.mobileZakatOverview.settings={...window.mobileZakatOverview.settings,nisab,rate,hawlDays,startDate};renderZakatMobile()}setStatus('تم إرسال إعدادات الزكاة للمزامنة السحابية.','ok',{action:true})}catch(e){setStatus(e.message,'error')}
}
function exportZakatMobile(){
 const data=window.mobileZakatOverview;if(!data)return setStatus('حمّل بيانات الزكاة أولاً.','warn');
 const v=data.valuation||{},sc=data.schedule||{},c=data.calculation||{},st=data.settings||{};
 const rows=[['البيان','القيمة'],['تاريخ الحساب',sc.today||''],['قيمة المخزون بسعر البيع',v.stockValue??0],['ديون العملاء القابلة للتحصيل',v.customerReceivables??0],['ديون الموردين المستحقة',v.supplierPayables??0],['صافي الوعاء الزكوي',v.netBase??0],['قيمة النصاب',st.nisab??0],['حالة النصاب',sc.nisabReached?'متحقق':'غير متحقق'],['نسبة الزكاة %',st.rate??2.5],['مدة الحول بالأيام',st.hawlDays??354],['بداية الحول',st.startDate||''],['تاريخ اكتمال الحول',sc.dueDate||''],['حالة الحول',sc.status||''],['مبلغ الزكاة المستحق',c.canCalculate?c.zakatAmount:'غير مستحق حالياً']];
 const quote=value=>'"'+String(value??'').replace(/"/g,'""')+'"';
 const csv='\uFEFF'+rows.map(row=>row.map(quote).join(';')).join('\r\n');
 const blob=new Blob([csv],{type:'text/csv;charset=utf-8'});
 deliverFileMobile(blob,`تقرير-الزكاة-${sc.today||'اليوم'}.csv`);
 setStatus('تم تجهيز تقرير الزكاة بصيغة Excel XLSX.','ok',{action:true});
}
function stocktakeTodayIso(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
function stocktakeShiftIso(value,days){const d=new Date(`${value}T12:00:00`);d.setDate(d.getDate()+days);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
function stocktakeRange(){
 const today=stocktakeTodayIso(),period=$('stocktakePeriod')?.value||'daily';
 if(period==='weekly')return {from:stocktakeShiftIso(today,-6),to:today,label:'آخر 7 أيام'};
 if(period==='monthly')return {from:`${today.slice(0,7)}-01`,to:today,label:'من بداية الشهر'};
 if(period==='yearly')return {from:`${today.slice(0,4)}-01-01`,to:today,label:'من بداية السنة'};
 if(period==='custom')return {from:$('stocktakeFrom')?.value||'',to:$('stocktakeTo')?.value||'',label:'فترة مخصصة'};
 return {from:today,to:today,label:'يومي'};
}
function renderStocktakeRange(){
 const period=$('stocktakePeriod')?.value||'daily',custom=$('stocktakeCustomDates');if(custom)custom.hidden=period!=='custom';
 const range=stocktakeRange(),label=$('stocktakeRangeLabel');if(label)label.textContent=range.from&&range.to?`الفترة: ${range.from} إلى ${range.to} · يعرض الجرد الكمية حتى تاريخ النهاية`:'حدد تاريخ البداية والنهاية.';
}
async function loadStocktakeMobile(){
 const el=$('stocktakeList');if(!el)return;const range=stocktakeRange();
 if(!range.from||!range.to||range.from>range.to)return setStatus('يرجى تحديد فترة جرد صحيحة.','warn');
 const today=stocktakeTodayIso();if(range.to>today)return setStatus('تاريخ نهاية الجرد لا يمكن أن يكون في المستقبل.','warn');
 try{const rows=await api(`/inventory/stocktake?asOf=${encodeURIComponent(range.to)}`);window.mobileStocktakeRows=Array.isArray(rows)?rows:[];window.mobileStocktakeAsOf=range.to;window.mobileStocktakeRange=range;renderStocktakeMobile();}
 catch(e){el.textContent=e.message||'تعذر تحميل بيانات الجرد.';}
}
function stocktakeProductMeta(row){return (state.products||[]).find(p=>String(p.id)===String(row.id))||{}}
function renderStocktakeMobile(){
 const rows=window.mobileStocktakeRows||[],q=($('stocktakeSearch')?.value||'').trim().toLocaleLowerCase('ar');
 const enriched=rows.map(x=>({...x,_product:stocktakeProductMeta(x)}));
 const filtered=enriched.filter(x=>`${x.name||x.product_name||''} ${x.unit||''} ${x._product.barcode||''} ${(Array.isArray(x._product.barcodes)?x._product.barcodes:[]).join(' ')}`.toLocaleLowerCase('ar').includes(q));
 const qty=rows.reduce((a,x)=>a+Number(x.quantity??x.current_stock??0),0),purchaseRows=rows.filter(x=>Number(x.purchasePrice??x.purchase_price)>0),unpriced=rows.length-purchaseRows.length,purchaseValue=purchaseRows.reduce((a,x)=>a+Number(x.quantity??x.current_stock??0)*Number(x.purchasePrice??x.purchase_price??0),0),saleValue=rows.reduce((a,x)=>a+Number(x.quantity??x.current_stock??0)*Number(x.salePrice??x.sale_price??0),0);
 const range=window.mobileStocktakeRange||stocktakeRange();
 $('stocktakeTotals').textContent=`السلع: ${rows.length} · مجموع الكميات: ${qty} · قيمة الشراء: ${fmtMoney(purchaseValue)} · قيمة البيع: ${fmtMoney(saleValue)} · دون سعر شراء: ${unpriced}`;
 const list=$('stocktakeList');if(list)list.innerHTML=filtered.map(x=>{const n=Number(x.quantity??x.current_stock??0),pp=Number(x.purchasePrice??x.purchase_price??0),sp=Number(x.salePrice??x.sale_price??0),barcode=x._product.barcode||'',unit=x.unit||x._product.unit_symbol||x._product.unit||'';return `<div class="row stocktakeMobileRow"><span><b>${esc(x.name||x.product_name||'سلعة')}</b><small>${esc(unit)}${unit?' · ':''}${esc(barcode||'بدون باركود')} · شراء: ${pp>0?fmtMoney(pp):'غير محدد'} · بيع: ${fmtMoney(sp)} · قيمة المخزون: ${pp>0?fmtMoney(n*pp):'غير محدد'}</small></span><strong>${n}</strong></div>`}).join('')||'<p class="empty">لا توجد نتائج مطابقة.</p>';
 const label=$('stocktakeRangeLabel');if(label)label.textContent=`${range.label}: ${range.from} إلى ${range.to} · احتساب الكميات حتى ${range.to}`;
}
function exportStocktakeMobile(){
 const rows=window.mobileStocktakeRows||[];if(!rows.length)return setStatus('لا توجد بيانات لتصديرها.','warn');
 const quote=v=>'"'+String(v??'').replace(/"/g,'""')+'"',range=window.mobileStocktakeRange||stocktakeRange();
 const totalQty=rows.reduce((a,x)=>a+Number(x.quantity??0),0),priced=rows.filter(x=>Number(x.purchasePrice??x.purchase_price)>0),unpriced=rows.length-priced.length,totalBuy=priced.reduce((a,x)=>a+Number(x.quantity??0)*Number(x.purchasePrice??x.purchase_price??0),0),totalSell=rows.reduce((a,x)=>a+Number(x.quantity??0)*Number(x.salePrice??x.sale_price??0),0);
 const lines=[['تقرير جرد المخزون'],['نوع الجرد',range.label],['من تاريخ',range.from],['إلى تاريخ',range.to],['تاريخ احتساب الكميات',window.mobileStocktakeAsOf||range.to],['عدد السلع',rows.length],['مجموع الكميات',totalQty],['قيمة المخزون بسعر الشراء',totalBuy],['قيمة المخزون بسعر البيع',totalSell],['سلع دون سعر شراء',unpriced],[],['الرقم','اسم السلعة','الوحدة','الباركود','الكمية','سعر الشراء','سعر البيع','قيمة الشراء','قيمة البيع']].map(row=>row.map(quote).join(';'));
 rows.forEach((x,i)=>{const p=stocktakeProductMeta(x),qty=Number(x.quantity??0),buy=Number(x.purchasePrice??x.purchase_price??0),sell=Number(x.salePrice??x.sale_price??0);lines.push([i+1,x.name||x.product_name,x.unit||p.unit_symbol||p.unit||'',p.barcode||'',qty,buy>0?buy:'غير محدد',sell,buy>0?qty*buy:'غير محدد',qty*sell].map(quote).join(';'))});
 const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});deliverFileMobile(blob,`جرد-المخزون-${range.to||stocktakeTodayIso()}.csv`);setStatus('تم تجهيز تقرير الجرد بصيغة Excel XLSX.','ok',{action:true});
}
function getFilteredSuppliersMobile(){
 const q=($('supplierSearch')?.value||'').trim().toLowerCase(),filter=$('supplierBalanceFilter')?.value||'all';
 return (window.mobileSuppliersRows||[]).filter(x=>{
  const matchesText=`${x.name||''} ${x.phone||''}`.toLowerCase().includes(q),balance=Number(x.balance||0);
  return matchesText&&(filter==='all'||(filter==='debt'?balance>0:balance<=0));
 });
}
function renderSuppliersMobile(){
 const rows=getFilteredSuppliersMobile();
 $('suppliersList').innerHTML=rows.map(x=>`<button class="row" type="button" data-supplier-id="${esc(x.id)}"><span><b>${esc(x.name)}</b><small>${esc(x.phone||'بدون هاتف')} · دين ${fmtMoney(x.total_debt)} · مدفوع ${fmtMoney(x.total_paid)}</small></span><strong>${fmtMoney(x.balance)}</strong></button>`).join('')||'<p class="empty">لا توجد نتائج.</p>';
}
async function loadSuppliersMobile(){
 try{
  let rows;
  if(state.connection==='سحابي'&&Array.isArray(state.suppliers)){
    const debts=Array.isArray(state.supplierDebts)?state.supplierDebts:[];
    const payments=Array.isArray(state.supplierPayments)?state.supplierPayments:[];
    rows=state.suppliers.filter(x=>x.active!==false).map(supplier=>{
      const totalDebt=debts.filter(x=>String(x.supplier_id)===String(supplier.id)&&x.status!=='cancelled').reduce((sum,x)=>sum+Number(x.amount||0),0);
      const totalPaid=payments.filter(x=>String(x.supplier_id)===String(supplier.id)&&x.status!=='cancelled').reduce((sum,x)=>sum+Number(x.amount||0),0);
      return {...supplier,total_debt:totalDebt,total_paid:totalPaid,balance:Math.max(0,totalDebt-totalPaid)};
    });
  }else{
    rows=await api('/suppliers');
  }
  window.mobileSuppliersRows=Array.isArray(rows)?rows:[];
  const totalDebt=window.mobileSuppliersRows.reduce((a,x)=>a+Number(x.total_debt||0),0),totalPaid=window.mobileSuppliersRows.reduce((a,x)=>a+Number(x.total_paid||0),0),balance=window.mobileSuppliersRows.reduce((a,x)=>a+Number(x.balance||0),0),debtors=window.mobileSuppliersRows.filter(x=>Number(x.balance||0)>0).length;
  $('supplierSummary').textContent=`الموردون: ${window.mobileSuppliersRows.length} · المدينون: ${debtors} · إجمالي الديون: ${fmtMoney(totalDebt)} · المدفوع: ${fmtMoney(totalPaid)} · المتبقي: ${fmtMoney(balance)}`;
  renderSuppliersMobile();
 }catch(e){$('suppliersList').textContent=e.message}
}
function exportSuppliersMobile(){
 const rows=getFilteredSuppliersMobile();if(!rows.length)return setStatus('لا توجد بيانات لتصديرها.','warn');
 const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
 const lines=[['اسم المورد','الهاتف','إجمالي الديون','إجمالي المدفوع','الرصيد المتبقي','الحالة'].map(cell).join(';')];
 rows.forEach(x=>lines.push([x.name,x.phone,Number(x.total_debt||0),Number(x.total_paid||0),Number(x.balance||0),Number(x.balance||0)>0?'عليه دين':'مسدد'].map(cell).join(';')));
 const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});deliverFileMobile(blob,'الموردون-والأرصدة.csv');setStatus('تم تجهيز قائمة الموردين بصيغة Excel XLSX.','ok',{action:true});
}
async function addSupplierMobile(){
 const name=$('supplierName').value.trim();if(!name)return setStatus('أدخل اسم المورد','error');
 const id=uid(),operationId=uid(),phone=$('supplierPhone').value.trim();
 try{
  const result=await api('/suppliers',{method:'POST',body:JSON.stringify({id,operationId,name,phone})});
  $('supplierName').value='';$('supplierPhone').value='';
  if(result?.queued){
    const row={id,name,phone,active:true,created_at:new Date().toISOString(),local_pending:true,relay_pending:true};
    state.suppliers=[...(state.suppliers||[]).filter(x=>String(x.id)!==id),row];await put('suppliers',row);
    setStatus('تم إرسال المورد للسحابة. سيظهر على الكمبيوتر بعد استلام المزامنة.','ok',{autoHide:false});
  }else setStatus('تمت إضافة المورد','ok',{action:true});
  await loadSuppliersMobile();
 }catch(e){setStatus(e.message,'error')}
}
function renderSupplierLedgerMobile(){
  const x=window.mobileSupplierLedger;
  const q=($('supplierLedgerSearch')?.value||'').trim().toLocaleLowerCase('ar');
  const entries=Array.isArray(x?.entries)?x.entries:[];
  const shown=entries.filter(e=>{
    const type=e.type==='debt'?'دين':'تسديد';
    return !q || [type,e.note,fmtDate(e.created_at),e.amount].some(v=>String(v??'').toLocaleLowerCase('ar').includes(q));
  });
  $('supplierLedger').innerHTML=shown.map(e=>`<div class="row"><span>${e.type==='debt'?'دين':'تسديد'}<small>${esc(e.note||'')} · ${fmtDate(e.created_at)}</small></span><b>${fmtMoney(e.amount)}</b></div>`).join('')||'<p class="empty">لا توجد حركات مطابقة.</p>';
}
async function openSupplierLedgerMobile(id){
  activeSupplierId=id;
  try{
    let x;
    if(state.connection==='سحابي'&&Array.isArray(state.suppliers)){
      const supplier=state.suppliers.find(row=>String(row.id)===String(id));
      if(!supplier)throw new Error('المورد غير موجود في بيانات المتجر السحابية.');
      const debts=(Array.isArray(state.supplierDebts)?state.supplierDebts:[])
        .filter(row=>String(row.supplier_id)===String(id)&&row.status!=='cancelled')
        .map(row=>({...row,type:'debt'}));
      const payments=(Array.isArray(state.supplierPayments)?state.supplierPayments:[])
        .filter(row=>String(row.supplier_id)===String(id)&&row.status!=='cancelled')
        .map(row=>({...row,type:'payment'}));
      const entries=[...debts,...payments].sort((a,b)=>new Date(a.created_at)-new Date(b.created_at)||String(a.id).localeCompare(String(b.id)));
      const totalDebt=debts.reduce((sum,row)=>sum+Number(row.amount||0),0);
      const totalPaid=payments.reduce((sum,row)=>sum+Number(row.amount||0),0);
      x={supplier,entries,totalDebt,totalPaid,balance:Math.max(0,totalDebt-totalPaid)};
    }else{
      x=await api(`/suppliers/${encodeURIComponent(id)}/ledger`);
    }
    window.mobileSupplierLedger=x;
    $('supplierLedgerSearch').value='';
    $('supplierLedgerCard').hidden=false;
    $('supplierLedgerTitle').textContent=`كشف حساب: ${x.supplier.name} · الرصيد ${fmtMoney(x.balance)}`;
    renderSupplierLedgerMobile();
  }catch(e){setStatus(e.message,'error')}
}

function exportSupplierLedgerMobile(){
  const x=window.mobileSupplierLedger;
  if(!x?.entries?.length)return setStatus('لا توجد حركات لتصديرها.','warn');
  const q=($('supplierLedgerSearch')?.value||'').trim().toLocaleLowerCase('ar');
  const entries=x.entries.filter(e=>{
    const type=e.type==='debt'?'دين':'تسديد';
    return !q || [type,e.note,fmtDate(e.created_at),e.amount].some(v=>String(v??'').toLocaleLowerCase('ar').includes(q));
  });
  if(!entries.length)return setStatus('لا توجد حركات مطابقة للتصدير.','warn');
  const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const lines=[['التاريخ','النوع','البيان','المبلغ'].map(cell).join(';')];
  entries.forEach(e=>lines.push([fmtDate(e.created_at),e.type==='debt'?'دين':'تسديد',e.note||'',Number(e.amount||0)].map(cell).join(';')));
  const blob=new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
  const fileName=`كشف-حساب-${(x.supplier?.name||'مورد').replace(/[^\p{L}\p{N}-]/gu,'_')}.csv`;
  deliverFileMobile(blob,fileName);
  setStatus(`تم تجهيز ${entries.length} حركة في كشف الحساب للتصدير.`,'ok',{action:true});
}
async function supplierTransactionMobile(kind){
 if(!activeSupplierId)return;
 const amount=Number($('supplierAmount').value);if(!(amount>0))return setStatus('أدخل مبلغاً صحيحاً','error');
 const id=uid(),operationId=uid(),note=$('supplierNote').value.trim();
 try{
  const result=await api(`/suppliers/${encodeURIComponent(activeSupplierId)}/${kind}`,{method:'POST',body:JSON.stringify({id,operationId,amount,note})});
  $('supplierAmount').value='';$('supplierNote').value='';
  if(result?.queued){
    const row={id,supplier_id:activeSupplierId,amount,note,status:'active',created_at:new Date().toISOString(),local_pending:true,relay_pending:true};
    const store=kind==='debts'?'supplierDebts':'supplierPayments';
    state[store]=[...(state[store]||[]).filter(x=>String(x.id)!==id),row];await put(store,row);
    setStatus('تم إرسال الحركة للسحابة. ستظهر على الكمبيوتر بعد استلام المزامنة.','ok',{autoHide:false});
  }else setStatus(kind==='debts'?'تم تسجيل الدين':'تم تسجيل التسديد','ok',{action:true});
  await openSupplierLedgerMobile(activeSupplierId);await loadSuppliersMobile();
 }catch(e){setStatus(e.message,'error')}
}

function populateSelectors(){
  // Preserve the user's current selection. Background synchronization must
  // never reset the customer while the "إتمام البيع" dialog is open.
  const saleCustomer=$('saleCustomer');
  const paymentCustomer=$('paymentCustomer');
  const saleValue=saleCustomer?.value||'';
  const paymentValue=paymentCustomer?.value||'';

  saleCustomer.innerHTML='<option value="">زبون / نقدي</option>'+state.customers.map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join('');
  paymentCustomer.innerHTML='<option value="">اختر العميل</option>'+state.customers.map(c=>`<option value="${c.id}">${esc(c.name)} — ${money(debtFor(c.id))}</option>`).join('');

  if(saleValue && [...saleCustomer.options].some(o=>o.value===saleValue)) saleCustomer.value=saleValue;
  if(paymentValue && [...paymentCustomer.options].some(o=>o.value===paymentValue)) paymentCustomer.value=paymentValue;
}
function esc(v){return String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]))}
function fmtDate(v){try{return new Date(v).toLocaleString('ar-DZ')}catch{return ''}}

document.addEventListener('click',e=>{
  if(e.target?.id==='mobileReturnDialog'){const modal=$('mobileReturnDialog');if(modal){modal.hidden=true;modal.setAttribute('aria-hidden','true');$('mobileReturnDialogBody').innerHTML='';}return;}
  if(e.target?.id==='favoritesModal'){const modal=$('favoritesModal');if(modal){modal.hidden=true;modal.setAttribute('aria-hidden','true');$('toggleFavoriteProductsBtn')?.setAttribute('aria-expanded','false')}return;}
  const b=e.target.closest('button');if(!b)return;
  if(b.id==='saveZakatBtn'){void saveZakatMobile();return;}
  if(b.id==='exportZakatBtn'){exportZakatMobile();return;}
  if(b.id==='toggleZakatCalculationBtn'){window.mobileZakatCalculationVisible=!(window.mobileZakatCalculationVisible===true);renderZakatMobile();return;}
  if(b.id==='exportSuppliersBtn'){exportSuppliersMobile();return;}
  if(b.id==='exportUsersBtn'){exportUsersMobile();return;}
  if(b.dataset.usersPage){mobileUsersPage+=b.dataset.usersPage==='next'?1:-1;renderUsersMobile();return;}
  if(b.id==='loadStocktakeBtn'){void loadStocktakeMobile();return;}
  if(b.id==='exportStocktakeBtn'){exportStocktakeMobile();return;}
  if(b.id==='addSupplierBtn'){void addSupplierMobile();return;}
  if(b.id==='supplierDebtBtn'){void supplierTransactionMobile('debts');return;}
  if(b.id==='supplierPaymentBtn'){void supplierTransactionMobile('payments');return;}
  if(b.id==='exportSupplierLedgerBtn'){exportSupplierLedgerMobile();return;}
  if(b.dataset.detailEditSale){void editSaleMobile(b.dataset.detailEditSale);return;}
  if(b.dataset.detailReturnSale){void returnSaleMobile(b.dataset.detailReturnSale);return;}
  if(b.dataset.detailCancelSale){void cancelSaleMobile(b.dataset.detailCancelSale);return;}
  if(b.dataset.printInvoice){printInvoiceMobile(b.dataset.printInvoice);return;}
  if(b.dataset.shareInvoice){void shareInvoiceMobile(b.dataset.shareInvoice);return;}
  if(b.id==='toggleFavoriteProductsBtn'){const modal=$('favoritesModal');if(modal){modal.hidden=false;modal.setAttribute('aria-hidden','false');b.setAttribute('aria-expanded','true');renderFavoriteProducts()}return;}
  if(b.id==='closeFavoritesBtn'||b.id==='favoritesModal'){const modal=$('favoritesModal');if(modal&& (b.id==='closeFavoritesBtn'||e.target===modal)){modal.hidden=true;modal.setAttribute('aria-hidden','true');$('toggleFavoriteProductsBtn')?.setAttribute('aria-expanded','false')}return;}
  if(b.id==='addExtraAmountBtn'){openExtraAmountModal();return;}
  if(b.id==='closeExtraAmountBtn'||b.id==='extraAmountModal'){if(b.id==='closeExtraAmountBtn'||e.target===b)closeExtraAmountModal();return;}
  if(b.id==='saveExtraAmountBtn'){saveExtraAmount();return;}
  if(b.dataset.inlineCartQuantity!==undefined){openQuantityModal(Number(b.dataset.inlineCartQuantity));return;}
  if(b.dataset.cartStep!==undefined){const i=Number(b.dataset.cartIndex),item=cart[i];if(item){const p=state.products.find(x=>String(x.id)===String(item.productId));const next=item.quantity+Number(b.dataset.cartStep);const max=Math.max(0,Number(p?.current_stock||0));if(next<1)return setStatus('الكمية لا يمكن أن تقل عن 1.','warn');if(next>max)return setStatus(`المخزون المتاح: ${max}.`,'warn');item.quantity=next;carts[activeCart]=cart;renderCart()}return;}
  if(b.dataset.favoriteProduct){void toggleFavoriteMobile(b.dataset.favoriteProduct);return;}
  if(b.dataset.addProduct){addToCart(b.dataset.addProduct);const search=$('productSearch');if(search){search.value='';search.focus()}renderProducts();return;}
  if(b.id==='exportInventoryHistoryBtn'){exportInventoryHistoryMobile();return;}
  if(b.dataset.historyPage){inventoryHistoryPageMobile+=b.dataset.historyPage==='next'?1:-1;renderInventoryHistoryMobile();return;}
  if(b.dataset.removeCart!=null){removeCartItem(b.dataset.removeCart);return;}
  if(b.dataset.permissionRole){permissionRole=b.dataset.permissionRole;renderPermissionsMobile();return;}
  if(b.classList.contains('favoriteProductChip')&&b.dataset.id){addToCart(b.dataset.id);const modal=$('favoritesModal');if(modal){modal.hidden=true;modal.setAttribute('aria-hidden','true');$('toggleFavoriteProductsBtn')?.setAttribute('aria-expanded','false')}return;}
  if(b.hasAttribute('data-select-product')){e.preventDefault();const id=String(b.getAttribute('data-select-product')??'');if(!id)return;if(selectedInventoryProducts.has(id))selectedInventoryProducts.delete(id);else selectedInventoryProducts.add(id);renderInventory();return;}
  if(b.id==='selectVisibleProductsBtn'){e.preventDefault();selectVisibleInventoryProductsMobile();return;}
  if(b.id==='bulkDeleteProductsBtn'){e.preventDefault();void bulkDeleteProductsMobile();return;}
  e.preventDefault();
  if(b.dataset.id&&b.classList.contains('productRow')){
    addToCart(b.dataset.id);
    const search=$('productSearch');
    if(search){search.value='';search.focus();}
    renderProducts();
  }
  if(b.dataset.editId)openProductForm(b.dataset.editId);
  if(b.id==='addProductBtn')openProductForm();
  if(b.id==='cancelProductBtn')resetProductForm();
  if(b.dataset.qty!==undefined)openQuantityModal(Number(b.dataset.qty));
  if(b.dataset.invoiceId)void openInvoiceDetail(b.dataset.invoiceId);
  if(b.dataset.deleteProduct){void deleteProductMobile(b.dataset.deleteProduct);return;}
  if(b.dataset.deleteExpense){void deleteExpenseMobile(b.dataset.deleteExpense);return;}
  if(b.dataset.cartTab!==undefined){selectCart(Number(b.dataset.cartTab));return;}
  if(b.dataset.applyStagnant){void applySuggestedPriceMobile(b.dataset.applyStagnant,Number(b.dataset.suggestedPrice));return;}
  if(b.dataset.reportPeriod){reportPeriod=b.dataset.reportPeriod;renderReportPeriods();void loadReportsMobile();return;}
  if(b.dataset.tab)showScreen(b.dataset.tab);
  if(b.classList.contains('customerRow') && b.dataset.id){void openCustomerDetail(b.dataset.id);return;}
  if(b.dataset.invoiceId && b.classList.contains('rowMainButton')){void openInvoiceDetail(b.dataset.invoiceId);return;}
  if(b.dataset.editSale){void editSaleMobile(b.dataset.editSale);return;}
  if(b.dataset.cancelSale){void cancelSaleMobile(b.dataset.cancelSale);return;}
  if(b.dataset.returnSale){void returnSaleMobile(b.dataset.returnSale);return;}
  if(b.dataset.editCategory){const x=catalogCache.categories.find(v=>String(v.id)===String(b.dataset.editCategory));if(x){const n=prompt('اسم التصنيف',x.name);if(n?.trim())void catalogAction(`/catalog/categories/${x.id}`,'PUT',{name:n.trim()},'تم تعديل التصنيف');}return;}
  if(b.dataset.deleteCategory){if(confirm('حذف التصنيف؟'))void catalogAction(`/catalog/categories/${b.dataset.deleteCategory}`,'DELETE',null,'تم حذف التصنيف');return;}
  if(b.dataset.editUnit){const x=catalogCache.units.find(v=>String(v.id)===String(b.dataset.editUnit));if(x){const n=prompt('اسم الوحدة',x.name);if(n?.trim())void catalogAction(`/catalog/units/${x.id}`,'PUT',{name:n.trim(),symbol:x.symbol||null},'تم تعديل الوحدة');}return;}
  if(b.dataset.deleteUnit){if(confirm('حذف الوحدة؟'))void catalogAction(`/catalog/units/${b.dataset.deleteUnit}`,'DELETE',null,'تم حذف الوحدة');return;}
  if(b.dataset.editUser){void editUserMobile(b.dataset.editUser);return;}
  if(b.dataset.toggleUser){void toggleUserMobile(b.dataset.toggleUser);return;}
  if(b.dataset.supplierId){void openSupplierLedgerMobile(b.dataset.supplierId);return;}
  if(b.hasAttribute('data-refresh-zakat')){void loadZakatMobile();return;}
  if(b.hasAttribute('data-refresh-stocktake')){void loadStocktakeMobile();return;}
  if(b.hasAttribute('data-refresh-suppliers')){void loadSuppliersMobile();return;}
});

document.addEventListener('change',e=>{
  const input=e.target.closest('[data-cart-quantity]');if(!input)return;
  const index=Number(input.dataset.cartQuantity),item=cart[index];if(!item)return;
  const product=state.products.find(p=>String(p.id)===String(item.productId));
  const qty=Math.floor(Number(input.value||0)),max=Math.max(0,Number(product?.current_stock||0));
  if(!Number.isFinite(qty)||qty<1){input.value=String(item.quantity);return setStatus('أدخل كمية صحيحة.','warn')}
  if(qty>max){input.value=String(item.quantity);return setStatus(`المخزون المتاح: ${max}.`,'warn')}
  item.quantity=qty;carts[activeCart]=cart;renderCart();
});

let scannerStream=null,scannerTimer=null,scannerTorchTimer=null,scannerTorchSupported=false,scannerTorchOn=false,scannerLightCanvas=null,scannerLightCtx=null;

function scannerSupportedVideoConstraints(){
  const base={facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30,max:60}};
  try{
    const supported=navigator.mediaDevices.getSupportedConstraints?.()||{};
    if(supported.focusMode)base.focusMode='continuous';
    if(supported.exposureMode)base.exposureMode='continuous';
    if(supported.whiteBalanceMode)base.whiteBalanceMode='continuous';
  }catch{}
  return base;
}

async function configureScannerCamera(track){
  if(!track)return;
  try{
    const caps=track.getCapabilities?.()||{};
    const advanced={};
    if(caps.focusMode?.includes?.('continuous'))advanced.focusMode='continuous';
    if(caps.exposureMode?.includes?.('continuous'))advanced.exposureMode='continuous';
    if(caps.whiteBalanceMode?.includes?.('continuous'))advanced.whiteBalanceMode='continuous';
    if(Object.keys(advanced).length)await track.applyConstraints({advanced:[advanced]});
    scannerTorchSupported=!!caps.torch;
    if(scannerTorchSupported){
      try{await track.applyConstraints({advanced:[{torch:false}]});}catch{}
      scannerTorchOn=false;
    }
    const badge=$('scannerTorchBadge');
    if(badge){badge.hidden=!scannerTorchSupported;badge.textContent='⚡ الفلاش تلقائي';}
  }catch{}
}

async function setScannerTorch(enabled){
  const track=scannerStream?.getVideoTracks?.()[0];
  if(!track||!scannerTorchSupported)return false;
  if(scannerTorchOn===enabled)return true;
  try{
    await track.applyConstraints({advanced:[{torch:!!enabled}]});
    scannerTorchOn=!!enabled;
    return true;
  }catch{return false}
}

function stopScannerAutoTorch(){
  if(scannerTorchTimer)clearInterval(scannerTorchTimer);
  scannerTorchTimer=null;
  scannerLightCanvas=null;
  scannerLightCtx=null;
}

function startScannerAutoTorch(video){
  stopScannerAutoTorch();
  if(!scannerTorchSupported)return;
  scannerLightCanvas=document.createElement('canvas');
  scannerLightCanvas.width=48;scannerLightCanvas.height=36;
  scannerLightCtx=scannerLightCanvas.getContext('2d',{willReadFrequently:true});
  let darkHits=0,brightHits=0;
  scannerTorchTimer=setInterval(async()=>{
    if(!scannerStream||!scannerLightCtx||video.readyState<2)return;
    try{
      scannerLightCtx.drawImage(video,0,0,48,36);
      const data=scannerLightCtx.getImageData(0,0,48,36).data;
      let sum=0;
      for(let i=0;i<data.length;i+=4)sum+=(0.2126*data[i]+0.7152*data[i+1]+0.0722*data[i+2]);
      const avg=sum/(data.length/4);
      // Hysteresis prevents the torch from rapidly toggling near the threshold.
      if(!scannerTorchOn){
        if(avg<58)darkHits++;else darkHits=Math.max(0,darkHits-1);
        brightHits=0;
        if(darkHits>=2){await setScannerTorch(true);darkHits=0;}
      }else{
        if(avg>118)brightHits++;else brightHits=Math.max(0,brightHits-1);
        if(brightHits>=5){await setScannerTorch(false);brightHits=0;}
      }
    }catch{}
  },500);
}

async function handleScannedValue(rawValue){
  const v=String(rawValue??'').trim();
  if(!v)return false;

  // 1) Product barcode keeps its existing behavior.
  const scannedCode=normalizeScannerValue(v);
  const p=state.products.find(x=>[x.barcode,...(Array.isArray(x.barcodes)?x.barcodes:[])].filter(Boolean).some(code=>String(code).trim()===v||normalizeScannerValue(code)===scannedCode));
  if(p){
    addToCart(p.id);
    $('productSearch').value='';
    renderProducts();
    closeScanner();
    setStatus('تمت إضافة السلعة إلى السلة','ok',{action:true});
    notifyNative('إضافة إلى السلة', `${p.name||'السلعة'} تمت إضافتها تلقائيًا إلى السلة.`);
    return true;
  }

  // 2) A receipt barcode is the invoice number, not a product barcode.
  // Try local sales first so scanning a receipt works even when offline.
  const invoiceNo=v.replace(/\D/g,'');
  if(invoiceNo){
    let sale=(state.sales||[]).find(x=>String(x.invoice_number||x.invoiceNumber||'').replace(/\D/g,'')===invoiceNo);
    if(sale){
      closeScanner();
      await openInvoiceDetail(sale.id);
      return true;
    }

    // If it is not cached locally, ask the server for the invoice by number.
    if(bazaarConnected()){
      try{
        const rows=await api(`/sales?limit=10&search=${encodeURIComponent(invoiceNo)}`);
        sale=(rows||[]).find(x=>String(x.invoice_number||x.invoiceNumber||'').replace(/\D/g,'')===invoiceNo);
        if(sale){
          const existing=(state.sales||[]).find(x=>String(x.id)===String(sale.id));
          if(!existing)state.sales=[...(state.sales||[]),sale];
          closeScanner();
          await openInvoiceDetail(sale.id);
          return true;
        }
      }catch{}
    }
  }

  return false;
}
async function openScanner(){
  const modal=$('scannerModal'),video=$('scannerVideo'),hint=$('scannerHint');
  modal.hidden=false;
  scannerTorchSupported=false;scannerTorchOn=false;
  if(hint)hint.textContent='وجّه الكاميرا نحو الباركود داخل الإطار. سيتم تحسين الصورة تلقائياً قبل القراءة.';

  try{
    scannerStream=await navigator.mediaDevices.getUserMedia({video:scannerSupportedVideoConstraints(),audio:false});
    video.srcObject=scannerStream;
    await video.play().catch(()=>{});
    await configureScannerCamera(scannerStream.getVideoTracks()[0]);
    startScannerAutoTorch(video);

    if(!('BarcodeDetector' in window)){
      if(hint)hint.textContent='هذا الجهاز لا يدعم قراءة الباركود بالكاميرا. استخدم البحث بالباركود.';
      return;
    }

    let detector;
    try{
      // The product barcodes used by the POS are normally EAN-13.
      // Keeping the detector focused on EAN-13 reduces false decodes on blurry labels.
      detector=new BarcodeDetector({formats:['ean_13']});
    }catch{
      try{detector=new BarcodeDetector({formats:['ean_13','ean_8','upc_a','upc_e','code_128','code_39','itf']});}
      catch{detector=new BarcodeDetector();}
    }

    // Read the whole frame and a centered, enlarged crop. The crop corresponds
    // to the visible scanner box and gives the decoder more pixels per bar.
    const canvas=document.createElement('canvas');
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    let lastValue='',lastAt=0;
    let scanBusy=false;

    const normalizeDetected=value=>String(value??'').trim().replace(/\D/g,'');
    const isValidEan13=value=>{
      const d=normalizeDetected(value);
      if(d.length!==13)return false;
      let sum=0;
      for(let i=0;i<12;i++)sum+=Number(d[i])*(i%2===0?1:3);
      return (10-(sum%10))%10===Number(d[12]);
    };

    const findKnownProduct=value=>{
      const code=normalizeDetected(value);
      if(!code)return null;
      return (state.products||[]).find(p=>normalizeBarcode(p.barcode)===code)||null;
    };

    const detectFromSource=async source=>{
      try{
        const codes=await detector.detect(source);
        return (codes||[]).map(c=>normalizeDetected(c.rawValue)).filter(Boolean);
      }catch{return []}
    };

    const scan=async()=>{
      if(modal.hidden)return;
      if(!scanBusy && video.readyState>=2){
        scanBusy=true;
        try{
          const vw=video.videoWidth||1280, vh=video.videoHeight||720;
          const results=[];

          // 1) Full frame: keeps compatibility with barcodes outside the guide.
          results.push(...await detectFromSource(video));

          // 2) Center crop: the UI guide is intentionally centered around the barcode.
          // Crop 92% of the width and 46% of the height, then enlarge 2x.
          const cropW=Math.floor(vw*0.92), cropH=Math.floor(vh*0.46);
          const sx=Math.floor((vw-cropW)/2), sy=Math.floor((vh-cropH)/2);
          canvas.width=Math.max(640,cropW*2);
          canvas.height=Math.max(320,cropH*2);
          ctx.drawImage(video,sx,sy,cropW,cropH,0,0,canvas.width,canvas.height);
          results.push(...await detectFromSource(canvas));

          // Prefer a value that is both a valid EAN-13 and an actual product barcode.
          const unique=[...new Set(results.filter(isValidEan13))];
          const known=unique.map(findKnownProduct).find(Boolean);
          const v=known ? String(known.barcode) : (unique[0]||results[0]||'');

          if(v){
            const now=Date.now();
            if(v!==lastValue||now-lastAt>1800){
              lastValue=v;lastAt=now;
              const handled=await handleScannedValue(v);
              if(!handled&&hint)hint.textContent=`الباركود: ${v} — لم يتم العثور على السلعة أو الفاتورة.`;
              if(!modal.hidden&&handled&&hint)hint.textContent='تمت القراءة بنجاح.';
            }
          }
        }catch{}
        finally{scanBusy=false;}
      }
      if(!modal.hidden)scannerTimer=requestAnimationFrame(scan);
    };
    scan();
  }catch(e){
    stopScannerAutoTorch();
    modal.hidden=true;
    setStatus('تعذر فتح الكاميرا. اسمح بالوصول إلى الكاميرا.','error');
  }
}
function closeScanner(){
  const modal=$('scannerModal');modal.hidden=true;
  if(scannerTimer)cancelAnimationFrame(scannerTimer);scannerTimer=null;
  stopScannerAutoTorch();
  if(scannerStream){
    const track=scannerStream.getVideoTracks?.()[0];
    if(track&&scannerTorchOn)track.applyConstraints({advanced:[{torch:false}]}).catch(()=>{});
    scannerStream.getTracks().forEach(t=>t.stop());scannerStream=null;
  }
  scannerTorchOn=false;scannerTorchSupported=false;
  const v=$('scannerVideo');if(v)v.srcObject=null;
  const badge=$('scannerTorchBadge');if(badge)badge.hidden=true;
}


async function autoDiscoverComputer(){
  const status=$('autoDiscoverStatus');
  if(status)status.textContent=connectionMode()==='cloud'
    ? 'جاري اختبار الخادم السحابي...'
    : 'جاري البحث عن كمبيوتر نقطة البيع...';
  const candidates=apiCandidates();
  for(const base of candidates){
    try{
      const normalized=normalizeApi(base);
      const r=await fetch(`${normalized}/health`,{method:'GET',cache:'no-store'});
      if(r.ok){
        const isCloud=connectionMode()==='cloud' || normalized===normalizeApi(configuredCloudApi());
        localStorage.setItem(isCloud?CLOUD_API_KEY:LOCAL_API_KEY,normalized);
        if(!isCloud)localStorage.setItem(CONNECTION_MODE_KEY,'auto');
        if(status)status.textContent=isCloud
          ? 'تم الاتصال بالخادم السحابي بنجاح.'
          : `تم العثور على الكمبيوتر — ${connectionLabel(normalized)}`;
        renderConnectionModes();
        await bootstrap(true,true);
        renderAll();
        return true;
      }
    }catch{}
  }
  if(status)status.textContent=connectionMode()==='cloud'
    ? 'تعذر الاتصال بالخادم السحابي. تحقق من اتصال الإنترنت وحالة الخدمة.'
    : 'لم يتم العثور على الكمبيوتر. تأكد أن الهاتف والكمبيوتر على نفس الشبكة وأن API يعمل.';
  return false;
}

function renderConnectionModes(){
  localStorage.setItem(CONNECTION_MODE_KEY,'cloud');
  localStorage.removeItem(LOCAL_API_KEY);
  localStorage.removeItem(WIFI_API_KEY);
  localStorage.removeItem(API_KEY);
  localStorage.removeItem(CLOUD_API_KEY);
  if(window.AndroidAuth?.setConnectionMode){try{window.AndroidAuth.setConnectionMode('cloud')}catch{}}
  document.querySelectorAll('.connectionModeBtn').forEach(b=>b.classList.toggle('active',b.dataset.connectionMode==='cloud'));
  if($('connectionModeLabel'))$('connectionModeLabel').textContent='الاتصال السحابي عبر Supabase فقط';
}
function initConnectionModes(){renderConnectionModes();}

function seedDemoPreviewData(){
  const now=new Date(),today=now.toISOString(),day=(n)=>new Date(now.getTime()-n*86400000).toISOString();
  const products=[
    {id:'dp1',name:'زيت المائدة 5 لتر',barcode:'613000100001',category:'مواد غذائية',category_id:'dc1',unit:'قارورة',unit_id:'du1',purchase_price:720,sale_price:850,current_stock:18,minimum_stock:5,active:true},
    {id:'dp2',name:'سكر أبيض 1 كغ',barcode:'613000100002',category:'مواد غذائية',category_id:'dc1',unit:'كيس',unit_id:'du2',purchase_price:95,sale_price:110,current_stock:42,minimum_stock:10,active:true},
    {id:'dp3',name:'قهوة مطحونة 250غ',barcode:'613000100003',category:'مشروبات',category_id:'dc2',unit:'علبة',unit_id:'du3',purchase_price:310,sale_price:390,current_stock:4,minimum_stock:8,active:true},
    {id:'dp4',name:'حليب طويل الأمد',barcode:'613000100004',category:'مشروبات',category_id:'dc2',unit:'علبة',unit_id:'du3',purchase_price:105,sale_price:125,current_stock:26,minimum_stock:8,active:true},
    {id:'dp5',name:'مناديل ورقية',barcode:'613000100005',category:'منظفات',category_id:'dc3',unit:'حزمة',unit_id:'du4',purchase_price:65,sale_price:85,current_stock:2,minimum_stock:6,active:true},
    {id:'dp6',name:'عجائن 500غ',barcode:'613000100006',category:'مواد غذائية',category_id:'dc1',unit:'كيس',unit_id:'du2',purchase_price:70,sale_price:90,current_stock:35,minimum_stock:10,active:true},
    {id:'dp7',name:'ماء معدني 1.5 لتر',barcode:'613000100007',category:'مشروبات',category_id:'dc2',unit:'قارورة',unit_id:'du1',purchase_price:35,sale_price:50,current_stock:60,minimum_stock:15,active:true},
    {id:'dp8',name:'صابون غسيل',barcode:'613000100008',category:'منظفات',category_id:'dc3',unit:'قطعة',unit_id:'du4',purchase_price:120,sale_price:155,current_stock:12,minimum_stock:5,active:true},
    {id:'dp9',name:'أرز 1 كغ',barcode:'613000100009',category:'مواد غذائية',category_id:'dc1',unit:'كيس',unit_id:'du2',purchase_price:140,sale_price:175,current_stock:22,minimum_stock:8,active:true},
    {id:'dp10',name:'شاي أخضر 200غ',barcode:'613000100010',category:'مشروبات',category_id:'dc2',unit:'علبة',unit_id:'du3',purchase_price:230,sale_price:285,current_stock:7,minimum_stock:8,active:true}
  ];
  const customers=[
    {id:'dcust1',name:'عميل تجريبي 01',phone:'0550000001',active:true},
    {id:'dcust2',name:'عميل تجريبي 02',phone:'0550000002',active:true},
    {id:'dcust3',name:'عميل تجريبي 03',phone:'0550000003',active:true},
    {id:'dcust4',name:'عميل تجريبي 04',phone:'0550000004',active:true},
    {id:'dcust5',name:'عميل تجريبي 05',phone:'0550000005',active:true},
    {id:'dcust6',name:'عميل تجريبي 06',phone:'0550000006',active:true},
    {id:'dcust7',name:'عميل تجريبي 07',phone:'0550000007',active:true},
    {id:'dcust8',name:'عميل تجريبي 08',phone:'0550000008',active:true},
    {id:'dcust9',name:'عميل تجريبي 09',phone:'0550000009',active:true},
    {id:'dcust10',name:'عميل تجريبي 10',phone:'0550000010',active:true}
  ];
  const sales=[];
  for(let n=0;n<24;n++){
    const customer=customers[n%customers.length],offset=(n*3)%30;
    const chosen=[products[(n+1)%products.length],products[(n+4)%products.length],products[(n+7)%products.length]];
    const items=chosen.map((p,j)=>{const quantity=1+((n+j*2)%5),price=p.sale_price;return {id:'dsi'+(n*3+j+1),product_id:p.id,name:p.name,product_name:p.name,quantity,price,line_total:quantity*price};});
    const total=items.reduce((sum,item)=>sum+item.line_total,0);
    const paid=n%4===0?Math.round(total*.55):n%7===0?Math.round(total*.8):total;
    sales.push({id:'ds'+(n+1),invoice_number:'INV-'+String(2048-n).padStart(4,'0'),customer_name:customer.name,customer_id:customer.id,total,paid,status:'completed',created_at:day(offset),items});
  }
  const debtors=customers.map(c=>({id:c.id,name:c.name,balance:sales.filter(s=>s.customer_id===c.id).reduce((sum,s)=>sum+Math.max(0,s.total-s.paid),0)})).filter(x=>x.balance>0);
  const expenses=Array.from({length:18},(_,n)=>({id:'de'+(n+1),description:['مصاريف نقل','فاتورة كهرباء','شراء أكياس','صيانة المحل','مصاريف متنوعة'][n%5],category:['نقل','فواتير','مشتريات','صيانة','عام'][n%5],amount:[800,1450,620,2300,450,980][n%6],created_at:day((n*2)%30)}));
  state={
    products,customers,sales,debtors,expenses,
    favorites:[],returns:[{id:'dr1',sale_id:'ds5',customer_id:'dcust5',amount:175,created_at:day(2),reason:'إرجاع تجريبي'}],
    customerPayments:debtors.slice(0,4).map((d,n)=>({id:'dcp'+(n+1),customer_id:d.id,customer_name:d.name,amount:300+(n*150),created_at:day(n),note:'تسديد تجريبي'})),
    inventoryMovements:Array.from({length:20},(_,n)=>({id:'dm'+(n+1),product_id:products[n%products.length].id,product_name:products[n%products.length].name,type:n%3===0?'IN':'OUT',quantity:1+(n%8),created_at:day(n%14),note:n%3===0?'توريد تجريبي':'حركة بيع تجريبية'})),
    permissions:[],cash:{id:'demo-cash',opening_balance:15000,current_balance:28650},user:{id:'demo-user',name:'مدير تجريبي',username:'demo',role:'مدير'},
    online:true,connection:'معاينة تجريبية',categories:[{id:'dc1',name:'مواد غذائية'},{id:'dc2',name:'مشروبات'},{id:'dc3',name:'منظفات'}],
    units:[{id:'du1',name:'قارورة',symbol:'لتر'},{id:'du2',name:'كيس',symbol:'كغ'},{id:'du3',name:'علبة',symbol:'حبة'},{id:'du4',name:'حزمة',symbol:'حزمة'}],
    settings:{store:{store_name:'محل تجريبي'}}
  };
  document.body.classList.add('demo-preview');
  // Keep preview data, but do not add fake phone status, demo banners, or demo labels.
  $('demoPreviewNotice')?.remove();
  document.querySelector('.demoStatusBar')?.remove();
  if($('shopNameLabel'))$('shopNameLabel').textContent='محل تجريبي';
  if($('userLabel'))$('userLabel').textContent='';
  if($('online'))$('online').hidden=true;
}

async function initMobile(){
  try{
    // Android owns authentication; token() reads the session from the native bridge.
    if(!token()){
      $('appView').hidden=true;
      if(window.AndroidAuth?.showNativeLogin){window.AndroidAuth.showNativeLogin();return;}
      throw new Error('يلزم تسجيل الدخول من شاشة Android.');
    }
    $('appView').hidden=false;
    // Render a usable first screen before any network request or asynchronous startup work.
    // Always start on the dashboard after opening the app or signing in; do not restore an old tab.
    if(history.replaceState)history.replaceState({screen:'homeScreen'},'',location.pathname+location.search);
    const requestedInitialScreen='homeScreen';
    const initialScreen=mobileModuleEnabledForScreen(requestedInitialScreen)?requestedInitialScreen:'homeScreen';
    document.querySelectorAll('.screen').forEach(screen=>{screen.hidden=screen.id!==initialScreen;});
    document.body.classList.toggle('nonHomeView',initialScreen!=='homeScreen');
    localStorage.setItem(CONNECTION_MODE_KEY,'cloud');
    localStorage.removeItem(LOCAL_API_KEY);
    localStorage.removeItem(WIFI_API_KEY);
    localStorage.removeItem(API_KEY);
    const cloud=configuredCloudApi();
    if(window.AndroidAuth?.setConnectionMode){try{window.AndroidAuth.setConnectionMode('cloud')}catch{}}
    activeApiBase=cloud;
    initConnectionModes();
    if(DEMO_MODE){state.online=true;state.connection='معاينة تجريبية';}
    else await recoverConnection('startup-cloud');
     // Keep free-text POS search multilingual. Barcode-only normalization stays on the barcode field;
     // scanned POS barcodes are normalized when the user submits the search with Enter.
     installScannerKeyNormalization();
    fixScannerInput('productBarcode');
    $('saleBtn').onclick=openPaymentModal;
    $('confirmSaleBtn').onclick=async()=>{closePaymentModal();await createSale()};
    $('closePaymentBtn').onclick=closePaymentModal;
    $('closeQuantityBtn').onclick=closeQuantityModal;
    $('saveQuantityBtn').onclick=saveQuantity;
    $('quantityInput').addEventListener('keydown',e=>{if(e.key==='Enter')saveQuantity();if(e.key==='Escape')closeQuantityModal()});
    $('newCustomerBtn').onclick=addCustomer;
    $('paymentBtn').onclick=payDebt;
    $('expenseBtn').onclick=addExpense;
    if($('expenseSearchMobile'))$('expenseSearchMobile').oninput=renderExpenses;
    if($('expenseFromMobile'))$('expenseFromMobile').onchange=renderExpenses;
    if($('expenseToMobile'))$('expenseToMobile').onchange=renderExpenses;
    if($('expenseResetMobile'))$('expenseResetMobile').onclick=()=>{['expenseSearchMobile','expenseFromMobile','expenseToMobile'].forEach(id=>{if($(id))$(id).value='';});renderExpenses();};
    if($('expenseExportMobile'))$('expenseExportMobile').onclick=exportExpensesMobile;
    if($('moreSalesBtn'))$('moreSalesBtn').onclick=()=>showScreen('salesManagementScreen');
    if($('moreReportsBtn'))$('moreReportsBtn').onclick=()=>{showScreen('homeScreen');renderReportPeriods();void loadReportsMobile()};
    if($('moreMovementsBtn'))$('moreMovementsBtn').onclick=()=>{showScreen('inventoryMovementsScreen');void loadInventoryMovementsMobile()};
    if($('refreshReportsBtn'))$('refreshReportsBtn').onclick=()=>void loadReportsMobile();
    if($('reportFrom'))$('reportFrom').onchange=e=>{reportFrom=e.target.value;reportPeriod='custom';renderReportPeriods()};
    if($('reportTo'))$('reportTo').onchange=e=>{reportTo=e.target.value;reportPeriod='custom';renderReportPeriods()};
    if($('applyReportRange'))$('applyReportRange').onclick=()=>void loadReportsMobile();
    if($('resetReportRange'))$('resetReportRange').onclick=()=>{reportFrom='';reportTo='';if($('reportFrom'))$('reportFrom').value='';if($('reportTo'))$('reportTo').value='';reportPeriod='today';renderReportPeriods();void loadReportsMobile()};
    if($('exportReportsMobile'))$('exportReportsMobile').onclick=exportMobileReports;
    if($('refreshMovementsBtn'))$('refreshMovementsBtn').onclick=()=>void loadInventoryMovementsMobile();
    if($('inventoryMovementsSearch'))$('inventoryMovementsSearch').oninput=renderInventoryMovementsMobile;
    if($('inventoryMovementsFrom'))$('inventoryMovementsFrom').onchange=renderInventoryMovementsMobile;
    if($('inventoryMovementsTo'))$('inventoryMovementsTo').onchange=renderInventoryMovementsMobile;
    if($('exportInventoryMovementsBtn'))$('exportInventoryMovementsBtn').onclick=exportInventoryMovementsMobile;
    if($('refreshInventoryHistoryBtn'))$('refreshInventoryHistoryBtn').onclick=()=>void loadInventoryHistoryMobile();
    if($('inventoryHistorySearch'))$('inventoryHistorySearch').oninput=()=>{inventoryHistoryPageMobile=1;renderInventoryHistoryMobile()};
    ['inventoryHistoryFrom','inventoryHistoryTo','inventoryHistoryType'].forEach(id=>{if($(id))$(id).onchange=()=>{inventoryHistoryPageMobile=1;renderInventoryHistoryMobile()}});
    $('productSearch').oninput=()=>renderProducts();
    $('inventorySearch').oninput=renderInventory;
    document.querySelectorAll('[data-inventory-filter]').forEach(b=>b.onclick=()=>{inventoryFilter=b.dataset.inventoryFilter||'all';renderInventory()});
    $('addProductBtn').onclick=()=>openProductForm();
    $('productSaveBtn').onclick=saveProduct;
    $('cancelProductBtn').onclick=resetProductForm;
    $('excelFile').onchange=()=>chooseExcel($('excelFile').files[0]);
    $('excelImportBtn').onclick=importExcel;
    if($('exportProductsBtn'))$('exportProductsBtn').onclick=exportProductsMobile;
    if($('printBarcodeLabelsBtn'))$('printBarcodeLabelsBtn').onclick=printBarcodeLabelsMobile;
    if($('exportLowStockBtn'))$('exportLowStockBtn').onclick=()=>exportStockAlertsMobile('low');
    if($('exportOutOfStockBtn'))$('exportOutOfStockBtn').onclick=()=>exportStockAlertsMobile('out');
    if($('refreshInventoryBtn'))$('refreshInventoryBtn').onclick=()=>void loadInventoryProductsMobile(false);
    $('customerSearch').oninput=renderCustomers;
    if($('refreshCustomersBtn'))$('refreshCustomersBtn').onclick=loadCustomerDirectoryMobile;
    document.querySelectorAll('[data-customer-status]').forEach(b=>b.onclick=()=>void setCustomerDirectoryMode(b.dataset.customerStatus));
    // On the Android POS app use the native CameraX + ZXing-C++ scanner.
    // Browser/PWA builds keep the existing WebView BarcodeDetector fallback.
    window.__nativeBarcodeResult = async value => {
      const v = String(value ?? '').trim();
      if (!v) return;
      if (barcodeScannerTarget === 'product') {
        const field=$('productBarcode');
        if(field){
          if(nativeInputValueSetter)nativeInputValueSetter.call(field,normalizeScannerValue(v));else field.value=normalizeScannerValue(v);
          field.dispatchEvent(new Event('input',{bubbles:true}));
          setStatus(`تم إدخال الباركود: ${normalizeScannerValue(v)}`,'ok',{action:true});
        }
        barcodeScannerTarget='pos';
        return;
      }
      const handled = await handleScannedValue(normalizeScannerValue(v) || v);
      if (!handled) setStatus(`الباركود: ${v} — لم يتم العثور على السلعة أو الفاتورة.`, 'error');
    };
    $('barcodeBtn').onclick=()=>{
      if(!can('products.view'))return setStatus('لا تملك صلاحية قراءة QR والباركود.','warn');
      barcodeScannerTarget='pos';
      if (window.AndroidAuth?.openBarcodeScanner) window.AndroidAuth.openBarcodeScanner();
      else openScanner();
    };
    $('productBarcodeScanBtn').onclick=()=>{
      if(!can('products.view'))return setStatus('لا تملك صلاحية قراءة QR والباركود.','warn');
      barcodeScannerTarget='product';
      if (window.AndroidAuth?.openBarcodeScanner) window.AndroidAuth.openBarcodeScanner();
      else openScanner();
    };
    $('clearCartBtn').onclick=clearCart;
    if($('cartTabs'))$('cartTabs').addEventListener('click',e=>{const b=e.target.closest('[data-cart-tab]');if(b)selectCart(Number(b.dataset.cartTab))});
    $('todayInvoicesBtn').onclick=openInvoiceList;
     if($('invoiceSearch')) $('invoiceSearch').oninput=renderSales;
    $('invoiceBackBtn').onclick=()=>showScreen('saleScreen');
    $('invoiceDetailBackBtn').onclick=()=>showScreen('todayInvoicesScreen');
    $('continueSaleBtn').onclick=()=>showScreen('saleScreen');
    $('closeScannerBtn').onclick=closeScanner;
    $('productSearch').addEventListener('keydown',async e=>{
      if(e.key!=='Enter')return;
      e.preventDefault();
      const input=e.currentTarget,v=input.value.trim();
      if(!v)return;
      const digits=normalizeScannerValue(v);
      const exact=digits?(state.products||[]).find(p=>[p.barcode,...(Array.isArray(p.barcodes)?p.barcodes:[])].filter(Boolean).some(code=>normalizeScannerValue(code)===digits)):null;
      if(exact){
        addToCart(exact.id);
        input.value='';renderProducts();input.focus();
        return;
      }
      if(/^\d{6,}$/.test(digits)&&/^\d{6,}$/.test(v.replace(/\s+/g,''))){
        setStatus('الباركود غير معروف. تحقق من الرقم أو أضف الباركود للسلعة.','error');
        input.select();return;
      }
      const first=getPosProductMatches(v)[0];
      if(first){
        addToCart(first.id);
        input.value='';renderProducts();input.focus();
      }else{
        setStatus('لا توجد سلعة مطابقة للبحث.','warn');
        renderProducts();input.select();
      }
    });

    if($('salesManagementSearch'))$('salesManagementSearch').oninput=renderSalesManagement;
    document.querySelectorAll('[data-sales-period]').forEach(b=>b.onclick=()=>{salesManagementPeriod=b.dataset.salesPeriod;document.querySelectorAll('[data-sales-period]').forEach(x=>x.classList.toggle('active',x===b));renderSalesManagement()});
    if($('refreshSalesManagementBtn'))$('refreshSalesManagementBtn').onclick=loadSalesManagement;
    if($('customerDetailBackBtn'))$('customerDetailBackBtn').onclick=()=>showScreen('customersScreen');
    if($('refreshCatalogBtn'))$('refreshCatalogBtn').onclick=loadCatalogMobile;
    if($('addCategoryBtn'))$('addCategoryBtn').onclick=()=>{const n=$('catalogCategoryName').value.trim();if(n)void catalogAction('/catalog/categories','POST',{name:n},'تمت إضافة التصنيف');$('catalogCategoryName').value=''};
    if($('addUnitBtn'))$('addUnitBtn').onclick=()=>{const n=$('catalogUnitName').value.trim();if(n)void catalogAction('/catalog/units','POST',{name:n,symbol:$('catalogUnitSymbol').value.trim()||null},'تمت إضافة الوحدة');$('catalogUnitName').value='';$('catalogUnitSymbol').value=''};
    if($('refreshSettingsBtn'))$('refreshSettingsBtn').onclick=loadSettingsMobile;
    if($('runMobileDiagnosticsBtn'))$('runMobileDiagnosticsBtn').onclick=runMobileDiagnostics;
    if($('requestDesktopBackupBtn'))$('requestDesktopBackupBtn').onclick=requestDesktopBackupMobile;
    if($('refreshDesktopBackupStatusBtn'))$('refreshDesktopBackupStatusBtn').onclick=refreshMobileBackupRequests;
    if($('approveCloudRekeyBtn'))$('approveCloudRekeyBtn').onclick=approveCloudInstallationRekey;
    if($('cloudRekeyCode'))$('cloudRekeyCode').oninput=e=>{e.target.value=String(e.target.value||'').replace(/\D/g,'').slice(0,8)};
    initMobileModuleVisibilityControls();
    if($('refreshConnectionBtn'))$('refreshConnectionBtn').onclick=()=>{renderConnectionModes();setStatus('تم تحديث إعدادات الاتصال.','ok',{action:true})};
    if($('notificationsBtn'))$('notificationsBtn').onclick=()=>openInAppNotifications();
    if($('closeNotificationsBtn'))$('closeNotificationsBtn').onclick=closeInAppNotifications;
    if($('notificationsPanel'))$('notificationsPanel').addEventListener('click',e=>{if(e.target===$('notificationsPanel'))closeInAppNotifications()});
    if($('markAllNotificationsReadBtn'))$('markAllNotificationsReadBtn').onclick=()=>{const rows=readInAppNotifications().map(x=>({...x,read:true}));writeInAppNotifications(rows);renderInAppNotifications()};
    // أحداث نشاط تجريبية للمعاينة فقط؛ لا تمثل عمليات حقيقية ولا تُرسل إلى الخادم.
    if(DEMO_MODE){
      [
        ['تم تسجيل عملية بيع جديدة','فاتورة رقم INV-2026-1048 — العميل: أحمد — المبلغ: 4,850 دج','demo:activity:sale-1048'],
        ['تم تعديل فاتورة','الفاتورة INV-2026-1042 — تم تحديث الكمية والسعر بواسطة المدير.','demo:activity:invoice-edit-1042'],
        ['تم تعديل منتج','تم تحديث سعر منتج "قهوة ممتازة" من 420 دج إلى 450 دج.','demo:activity:product-edit-coffee'],
        ['تمت إضافة كمية للمخزون','منتج "ماء معدني 1.5L" — إضافة 24 وحدة إلى المخزون.','demo:activity:stock-in-water'],
        ['تم تسجيل دفعة من عميل','العميل: محمد — تسديد 2,000 دج من رصيده.','demo:activity:customer-payment']
      ].forEach(([title,message,eventId])=>addInAppNotification(title,message,eventId));
    }
    updateNotificationBell();
    if($('enableNotificationsBtn'))$('enableNotificationsBtn').onclick=async()=>{
      try{
        if(window.AndroidAuth?.showNotification){
          localStorage.setItem(SALE_NOTIFICATIONS_KEY,'1');
          notifyNative('إشعارات البيع مفعّلة','ستصلك إشعارات المبيعات الجديدة أثناء تشغيل التطبيق.');
          setStatus('تم تفعيل إشعارات البيع.','ok',{action:true});
          return;
        }
        if('Notification' in window){
          if(Notification.permission==='default')await Notification.requestPermission();
          if(Notification.permission==='granted'){
            localStorage.setItem(SALE_NOTIFICATIONS_KEY,'1');
            new Notification('إشعارات البيع مفعّلة',{body:'ستصلك إشعارات المبيعات الجديدة أثناء تشغيل التطبيق.'});
            setStatus('تم تفعيل إشعارات البيع.','ok',{action:true});
          }else setStatus('لم يتم السماح بالإشعارات.','warn');
        }else setStatus('الإشعارات غير مدعومة في هذا المتصفح.','warn');
      }catch(e){setStatus(e.message||'تعذر تفعيل الإشعارات.','warn')}
    };
    if($('syncBtn'))$('syncBtn').onclick=async()=>{const b=$('syncBtn');b.classList.add('syncing');try{await syncNow()}finally{b.classList.remove('syncing')}};
    if($('lockAppBtn'))$('lockAppBtn').onclick=()=>{
      if(window.AndroidAuth?.lockApp?.()===false)setStatus('تعذر قفل التطبيق الآن.','warn');
    };
    if($('saveSettingsBtn'))$('saveSettingsBtn').onclick=saveSettingsMobile;
    if($('saveStagnantBtn'))$('saveStagnantBtn').onclick=saveStagnantMobile;
    if($('refreshUsersBtn'))$('refreshUsersBtn').onclick=loadUsersMobile;
    if($('refreshPermissionsBtn'))$('refreshPermissionsBtn').onclick=loadPermissionsMobile;
    if($('permissionUserSelect'))$('permissionUserSelect').onchange=()=>{selectedPermissionUserId=String($('permissionUserSelect').value||'');renderPermissionsMobile()};
    if($('permissionsList'))$('permissionsList').addEventListener('change',event=>{if(event.target?.matches('[data-permission-code]')){const row=permissionUsers.find(u=>String(u.id)===String(selectedPermissionUserId));if(row){const values=new Set((row.permissions||[]).map(String));if(event.target.checked)values.add(event.target.dataset.permissionCode);else values.delete(event.target.dataset.permissionCode);row.permissions=[...values];renderPermissionsMobile();}}});
    if($('savePermissionsBtn'))$('savePermissionsBtn').onclick=savePermissionsMobile;
    if($('usersSearch'))$('usersSearch').oninput=()=>{mobileUsersPage=1;renderUsersMobile()};
    if($('usersRoleFilter'))$('usersRoleFilter').onchange=()=>{mobileUsersPage=1;renderUsersMobile()};
    if($('usersStatusFilter'))$('usersStatusFilter').onchange=()=>{mobileUsersPage=1;renderUsersMobile()};
    if($('userPassword'))$('userPassword').oninput=e=>{e.target.value=String(e.target.value||'').replace(/[^0-9]/g,'').slice(0,6)};
    if($('saveUserBtn'))$('saveUserBtn').onclick=saveUserMobile;
    if($('cancelUserEditBtn'))$('cancelUserEditBtn').onclick=()=>{editingUserId=null;$('userName').value='';$('userUsername').value='';$('userPassword').value='';$('saveUserBtn').textContent='إضافة مستخدم';$('cancelUserEditBtn').hidden=true};

    if($('logoutBtn')) $('logoutBtn').onclick=async()=>{
      if(window.AndroidAuth?.logout){
        let localPending;
        try{localPending=await all('queue')}
        catch{
          setStatus('تعذر التحقق من عمليات المزامنة؛ لم نسجل الخروج ولم نحذف بياناتك.','warn');
          return;
        }
        let nativePending=0;
        try{nativePending=Number(JSON.parse(window.AndroidAuth.getRelaySyncStatus?.()||'{}').queuedEvents)||0}catch{}
        if(localPending.length||nativePending>0){
          try{await syncQueue(true)}catch{}
          try{window.AndroidAuth.runRelaySyncNow?.()}catch{}
          setStatus('توجد تغييرات لم تكتمل مزامنتها. بياناتك محفوظة؛ أعد تسجيل الخروج بعد اكتمال المزامنة.','warn');
          return;
        }
        // Logout ends the session only. Keep IndexedDB and its Keystore key:
        // cached business data must remain available offline after logout.
        const loggedOut=window.AndroidAuth.logout();
        if(loggedOut===false){
          setStatus('تعذر تسجيل الخروج حالياً؛ بياناتك محفوظة. حاول مرة أخرى بعد اكتمال المزامنة.','warn');
          return;
        }
        localStorage.removeItem(TOKEN_KEY);
        return;
      }
      localStorage.removeItem(TOKEN_KEY);
      location.reload();
    };
    // إصلاح 1: navigator.onLine هو مجرد مؤشر لحالة واجهة الشبكة على الهاتف، وليس دليلًا
    // على أن كمبيوتر البازار متاح. أي حدث online/offline من WebView هو مجرد إشارة لإعادة
    // فحص الخادم الحقيقي عبر /api/health — الحكم النهائي دائمًا هو نتيجة هذا الفحص.
    window.addEventListener('online',async()=>{
  const reachable=await recoverConnection('browser-online');
  if(reachable){
    renderOnline();
    setStatus('عاد الاتصال بالخادم. جارٍ المزامنة…','ok');
    await syncQueue(true);
    await bootstrap(false,true);
  }
  // If the Windows API is still unavailable, the cached relay token can
  // send supported creates and receive remote events independently.
  await syncQueue(true);
  await pullRelayInbox();
  renderAll()
});
    window.addEventListener('offline',()=>{
  // Ignore navigator.onLine: the hotspot can have no Internet while the
  // Bazaar PC/API remains reachable over the local network.
});
    if(token()){
      $('appView').hidden=false;
      try{
        if(connectionMode()==='cloud'){
          state.online=true;
          state.connection='سحابي';
        }
      }catch{}
      showScreen('homeScreen',false);
      // A cache read problem must not stop the cloud refresh below.
      await loadLocal().catch(error=>console.warn('[BAZAAR-CACHE] Local load failed:',error?.message||error));
      if(DEMO_MODE){seedDemoPreviewData();showScreen('homeScreen',false);renderAll();}
      else {
      renderAll();
      if(!(state.products||[]).length)setStatus('جارٍ تحميل البيانات…','ok');
      await bootstrap(); renderAll(); await pullRelayInbox(); await loadShopHeader();
      // Background refreshes use the cloud snapshot delta (changed rows only).
      // A complete snapshot is requested by bootstrap only for initial/recovery sync.
      let lastCloudDeltaCheckAt=Date.now();
      let lastRelayPullAt=0;
      setInterval(async()=>{
        if(!document.hidden && token()){
          try{
            if(connectionMode()==='auto') await recoverConnection('periodic-route-check');
            const pending=(await all('queue')).length;
            if(pending>0)await syncQueue(true);
            const refreshDue=Date.now()-lastCloudDeltaCheckAt>=1000;
            // Pending operations must not freeze the data: the merge keeps them.
            if(refreshDue){
              const refreshed=await bootstrap(true,true);
              if(refreshed){
                await refreshActiveScreenMobile();
                console.info('[BAZAAR-SYNC-MONITOR]',JSON.stringify({device:'phone',stage:'screen_refreshed',at:new Date().toISOString()}));
              }
              // After a failure wait longer before trying again.
              lastCloudDeltaCheckAt=Date.now()+(refreshed===null?5000:0);
            }
            // Customer/product changes arrive through the snapshot delta above;
            // keep relay inbox polling separate for queued device events.
            if(Date.now()-lastRelayPullAt>=5000){
              await pullRelayInbox();
              lastRelayPullAt=Date.now();
            }
            if($('paymentModal')?.hidden!==false) renderAll();
            else populateSelectors();
          }catch{}
        }
      },1000);
      document.addEventListener('visibilitychange',async()=>{
        if(!document.hidden && token()){
          try{
            if(connectionMode()==='auto') await recoverConnection('visibility-route-check');
            await bootstrap(true,true);
            await pullRelayInbox();
            await refreshActiveScreenMobile();
            if($('paymentModal')?.hidden!==false) renderAll();
            else populateSelectors();
          }catch{}
        }
      });
      window.addEventListener('focus',async()=>{
        if(token()){
          try{
            if(connectionMode()==='auto') await recoverConnection('focus-route-check');
            await bootstrap(true,true);
            await refreshActiveScreenMobile();
            if($('paymentModal')?.hidden!==false) renderAll();
            else populateSelectors();
          }catch{}
        }
      });
      }
    }
    else {
      // If the native session expires during startup, return to Android's login activity.
      if(window.AndroidAuth?.showNativeLogin)window.AndroidAuth.showNativeLogin();
      return;
    }
    if(token()) setStatus('تم تسجيل الدخول. جارٍ تحميل البيانات…','ok');
  }catch(e){
    console.error('[BAZAAR-STARTUP] Application initialization failed:',e);
    $('appView').hidden=false;
    const home=$('homeScreen');
    if(home)home.hidden=false;
    setStatus(`تعذر إكمال تشغيل التطبيق: ${e?.message||e}`,'error');
  }
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initMobile);else initMobile();

(function(){
  const open=()=>{const d=document.getElementById('moreDrawer');if(d)d.hidden=false};
  const close=()=>{const d=document.getElementById('moreDrawer');if(d)d.hidden=true};
  document.addEventListener('click',e=>{
    const b=e.target.closest('#moreMenuBtn');
    if(b){e.preventDefault();open();return;}
    if(e.target.closest('#closeMoreDrawer')||e.target.closest('#moreDrawerBackdrop')){e.preventDefault();close();return;}

    const item=e.target.closest('[data-more-action]');
    if(item){
      e.preventDefault();
      const action=item.dataset.moreAction;
      close();
      if(typeof showScreen==='function'){
        if(action==='sales') showScreen('salesManagementScreen');
        else if(action==='expenses') showScreen('moreScreen');
        else if(action==='reports'){showScreen('homeScreen');renderReportPeriods();void loadReportsMobile();}
        else if(action==='movements'){showScreen('inventoryMovementsScreen');void loadInventoryMovementsMobile();}
        else if(action==='history'){showScreen('inventoryHistoryScreen');void loadInventoryHistoryMobile();}
        else if(action==='excel'){showScreen('inventoryScreen');$('excelFile')?.click();}
        else if(action==='inventory') showScreen('inventoryScreen');
        else if(action==='customers') showScreen('customersScreen');
        else if(action==='catalog') showScreen('catalogScreen');
        else if(action==='settings') showScreen('settingsScreen');
        else if(action==='users') showScreen('usersScreen');
      }
      return;
    }

    if(e.target.closest('#moreSyncBtn')){
      e.preventDefault();close();
      if(typeof syncNow==='function') void syncNow();
      return;
    }

    if(e.target.closest('#moreLogoutBtn')){
      e.preventDefault();close();
      // Route every logout entry point through the same safe native handler.
      $('logoutBtn')?.click();
      return;
    }
  });
})();


document.addEventListener('click',e=>{
  const b=e.target.closest('#homeInvoicesBtn');
  if(!b)return;
  e.preventDefault();
  if(typeof openInvoiceList==='function') openInvoiceList();
});

document.addEventListener('click',e=>{
  const f=e.target.closest('.invoiceFilter');
  if(!f)return;
  invoiceFilterMode=f.dataset.invoiceFilter||'all';
  document.querySelectorAll('.invoiceFilter').forEach(x=>x.classList.toggle('active',x===f));
  renderSales();
});


document.addEventListener('click',e=>{
  const b=e.target.closest('#moreSalesBtn');
  if(!b)return;
  e.preventDefault();
  if(typeof openInvoiceList==='function') openInvoiceList();
});

document.addEventListener('change',e=>{const t=e.target;if(t?.dataset?.permissionCode){permissionMap[permissionRole]??={};permissionMap[permissionRole][t.dataset.permissionCode]=!!t.checked;renderPermissionsMobile();}});
document.addEventListener('input',e=>{if(e.target.id==='stocktakeSearch')renderStocktakeMobile();if(e.target.id==='supplierSearch')renderSuppliersMobile();if(e.target.id==='supplierLedgerSearch')renderSupplierLedgerMobile();});
document.addEventListener('change',e=>{
 if(e.target?.id==='stocktakePeriod'){renderStocktakeRange();}
 if(e.target?.id==='stocktakeFrom'||e.target?.id==='stocktakeTo'){renderStocktakeRange();}
 if(e.target?.id==='supplierBalanceFilter')renderSuppliersMobile();
});

