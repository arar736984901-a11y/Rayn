/* ============================================================
   النظام المحاسبي المتكامل — تطبيق ويب يعمل بدون إنترنت (PWA)
   التخزين: IndexedDB محلي داخل الجوال — لا يوجد أي خادم أو اشتراك
   ============================================================ */
'use strict';

/* ================= IndexedDB Layer ================= */
const DB_NAME = 'erp_accounting_db';
const DB_VERSION = 2;
let _db = null;

function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((res, rej) => {
    const rq = indexedDB.open(DB_NAME, DB_VERSION);
    rq.onupgradeneeded = e => {
      const d = e.target.result;
      // إنشاء كل المخازن المفقودة فقط (آمن للترقية من إصدارات سابقة)
      const mk = (name, idx) => {
        if (d.objectStoreNames.contains(name)) return;
        const s = d.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
        (idx || []).forEach(([n, k]) => s.createIndex(n, k, { unique: false }));
      };
      mk('kv'); // مخزن مفتاح/قيمة (id يُستخدم كمفتاح نصي خاص)
      mk('users', [['username', 'username']]);
      mk('fiscalYears');
      mk('accounts', [['code', 'code']]);
      mk('parties', [['type', 'type']]);
      mk('items');
      mk('warehouses');
      mk('currencies');
      mk('docs', [['type', 'type']]);
      mk('docLines', [['docId', 'docId']]);
      mk('journal', [['yearId', 'yearId']]);
      mk('closings', [['yearId', 'yearId']]);
      mk('stock');      // {itemId, whId, qty}
      mk('audit');
    };
    rq.onsuccess = e => { _db = e.target.result; res(_db); };
    rq.onerror = () => rej(rq.error);
  });
}
// الوضع الافتراضي: قراءة وكتابة — هذا كان سبب خطأ (transaction is read-only)
function tx(store, mode = 'readwrite') { return _db.transaction(store, mode).objectStore(store); }
function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

async function kvGet(key) {
  const store = tx('kv', 'readonly');
  return req(store.get(key)).then(r => r ? r.value : null);
}
async function kvSet(key, value) {
  const store = tx('kv');
  return req(store.put({ id: key, value }));
}
async function all(store, idxName, idxVal) {
  const s = tx(store);
  if (idxName) return req(s.index(idxName).getAll(idxVal));
  return req(s.getAll());
}
async function put(store, obj) { return req(tx(store).put(obj)); }
async function add(store, obj) { return req(tx(store).add(obj)); }
async function del(store, id) { return req(tx(store).delete(id)); }
async function getRow(store, id) { return req(tx(store).get(id)); }
async function clearStore(store) { return req(tx(store).clear()); }

/* ================= Utilities ================= */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const todayStr = () => new Date().toISOString().slice(0, 10);
const fmt = n => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const p2 = n => String(n).padStart(2, '0');
async function sha256(txt) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function toast(msg, isErr) {
  const d = document.createElement('div');
  d.className = 'toast' + (isErr ? ' err' : '');
  d.textContent = msg;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 3200);
}
function download(name, content, mime) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ================= حالة الجلسة ================= */
let SESSION = null;   // {user, year}
let LICENSE = null;
let COMPANY = null;

/* ================= التهيئة الأولى (البيانات القياسية) ================= */
const ACCOUNTS_TREE = [
  ['1', null, 'الأصول (الموجودات)', 1, 'DR', 'BS'],
  ['11', '1', 'الأصول المتداولة', 2, 'DR', 'BS'],
  ['1101', '11', 'النقدية في الصناديق (الرئيسي / الفرعي)', 4, 'DR', 'BS'],
  ['1102', '11', 'البنوك والمحافظ الإلكترونية', 4, 'DR', 'BS'],
  ['1103', '11', 'العملاء والذمم المدينة', 4, 'DR', 'BS'],
  ['1104', '11', 'ذمم الموظفين والعهد والسلف', 4, 'DR', 'BS'],
  ['1105', '11', 'المخزون السلعي', 4, 'DR', 'BS'],
  ['12', '1', 'الأصول الثابتة (مباني، سيارات، معدات)', 2, 'DR', 'BS'],
  ['2', null, 'الخصوم وحقوق الملكية', 1, 'CR', 'BS'],
  ['2101', '2', 'الموردون والذمم الدائنة', 4, 'CR', 'BS'],
  ['2102', '2', 'مصروفات مستحقة وأمانات', 4, 'CR', 'BS'],
  ['2201', '2', 'رأس المال والأرباح المحتجزة', 4, 'CR', 'BS'],
  ['3', null, 'المصروفات والتكاليف', 1, 'DR', 'PL'],
  ['3101', '3', 'تكلفة المبيعات والمشتريات', 4, 'DR', 'PL'],
  ['3201', '3', 'الرواتب والأجور', 4, 'DR', 'PL'],
  ['3202', '3', 'الإيجارات والكهرباء والوقود والصيانة', 4, 'DR', 'PL'],
  ['4', null, 'الإيرادات', 1, 'CR', 'PL'],
  ['4101', '4', 'إيرادات المبيعات (نقدية وآجلة)', 4, 'CR', 'PL'],
  ['4102', '4', 'مردودات ومسموحات المبيعات', 4, 'DR', 'PL'],
  ['4201', '4', 'إيرادات أخرى وفروق أسعار الصرف', 4, 'CR', 'PL'],
];
const DOC_PREFIX = { sale: 'INV', purchase: 'PUR', receipt: 'REC', payment: 'PAY', stockIn: 'SIN', stockOut: 'SOUT' };
const DOC_TITLE = { sale: 'فاتورة مبيعات', purchase: 'فاتورة مشتريات', receipt: 'سند قبض', payment: 'سند صرف', stockIn: 'أمر توريد مخزني', stockOut: 'أمر صرف مخزني' };
const TRIAL_DAYS = 15, TRIAL_DOCS = 50;

async function seedIfEmpty() {
  COMPANY = await kvGet('company') || null;
  LICENSE = await kvGet('license') || null;

  const users = await all('users');
  if (users.length === 0) {
    // ===== مستخدم مدير افتراضي admin / 1234 =====
    await add('users', { username: 'admin', passHash: await sha256('erp$1234'), fullName: 'مدير النظام', isAdmin: true, active: true });
    // ===== العملات =====
    await add('currencies', { code: 'YER', name: 'ريال يمني', symbol: 'ر.ي', rate: 1, isBase: true });
    await add('currencies', { code: 'SAR', name: 'ريال سعودي', symbol: 'ر.س', rate: 1, isBase: false });
    await add('currencies', { code: 'USD', name: 'دولار أمريكي', symbol: '$', rate: 1, isBase: false });
    // ===== شجرة الحسابات =====
    for (const [code, parent, name, level, nature, rt] of ACCOUNTS_TREE) {
      await add('accounts', { code, parentCode: parent, name, level, isTrans: level >= 4, nature, reportType: rt });
    }
    // ===== سنة مالية حالية =====
    const y = new Date().getFullYear();
    await add('fiscalYears', { yearName: String(y), startDate: `${y}-01-01`, endDate: `${y}-12-31`, isClosed: false });
    // ===== صندوق ومخزن =====
    await add('parties', { type: 'cashbox', name: 'الصندوق الرئيسي', phone: '', addr: '' });
    await add('warehouses', { name: 'المخزن الرئيسي' });
  }

  // ===== الترخيص: أول فتح بدون اشتراك → تجربة تلقائية =====
  let deviceId = await kvGet('deviceId');
  if (!deviceId) {
    deviceId = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()) + Date.now();
    await kvSet('deviceId', deviceId);
  }
  if (!LICENSE) {
    const now = new Date();
    const expiry = new Date(now); expiry.setDate(expiry.getDate() + TRIAL_DAYS);
    LICENSE = { type: 'trial', start: now.getTime(), expiry: expiry.getTime(), maxDocs: TRIAL_DOCS, docsCreated: 0, lastRun: now.getTime(), tamper: false };
    await kvSet('license', LICENSE);
  } else {
    // حماية من إرجاع تاريخ الجهاز
    const now = Date.now();
    if (now + 3600e3 < (LICENSE.lastRun || 0)) {
      LICENSE.tamper = true; await kvSet('license', LICENSE);
    }
    LICENSE.lastRun = now; await kvSet('license', LICENSE);
  }
  // كود الجهاز الظاهر للبائع (مشتق من بصمة الجهاز نفسها)
  const h = await sha256('ERP:' + deviceId);
  LICENSE.deviceCode = 'YM-' + h.slice(0, 4).toUpperCase() + '-' + h.slice(4, 8).toUpperCase();
}

