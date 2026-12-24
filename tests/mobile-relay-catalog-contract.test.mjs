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

test('supplier relay events use the desktop-compatible event names and persist atomically', () => {
  assert.match(source, /'suppliers','supplierDebts','supplierPayments'\]/);
  assert.match(source, /type==='supplier\.created'[\s\S]*?payload\.supplier[\s\S]*?kind:'supplier-create'/);
  assert.match(source, /type==='supplier\.debt\.created'\|\|type==='supplier\.payment\.created'[\s\S]*?payload\.supplierId[\s\S]*?kind:'supplier-entry'/);
  assert.match(source, /patch\.kind==='supplier-create'\|\|patch\.kind==='supplier-entry'[\s\S]*?Supplier ledger event references a supplier not present locally[\s\S]*?target\.put\(row\)/);
  assert.match(source, /state\.suppliers=await all\('suppliers'\);[\s\S]*?state\.supplierDebts=await all\('supplierDebts'\);[\s\S]*?state\.supplierPayments=await all\('supplierPayments'\)/);
});

test('mobile relay preserves sequence order by stopping at the first unresolved event', () => {
  assert.match(source, /filter\(row=>row\.applyStatus==='pending'\|\|row\.applyStatus==='blocked'\|\|row\.applyStatus==='conflict'\)/);
  assert.match(source, /async function applyPendingRelayInbox\(limit=100\)\{[\s\S]*?for\(const row of rows\)\{[\s\S]*?const outcome=await applyOneRelayInboxEvent\(row\);[\s\S]*?if\(outcome==='applied'\)applied\+\+;[\s\S]*?else\{[\s\S]*?conflicts\+\+;[\s\S]*?break;[\s\S]*?\}/);
});

test('relay pull scopes cursors to account permissions and replays from a coordinated snapshot boundary', async () => {
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  assert.match(source, /cursorScope:String\(cursorRow\?\.cursorScope\|\|''\)/);
  assert.match(source, /if\(result\.scopeChanged\)[\s\S]*?await clear\('relayInbox'\)[\s\S]*?saveRelayCursorScope/);
  assert.match(source, /cursorScope:String\(result\.cursorScope\)/);
  assert.match(worker, /KEY_CURSOR_SCOPE/);
  assert.match(worker, /put\("cursorScope", cursorScope\)/);
  assert.match(worker, /val resetLocalScope = currentScope != responseScope && scopeChanged[\s\S]*?if \(resetLocalScope\) JSONArray\(\) else readProtectedArray/);
  assert.match(worker, /currentScope != cursorScope && currentScope != responseScope/);
  assert.match(activity, /fun saveRelayCursorScope\(storeId: String, sequence: Long, scope: String\)/);
  assert.match(activity, /if \(scopeChanged\)[\s\S]*?KEY_INBOX/);
});

test('native inbox import never applies events before the current permission scope is checked', () => {
  const importer = source.slice(source.indexOf('async function importNativeRelayInbox(){'), source.indexOf('async function markRelayOperationPending'));
  assert.doesNotMatch(importer, /applyPendingRelayInbox/);
  assert.match(source, /await importNativeRelayInbox\(\);[\s\S]*?const response=await fetch\(auth\.relayUrl/);
  assert.match(source, /const applied=await applyPendingRelayInbox\(200\)/);
  assert.match(source, /await bootstrap\(\); renderAll\(\); await pullRelayInbox\(\)/);
  assert.doesNotMatch(source, /await bootstrap\(\); renderAll\(\); await applyPendingRelayInbox/);
});

test('relay cursor persistence retains the store identity for subsequent pull validation', () => {
  assert.match(source, /meta\.put\(\{id:RELAY_CURSOR_META_ID,sequence:relaySnapshot\.sequence,storeId:String\(relaySnapshot\.storeId\)/);
  assert.match(source, /window\.AndroidAuth\?\.saveRelayCursor\?\.\(String\(relaySnapshot\.storeId\),Number\(relaySnapshot\.sequence\)\)/);
});

test('Android connection routing is Supabase Cloud only with no LAN discovery or manual endpoints', () => {
  assert.match(source, /SUPABASE_RELAY_API_BASE='https:\/\/sfkexloenuyjkofkrktl\.supabase\.co\/functions\/v1\/payzina-sync-relay\/api'/);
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
  assert.match(source, /const body=JSON\.stringify\(\{action:'append',event\}\)/);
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
  assert.match(source, /const payment=\{id:uid\(\),amount,note:/);
  assert.match(source, /enqueue\('customer_payment',\{customerId,payment\}\)/);
});

test('Android uses one network sender: WebView enqueues natively and waits for WorkManager acknowledgement', () => {
  assert.match(source, /if\(window\.AndroidAuth\?\.enqueueRelayEvent\)\{[\s\S]*?accepted=window\.AndroidAuth\.enqueueRelayEvent\(JSON\.stringify\(event\)\)===true[\s\S]*?return false;[\s\S]*?const response=await fetch\(auth\.relayUrl/);
  assert.match(source, /تعذر حفظ العملية في طابور المزامنة الآمن/);
  assert.match(source, /async function applyNativeRelayAcknowledgements\(\)[\s\S]*?put\('relayPendingOps',[\s\S]*?await del\('queue',row\.id\)[\s\S]*?markRelayOperationPending/);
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
  assert.match(source, /if\(!ret\?\.id\|\|!saleId\|\|!items\.length\)return null/);
  assert.match(source, /if\(!direct&&unsent\)return setStatus/);
  assert.match(source, /eventType='return\.created';entityType='return'/);
  assert.match(source, /discountFactor=subtotal>0\?Math\.max\(0,Math\.min\(1,saleTotal\/subtotal\)\):0/);
  assert.match(source, /enqueue\('return',\{saleId:String\(full\.id\),return:ret,items:returnItems(?:,[^}]+)?\}\)/);
});

test('background relay inbox is not enabled until a coordinated snapshot cursor exists', async () => {
  const { readFile } = await import('node:fs/promises');
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  assert.match(worker, /prefs\.getBoolean\(KEY_BOOTSTRAP_READY, false\)/);
  assert.match(worker, /protectedArrayValue\(applicationContext, KEY_INBOX, existing\)/);
  assert.match(activity, /acknowledgeRelayInbox\(sequence: Long\)/);
  assert.match(activity, /KEY_BOOTSTRAP_READY, true/);
});

test('local relay queue events require the original account and store scope', () => {
  assert.match(source, /String\(row\.accountId\)!==userId[\s\S]*?account_scope_mismatch/);
  assert.match(source, /String\(row\.storeId\)!==String\(auth\.storeId\)[\s\S]*?store_scope_mismatch/);
  assert.match(source, /device_id:String\(auth\.deviceId\)/);
});

test('mobile JavaScript parses without syntax errors', () => {
  assert.doesNotThrow(() => new Script(source));
});

test('background worker removes acknowledged events one at a time without restoring prior queue entries', async () => {
  const { readFile } = await import('node:fs/promises');
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  assert.match(worker, /var queue = readProtectedArray\(applicationContext, prefs, KEY_QUEUE\)/);
  assert.match(worker, /while \(queue\.length\(\) > deferred\)/);
  assert.match(worker, /queue = remaining[\s\S]*?putString\(KEY_QUEUE, encryptedQueue\)/);
  assert.match(worker, /Result\.retry\(\)/);
});

test('offline relay allows customer overpayments but refuses unpaid guest sales without a customer ledger', () => {
  const saleStart=source.indexOf("}else if(row.entityType==='sale'){");
  const saleEnd=source.indexOf("}else if(row.entityType==='expense'){",saleStart);
  const sale=source.slice(saleStart,saleEnd);
  assert.ok(saleStart>=0&&saleEnd>saleStart,'sale relay validation block is present');
  assert.match(sale, /\(!payload\.customerId&&paid<total\)/);
  assert.doesNotMatch(sale, /payload\.customerId\s*&&\s*paid\s*>\s*total/);
});

test('product and customer edits are queued locally for Supabase relay instead of requiring Windows', () => {
  assert.match(source, /enqueue\('product_update',\{\.\.\.payload,keepStock\}\)/);
  assert.match(source, /enqueue\('customer_update',\{id:String\(id\),\.\.\.payload\}\)/);
  assert.match(source, /if\(route==='\/customers\/debts'\)return Array\.isArray\(state\.debtors\)/);
});

test('Android debug APK workflow invokes Gradle through Bash on Linux runners', async () => {
  const workflow = await readFile(new URL('../.github/workflows/android-debug-apk.yml', import.meta.url), 'utf8');
  assert.match(workflow, /run: bash \.\/gradlew --no-daemon assembleDebug/);
});

test('sync safety build increments the Android install version', async () => {
  const gradle = await readFile(new URL('../app/build.gradle.kts', import.meta.url), 'utf8');
  assert.match(gradle, /versionCode = 15/);
  assert.match(gradle, /versionName = "2\.1\.8-safe-sync"/);
});

test('bootstrap rejects incomplete or empty product snapshots before replacing the offline catalogue', () => {
  assert.match(source, /data\?\.recordCounts\?\.products/);
  assert.match(source, /declaredProductCount!==data\.products\.length/);
  assert.match(source, /cachedProducts\.length>0&&data\.products\.length===0/);
  assert.match(source, /const cachedProducts=await all\('products'\);/);
  assert.doesNotMatch(source, /const cachedProducts=await all\('products'\)\.catch/);
  assert.match(source, /relaySnapshot\?\.complete!==true/);
  assert.match(source, /String\(relaySnapshot\.storeId\)!==storeId/);
});

test('bootstrap snapshots preserve pending local product and customer edits until relay confirmation', () => {
  assert.ok(source.includes('async function mergeBootstrapWithPendingLocalRows(data)'));
  assert.ok(source.includes('row.local_pending===true||row.relay_pending===true'));
  assert.ok(source.includes('}else mergedData=await mergeBootstrapWithPendingLocalRows(data);'));
  assert.ok(source.includes('state={...state,...mergedData,user:data.user};'));
  assert.ok(source.includes('await cacheBootstrapData(mergedData,{resetScopedData:identityChanged,identity,relaySnapshot:relaySnapshotToCommit'));
});

test('confirmed relay entity snapshots clear local pending markers', () => {
  assert.ok(source.includes('local_pending:false,relay_pending:false'));
});

test('native acknowledgements retain edited product and customer rows until Windows confirms them', () => {
  assert.match(source, /async function markRelayOperationPending\(row\)[\s\S]*?local_pending:true,relay_pending:true/);
  assert.match(source, /async function reconcileAppliedQueueOperations\(operationIds\)[\s\S]*?all\('relayPendingOps'\)[\s\S]*?tx\.objectStore\(row\.__queueStore\|\|'queue'\)\.delete\(row\.id\)/);
});

test('bootstrap clears pending markers only when the Windows row is at least as recent', () => {
  assert.ok(source.includes('function bootstrapRowIsNewerOrEqual(serverRow,localRow)'));
  assert.ok(source.includes('function bootstrapRowMatchesPendingEdit(store,serverRow,localRow)'));
  assert.match(source, /if\(!pendingLocalReturn&&\(bootstrapRowIsNewerOrEqual\(serverRow,local\)\|\|bootstrapRowMatchesPendingEdit\(store,serverRow,local\)\)\)[\s\S]*?delete confirmed\.local_pending[\s\S]*?return \{\.\.\.serverRow,\.\.\.local\}/);
});


test('Android snapshot delta base survives process restarts in encrypted IndexedDB', () => {
  assert.match(source, /const DB_VERSION=7/);
  assert.match(source, /'snapshotBase','relayPendingOps'/);
  assert.match(source, /baseStore\.clear\(\)[\s\S]*?baseStore\.put\(\{id:'__meta__'/);
  assert.match(source, /async function restoreSnapshotBase\(\)[\s\S]*?snapshotBase=\{key:String\(meta\.key\),version:Number\(meta\.version\),data\}/);
  assert.match(source, /if\(snapshotBase&&Date\.now\(\)-lastFullDownloadAt<3600000\)[\s\S]*?&known=\$\{encodeURIComponent\(snapshotBase\.key\)\}&delta=\$\{snapshotBase\.version\}/);
});

test('cloud-accepted operations remain durable until Windows confirms the applied sequence', () => {
  assert.match(source, /async function applyNativeRelayAcknowledgements\(\)[\s\S]*?put\('relayPendingOps'[\s\S]*?await del\('queue'/);
  assert.match(source, /pendingQueueReconciliationQuery\(\)[\s\S]*?all\('relayPendingOps'\)/);
  assert.match(source, /pendingLocalOperations=\[\.\.\.\(await all\('queue'\)\),\.\.\.\(await all\('relayPendingOps'\)\)\]/);
  assert.match(source, /async function reconcileAppliedQueueOperations\(operationIds\)[\s\S]*?all\('relayPendingOps'\)[\s\S]*?delete\(row\.id\)/);
});

test('foreground Android relay sync polls the relay every 5 seconds and downloads only changed rows', () => {
  assert.match(source, /setInterval\(async\(\)=>\{[\s\S]*?lastCloudDeltaCheckAt>=1000/);
  assert.match(source, /bootstrap\(true,true\)/);
  assert.match(source, /lastRelayPullAt>=5000/);
  assert.match(source, /\},1000\)/);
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
  assert.match(source, /MOBILE_MODULE_DEFAULTS=Object\.freeze\(Object\.fromEntries\(MOBILE_MODULES\.map\(\(\[key\]\)=>\[key,true\]\)\)\)/);
  assert.match(source, /localStorage\.setItem\(MOBILE_MODULE_VISIBILITY_KEY,JSON\.stringify\(clean\)\)/);
  assert.match(source, /function mobileModuleEnabledForScreen\(screenId\)/);
  assert.match(source, /if\(!mobileModuleEnabledForScreen\(id\)\)\{id='homeScreen'/);
  assert.match(source, /const initialScreen=mobileModuleEnabledForScreen\(requestedInitialScreen\)\?requestedInitialScreen:'homeScreen'/);
  assert.match(source, /document\.querySelectorAll\('\[data-tab="'\+screenId\+'"\]'\)/);
  assert.match(source, /movementButton\.closest\('\.moduleCard'\)/);
  assert.match(source, /initMobileModuleVisibilityControls\(\)/);
  assert.match(html, /id="showMovementsModule"/);
  assert.match(html, /id="resetMobileModulesBtn"/);
  assert.match(html, /id="inventoryMovementsScreen"/);
});

test('mobile keeps PostgreSQL backup ownership on Windows and uses Android native printing for invoices and barcode labels', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  const css = await readFile(new URL('../app/src/main/assets/mobile/mobile.css', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /id="(?:backupScreen|printScreen|barcodeLabelsScreen|showBackupModule|showPrintModule|showBarcodeLabelsModule|settingsInvoiceFooter)"/);
  assert.match(html, /id="continueSaleBtn"/);
  assert.doesNotMatch(source, /backupScreen|printScreen|printHtmlAsPdf|barcodeLabelsScreen|renderBarcodeLabelsMobile|copySelectedBarcode|savePendingMobilePdf|MOBILE_PRINT_DEFAULTS|mobilePrintSettings/);
  assert.match(source, /function printInvoiceMobile\(id\)/);
  assert.match(source, /function printBarcodeLabelsMobile\(\)/);
  assert.match(html, /id="printBarcodeLabelsBtn"/);
  assert.match(html, /id="requestDesktopBackupBtn"/);
  assert.match(source, /api\('\/mobile\/backup\/request'/);
  assert.match(source, /api\('\/mobile\/backup\/requests'/);
  assert.match(source, /function requestDesktopBackupMobile\(\)/);
  assert.match(html, /id="mobileDiagnosticsCard"/);
  assert.match(html, /id="runMobileDiagnosticsBtn"/);
  assert.match(source, /function runMobileDiagnostics\(\)/);
  assert.match(source, /getRelaySyncStatus/);
  assert.match(source, /api\('\/health'/);
  assert.match(source, /mobileStoreInvoiceFooter/);
  assert.match(css, /@media print/);
  assert.match(css, /barcodePrintLabel/);
  assert.match(source, /openBarcodeScanner/);
  assert.match(source, /productBarcodeScanBtn/);
  assert.match(activity, /android\.print\.PrintManager/);
  assert.match(activity, /webView\.createPrintDocumentAdapter/);
  assert.match(activity, /BarcodeFormat\.CODE_128/);
});
test('background refresh asks only for a newer snapshot', () => {
  assert.match(source, /if\(lastSnapshotKey\|\|!snapshotBase\)return false;/);
  assert.match(source, /silent&&lastSnapshotKey/);
  assert.match(source, /if\(applied>0\)lastSnapshotKey='';/);
});

test('queued sales stay deducted from a fresh snapshot, once', () => {
  const start = source.indexOf('function subtractQueuedSales(');
  const subtract = new Function(source.slice(start, source.indexOf('async function cacheBootstrapData(', start)) + 'return subtractQueuedSales;')();
  const products = [{ id: 'p', current_stock: 10 }];
  const queue = [{ id: 's1', entityType: 'sale', payload: { items: [{ productId: 'p', quantity: 3 }] } }, { id: 'e', entityType: 'expense', payload: {} }];
  assert.equal(subtract(products, [], queue)[0].current_stock, 7);
  assert.equal(subtract(products, [{ id: 's1' }], queue)[0].current_stock, 10);
  assert.doesNotMatch(source, /fullSnapshotDue && pending===0/);
});

test('expenses and returns use the relay queue, and a refused event does not block it', async () => {
  assert.match(source, /eventType='expense\.created'/);
  assert.match(source, /if\(!direct\)\{/);
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  assert.match(worker, /while \(queue\.length\(\) > deferred\)/);
  assert.match(worker, /if \(!refused\) return@withContext Result\.retry\(\)/);
});

test('background refresh asks for changes only and rebuilds the server copy exactly', () => {
  assert.match(source, /&delta=\$\{snapshotBase\.version\}/);
  const code = source.slice(source.indexOf('function snapshotRowKey('), source.indexOf('async function bootstrap('));
  const apply = new Function(code + 'return applySnapshotDelta;')();
  const base = { version: 7, data: { products: [{ id: 'a', current_stock: 5 }, { id: 'b', current_stock: 1 }] } };
  const delta = count => ({ snapshotVersion: 8, delta: { from: 7, collections: {
    products: { upsert: [{ id: 'a', current_stock: 4 }], remove: ['b'], count } } } });
  assert.deepEqual(apply(base, delta(1)), { snapshotVersion: 8, products: [{ id: 'a', current_stock: 4 }] });
  // A count that does not fit, or another base, forces a complete download.
  assert.equal(apply(base, delta(2)), null);
  assert.equal(apply({ ...base, version: 6 }, delta(1)), null);
  assert.equal(apply(null, delta(1)), null);
});


test('mobile outbox rows are permanently scoped to the authenticated account and store', () => {
  assert.match(source, /const accountId=String\(native\?\.userId[\s\S]*?const storeId=String\(native\?\.storeId/);
  assert.match(source, /const row=\{id:uid\(\),entityType,payload,accountId,storeId,createdAt/);
  assert.match(source, /String\(row\.accountId\)!==userId[\s\S]*?account_scope_mismatch/);
  assert.match(source, /String\(row\.storeId\)!==String\(auth\.storeId\)[\s\S]*?store_scope_mismatch/);
});

test('switching account or store atomically replaces all scoped caches but preserves the outbound queue', () => {
  assert.match(source, /const stores=\[\.\.\.CACHE_DATA_STORES,'catalog','settings','meta','relayInbox','snapshotBase'\]/);
  assert.match(source, /db\.transaction\(stores,'readwrite'\)/);
  assert.match(source, /if\(resetScopedData\)tx\.objectStore\('relayInbox'\)\.clear\(\)/);
  assert.match(source, /meta\.put\(\{id:'mobile-store-identity',accountId:String\(identity\.accountId\),storeId:String\(identity\.storeId\)/);
  assert.match(source, /if\(identityChanged\)\{[\s\S]*?mergedData=\{\.\.\.data\}[\s\S]*?\}else mergedData=await mergeBootstrapWithPendingLocalRows\(data\)/);
  assert.match(source, /String\(row\.accountId\|\|''\)!==accountId/);
  assert.match(source, /const pendingLocalOperations=\[\.\.\.\(await all\('queue'\)\),\.\.\.\(await all\('relayPendingOps'\)\)\]/);
  assert.match(source, /for\(const row of pendingLocalOperations\)\{[\s\S]*?String\(row\.storeId\|\|''\)!==storeId\)continue/);
});

test('Android permits a verified store switch while resetting only inbound cursor state', async () => {
  const activity = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  assert.doesNotMatch(activity, /لا يمكن تبديل المحل على نفس الهاتف/);
  assert.match(activity, /val identityChanged = \(previousStoreId\.isNotBlank\(\) && previousStoreId != storeId\)/);
  assert.match(activity, /putLong\(RelaySyncWorker\.KEY_CURSOR, 0L\)/);
  assert.match(activity, /remove\(RelaySyncWorker\.KEY_INBOX\)/);
  assert.match(activity, /RelaySyncWorker\.KEY_BOOTSTRAP_READY, false/);
  assert.match(activity, /putString\(RelaySyncWorker\.KEY_USER_ID, userId\)/);
  assert.match(activity, /previousUserId/);
  assert.doesNotMatch(activity, /editor\.remove\(RelaySyncWorker\.KEY_QUEUE\)/);
});

test('native worker quarantines old-store and old-account events without blocking later matching events', async () => {
  const worker = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', import.meta.url), 'utf8');
  assert.match(worker, /event\.optString\("store_id"\) != storeId/);
  assert.match(worker, /event\.optString\("actor_user_id"\) != credentials\.optString\("userId"\)/);
  assert.match(worker, /record\("queue_scope_mismatch"\)/);
  assert.match(worker, /const val KEY_USER_ID = "relay_user_id"/);
  assert.match(worker, /record\("credential_account_mismatch"\)/);
  assert.match(worker, /record\("credential_account_persist_failed"\)/);
  assert.match(worker, /deferred\+\+/);
  assert.match(worker, /continue/);
});

test('relay credential invalidation compares account identity as well as token, store and device', async () => {
  const credentials = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/RelayCredentialStore.kt', import.meta.url), 'utf8');
  assert.match(credentials, /credentials\.optString\("userId"\)\.isBlank\(\)/);
  assert.match(credentials, /current\.optString\("userId"\) == expected\.optString\("userId"\)/);
  assert.match(credentials, /\.put\("userId", credentials\.optString\("userId"\)\)/);
});


test('mobile never renders cached rows from a different or unverifiable account/store identity', () => {
  assert.match(source, /const hasPriorSnapshot=Boolean\(metaRows\.some\(row=>row\.id==='bootstrap'\)\|\|storedIdentity\|\|storedRelay\.storeId\)/);
  assert.match(source, /const identityMismatch=Boolean\(activeAccountId&&activeStoreId&&hasPriorSnapshot&&[\s\S]*?cachedAccountId!==activeAccountId\|\|cachedStoreId!==activeStoreId/);
  assert.match(source, /if\(identityMismatch\)\{[\s\S]*?state\.permissions=\[\];state\.cash=null;state\.user=null[\s\S]*?return false/);
  assert.match(source, /if\(!Array\.isArray\(data\.permissions\)\)throw new Error/);
});

test('mobile store and stagnant settings use the durable settings relay queue', () => {
  assert.match(source, /row\.entityType==='settings_update'[\s\S]*?settings\.store\.updated[\s\S]*?settings\.stagnant\.updated/);
  assert.match(source, /'expense','expense_delete','settings_update'\]\.includes/);
  assert.match(source, /async function saveSettingsMobile\(\)[\s\S]*?enqueue\('settings_update',[\s\S]*?syncQueue\(true\)/);
  assert.match(source, /async function saveStagnantMobile\(\)[\s\S]*?enqueue\('settings_update',[\s\S]*?syncQueue\(true\)/);
});


test('mobile sends a heartbeat every five minutes while foregrounded and refreshes on resume', () => {
  assert.match(source, /const PHONE_HEARTBEAT_INTERVAL_MS=5\*60\*1000/);
  assert.match(source, /api\('\/mobile\/heartbeat',[\s\S]*?method:'POST'/);
  assert.match(source, /document\.visibilityState==='hidden'/);
  assert.match(source, /document\.addEventListener\('visibilitychange'/);
  assert.match(source, /window\.addEventListener\('focus'/);
});


test('owner-approved Windows rekey requires an eight-digit code in cloud settings', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="cloudRekeyCode"[^>]*maxlength="8"/);
  assert.match(html, /id="approveCloudRekeyBtn"/);
  assert.match(html, /id="cloudRekeyOwnerConfirm"[^>]*type="checkbox"/);
  assert.match(source, /cloudRekeyOwnerConfirm[\s\S]*?ownerConfirm\?\.checked/);
  assert.match(source, /async function approveCloudInstallationRekey\([\s\S]*?connectionMode\(\)!=='cloud'[\s\S]*?\/mobile\/installation-rekey\/approve/);
  assert.ok(source.includes("replace(/\\D/g,'')"));
});

test('permissions screen has a local catalog fallback when the relay catalog response is empty', () => {
  assert.match(source, /const MOBILE_PERMISSION_CATALOG = \[/);
  assert.match(source, /\{code:'products\.view',description:'عرض المنتجات وقراءة QR والباركود'\}/);
  assert.match(source, /permissionRows=remoteCatalog\.length\?remoteCatalog:MOBILE_PERMISSION_CATALOG/);
  assert.match(source, /permissionRows\.map\(p=>/);
});


test('product delete requests carry an idempotency key for the Relay event', async () => {
  const mobile = source;
  const marker = "method:'DELETE',body:JSON.stringify({operationId:uid()})";
  assert.equal(mobile.split(marker).length - 1, 2);
  assert.match(mobile, /async function bulkDeleteProductsMobile[\s\S]*?operationId:uid\(\)/);
  assert.match(mobile, /async function deleteProductMobile[\s\S]*?operationId:uid\(\)/);
});

test('opening an invoice defines its optional customer phone before rendering receipt metadata', () => {
  assert.match(source, /async function openInvoiceDetail\(id\)\{/);
  const start = source.indexOf('async function openInvoiceDetail(id){');
  const end = source.indexOf('async function shareInvoiceMobile(id){', start);
  const detail = source.slice(start, end);
  assert.match(detail, /const customerPhone=String\(s\.customer_phone\?\?s\.customerPhone\?\?s\.customer\?\.phone\?\?s\.customer\?\.phone_number\?\?''\)\.trim\(\);/);
  assert.ok(detail.indexOf('const customerPhone=') < detail.indexOf('${customerPhone?'));
  assert.doesNotMatch(detail, /(?:let|var) customerPhone\s*=/);
});


test('authoritative Windows product deletions cannot be overridden by stale pending mobile rows', async () => {
  const start=source.indexOf('function bootstrapRowMatchesPendingEdit(');
  const end=source.indexOf('// A snapshot does not know about sales still waiting',start);
  assert.ok(start>=0&&end>start);
  const implementation=source.slice(start,end);
  const cachedProducts=[
    {id:'soft-deleted',active:true,updated_at:'2099-01-01T00:00:00.000Z',local_pending:true},
    {id:'hard-deleted',active:true,updated_at:'2099-01-01T00:00:00.000Z',relay_pending:true},
    {id:'offline-create',active:true,local_pending:true,relay_pending:true}
  ];
  const queue=[
    {id:'create-op',entityType:'product',payload:{id:'offline-create'}}
  ];
  const all=async store=>store==='products'?cachedProducts:store==='queue'?queue:[];
  const merge=new Function('CACHE_DATA_STORES','all',implementation+'return mergeBootstrapWithPendingLocalRows;')(['products'],all);
  const result=await merge({products:[{id:'soft-deleted',active:false,updated_at:'2026-12-24T00:00:00.000Z'}]});
  assert.deepEqual(result.products,[
    {id:'soft-deleted',active:false,updated_at:'2026-12-24T00:00:00.000Z'},
    {id:'offline-create',active:true,local_pending:true,relay_pending:true}
  ]);
});


test('mobile catalog screens and product selectors read categories and units from bootstrap IndexedDB cache', () => {
  assert.match(source, /async function refreshCatalogCacheFromBootstrap\(\)[\s\S]*?loadCachedAuxiliary\(\)[\s\S]*?cached\.catalog\?\.categories[\s\S]*?cached\.catalog\?\.units/);
  const screen = source.slice(source.indexOf('async function loadCatalogMobile(){'), source.indexOf('async function catalogAction('));
  assert.match(screen, /await refreshCatalogCacheFromBootstrap\(\)/);
  assert.doesNotMatch(screen, /api\('\/catalog\/(categories|units)'/);
  const selectors = source.slice(source.indexOf('async function loadCatalogs(){'), source.indexOf('function resetProductForm()'));
  assert.match(selectors, /await refreshCatalogCacheFromBootstrap\(\)/);
  assert.doesNotMatch(selectors, /api\('\/catalog\/(categories|units)'/);
});


test('mobile expense cancellations use the Cloud Relay outbox and retain the local tombstone until Windows snapshot confirms it', () => {
  assert.match(source, /async function deleteExpenseMobile\(id\)[\s\S]*?enqueue\('expense_delete',[\s\S]*?status:'cancelled'[\s\S]*?syncQueue\(true\)/);
  const eventBuilder = source.slice(source.indexOf('function relayEventForQueueRow('), source.indexOf('let lastRelayQueueDiagnostic='));
  assert.match(eventBuilder, /row\.entityType==='expense_delete'[\s\S]*?eventType='expense\.cancelled';entityType='expense';entityId=expenseId/);
  assert.match(source, /async function appendRelayQueueRow\(row\)[\s\S]*?'expense_delete'/);
  assert.match(source, /function getFilteredExpensesMobile\(\)[\s\S]*?String\(e\.status\|\|'active'\)!=='active'/);
  assert.ok(source.includes("can('expenses.delete')?") && source.includes('class="expenseDeleteBtn"'));
  const reconciliation = source.slice(source.indexOf('function reconcileAppliedQueueOperations('), source.indexOf('async function incrementalRefresh('));
  assert.match(reconciliation, /row\.entityType==='expense_delete'&&String\(p\.expenseId\|\|p\.expense\?\.id/);
});

test('mobile expense categories match the Windows expense catalog', async () => {
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const expected = ['عام', 'كهرباء', 'ماء', 'إيجار', 'نقل', 'أجور', 'شراء مستلزمات', 'أخرى'];
  const start = html.indexOf('id="expenseCategory"');
  const select = html.slice(start, html.indexOf('</select>', start));
  for (const category of expected) assert.ok(select.includes('value="' + category + '"'), 'missing expense category: ' + category);
  assert.doesNotMatch(select, /value="شراء"|value="رواتب"/);
});


test('offline customer sales allow overpayment and keep the relay payment ledger balanced', () => {
  const saleStart=source.indexOf("}else if(row.entityType==='sale'){");
  const saleEnd=source.indexOf("}else if(row.entityType==='expense'){",saleStart);
  const sale=source.slice(saleStart,saleEnd);
  assert.ok(saleStart>=0&&saleEnd>saleStart,'sale relay payload block is present');
  assert.match(sale, /Number\.isFinite\(paid\)\|\|paid<0/);
  assert.doesNotMatch(sale, /payload\.customerId\s*&&\s*paid\s*>\s*total/);
  assert.match(sale, /paymentRows\.reduce\(\(sum,payment\)=>sum\+payment\.amount,0\).*paid/);
  assert.match(sale, /eventPayload=\{sale:\{id:saleId[\s\S]*?paid[\s\S]*?\},items:normalizedItems,payments:paymentRows/);
});

test('local customer debt mirrors desktop overpayment settlement without changing the server ledger rules', () => {
  assert.match(source, /customer_debt_paid_from_overpayment:Math\.min\(Math\.max\(0,Number\(payload\.paid\|\|0\)-total\),Math\.max\(0,Number\(payload\.customerPreviousDebt\|\|0\)\)\)/);
  assert.match(source, /updateLocalDebt\(customerId,Math\.max\(0,localSale\.total-localSale\.paid\)-Math\.min\(Math\.max\(0,localSale\.paid-localSale\.total\),customerPreviousDebt\),op\.id\)/);
});

test('mobile return settlement choices match the current Desktop UI', () => {
  assert.match(source, /cash:'cash',customer_balance:'customer_balance'/);
  assert.match(source, /data-refund-method="cash"/);
  assert.match(source, /data-refund-method="customer_balance"/);
  assert.doesNotMatch(source, /data-refund-method="(?:card|transfer)"/);
  assert.match(source, /refundMethod,returnId/);
});


test('Android printing uses the native Print Framework and generates Code 128 product labels', async () => {
  const native = await readFile(new URL('../app/src/main/java/com/belma3qoul/pos/MainActivity.kt', import.meta.url), 'utf8');
  const html = await readFile(new URL('../app/src/main/assets/mobile/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../app/src/main/assets/mobile/mobile.css', import.meta.url), 'utf8');
  const gradle = await readFile(new URL('../app/build.gradle.kts', import.meta.url), 'utf8');
  assert.match(native, /fun printCurrentPage\(jobName: String\): Boolean/);
  assert.match(native, /PrintManager/);
  assert.match(native, /webView\.createPrintDocumentAdapter\(safeName\)/);
  assert.match(native, /fun barcodeSvg\(value: String\): String/);
  assert.match(native, /BarcodeFormat\.CODE_128/);
  assert.match(native, /isTrustedOfflineCryptoCall\(\)/);
  assert.match(gradle, /com\.google\.zxing:core:3\.5\.3/);
  assert.match(source, /function printInvoiceMobile\(id\)/);
  assert.match(source, /function printBarcodeLabelsMobile\(\)/);
  assert.match(source, /data-print-invoice=/);
  assert.match(html, /id="printBarcodeLabelsBtn"/);
  assert.match(css, /@media print/);
  assert.match(css, /#barcodePrintSheet/);
});
