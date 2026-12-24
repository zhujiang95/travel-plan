/* ===== 旅行规划 travel-plan · 数据存储层 =====
 * localStorage 即时写兜底；宿主模式（window.XJ 存在，../../js/sync.js 提供 XJSync）
 * 按 seq 分区协议同步单分区：travel.plans（旅行计划）。
 * 独立运行（直接打开模块页）为纯 localStorage，无服务器配置。
 * 数据模型：
 *   plan = { id, title(≤30), destination(≤30), emoji, startDate('YYYY-MM-DD'),
 *            endDate, status:'plan'|'ongoing'|'done', budget(数字,0=未设),
 *            spent(已花费数字), impression(≤300), notes(攻略备注≤500),
 *            days: [{ date:'YYYY-MM-DD', items: [{ id, time('HH:MM'可空), text(≤50), done }] }],
 *            packing: [{ id, text(≤30), cat:证件|衣物|电子|洗漱|药品|其他, done }],
 *            tickets: [{ id, date('YYYY-MM-DD'乘车日,可空), no(车次/航班号≤20), from(出发站≤20),
 *                       to(到达站≤20), depart('HH:MM'可空), arrive('HH:MM'可空),
 *                       amount(数字,0=未填), photo(票据照片dataURL,仅接受data:image/开头且长度<400000,可空),
 *                       note(≤50) }], ts }
 * 多端合并：计划按 id 并集（本地新增都保留）。
 *   取舍：plan 嵌套层级深（days→items / packing / tickets 三个数组），做条目级合并复杂且易错，
 *   因此同 id 计划整体本地优先、远端同 id 改动不并入；只并集"另一端新建的计划"。
 *   并发编辑同一计划时后同步端会覆盖对端改动（无墓碑可能"复活"删除，家庭多端场景可接受）。
 *   票据照片 photo 为 dataURL，随计划整体同步；计划内整体本地优先的取舍已有，照片随之一起覆盖。
 * 备份导出：AndroidBridge.saveBackup(json, fileName)
 */
window.TP = window.TP || {};
window.TP.version = '1.2.0';

