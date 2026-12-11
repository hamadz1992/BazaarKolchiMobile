import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../app/src/main/assets/mobile/mobile.js', import.meta.url), 'utf8');

test('WebView uses the native Android login only and has no secondary login form', async () => {
  assert.match(source, /if\(!token\(\)\)[\s\S]*?window\.AndroidAuth\?\.showNativeLogin/);
  assert.doesNotMatch(source, /\$\('loginBtn'\)\)\$\('loginBtn'\)\.onclick=login/);
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /id="loginView"|id="loginBtn"|id="loginStatus"/);
  assert.match(activity, /fun showNativeLogin\(\)[\s\S]*?showLogin\(\)/);
});

test('cloud-only startup does not reference an undefined native startup mode', () => {
  assert.doesNotMatch(source, /nativeStartupMode/);
  assert.doesNotMatch(source, /startupCloudMode/);
});

test('mobile renders its home screen before awaiting cloud startup recovery', () => {
  const init = source.slice(source.indexOf('async function initMobile(){'));
  assert.ok(init.indexOf("homeScreen") < init.indexOf("await recoverConnection('startup-cloud')"));
  assert.match(init, /document\.querySelectorAll\('\.screen'\)\.forEach\(screen=>\{screen\.hidden=screen\.id!==initialScreen;\}\)/);
  assert.match(init, /catch\(e\)\{[\s\S]*?\$\('appView'\)\.hidden=false;[\s\S]*?home\.hidden=false/);
});

test('Android recognizes all category and unit relay event variants', () => {
  assert.match(source, /type\.startsWith\('category\.'\)\|\|type\.startsWith\('unit\.'\)/);
  assert.match(source, /const allowed=\[kind\+'\.created',kind\+'\.updated',kind\+'\.deactivated'\]/);
});

test('catalog cache mutation and inbox acknowledgement share one IndexedDB transaction', () => {
  assert.match(source, /const RELAY_APPLIER_STORES=\[[^\]]*'catalog'/);
  assert.match(source, /if\(patch\.kind==='catalog'\)[\s\S]*?catalogStore\.put\([\s\S]*?applyStatus:'applied'/);
  assert.match(source, /if\(patch\.row\.active===false\)[\s\S]*?rows\.splice\(index,1\)/);
});

test('visible catalog screens and product selectors refresh after relay apply', () => {
  assert.match(source, /await loadCatalogMobile\(\)\.catch\(\(\)=>\{\}\);[\s\S]*?await loadCatalogs\(\)\.catch\(\(\)=>\{\}\);/);
});

test('Android parses revisioned sale update snapshots and applies verified after-ledger state with before-state and stock checks', () => {
  assert.match(source, /if\(type==='sale\.updated'\)[\s\S]*?kind:'sale-update'/);
  assert.match(source, /if\(patch\.kind==='sale-update'\)[\s\S]*?before-snapshot/);
  assert.match(source, /sync_revision_no:Number\(revision\.revisionNo\)/);
  assert.match(source, /stock\+delta<0/);
  assert.match(source, /relaySaleDebtContribution/);
  assert.match(source, /payment rows do not reconcile with the paid amount/);
  assert.match(source, /replace allocations from the authoritative after-ledger snapshot/);
  assert.match(source, /Sale revision contains an invalid or duplicate customer ledger allocation/);
  assert.match(source, /customerLedger\.allocations\.length>20000/);
  assert.match(source, /after-customer ledger omitted or introduced unrelated customer payments/);
  assert.match(source, /Sale revision allocates more than the outstanding customer debt/);
  assert.match(source, /for\(const row of currentLedgerPayments\)customerPaymentsStore\.delete/);
});
test('sale.created persists stable payment rows and their allocation metadata', () => {
  assert.match(source, /paymentRows=payload\.payments,paymentAllocations=payload\.paymentAllocations/);
  assert.match(source, /salesStore\.put\(\{\.\.\.sale,items:patch\.items,payments:patch\.paymentRows\|\|\[\]\}\)/);
  assert.match(source, /allocations:paymentAllocations\.filter/);
});

test('mobile relay preserves sequence order by stopping at the first unresolved event', () => {
  assert.match(source, /filter\(row=>row\.applyStatus==='pending'\|\|row\.applyStatus==='blocked'\|\|row\.applyStatus==='conflict'\)/);
  assert.match(source, /async function applyPendingRelayInbox\(limit=100\)\{[\s\S]*?for\(const row of rows\)\{[\s\S]*?const outcome=await applyOneRelayInboxEvent\(row\);[\s\S]*?if\(outcome==='applied'\)applied\+\+;[\s\S]*?else\{[\s\S]*?conflicts\+\+;[\s\S]*?break;[\s\S]*?\}/);
});

test('relay cursor persistence retains the store identity for subsequent pull validation', () => {
  assert.match(source, /put\('meta',\{id:RELAY_CURSOR_META_ID,sequence:nextCursor,storeId:String\(auth\.storeId\),updatedAt:new Date\(\)\.toISOString\(\)\}\)/);
});

test('Android connection routing is Supabase Cloud only with no LAN discovery or manual endpoints', () => {
  assert.match(source, /SUPABASE_RELAY_API_BASE='https:\/\/sfkexloenuyjkofkrktl\.supabase\.co\/functions\/v1\/mobile-sync-relay\/api'/);
  assert.match(source, /const connectionMode=\(\)=>'cloud'/);
  assert.match(source, /const apiCandidates=\(\)=>uniqueCandidates\(\[configuredCloudApi\(\)\]\)/);
  assert.match(source, /service==='bazaar-cloud'/);
  assert.doesNotMatch(source, /configuredLocalApi|configuredWifiApi|discoverComputer\(|nativeDiscoverComputer|currentHostApi|currentOriginApi/);
});

test('Android connection screen exposes only Supabase Cloud and removes Wi-Fi permissions', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const manifest = await readFile(new URL('../app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  const connectionScreen = html.slice(html.indexOf('<section id="connectionScreen"'), html.indexOf('<section id="settingsScreen"'));
  assert.match(connectionScreen, /الاتصال السحابي عبر Supabase فقط/);
  assert.doesNotMatch(connectionScreen, /data-connection-mode="(auto|local|wifi)"|localApiInput|wifiApiInput|discoverComputerBtn|autoDiscoverBtn/);
  assert.doesNotMatch(manifest, /NEARBY_WIFI_DEVICES|ACCESS_WIFI_STATE|CHANGE_WIFI_MULTICAST_STATE/);
  assert.match(activity, /putString\(CONNECTION_MODE_KEY, "cloud"\)/);
  assert.match(activity, /if \(mode != "cloud"\) return/);
});


test('offline product and customer creates keep a stable UUID across local cache and server sync', () => {
  assert.match(source, /const payload=\{\s*id:productEditId\|\|uid\(\),name,barcode:/);
  assert.match(source, /const temp=\{\.\.\.payload,current_stock:payload\.stock/);
  assert.match(source, /const payload=\{id:uid\(\),name,phone,address:null,note:null\};[\s\S]*?const localId=payload\.id;/);
});


test('Cloud mode never sends desktop REST /api/sync requests to the Supabase relay endpoint', () => {
  assert.match(source, /const cloudRoute=connectionMode\(\)==='cloud' \|\|[\s\S]*?normalizeApi\(activeApiBase\)===normalizeApi\(configuredCloudApi\(\)\)/);
  assert.match(source, /if\(activeApiBase && !cloudRoute\)[\s\S]*?api\('\/sync'/);
  assert.match(source, /if\(!applied\)[\s\S]*?appendRelayQueueRow\(row\)/);
});

test('offline product and customer queue rows append typed events to Supabase relay', () => {
  assert.match(source, /function relayEventForQueueRow\(row,auth\)/);
  assert.match(source, /eventType=row\.entityType==='customer_update'\?'customer\.updated':'customer\.created';entityType='customer'/);
  assert.match(source, /eventType=row\.entityType==='product_update'\?'product\.updated':'product\.created';entityType='product'/);
  assert.match(source, /eventType=row\.entityType==='customer_update'\?'customer\.updated':'customer\.created'/);
  assert.match(source, /eventType=row\.entityType==='product_update'\?'product\.updated':'product\.created'/);
  assert.match(source, /'product_update'/);
  assert.match(source, /'customer_update'/);
  assert.match(source, /body:JSON\.stringify\(\{action:'append',event\}\)/);
  assert.match(source, /async function syncQueue\(silent=false\)\{[\s\S]*?appendRelayQueueRow\(row\)/);
  assert.match(source, /if\(pending>0\)await syncQueue\(true\)/);
});

test('relay product creates carry a stable opening-stock movement identifier', () => {
  assert.match(source, /openingStockMovementId:productEditId\?null:\(Number\(\$\('productStock'\)\.value\|\|0\)>0\?uid\(\):null\)/);
  assert.match(source, /eventPayload\.openingStockMovement=\{id:movementId,quantity:stock,type:'OPENING'/);
});


test('mobile-generated identifiers remain UUID-compatible on WebViews without randomUUID', () => {
  assert.match(source, /const uid=\(\)=>crypto\.randomUUID\?crypto\.randomUUID\(\):'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'/);
});


test('manual sync reports successful cloud queue delivery while Windows is unreachable', () => {
  assert.match(source, /const sent=await syncQueue\(true\);[\s\S]*?if\(received\|\|sent\)/);
  assert.match(source, /تم إرسال العمليات المتاحة إلى السحابة/);
});


test('bootstrap prefetches a relay token while Windows is reachable even without an inbound cursor', () => {
  assert.match(source, /if\(activeApiBase\)await getRelayToken\(\)\.catch\(/);
  assert.match(source, /Outbound offline creates can then be appended even if a complete inbound/);
});


test('product-created relay snapshots preserve opening stock history on other phones', () => {
  assert.match(source, /openingStockMovement=\{\.\.\.movement,id:String\(movement\.id\),product_id:String\(row\.id\),type:'OPENING',quantity\}/);
  assert.match(source, /movementStore\.put\(\{\.\.\.movement,appliedAt:new Date\(\)\.toISOString\(\)\}\)/);
  assert.match(source, /Opening stock movement ID already exists with different data/);
});

test('offline sales are emitted only with stable sale, sale-item and payment identifiers', () => {
  assert.match(source, /eventType='sale\.created';entityType='sale';entityId=saleId/);
  assert.match(source, /saleItemId:String\(item\.saleItemId\)/);
  assert.match(source, /generatedCustomerPayments:\[\],paymentAllocations:\[\]/);
  assert.match(source, /paymentRows\.reduce\(\(sum,payment\)=>sum\+payment\.amount,0\)/);
  assert.match(source, /payload\.invoiceNumber='M-'/);
  assert.match(source, /payload\.items=payload\.items\.map\(item=>\(\{\.\.\.item,saleItemId:uid\(\)\}\)\)/);
});

test('customer debt payments retain stable IDs and use the inbound-compatible relay contract', () => {
  assert.match(source, /eventType='customer_payment\.created';entityType='customer_payment'/);
  assert.match(source, /payment:\{id:String\(payment\.id\),amount:Number\(payment\.amount\)/);
  assert.match(source, /payment:\{id:uid\(\),amount,note:/);
});

test('Android uses one network sender: WebView enqueues natively and waits for WorkManager acknowledgement', () => {
  assert.match(source, /if\(window\.AndroidAuth\?\.enqueueRelayEvent\)\{[\s\S]*?accepted=window\.AndroidAuth\.enqueueRelayEvent\(JSON\.stringify\(event\)\)===true[\s\S]*?return false;[\s\S]*?const response=await fetch\(auth\.relayUrl/);
  assert.match(source, /تعذر حفظ العملية في طابور المزامنة الآمن/);
  assert.match(source, /async function applyNativeRelayAcknowledgements\(\)[\s\S]*?await del\('queue',row\.id\)/);
});

test('native WorkManager outbox persists events and acknowledges only confirmed relay appends', async () => {
  const { readFile } = await import('node:fs/promises');
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  assert.match(worker, /KEY_QUEUE/);
  assert.match(worker, /confirmed\.optString\("operation_id"\) != operationId/);
  assert.match(worker, /Result\.retry\(\)/);
  assert.match(activity, /enqueueRelayEvent\(eventJson: String\)/);
  assert.match(activity, /saveRelayCredentials\(token: String/);
  assert.match(activity, /enqueueUniquePeriodicWork\("bazaar-relay-sync-periodic"/);
  assert.match(activity, /enqueueUniqueWork\("bazaar-relay-sync-now", ExistingWorkPolicy\.APPEND_OR_REPLACE/);
  assert.match(activity, /scheduleRelaySync\(\)\s*\/\/ Drain any durable outbox entries[\s\S]*?scheduleRelaySync\(true\)/);
});

test('mobile sync CI does not assemble or upload an APK', async () => {
  const { readFile } = await import('node:fs/promises');
  const workflow = await readFile(new URL('../.github/workflows/mobile-sync-ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /testDebugUnitTest/);
  assert.doesNotMatch(workflow, /assembleDebug|upload-artifact|app-debug\.apk/);
});

test('offline returns are queued only for cloud-confirmed sales and use the Windows return contract', () => {
  assert.match(source, /if\(!sale\?\.cloud_relayed\|\|!ret\?\.id\|\|!saleId\|\|!items\.length\)return null/);
  assert.match(source, /eventType='return\.created';entityType='return'/);
  assert.match(source, /discountFactor=subtotal>0\?Math\.max\(0,Math\.min\(1,saleTotal\/subtotal\)\):0/);
  assert.match(source, /enqueue\('return',\{saleId:String\(full\.id\),return:ret,items:returnItems\}\)/);
});

test('background relay inbox is not enabled until a coordinated snapshot cursor exists', async () => {
  const { readFile } = await import('node:fs/promises');
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  assert.match(worker, /prefs\.getBoolean\(KEY_BOOTSTRAP_READY, false\)/);
  assert.match(worker, /putString\(KEY_INBOX, existing\.toString\(\)\)/);
  assert.match(activity, /acknowledgeRelayInbox\(sequence: Long\)/);
  assert.match(activity, /KEY_BOOTSTRAP_READY, true/);
});

test('local relay queue events are rebound to the authenticated device identity', () => {
  assert.match(source, /const authenticatedDeviceId=String\(auth\.deviceId\)/);
  assert.match(source, /lastRelayQueueInvalidReason='device_id_rebound'/);
  assert.doesNotMatch(source, /if\(String\(row\.deviceId\)!==String\(auth\.deviceId\)\)return invalid\('device_mismatch'\)/);
  assert.match(source, /device_id:String\(auth\.deviceId\)/);
});

test('mobile JavaScript parses without syntax errors', () => {
  assert.doesNotThrow(() => new Script(source));
});

test('background worker removes acknowledged events one at a time without restoring prior queue entries', async () => {
  const { readFile } = await import('node:fs/promises');
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  assert.match(worker, /var queue = try \{ JSONArray\(prefs\.getString\(KEY_QUEUE, "\[\]"\)\)/);
  assert.match(worker, /while \(queue\.length\(\) > 0\)/);
  assert.match(worker, /queue = remaining[\s\S]*?putString\(KEY_QUEUE, queue\.toString\(\)\)/);
  assert.match(worker, /Result\.retry\(\)/);
});

test('offline relay refuses customer overpayments and guest debt without a customer ledger', () => {
  assert.match(source, /\(!payload\.customerId&&paid<total\)\|\|\(payload\.customerId&&paid>total\)/);
});

test('product and customer edits are queued locally for Supabase relay instead of requiring Windows', () => {
  assert.match(source, /enqueue\('product_update',payload\)/);
  assert.match(source, /enqueue\('customer_update',\{id:String\(id\),\.\.\.payload\}\)/);
  assert.match(source, /if\(route==='\/customers\/debts'\)return Array\.isArray\(state\.debtors\)/);
});

test('bootstrap snapshots preserve pending local product and customer edits until relay confirmation', () => {
  assert.ok(source.includes('async function mergeBootstrapWithPendingLocalRows(data)'));
  assert.ok(source.includes('row.local_pending===true||row.relay_pending===true'));
  assert.ok(source.includes('const mergedData=await mergeBootstrapWithPendingLocalRows(data);'));
  assert.ok(source.includes('state={...state,...mergedData};'));
  assert.ok(source.includes('await cacheBootstrapData(mergedData)'));
});

test('confirmed relay entity snapshots clear local pending markers', () => {
  assert.ok(source.includes('local_pending:false,relay_pending:false'));
});

test('native acknowledgements retain edited product and customer rows until Windows confirms them', () => {
  assert.match(source, /row\.entityType==='product_update'\|\|row\.entityType==='customer_update'[\s\S]*?relay_pending:false,local_pending:true/);
});

test('bootstrap clears pending markers only when the Windows row is at least as recent', () => {
  assert.ok(source.includes('function bootstrapRowIsNewerOrEqual(serverRow,localRow)'));
  assert.ok(source.includes('function bootstrapRowMatchesPendingEdit(store,serverRow,localRow)'));
  assert.match(source, /if\(bootstrapRowIsNewerOrEqual\(serverRow,local\)\|\|bootstrapRowMatchesPendingEdit\(store,serverRow,local\)\)[\s\S]*?delete confirmed\.local_pending[\s\S]*?return \{\.\.\.serverRow,\.\.\.local\}/);
});


test('foreground Android relay sync polls every 5 seconds and refreshes full snapshots every 30 seconds', () => {
  assert.match(source, /setInterval\(async\(\)=>\{[\s\S]*?lastFullSnapshotAt>=30000/);
  assert.match(source, /lastRelayPullAt>=5000/);
  assert.match(source, /\},2000\)/);
});


test('native relay worker records safe delivery diagnostics without persisting tokens or event payloads', async () => {
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  assert.match(worker, /record\("credentials_missing"\)/);
  assert.match(worker, /record\("append_http_error", status\)/);
  assert.match(worker, /record\("append_ack_mismatch", status\)/);
  assert.match(worker, /record\("append_acknowledged", status/);
  assert.match(activity, /fun getRelaySyncStatus\(\): String/);
  assert.match(activity, /fun runRelaySyncNow\(\)/);
  assert.doesNotMatch(worker, /putString\([^\n]*(?:token|payload|Authorization)/i);
});

test('manual cloud sync displays native relay queue and HTTP diagnostics instead of claiming unverified delivery', () => {
  assert.match(source, /function nativeRelayDiagnosticSuffix\(\)/);
  assert.match(source, /getRelaySyncStatus/);
  assert.match(source, /runRelaySyncNow/);
  assert.match(source, /lastRelayQueueRows=rows\.length/);
  assert.match(source, /lastRelayQueueDiagnostic='auth_missing'/);
  assert.match(source, /Local queue:/);
  assert.match(source, /اكتملت محاولة المزامنة السحابية/);
});


test('Android module visibility preferences are device-local and hide only selected mobile navigation entries', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../app/src/main/assets/mobile/mobile.css', import.meta.url), 'utf8');
  assert.match(css, /\.homeModuleCard\[hidden\],\.moduleCard\[hidden\]\{display:none!important\}/);
  assert.match(source, /MOBILE_MODULE_VISIBILITY_KEY='bazaar_mobile_module_visibility_v1'/);
  assert.match(source, /MOBILE_MODULE_DEFAULTS=Object\.freeze\(\{backup:true,movements:true,print:true\}\)/);
  assert.match(source, /localStorage\.setItem\(MOBILE_MODULE_VISIBILITY_KEY,JSON\.stringify\(clean\)\)/);
  assert.match(source, /function mobileModuleEnabledForScreen\(screenId\)/);
  assert.match(source, /if\(!mobileModuleEnabledForScreen\(id\)\)\{id='homeScreen'/);
  assert.match(source, /const initialScreen=mobileModuleEnabledForScreen\(requestedInitialScreen\)\?requestedInitialScreen:'homeScreen'/);
  assert.match(source, /document\.querySelectorAll\('\[data-tab="'\+screenId\+'"\]'\)/);
  assert.match(source, /movementButton\.closest\('\.moduleCard'\)/);
  assert.match(source, /initMobileModuleVisibilityControls\(\)/);
  assert.match(html, /id="showBackupModule"/);
  assert.match(html, /id="showMovementsModule"/);
  assert.match(html, /id="showPrintModule"/);
  assert.match(html, /id="resetMobileModulesBtn"/);
  assert.match(html, /id="backupScreen"/);
  assert.match(html, /id="inventoryMovementsScreen"/);
  assert.match(html, /id="printScreen"/);
});


test('Android offers two persistent device-local UI designs without changing business data', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../app/src/main/assets/mobile/mobile.css', import.meta.url), 'utf8');
  assert.match(source, /MOBILE_UI_DESIGN_KEY='bazaar_mobile_ui_design_v1'/);
  assert.match(source, /function applyMobileUiDesign\(design\)/);
  assert.match(source, /document\.documentElement\.dataset\.uiDesign=selected/);
  assert.match(source, /localStorage\.setItem\(MOBILE_UI_DESIGN_KEY,selected\)/);
  assert.match(source, /initMobileUiDesignControls\(\)/);
  assert.match(html, /id="uiDesignProfessional"/);
  assert.match(html, /id="uiDesignSimple"/);
  assert.match(css, /:root\[data-ui-design="professional"\]/);
  assert.match(css, /:root\[data-ui-design="simple"\]/);
});


test('Android dashboard redesign preserves screen routing and exposes five primary destinations', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../app/src/main/assets/mobile/mobile.css', import.meta.url), 'utf8');
  const nav = html.match(/<nav class="bottomNav"[\s\S]*?<\/nav>/)?.[0] || '';
  assert.doesNotMatch(html, /class="dashboardHero"|لوحة التحكم|مرحباً بك|نظرة سريعة على نشاط محلك|class="heroMark"/);
  assert.doesNotMatch(html, /ملخص اليوم|أداء المحل|class="dashboardSectionHeading"/);
  assert.match(nav, /data-tab="homeScreen"/);
  assert.match(nav, /data-tab="saleScreen"/);
  assert.match(nav, /data-tab="inventoryScreen"/);
  assert.match(nav, /data-tab="customersScreen"/);
  assert.match(nav, /data-tab="moreScreen"/);
  assert.equal((nav.match(/class="tab/g) || []).length, 5);
  assert.match(source, /document\.querySelectorAll\('\.tab'\)\.forEach\(x=>x\.classList\.toggle\('active',x\.dataset\.tab===id\)\)/);
  assert.match(css, /\.bottomNav\{position:fixed/);
  assert.match(css, /\.sectionBar\{display:flex/);
  assert.match(css, /:root\[data-ui-design="simple"\]/);
  assert.match(css, /:root\[data-ui-design="professional"\]/);
  for (const id of ['homeScreen','saleScreen','inventoryScreen','customersScreen','reportsScreen','settingsScreen','moreScreen']) {
    assert.match(html, new RegExp('id="' + id + '" class="screen'));
  }
});


test('Android dashboard keeps every module name visible on short phone screens', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../app/src/main/assets/mobile/mobile.css', import.meta.url), 'utf8');
  const grid = html.match(/<div class="homeModuleGrid">([\s\S]*?)<\/div>/)?.[1] || '';
  const cards = [...grid.matchAll(/<button class="homeModuleCard[^"]*"[^>]*>([\s\S]*?)<\/button>/g)];
  assert.ok(cards.length >= 15, 'dashboard module cards should remain present');
  for (const [, card] of cards) {
    assert.match(card, /<span class="moduleIcon">/);
    assert.match(card, /<b>[^<]+<\/b>/, 'each module must have a visible name');
  }
  assert.match(css, /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important/);
  assert.match(css, /grid-template-rows:none!important/);
  assert.match(css, /overflow:visible!important/);
  assert.match(css, /homeModuleCard b\{[\s\S]*?overflow:visible!important/);
  assert.ok(html.includes('mobile.css?v=20261211-v23'));
  assert.match(html, /class="quickBtn primary bkQuickAction"/);
  assert.match(html, /class="posAction dangerAction bkPosAction"/);
  assert.match(html, /class="completeSaleBtn bkCheckoutAction"/);
  assert.match(css, /\.bkQuickAction/);
  assert.match(css, /\.bkCheckoutAction/);
  assert.match(css, /\.bkPosAction/);
  assert.match(css, /#appView\.appShell button\.completeSaleBtn/);
  assert.match(css, /#155b55/);
  assert.match(css, /#appView\.appShell button:not/);
});


test('Android home actions use a light shimmer only on the home screen without tap scaling or circular ripple', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../app/src/main/assets/mobile/mobile.css', import.meta.url), 'utf8');
  assert.match(css, /#homeScreen \.homeModuleCard::after/);
  assert.match(css, /#homeScreen \.bkQuickAction::after/);
  assert.match(css, /@keyframes bkHomeLightWave/);
  assert.match(css, /transform:none!important/);
  assert.match(css, /\.bkRippleWave\{display:none!important\}/);
  assert.doesNotMatch(source, /installBazaarButtonRipples/);
  assert.ok(html.includes('mobile.css?v=20261211-v23'));
});


test('POS favorites start collapsed and expand into square quick-add tiles', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../app/src/main/assets/mobile/mobile.css', import.meta.url), 'utf8');
  assert.match(html, /id="toggleFavoriteProductsBtn"[^>]*aria-expanded="false"/);
  assert.match(html, /id="favoriteProducts" class="favoriteProducts" hidden/);
  assert.match(html, /id="favoriteProductsCount"/);
  assert.match(source, /b\.id==='toggleFavoriteProductsBtn'/);
  assert.match(source, /function renderFavoriteProducts\(\)/);
  assert.match(css, /#saleScreen \.favoriteProducts:not\(\[hidden\]\)\{display:grid!important/);
  assert.match(css, /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /#saleScreen \.favoriteProductChip/);
  assert.ok(html.includes('mobile.css?v=20261211-v23'));
});