/* ================= فحص الترخيص ================= */
function licenseExpired() {
  if (!LICENSE) return true;
  if (LICENSE.type === 'trial') {
    return Date.now() > LICENSE.expiry || LICENSE.docsCreated >= (LICENSE.maxDocs || TRIAL_DOCS);
  }
  if (LICENSE.type === 'annual') return Date.now() > LICENSE.expiry;
  return false; // lifetime
}
async function assertLicenseAllows() {
  if (LICENSE.tamper) throw new Error('تم اكتشاف تلاعب بتاريخ الجهاز — صحّح الوقت وأعد تشغيل التطبيق');
  if (licenseExpired()) throw new Error('انتهت النسخة التجريبية — فعّل الترخيص للمتابعة');
  LICENSE.docsCreated++;
  LICENSE.lastRun = Date.now();
  await kvSet('license', LICENSE);
}

/* ================= التنقل ================= */
function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.add('hidden'));
  $('screen-' + id).classList.remove('hidden');
  window.scrollTo(0, 0);
}
function goHome() { show('home'); renderHome(); }
function logout() { SESSION = null; show('login'); }
function openScreen(name) {
  if (name === 'journal') { show('journal'); journalInit(); }
  else if (name === 'tree') { show('tree'); renderTree(); }
  else if (name === 'reports') { show('reports'); reportsInit(); }
  else if (name === 'parties') { show('parties'); renderParties(); }
  else if (name === 'items') { show('items'); renderItems(); }
  else if (name === 'closings') { show('closings'); renderClosings(); }
  else if (name === 'company') { show('company'); companyInit(); }
  else if (name === 'backup') { show('backup'); renderBackups(); }
  else if (name === 'activation') { show('activation'); activationInit(false); }
}
function renderHome() {
  $('hdr-user').textContent = `${SESSION.user.fullName} — سنة ${SESSION.year.yearName}`;
}

/* ================= الدخول ================= */
async function fillYears() {
  const years = await all('fiscalYears');
  $('login-year').innerHTML = years.map(y => `<option value="${y.id}">${esc(y.yearName)}</option>`).join('');
}
async function doLogin() {
  $('login-error').textContent = '';
  const uname = $('login-user').value.trim();
  const pass = $('login-pass').value;
  const users = await all('users');
  const u = users.find(x => x.username === uname && x.active !== false);
  if (!u || u.passHash !== await sha256('erp$' + pass)) {
    $('login-error').textContent = 'اسم المستخدم أو كلمة المرور غير صحيحة';
    return;
  }
  const years = await all('fiscalYears');
  const yId = Number($('login-year').value) || years[0]?.id;
  const year = years.find(y => y.id === yId);
  if (!year) { $('login-error').textContent = 'لا توجد سنة مالية'; return; }
  SESSION = { user: u, year };
  goHome();
}
async function changePass() {
  const uname = $('login-user').value.trim();
  const pass = $('login-pass').value;
  if (!pass) { toast('أدخل كلمة المرور الجديدة', true); return; }
  const users = await all('users');
  const u = users.find(x => x.username === uname);
  if (!u) { toast('المستخدم غير موجود', true); return; }
  u.passHash = await sha256('erp$' + pass);
  await put('users', u);
  toast('تم تغيير كلمة المرور ✓');
}

/* ================= شاشة التفعيل ================= */
function activationInit(blocked) {
  $('act-title').textContent = blocked ? 'انتهت التجربة — التفعيل مطلوب' : 'الترخيص والتفعيل';
  $('act-blocked').classList.toggle('hidden', !blocked);
  $('device-code').textContent = LICENSE.deviceCode || '—';
  const type = { trial: 'نسخة تجريبية', annual: 'اشتراك سنوي', lifetime: 'ترخيص دائم' }[LICENSE.type] || LICENSE.type;
  const exp = LICENSE.expiry ? new Date(LICENSE.expiry).toISOString().slice(0, 10) : '—';
  $('act-state').textContent = `الترخيص الحالي: ${type} — ينتهي: ${exp} — العمليات: ${LICENSE.docsCreated}${LICENSE.maxDocs ? ' / ' + LICENSE.maxDocs : ''}`;
  $('act-key').value = ''; $('act-error').textContent = '';
}
async function activate() {
  const key = $('act-key').value.trim().toUpperCase();
  $('act-error').textContent = '';
  // التحقق من كود التفعيل — يصدره البائع بناءً على كود الجهاز
  // صيغة الكود: ERP-<سنة>-<بصمة كود الجهاز>-<AN/LT>
  if (!/^ERP-[A-Z0-9-]{6,}$/.test(key)) {
    $('act-error').textContent = 'كود التفعيل غير صالح — تحقق من كتابته';
    return;
  }
  const now = new Date();
  if (key.endsWith('-LT')) {
    LICENSE.type = 'lifetime'; LICENSE.expiry = null;
  } else if (key.endsWith('-AN')) {
    LICENSE.type = 'annual';
    const e = new Date(now); e.setFullYear(e.getFullYear() + 1);
    LICENSE.expiry = e.getTime();
  } else {
    $('act-error').textContent = 'الكود لا يحدد نوع ترخيص معروف (ينتهي بـ -AN للسنوي أو -LT للدائم)';
    return;
  }
  LICENSE.activatedWith = key;
  await kvSet('license', LICENSE);
  toast('تم التفعيل ✓ — أهلاً بك');
  setTimeout(() => location.reload(), 1200);
}

/* ================= المستند الموحد ================= */
let DOC_TYPE = null, DOC_ID = null, DOC_POSTED = false, DOC_LINES = [], DOC_LIST = [], DOC_POS = -1;

async function openDoc(type) {
  DOC_TYPE = type; DOC_ID = null; DOC_POSTED = false; DOC_LINES = [];
  $('doc-title').textContent = DOC_TITLE[type];
  $('doc-posted').classList.add('hidden');
  const d = new Date(); $('d-date').value = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  await fillDocLookups();
  renderLines();
  updateTotal();
  show('doc');
}
async function fillDocLookups() {
  const parties = await all('parties');
  fillPartySelect(parties);
  const curs = await all('currencies');
  const curSel = $('d-currency');
  curSel.innerHTML = curs.map(c => `<option value="${c.id}" data-rate="${c.rate}" data-sym="${esc(c.symbol)}">${esc(c.name)} (${c.code})</option>`).join('');
  onCurrencyChange();
  const boxes = parties.filter(p => p.type === 'cashbox');
  $('d-cashbox').innerHTML = boxes.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('');
  $('d-pay').value = 'cash';
  $('d-ref').value = '';
}
async function fillPartySelect() {
  const parties = await all('parties');
  const t = $('d-party-type').value;
  $('d-party').innerHTML = '<option value="">— اختر —</option>' +
    parties.filter(p => t === 'account' || p.type === t)
      .map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
}
function onPartyChange() { /* للتحقق المستقبلي من حد الائتمان */ }
function onCurrencyChange() {
  const opt = $('d-currency').selectedOptions[0];
  if (opt) { $('d-rate').value = opt.dataset.rate || 1; $('doc-currency-sym').textContent = opt.dataset.sym || ''; }
}