(function () {
  'use strict';

  var SEC_PLANS = 'travel.plans';
  var KEY_PLANS = 'tp_plans_v1';
  var KEY_META = 'tp_meta_plans_v1';

  var EMOJIS = ['✈️', '🚄', '🚗', '🏝️', '🏔️', '🌃', '🎡', '⛺', '🧳', '🗺️', '🌊', '🦌'];
  var CATS = ['证件', '衣物', '电子', '洗漱', '药品', '其他'];
  var STATUSES = ['plan', 'ongoing', 'done'];
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var MAX_DAYS = 60; // 一次生成的天数上限，防异常区间撑爆

  function emptyMeta() { return { ver: '', ts: 0, dirty: false }; }

  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (raw != null) return JSON.parse(raw);
    } catch (e) { /* 忽略损坏数据 */ }
    return fallback;
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); }
    catch (e) { if (store.onQuota) store.onQuota(); }
  }
  function genVer() {
    var n = new Date();
    function p(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
    return 'v' + n.getFullYear() + p(n.getMonth() + 1) + p(n.getDate()) +
      p(n.getHours()) + p(n.getMinutes()) + p(n.getSeconds()) +
      Math.random().toString(36).slice(2, 6);
  }
  function newId() {
    return 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  }
  function pad2(x) { x = String(x); return x.length < 2 ? '0' + x : x; }
  function todayStr() {
    var n = new Date();
    return n.getFullYear() + '-' + pad2(n.getMonth() + 1) + '-' + pad2(n.getDate());
  }
  function normDate(s) {
    s = String(s || '');
    return DATE_RE.test(s) ? s : '';
  }
  // 'YYYY-MM-DD' 加 n 天，返回 'YYYY-MM-DD'
  function addDays(dateStr, n) {
    if (!DATE_RE.test(dateStr)) return '';
    var y = +dateStr.slice(0, 4), m = +dateStr.slice(5, 7), d = +dateStr.slice(8, 10);
    var t = new Date(y, m - 1, d + n);
    return t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate());
  }
  function num0(v) {
    var n = +v;
    return (isFinite(n) && n > 0) ? Math.round(n * 100) / 100 : 0;
  }

  /* ---------- 规范化 ---------- */
  function normTime(t) {
    var m = /^(\d{1,2}):(\d{1,2})$/.exec(String(t || ''));
    if (!m) return '';
    var h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return '';
    return pad2(h) + ':' + pad2(mi);
  }
  function normDayItem(it) {
    it = it || {};
    return {
      id: String(it.id || ''),
      time: normTime(it.time),
      text: String(it.text || '').trim().slice(0, 50),
      done: !!it.done
    };
  }
  function normDay(d) {
    d = d || {};
    var items = (Array.isArray(d.items) ? d.items : []).map(normDayItem)
      .filter(function (r) { return r.id && r.text; });
    return { date: normDate(d.date), items: items };
  }
  function normPack(pk) {
    pk = pk || {};
    return {
      id: String(pk.id || ''),
      text: String(pk.text || '').trim().slice(0, 30),
      cat: CATS.indexOf(pk.cat) >= 0 ? pk.cat : '其他',
      done: !!pk.done
    };
  }
  function normTicket(tk) {
    tk = tk || {};
    var photo = String(tk.photo || '');
    if (!(photo.indexOf('data:image/') === 0 && photo.length < 400000)) photo = '';
    return {
      id: String(tk.id || ''),
      date: normDate(tk.date),
      no: String(tk.no || '').trim().slice(0, 20),
      from: String(tk.from || '').trim().slice(0, 20),
      to: String(tk.to || '').trim().slice(0, 20),
      depart: normTime(tk.depart),
      arrive: normTime(tk.arrive),
      amount: num0(tk.amount),
      photo: photo,
      note: String(tk.note || '').trim().slice(0, 50)
    };
  }
  function normPlan(p) {
    p = p || {};
    var days = (Array.isArray(p.days) ? p.days : []).map(normDay)
      .filter(function (d) { return d.date; });
    days.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
    var packing = (Array.isArray(p.packing) ? p.packing : []).map(normPack)
      .filter(function (r) { return r.id && r.text; });
    var tickets = (Array.isArray(p.tickets) ? p.tickets : []).map(normTicket)
      .filter(function (r) { return r.id; });
    return {
      id: String(p.id || ''),
      title: String(p.title || '').trim().slice(0, 30) || '新计划',
      destination: String(p.destination || '').trim().slice(0, 30),
      emoji: EMOJIS.indexOf(p.emoji) >= 0 ? p.emoji : '✈️',
      startDate: normDate(p.startDate),
      endDate: normDate(p.endDate),
      status: STATUSES.indexOf(p.status) >= 0 ? p.status : 'plan',
      budget: num0(p.budget),
      spent: num0(p.spent),
      impression: String(p.impression || '').slice(0, 300),
      notes: String(p.notes || '').slice(0, 500),
      days: days,
      packing: packing,
      tickets: tickets,
      ts: +p.ts || 0
    };
  }
  // 起止日期合法且 start<=end 时，按天生成空行程框架（每天一条空 items）
  function genDays(start, end) {
    start = normDate(start);
    end = normDate(end);
    var out = [];
    if (!start || !end || start > end) return out;
    var d = start, guard = 0;
    while (d <= end && guard++ < MAX_DAYS) {
      out.push({ date: d, items: [] });
      d = addDays(d, 1);
    }
    return out;
  }

  /* ---------- 主体 ---------- */
  var store = {
    plans: [],
    metaPlans: emptyMeta(),
    onChange: null,
    onQuota: null,
    EMOJIS: EMOJIS,
    CATS: CATS,
    STATUSES: STATUSES,
    todayStr: todayStr,
    genVer: genVer,
    newId: newId,
    normDate: normDate,
    addDays: addDays,
    genDays: genDays
  };
  window.TP.store = store;

  function persistPlans() {
    saveJSON(KEY_PLANS, store.plans);
    saveJSON(KEY_META, store.metaPlans);
  }

  // 远端数据落地（seq 分区协议 write）
  store.adoptPlans = function (data, ts, ver) {
    store.plans = (Array.isArray(data) ? data : []).map(normPlan).filter(function (r) { return r.id; });
    store.metaPlans = { ver: ver || genVer(), ts: ts || 0, dirty: false };
    persistPlans();
    if (store.onChange) store.onChange();
  };

  store.load = function () {
    var raw = loadJSON(KEY_PLANS, []);
    store.plans = (Array.isArray(raw) ? raw : []).map(normPlan).filter(function (r) { return r.id; });
    var m = loadJSON(KEY_META, null);
    store.metaPlans = (m && typeof m.ts === 'number') ? m : emptyMeta();
    if (store.metaPlans.dirty === undefined) store.metaPlans.dirty = false;
    // 存量数据补版本号：只生成本地版本号；有存量时标脏等待上传
    if (!store.metaPlans.ver) {
      store.metaPlans = { ver: genVer(), ts: Date.now(), dirty: store.plans.length > 0 };
      saveJSON(KEY_META, store.metaPlans);
    }
  };

  // 数据版本刷新 + 标脏（所有写操作都经此持久化并触发防抖推送）
  function bump() {
    store.metaPlans = { ver: genVer(), ts: Date.now(), dirty: true };
    persistPlans();
    if (window.XJSync) window.XJSync.markDirty(SEC_PLANS);
    if (store.onChange) store.onChange(); // 本地写操作即时刷新 UI
  }

  /* ---------- 冲突合并 ---------- */
  // 计划按 id 并集：远端新增计划追加末尾；同 id 计划本地整体优先。
  // 取舍见文件头注释：嵌套层级深，不做 days/packing/tickets 条目级合并。
  function mergePlans(remote) {
    var R = (Array.isArray(remote) ? remote : []).map(normPlan).filter(function (r) { return r.id; });
    var out = store.plans.slice();
    var seen = {};
    out.forEach(function (p) { seen[p.id] = 1; });
    R.forEach(function (rp) {
      if (!seen[rp.id]) { out.push(rp); seen[rp.id] = 1; }
    });
    return out;
  }

  /* ---------- 计划 CRUD ---------- */
  store.plan = function (id) {
    for (var i = 0; i < store.plans.length; i++) if (store.plans[i].id === id) return store.plans[i];
    return null;
  };
  store.planAdd = function (fields) {
    fields = fields || {};
    var p = normPlan({
      id: newId(),
      title: fields.title,
      destination: fields.destination,
      emoji: fields.emoji,
      startDate: fields.startDate,
      endDate: fields.endDate,
      status: 'plan',
      budget: 0,
      spent: 0,
      impression: '',
      notes: '',
      days: genDays(fields.startDate, fields.endDate),
      packing: [],
      tickets: [],
      ts: Date.now()
    });
    store.plans.push(p);
    bump();
    return p.id;
  };
  store.planUpdate = function (id, patch) {
    var p = store.plan(id);
    if (!p) return;
    patch = patch || {};
    if (patch.title !== undefined) p.title = normPlan({ title: patch.title }).title;
    if (patch.destination !== undefined) p.destination = String(patch.destination).trim().slice(0, 30);
    if (patch.emoji !== undefined && EMOJIS.indexOf(patch.emoji) >= 0) p.emoji = patch.emoji;
    if (patch.startDate !== undefined) p.startDate = normDate(patch.startDate);
    if (patch.endDate !== undefined) p.endDate = normDate(patch.endDate);
    if (patch.status !== undefined && STATUSES.indexOf(patch.status) >= 0) p.status = patch.status;
    if (patch.budget !== undefined) p.budget = num0(patch.budget);
    if (patch.spent !== undefined) p.spent = num0(patch.spent);
    if (patch.impression !== undefined) p.impression = String(patch.impression).slice(0, 300);
    if (patch.notes !== undefined) p.notes = String(patch.notes).slice(0, 500);
    bump();
  };
  store.planRemove = function (id) {
    store.plans = store.plans.filter(function (p) { return p.id !== id; });
    bump();
  };

  /* ---------- 每日行程 ---------- */
  function findDay(p, date) {
    for (var i = 0; i < p.days.length; i++) if (p.days[i].date === date) return p.days[i];
    return null;
  }
  // 添加一天：给 date 用给定日期（须合法且不重复），否则顺延最后一天/起日期/今天
  store.dayAdd = function (pid, dateStr) {
    var p = store.plan(pid);
    if (!p) return '';
    var date = normDate(dateStr);
    if (!date) {
      date = p.days.length ? addDays(p.days[p.days.length - 1].date, 1)
        : (p.startDate || todayStr());
    }
    var guard = 0;
    while (findDay(p, date) && guard++ < MAX_DAYS) date = addDays(date, 1);
    if (!date || findDay(p, date)) return '';
    p.days.push({ date: date, items: [] });
    p.days.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
    bump();
    return date;
  };
  store.dayRemove = function (pid, date) {
    var p = store.plan(pid);
    if (!p) return;
    p.days = p.days.filter(function (d) { return d.date !== date; });
    bump();
  };
  store.itemAdd = function (pid, date, text, time) {
    var p = store.plan(pid);
    var d = p && findDay(p, date);
    if (!d) return;
    var t = String(text || '').trim().slice(0, 50);
    if (!t) return;
    d.items.push({ id: newId(), time: normTime(time), text: t, done: false });
    bump();
  };
  store.itemUpdate = function (pid, date, iid, patch) {
    var p = store.plan(pid);
    var d = p && findDay(p, date);
    if (!d) return;
    patch = patch || {};
    for (var i = 0; i < d.items.length; i++) {
      if (d.items[i].id !== iid) continue;
      if (patch.text !== undefined) {
        var t = String(patch.text).trim().slice(0, 50);
        if (t) d.items[i].text = t;
      }
      if (patch.time !== undefined) d.items[i].time = normTime(patch.time);
      break;
    }
    bump();
  };
  store.itemToggle = function (pid, date, iid) {
    var p = store.plan(pid);
    var d = p && findDay(p, date);
    if (!d) return;
    for (var i = 0; i < d.items.length; i++) {
      if (d.items[i].id === iid) { d.items[i].done = !d.items[i].done; break; }
    }
    bump();
  };
  store.itemRemove = function (pid, date, iid) {
    var p = store.plan(pid);
    var d = p && findDay(p, date);
    if (!d) return;
    d.items = d.items.filter(function (it) { return it.id !== iid; });
    bump();
  };

  /* ---------- 携带清单 ---------- */
  store.packAdd = function (pid, text, cat) {
    var p = store.plan(pid);
    if (!p) return;
    var t = String(text || '').trim().slice(0, 30);
    if (!t) return;
    p.packing.push({ id: newId(), text: t, cat: CATS.indexOf(cat) >= 0 ? cat : '其他', done: false });
    bump();
  };
  store.packToggle = function (pid, pkId) {
    var p = store.plan(pid);
    if (!p) return;
    for (var i = 0; i < p.packing.length; i++) {
      if (p.packing[i].id === pkId) { p.packing[i].done = !p.packing[i].done; break; }
    }
    bump();
  };
  store.packRemove = function (pid, pkId) {
    var p = store.plan(pid);
    if (!p) return;
    p.packing = p.packing.filter(function (pk) { return pk.id !== pkId; });
    bump();
  };
  store.packClearDone = function (pid) {
    var p = store.plan(pid);
    if (!p) return;
    p.packing = p.packing.filter(function (pk) { return !pk.done; });
    bump();
  };

  /* ---------- 车票 / 大交通 ---------- */
  store.ticketAdd = function (pid, t) {
    var p = store.plan(pid);
    if (!p) return;
    var rec = normTicket(t);
    if (!rec.no && !rec.from && !rec.to) return; // 车次与站点全空不入库
    rec.id = newId();
    p.tickets.push(rec);
    bump();
  };
  store.ticketUpdate = function (pid, tid, patch) {
    var p = store.plan(pid);
    if (!p) return;
    patch = patch || {};
    for (var i = 0; i < p.tickets.length; i++) {
      if (p.tickets[i].id !== tid) continue;
      var cur = p.tickets[i];
      p.tickets[i] = normTicket({
        id: cur.id,
        date: patch.date !== undefined ? patch.date : cur.date,
        no: patch.no !== undefined ? patch.no : cur.no,
        from: patch.from !== undefined ? patch.from : cur.from,
        to: patch.to !== undefined ? patch.to : cur.to,
        depart: patch.depart !== undefined ? patch.depart : cur.depart,
        arrive: patch.arrive !== undefined ? patch.arrive : cur.arrive,
        amount: patch.amount !== undefined ? patch.amount : cur.amount,
        photo: patch.photo !== undefined ? patch.photo : cur.photo,
        note: patch.note !== undefined ? patch.note : cur.note
      });
      break;
    }
    bump();
  };
  store.ticketRemove = function (pid, tid) {
    var p = store.plan(pid);
    if (!p) return;
    p.tickets = p.tickets.filter(function (tk) { return tk.id !== tid; });
    bump();
  };

  /* ---------- 统计 ---------- */
  store.stats = function () {
    var active = 0, done = 0;
    store.plans.forEach(function (p) {
      if (p.status === 'done') done++; else active++;
    });
    return { total: store.plans.length, active: active, done: done };
  };

  /* ---------- 备份 ---------- */
  store.exportJSON = function () {
    return {
      app: 'mini-family',
      module: 'travel-plan',
      version: window.TP.version,
      exportedAt: new Date().toISOString(),
      plans: store.plans
    };
  };
  // 导入按计划 id 并集合并（同 id 本地整体优先），不覆盖现有数据
  store.importJSON = function (obj) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.plans)) return false;
    store.plans = mergePlans(obj.plans);
    bump();
    return true;
  };
  store.clearAll = function () {
    store.plans = [];
    bump();
  };

  /* ---------- 同步接入 ---------- */
  if (window.XJSync) {
    window.XJSync.register(SEC_PLANS, {
      read: function () { return { ver: store.metaPlans.ver, ts: store.metaPlans.ts, data: store.plans }; },
      write: function (data, ts, ver) { store.adoptPlans(data, ts, ver); },
      isDirty: function () { return store.metaPlans.dirty === true; },
      setDirty: function (v) {
        store.metaPlans.dirty = !!v;
        saveJSON(KEY_META, store.metaPlans);
      },
      isEmpty: function (d) { return !Array.isArray(d) || d.length === 0; },
      merge: function (remote) { return mergePlans(remote); }
    });
  }

  store.load();
})();