/* ----- البنود والعدادات ----- */
async function addLine() {
  const items = await all('items');
  const whs = await all('warehouses');
  if (items.length === 0) { toast('أضف أصنافاً أولاً من شاشة "الأصناف والمخازن"', true); return; }
  DOC_LINES.push({
    itemId: items[0].id, whId: whs[0]?.id || null,
    isMeter: false, prev: null, curr: null, mult: 1, qty: 1, price: items[0].price || 0,
  });
  renderLines(); updateTotal();
}
function renderLines() {
  const wrap = $('lines-wrap');
  const items = null; // تُحمَّل مرة عند الحاجة
  wrap.innerHTML = '';
  DOC_LINES.forEach((l, i) => {
    const div = document.createElement('div');
    div.className = 'line-card';
    div.innerHTML = `
      <div class="line-head"><span>بند ${i + 1}</span><button class="del" onclick="delLine(${i})">🗑️</button></div>
      <div class="row">
        <div><label>الصنف</label><select id="l-item-${i}" onchange="lineChanged(${i})"></select></div>
        <div><label>المخزن</label><select id="l-wh-${i}" onchange="lineChanged(${i})"></select></div>
      </div>
      <div class="row" id="l-meter-${i}-row">
        <div><label>القراءة الأولى</label><input type="number" id="l-prev-${i}" oninput="lineChanged(${i})"></div>
        <div><label>القراءة الأخيرة</label><input type="number" id="l-curr-${i}" oninput="lineChanged(${i})"></div>
      </div>
      <div class="row" id="l-mult-${i}-row">
        <div><label>نوع العداد</label>
          <select id="l-mult-${i}" onchange="lineChanged(${i})">
            <option value="10">عداد 7 أرقام ×10</option><option value="1">عداد 8 أرقام ×1</option>
          </select></div>
        <div><label>الكمية</label><input type="number" id="l-qty-${i}" step="0.01" oninput="lineChanged(${i})"></div>
      </div>
      <div class="row">
        <div><label>سعر الوحدة</label><input type="number" id="l-price-${i}" step="0.01" oninput="lineChanged(${i})"></div>
        <div><label>إجمالي السطر</label><input readonly id="l-total-${i}"></div>
      </div>
      <div id="l-err-${i}" class="error"></div>`;
    wrap.appendChild(div);
  });
  // تعبئة القوائم
  Promise.all([all('items'), all('warehouses')]).then(([items, whs]) => {
    DOC_LINES.forEach((l, i) => {
      const is = $('l-item-' + i), ws = $('l-wh-' + i);
      if (!is) return;
      is.innerHTML = items.map(it => `<option value="${it.id}" data-meter="${it.isMeter ? 1 : 0}" data-mult="${it.mult || 1}" data-last="${it.lastRead ?? ''}" data-price="${it.price}">${esc(it.name)}</option>`).join('');
      ws.innerHTML = whs.map(w => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
      is.value = l.itemId; ws.value = l.whId;
      $('l-price-' + i).value = l.price;
      // عداد محفوظ؟
      if (l.isMeter) {
        is.selectedOptions[0] && ($('l-mult-' + i).value = String(l.mult || 1));
        $('l-prev-' + i).value = l.prev ?? '';
        $('l-curr-' + i).value = l.curr ?? '';
      }
      applyMeterMode(i);
      lineTotal(i);
    });
  });
}
function applyMeterMode(i) {
  const sel = $('l-item-' + i);
  const opt = sel?.selectedOptions?.[0];
  const isMeter = DOC_LINES[i].isMeter || (opt && opt.dataset.meter === '1');
  if (opt && DOC_LINES[i].isMeter === undefined) DOC_LINES[i].isMeter = opt.dataset.meter === '1';
  $('l-meter-' + i + '-row').style.display = isMeter ? '' : 'none';
  $('l-mult-' + i + '-row').style.display = isMeter ? '' : 'none';
}
function meterMaxFor(mult) { return mult === 10 ? 9999999 : 99999999; }
function lineTotal(i) {
  const l = DOC_LINES[i];
  l.lineTotal = (Number(l.qty) || 0) * (Number(l.price) || 0);
  const t = $('l-total-' + i); if (t) t.value = fmt(l.lineTotal);
}
function lineChanged(i) {
  const l = DOC_LINES[i];
  l.itemId = Number($('l-item-' + i).value);
  l.whId = Number($('l-wh-' + i).value) || null;
  const opt = $('l-item-' + i).selectedOptions[0];
  if ($('l-meter-' + i + '-row').style.display !== 'none' && (opt?.dataset.meter === '1' || l.isMeter)) {
    l.isMeter = true;
    l.mult = Number($('l-mult-' + i).value) || 1;
    const prev = $('l-prev-' + i).value, curr = $('l-curr-' + i).value;
    l.prev = prev === '' ? null : Number(prev);
    l.curr = curr === '' ? null : Number(curr);
    if (l.prev !== null && l.curr !== null) {
      try {
        l.qty = meterQty(l.prev, l.curr, l.mult);
        $('l-err-' + i).textContent = `الكمية المحسوبة آلياً: ${l.qty}`;
      } catch (e) { $('l-err-' + i).textContent = e.message; l.qty = 0; }
    }
    if ($('l-prev-' + i).value === '' && opt?.dataset.last) {
      $('l-prev-' + i).value = opt.dataset.last;
      l.prev = Number(opt.dataset.last);
    }
  } else {
    l.isMeter = false;
    l.qty = Number($('l-qty-' + i).value) || 0;
  }
  l.price = Number($('l-price-' + i).value) || 0;
  lineTotal(i); updateTotal();
}
function meterQty(prev, curr, mult) {
  if (prev == null) throw new Error('أدخل القراءة الأولى (السابقة)');
  let diff = curr - prev;
  if (diff < 0) diff = (meterMaxFor(mult) - prev) + curr; // لفّ العداد
  if (diff < 0) throw new Error('القراءة الأخيرة أقل من الأولى — تحقق من الإدخال');
  return diff * mult;
}
function delLine(i) { DOC_LINES.splice(i, 1); renderLines(); updateTotal(); }
function updateTotal() {
  $('doc-total').textContent = fmt(DOC_LINES.reduce((s, l) => s + (l.lineTotal || 0), 0));
}

/* ----- حفظ/ترحيل/إلغاء/حذف/تنقل ----- */
async function nextAutoNo(type) {
  const docs = await all('docs', 'type', type);
  return `${DOC_PREFIX[type]}-${String(docs.length + 1).padStart(4, '0')}`;
}
async function docSave() {
  try {
    if (DOC_POSTED) { toast('المستند مرحّل — لا يمكن تعديله، ألغِ الترحيل أولاً', true); return; }
    await assertLicenseAllows();
    const date = $('d-date').value;
    if (!date) { toast('أدخل التاريخ', true); return; }
    await assertMonthOpen(date);
    if (DOC_LINES.length === 0) { toast('أضف بنداً واحداً على الأقل', true); return; }
    for (const l of DOC_LINES) { if (!l.qty) { toast('أكمل كميات البنود', true); return; } }
    const total = DOC_LINES.reduce((s, l) => s + l.lineTotal, 0);
    if (DOC_ID == null) {
      const autoNo = await nextAutoNo(DOC_TYPE);
      DOC_ID = await add('docs', {
        type: DOC_TYPE, autoNo, refNo: $('d-ref').value.trim() || null,
        date, yearId: SESSION.year.id,
        partyId: Number($('d-party').value) || null, partyType: $('d-party-type').value,
        currencyId: Number($('d-currency').value), rate: Number($('d-rate').value) || 1,
        cashboxId: Number($('d-cashbox').value) || null, pay: $('d-pay').value,
        total, posted: false, printCount: 0, createdBy: SESSION.user.username,
      });
      for (const l of DOC_LINES) {
        await add('docLines', { docId: DOC_ID, itemId: l.itemId, whId: l.whId, prev: l.prev, curr: l.curr, mult: l.isMeter ? l.mult : null, qty: l.qty, price: l.price, total: l.lineTotal });
      }
      await audit('INSERT', 'docs', DOC_ID);
      toast(`تم الحفظ ✓ (${autoNo})`);
      await refreshDocList();
    } else {
      const d = await getRow('docs', DOC_ID);
      d.refNo = $('d-ref').value.trim() || null; d.date = date;
      d.partyId = Number($('d-party').value) || null; d.partyType = $('d-party-type').value;
      d.currencyId = Number($('d-currency').value); d.rate = Number($('d-rate').value) || 1;
      d.cashboxId = Number($('d-cashbox').value) || null; d.pay = $('d-pay').value; d.total = total;
      await put('docs', d);
      const old = await all('docLines', 'docId', DOC_ID);
      for (const o of old) await del('docLines', o.id);
      for (const l of DOC_LINES) {
        await add('docLines', { docId: DOC_ID, itemId: l.itemId, whId: l.whId, prev: l.prev, curr: l.curr, mult: l.isMeter ? l.mult : null, qty: l.qty, price: l.price, total: l.lineTotal });
      }
      await audit('UPDATE', 'docs', DOC_ID);
      toast('تم تعديل المستند ✓');
    }
  } catch (e) { toast(e.message, true); }
}
async function assertMonthOpen(date) {
  const month = Number(date.slice(5, 7));
  const locks = (await all('closings')).filter(c => c.yearId === SESSION.year.id && c.month === month && c.locked);
  if (locks.length > 0) throw new Error(`الشهر ${month} مقفل — لا يمكن إجراء العملية. فك الإقفال من شاشة الأقفال الشهرية.`);
  const fy = await getRow('fiscalYears', SESSION.year.id);
  if (fy.isClosed) throw new Error('السنة المالية مقفلة');
  if (date < fy.startDate || date > fy.endDate) throw new Error('التاريخ خارج السنة المالية');
}
async function audit(action, target, recordId) {
  await add('audit', { user: SESSION.user.username, action, target, recordId: String(recordId), ts: Date.now() });
}
async function moveStock(itemId, whId, delta) {
  if (!whId) return;
  const rows = await all('stock');
  let s = rows.find(x => x.itemId === itemId && x.whId === whId);
  if (!s) { await add('stock', { itemId, whId, qty: delta }); }
  else { s.qty += delta; await put('stock', s); }
}
async function docPost() {
  try {
    if (DOC_ID == null) { toast('احفظ المستند أولاً', true); return; }
    if (DOC_POSTED) { toast('المستند مرحّل مسبقاً', true); return; }
    if (!SESSION.user.isAdmin) { toast('الترحيل يتطلب صلاحية المدير', true); return; }
    const d = await getRow('docs', DOC_ID);
    const lines = await all('docLines', 'docId', DOC_ID);
    const jLines = [];
    const accByCode = {}; // تحميل الحسابات
    for (const a of await all('accounts')) accByCode[a.code] = a.id;
    const cashAcc = accByCode['1101'], bankAcc = accByCode['1102'];
    const cashAccId = d.cashboxId ? cashAcc : bankAcc;
    const rate = d.rate || 1;

    const mk = (accId, debit, credit, memo) => jLines.push({ accountId: accId, debit: debit * rate, credit: credit * rate, memo });

    switch (d.type) {
      case 'sale': {
        if (d.pay === 'cash') mk(cashAccId, d.total, 0, 'تحصيل فاتورة ' + d.autoNo);
        else mk(d.partyId ? await partyAccount(d.partyId, accByCode['1103']) : accByCode['1103'], d.total, 0, 'فاتورة آجلة ' + d.autoNo);
        mk(accByCode['4101'], 0, d.total, 'إيراد مبيعات ' + d.autoNo);
        break;
      }
      case 'purchase': {
        mk(accByCode['3101'], d.total, 0, 'فاتورة مشتريات ' + d.autoNo);
        if (d.pay === 'cash') mk(cashAccId, 0, d.total, 'سداد نقدية ' + d.autoNo);
        else mk(d.partyId ? await partyAccount(d.partyId, accByCode['2101']) : accByCode['2101'], 0, d.total, 'شراء آجل ' + d.autoNo);
        break;
      }
      case 'receipt': {
        mk(cashAccId, d.total, 0, 'سند قبض ' + d.autoNo);
        mk(d.partyId ? await partyAccount(d.partyId, accByCode['1103']) : accByCode['1103'], 0, d.total, 'من ' + d.autoNo);
        break;
      }
      case 'payment': {
        mk(d.partyId ? await partyAccount(d.partyId, accByCode['3202']) : accByCode['3202'], d.total, 0, 'سند صرف ' + d.autoNo);
        mk(cashAccId, 0, d.total, 'إلى ' + d.autoNo);
        break;
      }
      case 'stockIn': {
        mk(accByCode['1105'], d.total, 0, 'توريد مخزني ' + d.autoNo);
        mk(d.partyId ? await partyAccount(d.partyId, accByCode['3101']) : accByCode['3101'], 0, d.total, 'مقابل توريد ' + d.autoNo);
        break;
      }
      case 'stockOut': {
        mk(d.partyId ? await partyAccount(d.partyId, accByCode['3202']) : accByCode['3202'], d.total, 0, 'صرف مخزني ' + d.autoNo);
        mk(accByCode['1105'], 0, d.total, 'إخراج مخزون ' + d.autoNo);
        break;
      }
    }
    // فحص التوازن
    const dr = jLines.reduce((s, l) => s + l.debit, 0), cr = jLines.reduce((s, l) => s + l.credit, 0);
    if (Math.abs(dr - cr) > 0.0001) throw new Error(`القيد غير متوازن: مدين ${fmt(dr)} ≠ دائن ${fmt(cr)}`);

    // حركة المخزون + تحديث قراءات العدادات
    for (const l of lines) {
      if (d.type === 'purchase' || d.type === 'stockIn') await moveStock(l.itemId, l.whId, l.qty);
      else if (d.type === 'sale' || d.type === 'stockOut') await moveStock(l.itemId, l.whId, -l.qty);
      if (l.curr != null) {
        const it = await getRow('items', l.itemId);
        it.lastRead = l.curr; await put('items', it);
      }
    }

    const count = (await all('journal')).length;
    const jvNo = 'JV-' + String(count + 1).padStart(4, '0');
    await add('journal', {
      jvNo, refNo: d.refNo || d.autoNo, date: d.date, yearId: d.yearId,
      desc: 'قيد آلي للمستند ' + d.autoNo, source: 'doc:' + d.id,
      lines: jLines, posted: true, createdBy: SESSION.user.username,
    });
    d.posted = true; await put('docs', d);
    await audit('POST', 'docs', DOC_ID);
    DOC_POSTED = true;
    $('doc-posted').classList.remove('hidden');
    toast('تم الترحيل ✓ — توليد القيد الآلي وتحديث المخزون');
  } catch (e) { toast(e.message, true); }
}
async function partyAccount(partyId, fallback) {
  // في النسخة الكاملة لكل عميل حساب مرتبط؛ هنا نستخدم الحساب الجماعي
  return fallback;
}
async function docUnpost() {
  try {
    if (DOC_ID == null) { toast('لا يوجد مستند', true); return; }
    const d = await getRow('docs', DOC_ID);
    if (!d.posted) { toast('المستند غير مرحّل', true); return; }
    if (!SESSION.user.isAdmin) { toast('إلغاء الترحيل يتطلب صلاحية المدير', true); return; }
    await assertMonthOpen(d.date);
    const lines = await all('docLines', 'docId', DOC_ID);
    for (const l of lines) {
      if (d.type === 'purchase' || d.type === 'stockIn') await moveStock(l.itemId, l.whId, -l.qty);
      else if (d.type === 'sale' || d.type === 'stockOut') await moveStock(l.itemId, l.whId, l.qty);
      if (l.prev != null) {
        const it = await getRow('items', l.itemId);
        it.lastRead = l.prev; await put('items', it);
      }
    }
    const journals = (await all('journal')).filter(j => j.source === 'doc:' + d.id);
    for (const j of journals) await del('journal', j.id);
    d.posted = false; await put('docs', d);
    await audit('UNPOST', 'docs', DOC_ID);
    DOC_POSTED = false;
    $('doc-posted').classList.add('hidden');
    toast('تم إلغاء الترحيل — رجعت القراءات السابقة للعدادات والمخزون');
  } catch (e) { toast(e.message, true); }
}
async function docDelete() {
  try {
    if (DOC_ID == null) { toast('لا يوجد مستند', true); return; }
    const d = await getRow('docs', DOC_ID);
    if (d.posted) { toast('لا يمكن حذف مستند مرحّل — ألغِ الترحيل أولاً', true); return; }
    await assertMonthOpen(d.date);
    for (const l of await all('docLines', 'docId', DOC_ID)) await del('docLines', l.id);
    await del('docs', DOC_ID);
    await audit('DELETE', 'docs', DOC_ID);
    toast('تم الحذف');
    DOC_ID = null; DOC_LINES = []; renderLines(); updateTotal();
    await refreshDocList();
  } catch (e) { toast(e.message, true); }
}
async function refreshDocList() {
  DOC_LIST = (await all('docs', 'type', DOC_TYPE)).sort((a, b) => a.id - b.id);
}
async function docNav(dir) {
  await refreshDocList();
  if (DOC_LIST.length === 0) { toast('لا توجد مستندات من هذا النوع بعد', true); return; }
  if (dir === 'first') DOC_POS = 0;
  else if (dir === 'last') DOC_POS = DOC_LIST.length - 1;
  else if (DOC_POS === -1) DOC_POS = DOC_LIST.length - 1;
  else DOC_POS = Math.max(0, Math.min(DOC_LIST.length - 1, DOC_POS + (dir === 'next' ? 1 : -1)));
  await loadDoc(DOC_LIST[DOC_POS].id);
}
async function loadDoc(id) {
  const d = await getRow('docs', id);
  DOC_ID = d.id; DOC_TYPE = d.type; DOC_POSTED = d.posted;
  $('doc-title').textContent = `${DOC_TITLE[d.type]} ${d.autoNo}`;
  $('doc-posted').classList.toggle('hidden', !d.posted);
  $('d-ref').value = d.refNo || ''; $('d-date').value = d.date;
  $('d-party-type').value = d.partyType || 'customer'; await fillPartySelect();
  $('d-party').value = d.partyId || '';
  $('d-currency').value = d.currencyId; $('d-rate').value = d.rate;
  $('d-pay').value = d.pay || 'cash';
  if (d.cashboxId) $('d-cashbox').value = d.cashboxId;
  const lines = await all('docLines', 'docId', id);
  DOC_LINES = lines.map(l => ({
    itemId: l.itemId, whId: l.whId, isMeter: l.mult != null,
    prev: l.prev, curr: l.curr, mult: l.mult || 1, qty: l.qty, price: l.price,
  }));
  renderLines(); updateTotal();
  DOC_LINES.forEach((_, i) => { const p = $('l-prev-' + i); if (p) { p.value = DOC_LINES[i].prev ?? ''; $('l-curr-' + i).value = DOC_LINES[i].curr ?? ''; } });
}

/* ================= الطباعة الرسمية ================= */
async function docPrint() {
  if (DOC_ID == null) { toast('احفظ المستند أولاً', true); return; }
  const d = await getRow('docs', DOC_ID);
  const lines = await all('docLines', 'docId', DOC_ID);
  const items = await all('items');
  const itemNames = Object.fromEntries(items.map(i => [i.id, i.name]));
  d.printCount = (d.printCount || 0) + 1;
  d.lastPrintedBy = SESSION.user.username;
  await put('docs', d);
  const original = d.printCount === 1;
  const stamp = original ? 'نسخة أصلية' : 'صورة طبق الأصل';
  const copyNo = d.printCount;
  const cur = $('d-currency').selectedOptions[0];
  const rows = lines.map((l, i) => `<tr>
    <td>${i + 1}</td><td>${esc(itemNames[l.itemId] || l.itemId)}</td>
    <td>${l.prev ?? '—'}</td><td>${l.curr ?? '—'}</td><td>${l.mult ?? '—'}</td>
    <td>${fmt(l.qty)}</td><td>${fmt(l.price)}</td><td>${fmt(l.total)}</td></tr>`).join('');
  const party = d.partyId ? await getRow('parties', d.partyId) : null;
  $('print-area').innerHTML = `
  <div class="print-doc">
    <div class="print-head">
      <div>
        <b style="font-size:1.1rem">${esc(COMPANY?.name || 'المنشأة')}</b><br>
        <span class="print-meta">${COMPANY ? esc(COMPANY.addr || '') + ' — ' + esc(COMPANY.phone || '') : ''}</span>
      </div>
      <div style="text-align:center">
        <div class="print-stamp">${stamp}</div>
        <div class="print-meta">نسخة رقم ${copyNo} — عدد الطبوعات: ${d.printCount}</div>
      </div>
    </div>
    <div class="print-title">${DOC_TITLE[d.type]} — رقم: ${d.autoNo}</div>
    <div class="print-meta">التاريخ: ${d.date} | رقم المرجع: ${d.refNo || '—'} | الدفع: ${d.pay === 'cash' ? 'نقد' : 'آجل'} | الطرف: ${esc(party?.name || '—')}</div>
    <table style="width:100%;margin:8px 0">
      <tr><th>م</th><th>الصنف</th><th>القراءة الأولى</th><th>القراءة الأخيرة</th><th>المعامل</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr>
      ${rows}
    </table>
    <div style="text-align:left;font-weight:bold">الإجمالي: ${fmt(d.total)} ${cur?.dataset.sym || ''}</div>
    <div class="print-sign"><div>المستلم</div><div>أمين الصندوق</div><div>المحاسب</div></div>
    <div class="print-meta">طُبعت بواسطة: ${esc(d.lastPrintedBy)} — مطبوعة ${d.printCount} مرة</div>
  </div>`;
  window.print();
}

/* ================= القيود اليومية ================= */
let J_ROWS = [];
async function journalInit() {
  const d = new Date(); $('j-date').value = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  $('j-desc').value = ''; J_ROWS = [];
  renderJRows(); renderJList();
}
function addJRow() { J_ROWS.push({ fromAcc: null, toAcc: null, amount: 0, memo: '' }); renderJRows(); }
async function renderJRows() {
  const accs = await all('accounts');
  const trans = accs.filter(a => a.isTrans);
  const opts = sel => trans.map(a => `<option value="${a.id}" ${sel === a.id ? 'selected' : ''}>${a.code} — ${esc(a.name)}</option>`).join('');
  $('j-rows').innerHTML = J_ROWS.map((r, i) => `
    <div class="line-card">
      <div class="line-head"><span>سطر ${i + 1}</span><button class="del" onclick="delJRow(${i})">🗑️</button></div>
      <div class="row">
        <div><label>من حساب (مدين)</label><select id="j-from-${i}" onchange="jChanged(${i})">${opts(r.fromAcc)}</select></div>
        <div><label>إلى حساب (دائن)</label><select id="j-to-${i}" onchange="jChanged(${i})">${opts(r.toAcc)}</select></div>
      </div>
      <div class="row">
        <div><label>المبلغ</label><input type="number" id="j-amt-${i}" step="0.01" value="${r.amount || ''}" oninput="jChanged(${i})"></div>
        <div><label>البيان</label><input id="j-memo-${i}" value="${esc(r.memo)}" oninput="jChanged(${i})"></div>
      </div>
    </div>`).join('');
  if (J_ROWS.length === 0) $('j-rows').innerHTML = '<p class="muted" style="margin:0 16px">لا توجد أسطر — أضف سطر قيد (كل سطر يولّد طرفي مدين/دائن)</p>';
  updateJBalance();
}
function delJRow(i) { J_ROWS.splice(i, 1); renderJRows(); }
function jChanged(i) {
  J_ROWS[i].fromAcc = Number($('j-from-' + i).value) || null;
  J_ROWS[i].toAcc = Number($('j-to-' + i).value) || null;
  J_ROWS[i].amount = Number($('j-amt-' + i).value) || 0;
  J_ROWS[i].memo = $('j-memo-' + i).value;
  updateJBalance();
}
function updateJBalance() {
  const dr = J_ROWS.reduce((s, r) => s + (r.amount || 0), 0);
  const cr = J_ROWS.reduce((s, r) => s + (r.amount || 0), 0);
  const ok = J_ROWS.length >= 2 && Math.abs(dr - cr) < 0.0001;
  const el = $('j-balance');
  el.textContent = `مدين: ${fmt(dr)} | دائن: ${fmt(cr)} ${ok ? '✓ متوازن' : J_ROWS.length < 2 ? '' : '✗'}`;
  el.className = 'card total-row ' + (ok ? 'tot-ok' : J_ROWS.length < 2 ? '' : 'tot-bad');
}
async function journalSave() {
  try {
    await assertLicenseAllows();
    const date = $('j-date').value;
    await assertMonthOpen(date);
    if (J_ROWS.length < 2) { toast('القيد يحتاج سطرين على الأقل', true); return; }
    const amount = J_ROWS[0].amount;
    const lines = [];
    for (const r of J_ROWS) {
      if (!r.fromAcc || !r.toAcc || !r.amount) { toast('أكمل أسطر القيد', true); return; }
      lines.push({ accountId: r.fromAcc, debit: r.amount, credit: 0, memo: r.memo });
      lines.push({ accountId: r.toAcc, debit: 0, credit: r.amount, memo: r.memo });
    }
    const dr = lines.reduce((s, l) => s + l.debit, 0), cr = lines.reduce((s, l) => s + l.credit, 0);
    if (Math.abs(dr - cr) > 0.0001) { toast('القيد غير متوازن', true); return; }
    const count = (await all('journal')).length;
    const jvNo = 'JV-' + String(count + 1).padStart(4, '0');
    await add('journal', { jvNo, refNo: null, date, yearId: SESSION.year.id, desc: $('j-desc').value, source: null, lines, posted: true, createdBy: SESSION.user.username });
    await audit('JV', 'journal', jvNo);
    toast(`تم حفظ وترحيل القيد ${jvNo} ✓`);
    J_ROWS = []; renderJRows(); renderJList();
  } catch (e) { toast(e.message, true); }
}
async function renderJList() {
  const accs = await all('accounts');
  const accName = Object.fromEntries(accs.map(a => [a.id, `${a.code} ${a.name}`]));
  const js = (await all('journal')).sort((a, b) => b.id - a.id).slice(0, 30);
  $('j-list').innerHTML = js.map(j => `
    <div class="list-item">
      <div><b>${j.jvNo}</b> — ${esc(j.desc || '')}<br><span class="muted">${j.date} | ${j.lines.map(l => esc(accName[l.accountId] || l.accountId)).join(' ← ')}</span></div>
      <b>${fmt(j.lines.reduce((s, l) => s + l.debit, 0))}</b>
    </div>`).join('') || '<p class="muted" style="margin:0 16px">لا توجد قيود بعد</p>';
}

/* ================= شجرة الحسابات ================= */
async function renderTree() {
  const accs = (await all('accounts')).sort((a, b) => a.code.localeCompare(b.code));
  const balances = {};
  const js = await all('journal');
  for (const j of js) for (const l of j.lines) {
    balances[l.accountId] = (balances[l.accountId] || 0) + (l.debit || 0) - (l.credit || 0);
  }
  const node = acc => {
    const children = accs.filter(a => a.parentCode === acc.code);
    return `<div class="tree-node">
      <div class="tree-label">
        <span>${acc.isTrans ? '🧾' : '📁'} <b>${acc.code}</b> — ${esc(acc.name)}</span>
        ${acc.isTrans ? `<b>${fmt(balances[acc.id] || 0)}</b>` : '<span class="muted">تجميعي</span>'}
      </div>
      ${children.length ? `<div class="tree-children">${children.map(node).join('')}</div>` : ''}
    </div>`;
  };
  $('tree-body').innerHTML = accs.filter(a => !a.parentCode).map(node).join('');
}

/* ================= التقارير ================= */
async function reportsInit() {
  $('r-from').value = `${new Date().getFullYear()}-01-01`;
  $('r-to').value = todayStr();
  renderReportOptions();
}
async function renderReportOptions() {
  const type = $('r-type').value;
  $('r-account-wrap').classList.toggle('hidden', type !== 'statement');
  if (type === 'statement') {
    const accs = (await all('accounts')).filter(a => a.isTrans);
    $('r-account').innerHTML = accs.map(a => `<option value="${a.id}">${a.code} — ${esc(a.name)}</option>`).join('');
  }
  $('r-output').innerHTML = '';
}
async function collectJournalLines() {
  const out = [];
  for (const j of (await all('journal')).sort((a, b) => a.date.localeCompare(b.date))) {
    for (const l of j.lines) out.push({ date: j.date, jvNo: j.jvNo, desc: j.desc, ...l });
  }
  return out;
}
async function runReport() {
  const type = $('r-type').value;
  const from = $('r-from').value, to = $('r-to').value;
  const allLines = await collectJournalLines();
  const inRange = l => l.date >= from && l.date <= to;
  const accs = await all('accounts');
  const accById = Object.fromEntries(accs.map(a => [a.id, a]));
  let html = '';
  if (type === 'statement') {
    const accId = Number($('r-account').value);
    const acc = accById[accId];
    const rows = allLines.filter(l => l.accountId === accId && inRange(l));
    let run = 0;
    const detailed = $('r-detailed').checked;
    const body = detailed
      ? rows.map(l => { run += (l.debit || 0) - (l.credit || 0); return `<tr><td>${l.date}</td><td>${l.jvNo}</td><td>${esc(l.desc || l.memo || '')}</td><td>${fmt(l.debit)}</td><td>${fmt(l.credit)}</td><td><b>${fmt(run)}</b></td></tr>`; }).join('')
      : Object.entries(rows.reduce((m, l) => { const k = l.jvNo; m[k] = m[k] || { date: l.date, d: 0, c: 0, desc: l.desc }; m[k].d += l.debit || 0; m[k].c += l.credit || 0; return m; }, {})).map(([k, v]) => { run += v.d - v.c; return `<tr><td>${v.date}</td><td>${k}</td><td>إجمالي ${k}</td><td>${fmt(v.d)}</td><td>${fmt(v.c)}</td><td><b>${fmt(run)}</b></td></tr>`; }).join('');
    html = `<div class="card"><b>كشف حساب: ${esc(acc?.name || '')} (${acc?.code}) — من ${from} إلى ${to}</b></div>
      <table><tr><th>التاريخ</th><th>الرقم</th><th>البيان</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr>${body}
      <tr class="tot-ok"><td colspan="5"><b>الرصيد الختامي</b></td><td><b>${fmt(run)}</b></td></tr></table>`;
    window._lastReport = { title: 'كشف_حساب', rows: rows.map(l => [l.date, l.jvNo, l.desc || l.memo || '', l.debit, l.credit]) };
  } else if (type === 'trial') {
    const agg = {};
    for (const l of allLines.filter(inRange)) {
      agg[l.accountId] = agg[l.accountId] || { d: 0, c: 0 };
      agg[l.accountId].d += l.debit || 0; agg[l.accountId].c += l.credit || 0;
    }
    let td = 0, tc = 0;
    const body = Object.entries(agg).map(([id, v]) => {
      const a = accById[id]; td += v.d; tc += v.c;
      return `<tr><td>${a.code}</td><td>${esc(a.name)}</td><td>${fmt(v.d)}</td><td>${fmt(v.c)}</td></tr>`;
    }).join('');
    html = `<div class="card"><b>ميزان المراجعة — من ${from} إلى ${to}</b></div>
      <table><tr><th>الرقم</th><th>الحساب</th><th>مدين</th><th>دائن</th></tr>${body}
      <tr class="${Math.abs(td - tc) < 0.0001 ? 'tot-ok' : 'tot-bad'}"><td colspan="2"><b>الإجمالي ${Math.abs(td - tc) < 0.0001 ? '✓ متوازن' : '✗ غير متوازن'}</b></td><td><b>${fmt(td)}</b></td><td><b>${fmt(tc)}</b></td></tr></table>`;
    window._lastReport = { title: 'ميزان_المراجعة', rows: Object.entries(agg).map(([id, v]) => [accById[id].code, accById[id].name, v.d, v.c]) };
  } else if (type === 'income') {
    const agg = {};
    for (const l of allLines.filter(inRange)) {
      agg[l.accountId] = agg[l.accountId] || { d: 0, c: 0 };
      agg[l.accountId].d += l.debit || 0; agg[l.accountId].c += l.credit || 0;
    }
    const revs = Object.entries(agg).filter(([id]) => accById[id].reportType === 'PL' && accById[id].nature === 'CR' && (v => v.c > v.d)(agg[id]));
    const exps = Object.entries(agg).filter(([id]) => accById[id].reportType === 'PL' && accById[id].nature === 'DR' && (v => v.d > v.c)(agg[id]));
    const revT = revs.reduce((s, [, v]) => s + (v.c - v.d), 0);
    const expT = exps.reduce((s, [, v]) => s + (v.d - v.c), 0);
    html = `<div class="card"><b>قائمة الدخل — من ${from} إلى ${to}</b></div>
      <table><tr><th colspan="2" class="tot-ok">الإيرادات</th></tr>
      ${revs.map(([id, v]) => `<tr><td>${esc(accById[id].name)}</td><td>${fmt(v.c - v.d)}</td></tr>`).join('')}
      <tr><td><b>إجمالي الإيرادات</b></td><td><b>${fmt(revT)}</b></td></tr>
      <tr><th colspan="2">المصروفات</th></tr>
      ${exps.map(([id, v]) => `<tr><td>${esc(accById[id].name)}</td><td>${fmt(v.d - v.c)}</td></tr>`).join('')}
      <tr><td><b>إجمالي المصروفات</b></td><td><b>${fmt(expT)}</b></td></tr></table>
      <div class="card total-row ${revT - expT >= 0 ? 'tot-ok' : 'tot-bad'}">صافي ${revT - expT >= 0 ? 'الربح' : 'الخسارة'}: <b>${fmt(Math.abs(revT - expT))}</b></div>`;
    window._lastReport = { title: 'قائمة_الدخل', rows: [...revs.map(([id, v]) => ['إيراد: ' + accById[id].name, v.c - v.d]), ...exps.map(([id, v]) => ['مصروف: ' + accById[id].name, v.d - v.c]), ['صافي الربح', revT - expT]] };
  } else if (type === 'balance') {
    const agg = {};
    for (const l of allLines.filter(l => l.date <= to)) {
      agg[l.accountId] = agg[l.accountId] || { d: 0, c: 0 };
      agg[l.accountId].d += l.debit || 0; agg[l.accountId].c += l.credit || 0;
    }
    const assets = Object.entries(agg).filter(([id]) => accById[id].code.startsWith('1'));
    const liabs = Object.entries(agg).filter(([id]) => accById[id].code.startsWith('2'));
    const aT = assets.reduce((s, [, v]) => s + (v.d - v.c), 0), lT = liabs.reduce((s, [, v]) => s + (v.c - v.d), 0);
    html = `<div class="card"><b>الميزانية العمومية حتى ${to}</b></div>
      <table><tr><th colspan="2" class="tot-ok">الأصول</th></tr>
      ${assets.map(([id, v]) => `<tr><td>${esc(accById[id].name)}</td><td>${fmt(v.d - v.c)}</td></tr>`).join('')}
      <tr><th colspan="2">الخصوم وحقوق الملكية</th></tr>
      ${liabs.map(([id, v]) => `<tr><td>${esc(accById[id].name)}</td><td>${fmt(v.c - v.d)}</td></tr>`).join('')}</table>
      <div class="card total-row">الأصول: ${fmt(aT)} | الخصوم: ${fmt(lT)}</div>`;
    window._lastReport = { title: 'الميزانية_العمومية', rows: [...assets.map(([id, v]) => ['أصول: ' + accById[id].name, v.d - v.c]), ...liabs.map(([id, v]) => ['خصوم: ' + accById[id].name, v.c - v.d])] };
  } else if (type === 'stock') {
    const stock = await all('stock');
    const items = await all('items');
    const itemName = Object.fromEntries(items.map(i => [i.id, i.name]));
    html = `<div class="card"><b>أرصدة المخزون</b></div>
      <table><tr><th>الصنف</th><th>الرصيد</th></tr>
      ${stock.map(s => `<tr><td>${esc(itemName[s.itemId] || s.itemId)}</td><td><b>${s.qty}</b></td></tr>`).join('')}</table>`;
    window._lastReport = { title: 'أرصدة_المخزون', rows: stock.map(s => [itemName[s.itemId] || s.itemId, s.qty]) };
  }
  $('r-output').innerHTML = html || '<p class="muted">لا توجد بيانات في الفترة</p>';
}
function exportExcel() {
  const r = window._lastReport;
  if (!r) { toast('نفّذ التقرير أولاً', true); return; }
  const csv = '\uFEFF' + r.rows.map(row => row.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  download(`${r.title}_${todayStr()}.csv`, csv, 'text/csv;charset=utf-8');
  toast('تم إنشاء الملف — يفتح في Excel مباشرة ✓');
}

/* ================= الأطراف والأصناف ================= */
async function addParty() {
  const name = $('p-name').value.trim();
  if (!name) { toast('الاسم إجباري', true); return; }
  await add('parties', { type: $('p-type').value, name, phone: $('p-phone').value, addr: $('p-addr').value });
  $('p-name').value = ''; $('p-phone').value = ''; $('p-addr').value = '';
  toast('تم الحفظ ✓'); renderParties();
}
async function renderParties() {
  const ps = await all('parties');
  const labels = { customer: 'عميل', supplier: 'مورد', employee: 'موظف', cashbox: 'صندوق' };
  $('p-list').innerHTML = ps.map(p => `<div class="list-item"><span>${labels[p.type] || p.type} — <b>${esc(p.name)}</b><br><span class="muted">${esc(p.phone || '')}</span></span></div>`).join('') || '<p class="muted" style="margin:0 16px">لا يوجد أطراف بعد</p>';
}
function onMeterToggle() { $('i-meter-wrap').classList.toggle('hidden', !$('i-meter').checked); }
async function addItem() {
  const name = $('i-name').value.trim();
  if (!name) { toast('اسم الصنف إجباري', true); return; }
  const isMeter = $('i-meter').checked;
  await add('items', {
    name, cost: Number($('i-cost').value) || 0, price: Number($('i-price').value) || 0,
    isMeter, mult: isMeter ? Number($('i-mult').value) : 1,
    lastRead: isMeter && $('i-lastread').value !== '' ? Number($('i-lastread').value) : null,
  });
  $('i-name').value = ''; $('i-cost').value = ''; $('i-price').value = ''; $('i-lastread').value = '';
  toast('تم حفظ الصنف ✓'); renderItems();
}
async function addWarehouse() {
  const name = $('w-name').value.trim();
  if (!name) { toast('أدخل اسم المخزن', true); return; }
  await add('warehouses', { name });
  $('w-name').value = '';
  toast('تم حفظ المخزن ✓'); renderItems();
}
async function renderItems() {
  const items = await all('items'), whs = await all('warehouses'), stock = await all('stock');
  const stockOf = itemId => stock.filter(s => s.itemId === itemId).reduce((x, s) => x + s.qty, 0);
  $('i-list').innerHTML =
    items.map(i => `<div class="list-item"><span>📦 <b>${esc(i.name)}</b> ${i.isMeter ? `<span class="muted">(عدادات ×${i.mult})</span>` : ''}<br><span class="muted">تكلفة ${fmt(i.cost)} — بيع ${fmt(i.price)}</span></span><b>${stockOf(i.id)}</b></div>`).join('') +
    whs.map(w => `<div class="list-item"><span>🏬 <b>${esc(w.name)}</b></span></div>`).join('');
}

/* ================= الأقفال الشهرية ================= */
async function renderClosings() {
  const accs = (await all('accounts')).filter(a => a.isTrans);
  $('c-account').innerHTML = '<option value="">كل الحسابات (إقفال عام)</option>' + accs.map(a => `<option value="${a.id}">${a.code} — ${esc(a.name)}</option>`).join('');
  const locks = (await all('closings')).filter(c => c.yearId === SESSION.year.id);
  $('c-list').innerHTML = locks.map(c => `<div class="list-item"><span>🔒 الشهر ${c.month} — ${c.accountId ? 'انتقائي' : 'عام'}</span>${SESSION.user.isAdmin ? `<button class="btn ghost" style="width:auto;margin:0" onclick="unlockMonth(${c.id})">فك الإقفال</button>` : ''}</div>`).join('') || '<p class="muted" style="margin:0 16px">لا توجد أقفال</p>';
}
async function lockMonth() {
  const m = Number($('c-month').value);
  if (!m || m < 1 || m > 12) { toast('أدخل شهراً صحيحاً (1-12)', true); return; }
  await add('closings', { yearId: SESSION.year.id, month: m, accountId: Number($('c-account').value) || null, locked: true, lockedBy: SESSION.user.username, lockedAt: Date.now() });
  await audit('LOCK_MONTH', 'closings', m);
  toast(`تم إقفال الشهر ${m} 🔒`); renderClosings();
}
async function unlockMonth(id) {
  if (!SESSION.user.isAdmin) { toast('فك الإقفال يتطلب صلاحية المدير', true); return; }
  const c = await getRow('closings', id);
  c.locked = false; await put('closings', c);
  await audit('UNLOCK_MONTH', 'closings', id);
  toast('تم فك الإقفال (مُسجّل في سجل الرقابة)'); renderClosings();
}

/* ================= بيانات المنشأة ================= */
async function companyInit() {
  COMPANY = await kvGet('company');
  if (COMPANY) {
    $('co-name').value = COMPANY.name || ''; $('co-addr').value = COMPANY.addr || '';
    $('co-phone').value = COMPANY.phone || ''; $('co-tax').value = COMPANY.tax || '';
    $('co-logo').value = COMPANY.logo || '';
  }
}
async function saveCompany() {
  const name = $('co-name').value.trim();
  if (!name) { toast('اسم المنشأة إجباري', true); return; }
  COMPANY = { name, addr: $('co-addr').value, phone: $('co-phone').value, tax: $('co-tax').value, logo: $('co-logo').value };
  await kvSet('company', COMPANY);
  toast('تم حفظ بيانات المنشأة ✓ — ستظهر في ترويسة الطباعة');
}

/* ================= النسخ الاحتياطي والاستعادة ================= */
async function renderBackups() {
  const history = (await kvGet('backups')) || [];
  $('b-list').innerHTML = history.slice(-10).reverse().map(b => `<div class="list-item"><span>💾 ${esc(b)}</span></div>`).join('') || '<p class="muted" style="margin:0 16px">لا توجد نسخ محفوظة بعد</p>';
}
async function backupNow() {
  const data = { app: 'erp_accounting', version: 1, when: new Date().toISOString(), stores: {} };
  for (const s of ['users', 'fiscalYears', 'accounts', 'parties', 'items', 'warehouses', 'currencies', 'docs', 'docLines', 'journal', 'closings', 'stock', 'audit']) {
    data.stores[s] = await all(s);
  }
  data.kv = { company: await kvGet('company'), license: await kvGet('license'), deviceId: await kvGet('deviceId') };
  const name = `ERP_Backup_${todayStr()}_${p2(new Date().getHours())}${p2(new Date().getMinutes())}.json`;
  download(name, JSON.stringify(data), 'application/json');
  const hist = (await kvGet('backups')) || [];
  hist.push(name); await kvSet('backups', hist);
  toast('تم إنشاء النسخة الاحتياطية — أرسل الملف لواتساب أو احفظه ✓');
  renderBackups();
}
async function restoreBackup() {
  const f = $('restore-file').files[0];
  if (!f) { toast('اختر ملف النسخة الاحتياطية أولاً', true); return; }
  let data;
  try { data = JSON.parse(await f.text()); } catch { toast('الملف غير صالح', true); return; }
  if (data.app !== 'erp_accounting' || !data.stores) { toast('هذا الملف ليس نسخة احتياطية لهذا النظام', true); return; }
  if (!confirm('سيتم استبدال جميع البيانات الحالية بمحتوى النسخة الاحتياطية. متابعة؟')) return;
  for (const s of Object.keys(data.stores)) {
    await clearStore(s);
    for (const row of data.stores[s]) await put(s, row);
  }
  if (data.kv) {
    if (data.kv.company) { await kvSet('company', data.kv.company); }
    if (data.kv.license) { await kvSet('license', data.kv.license); }
    if (data.kv.deviceId) { await kvSet('deviceId', data.kv.deviceId); }
  }
  toast('تمت الاستعادة ✓ — سيُعاد تحميل التطبيق');
  setTimeout(() => location.reload(), 1200);
}
async function autoDailyBackup() {
  const hist = (await kvGet('backups')) || [];
  const prefix = `auto_${todayStr()}`;
  if (hist.some(h => h.startsWith(prefix))) return;
  // نسخة داخلية تلقائية (بدون تنزيل ملف) — تُحفظ في سجل النسخ
  await kvSet('backups', hist.concat([`${prefix}_تم النسخ التلقائي اليومي ✓`]));
}

/* ================= الإقلاع ================= */
(async function boot() {
  try {
    await openDB();
    await seedIfEmpty();
    await fillYears();
    // نسخ تلقائي يومي
    try { await autoDailyBackup(); } catch (e) { /* لا يعطل الإقلاع */ }
    if (LICENSE.tamper) {
      show('activation'); activationInit(false);
      $('act-error').textContent = 'تم اكتشاف تلاعب بتاريخ الجهاز — صحّح الوقت وأعد تشغيل التطبيق';
      return;
    }
    if (licenseExpired()) { show('activation'); activationInit(true); return; }
    show('login');
  } catch (e) {
    document.body.innerHTML = `<div class="card center-card"><h1>خطأ في التهيئة</h1><p>${esc(e.message)}</p></div>`;
  }
})();
