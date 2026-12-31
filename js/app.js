/* ===== 旅行规划 travel-plan · 页面交互 =====
 * 两个标签页：旅行（计划列表：进行中/已完成 分组）/ 我的（同步说明与备份）。
 * 点计划卡片进入计划详情（页面内视图切换，返回按钮回列表）：
 *   头部状态切换 + 预算编辑 / 每日行程 / 车票·大交通 / 携带清单 / 攻略备注 / 旅行记录 / 删除。
 * FAB 仅在旅行列表页显示（新建计划 sheet）。
 */
(function () {
  'use strict';

  var VERSION = window.TP.version;
  var S = window.TP.store;
  var EMOJIS = S.EMOJIS;
  var CATS = S.CATS;

  var STATUS = {
    plan: { name: '计划中' },
    ongoing: { name: '进行中' },
    done: { name: '已完成' }
  };
  var ORDER = ['plan', 'ongoing', 'done'];
  var WD = ['日', '一', '二', '三', '四', '五', '六'];

  var state = { tab: 'travel', view: 'list', curId: null, packCat: CATS[0] }; // view: list | detail

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 1800);
  }

  /* ---------- 弹层 / 确认框 ---------- */
  function openSheet(html) {
    // 换新 sheetBody 节点：丢弃上一次弹层遗留的监听器
    var old = $('sheetBody');
    var fresh = old.cloneNode(false);
    fresh.innerHTML = html;
    old.parentNode.replaceChild(fresh, old);
    $('sheetMask').classList.add('show');
  }
  function closeSheet() {
    $('sheetMask').classList.remove('show');
    $('sheetBody').innerHTML = '';
  }
  var confirmCb = null;
  function confirmDo(title, msg, danger, cb) {
    $('modalTitle').textContent = title;
    $('modalMsg').textContent = msg;
    var ok = $('modalOk');
    ok.classList.toggle('danger', !!danger);
    confirmCb = cb;
    $('modalMask').classList.add('show');
  }
  function closeModal() {
    $('modalMask').classList.remove('show');
    confirmCb = null;
  }

  /* ---------- 票据照片压缩：长边 1280 JPEG q0.7 → dataURL ---------- */
  function compressPhoto(file, cb) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var edge = 1280;
        var scale = Math.min(1, edge / Math.max(img.width, img.height));
        var w = Math.max(1, Math.round(img.width * scale));
        var h = Math.max(1, Math.round(img.height * scale));
        var cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        cb(cv.toDataURL('image/jpeg', 0.7));
      };
      img.onerror = function () { toast('图片读取失败'); };
      img.src = reader.result;
    };
    reader.onerror = function () { toast('图片读取失败'); };
    reader.readAsDataURL(file);
  }

  /* ---------- 日期工具 ---------- */
  function fmtShort(ds) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) return '';
    return (+ds.slice(5, 7)) + '月' + (+ds.slice(8, 10)) + '日';
  }
  function weekday(ds) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) return '';
    return '周' + WD[new Date(+ds.slice(0, 4), +ds.slice(5, 7) - 1, +ds.slice(8, 10)).getDay()];
  }
  function rangeTxt(p) {
    if (p.startDate && p.endDate) return fmtShort(p.startDate) + ' – ' + fmtShort(p.endDate);
    if (p.startDate) return fmtShort(p.startDate) + ' 出发';
    return '日期待定';
  }
  function money(n) {
    n = +n || 0;
    return '¥' + (Math.round(n * 100) / 100);
  }

  /* ---------- 渲染：旅行列表 ---------- */
  function planCard(p) {
    var packDone = p.packing.filter(function (pk) { return pk.done; }).length;
    var html = '<div class="plan-card" data-pid="' + p.id + '">';
    html += '<div class="pc-top"><span class="pc-emoji">' + p.emoji + '</span>' +
      '<div class="pc-main"><div class="pc-title">' + esc(p.title) + '</div>' +
      '<div class="pc-sub">' + esc(p.destination || '目的地待定') + ' · ' + rangeTxt(p) + '</div></div>' +
      '<span class="tag tag-' + p.status + '">' + STATUS[p.status].name + '</span></div>';
    html += '<div class="pc-meta"><span>🗓 ' + p.days.length + ' 天</span>' +
      '<span>🎒 已带 ' + packDone + '/' + p.packing.length + '</span>' +
      (p.tickets && p.tickets.length ? '<span>🎫 ' + p.tickets.length + '</span>' : '') + '</div>';
    if (p.budget > 0) {
      var pct = Math.min(100, Math.round(p.spent / p.budget * 100));
      html += '<div class="pc-budget"><div class="bar' + (p.spent > p.budget ? ' over' : '') + '">' +
        '<i style="width:' + pct + '%"></i></div>' +
        '<div class="bar-label">已花 ' + money(p.spent) + ' / 预算 ' + money(p.budget) + '（' + pct + '%）</div></div>';
    }
    html += '</div>';
    return html;
  }

  function renderTravel() {
    var st = S.stats();
    $('statPlans').textContent = st.total;
    $('statOngoing').textContent = st.active;
    $('statDone').textContent = st.done;
    $('dataVer').textContent = S.metaPlans.ver || '';

    var onW = $('ongoingWrap'), dnW = $('doneWrap');
    if (!S.plans.length) {
      onW.innerHTML = '<div class="empty-tip"><div class="empty-art">🧳</div>' +
        '还没有旅行计划<br>点右下角「＋ 新计划」开始做攻略</div>';
      dnW.innerHTML = '';
      return;
    }
    var active = S.plans.filter(function (p) { return p.status !== 'done'; });
    var done = S.plans.filter(function (p) { return p.status === 'done'; });
    var html = '<div class="group-h">进行中 · 待出发<span class="g-count">' + active.length + '</span></div>';
    if (active.length) {
      active.forEach(function (p) { html += planCard(p); });
    } else {
      html += '<div class="group-empty">暂无，去创建下一趟旅行吧</div>';
    }
    onW.innerHTML = html;

    html = '<div class="group-h">已完成<span class="g-count">' + done.length + '</span></div>';
    if (done.length) {
      done.forEach(function (p) { html += planCard(p); });
    } else {
      html += '<div class="group-empty">完成的旅行会归档在这里</div>';
    }
    dnW.innerHTML = html;
  }

  /* ---------- 渲染：计划详情 ---------- */
  function barHtml(spent, budget, cls) {
    var pct = budget > 0 ? Math.min(100, Math.round(spent / budget * 100)) : 0;
    return '<div class="bar-row"><div class="bar' + (cls || '') + (spent > budget ? ' over' : '') + '">' +
      '<i style="width:' + pct + '%"></i></div>' +
      '<span class="pp-txt">' + pct + '%</span></div>';
  }

  function renderDetail() {
    var p = S.plan(state.curId);
    if (!p) { state.view = 'list'; state.curId = null; render(); return; }
    $('dataVer').textContent = S.metaPlans.ver || '';

    var nextStatus = ORDER[(ORDER.indexOf(p.status) + 1) % ORDER.length];
    var html = '<button class="back-btn" data-act="back">‹ 返回列表</button>';

    // 头部：emoji+标题+目的地+日期 + 状态切换 + 预算
    html += '<div class="dt-head">' +
      '<div class="dt-row1"><span class="dt-emoji">' + p.emoji + '</span>' +
      '<div class="dt-tmain"><div class="dt-title">' + esc(p.title) + '</div>' +
      '<div class="dt-sub">' + esc(p.destination || '目的地待定') + ' · ' + rangeTxt(p) +
      ' · ' + p.days.length + ' 天</div></div>' +
      '<span class="tag tag-' + p.status + '">' + STATUS[p.status].name + '</span></div>' +
      '<div class="dt-status-row"><button class="btn-mini" data-act="status">标记为「' +
      STATUS[nextStatus].name + '」</button>' +
      (p.status === 'done' ? '<span class="rec-hint" style="margin:0">旅行结束，记得写下印象</span>' : '') +
      '</div>' +
      '<div class="dt-money"><span>预算</span>' +
      '<input id="dtBudget" class="num-in" type="number" min="0" inputmode="decimal" ' +
      'placeholder="未设" value="' + (p.budget > 0 ? p.budget : '') + '"><span>元</span></div>' +
      (p.budget > 0 ? '<div class="pc-budget">' + barHtml(p.spent, p.budget) +
        '<div class="bar-label">已花 ' + money(p.spent) + ' / ' + money(p.budget) + '</div></div>' : '') +
      '</div>';

    // 每日行程
    html += '<div class="sec-h">每日行程<button class="sec-act" data-act="addDay">＋ 添加一天</button></div>';
    if (!p.days.length) {
      html += '<div class="group-empty">还没有行程安排，点右上「＋ 添加一天」</div>';
    }
    p.days.forEach(function (d) {
      html += '<div class="day-block" data-date="' + d.date + '">' +
        '<div class="day-head"><b>' + fmtShort(d.date) + '</b><span class="wd">' + weekday(d.date) + '</span>' +
        '<button class="day-del" data-act="delDay">✕ 删除</button></div>';
      if (!d.items.length) {
        html += '<div class="day-empty">这一天还没安排</div>';
      }
      d.items.forEach(function (it) {
        html += '<div class="it-row' + (it.done ? ' done' : '') + '" data-iid="' + it.id + '">' +
          '<button class="chk" data-act="itemToggle">' + (it.done ? '✓' : '') + '</button>' +
          (it.time ? '<span class="it-time">' + it.time + '</span>' : '') +
          '<span class="it-text" data-act="itemEdit">' + esc(it.text) + '</span></div>';
      });
      html += '<div class="it-add"><input class="time-in" type="time" data-date="' + d.date + '">' +
        '<input class="txt-in it-in" maxlength="50" placeholder="安排点什么？" data-date="' + d.date + '">' +
        '<button class="add-btn" data-act="itemAdd" data-date="' + d.date + '">＋</button></div>';
      html += '</div>';
    });

    // 车票 / 大交通
    html += '<div class="sec-h">🎫 车票 / 大交通</div>';
    if (!p.tickets.length) {
      html += '<div class="group-empty">还没有车票，点下方按钮添加</div>';
    } else {
      html += '<div class="tk-block">';
      p.tickets.forEach(function (tk) {
        var seg = [];
        if (tk.date) seg.push(fmtShort(tk.date));
        if (tk.no) seg.push(esc(tk.no));
        if (tk.from || tk.to) seg.push(esc(tk.from || '?') + '→' + esc(tk.to || '?'));
        if (tk.depart || tk.arrive) seg.push((tk.depart || '--:--') + '-' + (tk.arrive || '--:--'));
        if (tk.amount > 0) seg.push(money(tk.amount));
        html += '<div class="tk-row" data-tid="' + tk.id + '">' +
          (tk.photo ? '<img class="tk-thumb" src="' + tk.photo + '" alt="票据" data-act="tkView">' : '') +
          '<div class="tk-main">' + (seg.join(' · ') || '车票') +
          (tk.note ? '<div class="tk-note">' + esc(tk.note) + '</div>' : '') + '</div>' +
          '<button class="pk-del" data-act="tkEdit" title="编辑">✎</button>' +
          '<button class="pk-del" data-act="tkDel" title="删除">🗑</button></div>';
      });
      html += '</div>';
    }
    html += '<div class="tk-add-row"><button class="btn block" data-act="tkAdd">＋ 添加车票</button></div>';

    // 携带清单
    var packDone = p.packing.filter(function (pk) { return pk.done; }).length;
    var packTotal = p.packing.length;
    html += '<div class="sec-h">携带清单<button class="sec-act" data-act="packClear">清空已带</button></div>';
    html += '<div class="pack-block">';
    if (packTotal) {
      html += '<div class="pack-prog">' + barHtml(packDone, packTotal) +
        '<span class="pp-txt">已带 ' + packDone + '/' + packTotal + '</span></div>';
    } else {
      html += '<div class="pack-empty">还没有要带的东西，在下面添加</div>';
    }
    CATS.forEach(function (cat) {
      var arr = p.packing.filter(function (pk) { return pk.cat === cat; });
      if (!arr.length) return;
      html += '<div class="pack-cat-h">' + cat + '</div>';
      arr.forEach(function (pk) {
        html += '<div class="pk-row' + (pk.done ? ' done' : '') + '" data-pid="' + pk.id + '">' +
          '<button class="chk" data-act="packToggle">' + (pk.done ? '✓' : '') + '</button>' +
          '<span class="pk-text">' + esc(pk.text) + '</span>' +
          '<button class="pk-del" data-act="packDel">✕</button></div>';
      });
    });
    html += '<div class="cat-chips">';
    CATS.forEach(function (cat) {
      html += '<button type="button" class="cat-chip' + (cat === state.packCat ? ' on' : '') +
        '" data-cat="' + cat + '">' + cat + '</button>';
    });
    html += '</div>';
    html += '<div class="pk-add"><input class="txt-in pk-in" maxlength="30" placeholder="要带什么？">' +
      '<button class="add-btn" data-act="packAdd">＋</button></div>';
    html += '</div>';

    // 攻略备注
    html += '<div class="sec-h">攻略备注</div>' +
      '<textarea id="dtNotes" class="notes-ta" maxlength="500" ' +
      'placeholder="航班车次、酒店地址、注意事项…（失焦自动保存）">' + esc(p.notes) + '</textarea>';

    // 旅行记录
    html += '<div class="sec-h">旅行记录</div>' +
      '<div class="rec-card">' +
      '<div class="dt-money" style="margin-top:0"><span>实际花费</span>' +
      '<input id="dtSpent" class="num-in" type="number" min="0" inputmode="decimal" ' +
      'placeholder="0" value="' + (p.spent > 0 ? p.spent : '') + '"><span>元</span></div>' +
      '<textarea id="dtImpression" class="notes-ta" maxlength="300" style="margin-top:10px;min-height:90px" ' +
      'placeholder="这次旅行印象最深的是…（失焦自动保存）">' + esc(p.impression) + '</textarea>' +
      '<div class="rec-hint">随时可填：实际花费与印象会保存到这份计划里，完成后一并归档。</div>' +
      '</div>';

    html += '<button class="btn danger block del-plan" data-act="delPlan">删除计划</button>';

    $('detailWrap').innerHTML = html;
  }

  /* ---------- 渲染：我的 ---------- */
  function renderMe() {
    var server = window.XJ ? window.XJ.getServer() : '';
    var syncOn = window.XJSync && window.XJSync.state.on;
    $('meServer').textContent = server || '（本机模式）';
    $('meSyncState').textContent = syncOn ? '已连接，自动同步中' : '本地模式（未连接数据中心）';
    $('meVer').textContent = VERSION;
    $('dataVer').textContent = S.metaPlans.ver || '';
  }

  function render() {
    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.tab === state.tab);
    });
    var viewId = (state.tab === 'travel' && state.view === 'detail') ? 'view-detail' : 'view-' + state.tab;
    document.querySelectorAll('.view').forEach(function (v) {
      v.classList.toggle('active', v.id === viewId);
    });
    var fab = $('fab');
    if (state.tab === 'travel' && state.view === 'list') fab.style.display = '';
    else fab.style.display = 'none';
    if (state.tab === 'travel') {
      if (state.view === 'detail') renderDetail();
      else renderTravel();
    } else {
      renderMe();
    }
  }

  /* ---------- 表单弹层 ---------- */
  function emojiChips(sel) {
    var html = '<div class="emoji-chips">';
    EMOJIS.forEach(function (e) {
      html += '<button type="button" data-emoji="' + e + '"' + (e === sel ? ' class="on"' : '') + '>' + e + '</button>';
    });
    return html + '</div>';
  }

  function sheetNewPlan() {
    openSheet(
      '<div class="f-title">新旅行计划</div>' +
      '<div class="f-sub">先起个题目，行程和清单进去再慢慢填</div>' +
      '<div class="f-field"><label>标题</label><input id="fName" class="f-input" maxlength="30" placeholder="例如：青岛三日游"></div>' +
      '<div class="f-field"><label>目的地</label><input id="fDest" class="f-input" maxlength="30" placeholder="城市 / 景点"></div>' +
      '<div class="f-field"><label>封面</label>' + emojiChips('✈️') + '</div>' +
      '<div class="f-field"><div class="f-2col">' +
      '<div><label>出发日期</label><input id="fStart" class="f-input" type="date"></div>' +
      '<div><label>返程日期</label><input id="fEnd" class="f-input" type="date"></div>' +
      '</div></div>' +
      '<div class="f-hint">起止日期都填好会自动生成每天的行程框架（每天一条可随时添加）。</div>' +
      '<button id="fSave" class="btn primary block f-submit">创建计划</button>'
    );
    var picked = '✈️';
    $('sheetBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-emoji]');
      if (!b) return;
      picked = b.dataset.emoji;
      $('sheetBody').querySelectorAll('[data-emoji]').forEach(function (x) { x.classList.toggle('on', x === b); });
    });
    $('fName').focus();
    function save() {
      var title = $('fName').value.trim();
      if (!title) { toast('请输入计划标题'); return; }
      // 日期倒挂校验：返程不能早于出发
      var startDate = $('fStart').value;
      var endDate = $('fEnd').value;
      if (startDate && endDate && endDate < startDate) { toast('返程日期不能早于出发日期'); return; }
      S.planAdd({
        title: title,
        destination: $('fDest').value.trim(),
        emoji: picked,
        startDate: startDate,
        endDate: endDate
      });
      closeSheet();
      toast('已创建「' + title + '」');
    }
    $('fSave').addEventListener('click', save);
    $('fName').addEventListener('keydown', function (e) { if (e.key === 'Enter') save(); });
    $('fDest').addEventListener('keydown', function (e) { if (e.key === 'Enter') save(); });
  }

  function sheetEditItem(pid, date, iid) {
    var p = S.plan(pid);
    var d = null, it = null;
    if (p) p.days.forEach(function (x) { if (x.date === date) d = x; });
    if (d) d.items.forEach(function (x) { if (x.id === iid) it = x; });
    if (!it) return;
    openSheet(
      '<div class="f-title">编辑安排</div>' +
      '<div class="f-sub">' + fmtShort(date) + ' ' + weekday(date) + '</div>' +
      '<div class="f-field"><input id="fText" class="f-input" maxlength="50" value="' + esc(it.text) + '"></div>' +
      '<div class="f-field"><label>时间（可留空）</label><input id="fTime" class="f-input" type="time" value="' + it.time + '"></div>' +
      '<div class="f-acts2"><button id="fDel" class="btn danger">删除</button></div>' +
      '<button id="fSave" class="btn primary block f-submit">保存</button>'
    );
    $('fText').focus();
    $('fSave').addEventListener('click', function () {
      var t = $('fText').value.trim();
      if (!t) { toast('请输入安排内容'); return; }
      S.itemUpdate(pid, date, iid, { text: t, time: $('fTime').value });
      closeSheet();
      toast('已保存');
    });
    $('fDel').addEventListener('click', function () {
      // 删除前二次确认（与 delDay 的 confirmDo 风格一致）
      confirmDo('删除安排', '删除这条安排？', true, function () {
        S.itemRemove(pid, date, iid);
        closeSheet();
        toast('已删除');
      });
    });
  }

  function sheetTicketForm(pid, tid) {
    var p = S.plan(pid);
    if (!p) return;
    var t = null;
    if (tid) {
      p.tickets.forEach(function (x) { if (x.id === tid) t = x; });
      if (!t) return;
    }
    var pendingPhoto = t ? t.photo : '';
    openSheet(
      '<div class="f-title">' + (t ? '编辑车票' : '添加车票') + '</div>' +
      '<div class="f-sub">记录车次航班与票价，可传票据截图方便核对</div>' +
      '<div class="f-field"><label>乘车日（可空）</label><input id="tkDate" class="f-input" type="date" value="' + esc(t ? t.date : '') + '"></div>' +
      '<div class="f-field"><label>车次 / 航班号</label><input id="tkNo" class="f-input" maxlength="20" placeholder="如 G1024 / MU5100" value="' + esc(t ? t.no : '') + '"></div>' +
      '<div class="f-field"><div class="f-2col">' +
      '<div><label>出发站</label><input id="tkFrom" class="f-input" maxlength="20" placeholder="如 北京南" value="' + esc(t ? t.from : '') + '"></div>' +
      '<div><label>到达站</label><input id="tkTo" class="f-input" maxlength="20" placeholder="如 上海虹桥" value="' + esc(t ? t.to : '') + '"></div>' +
      '</div></div>' +
      '<div class="f-field"><div class="f-2col">' +
      '<div><label>发车时间（可空）</label><input id="tkDepart" class="f-input" type="time" value="' + esc(t ? t.depart : '') + '"></div>' +
      '<div><label>到站时间（可空）</label><input id="tkArrive" class="f-input" type="time" value="' + esc(t ? t.arrive : '') + '"></div>' +
      '</div></div>' +
      '<div class="f-field"><label>金额（元，可空）</label><input id="tkAmount" class="f-input" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0" value="' + (t && t.amount > 0 ? t.amount : '') + '"></div>' +
      '<div class="f-field"><label>票据照片（可选，选图自动压缩）</label>' +
      '<input id="tkPhoto" class="tk-file" type="file" accept="image/*">' +
      '<div id="tkPhotoPrev" class="tk-prev" style="display:none"></div></div>' +
      '<div class="f-field"><label>备注（可空）</label><input id="tkNote" class="f-input" maxlength="50" placeholder="如 05车12A 靠窗" value="' + esc(t ? t.note : '') + '"></div>' +
      (t ? '<div class="f-acts2"><button id="tkDel" class="btn danger">删除车票</button></div>' : '') +
      '<button id="tkSave" class="btn primary block f-submit">' + (t ? '保存' : '添加车票') + '</button>'
    );

    function renderTkPhotoPrev() {
      var box = $('tkPhotoPrev');
      if (!pendingPhoto) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }
      box.style.display = '';
      box.innerHTML = '<img class="tk-prev-img" src="' + pendingPhoto + '" alt="票据预览">' +
        '<button type="button" id="tkPhotoClear" class="btn danger tk-prev-clear">清除照片</button>';
      $('tkPhotoClear').addEventListener('click', function () {
        pendingPhoto = '';
        renderTkPhotoPrev();
      });
    }
    renderTkPhotoPrev();
    $('tkPhoto').addEventListener('change', function () {
      var file = this.files[0];
      this.value = '';
      if (!file) return;
      compressPhoto(file, function (dataURL) {
        pendingPhoto = dataURL;
        renderTkPhotoPrev();
      });
    });

    $('tkSave').addEventListener('click', function () {
      var fields = {
        date: $('tkDate').value,
        no: $('tkNo').value,
        from: $('tkFrom').value,
        to: $('tkTo').value,
        depart: $('tkDepart').value,
        arrive: $('tkArrive').value,
        amount: $('tkAmount').value === '' ? 0 : $('tkAmount').value,
        photo: pendingPhoto,
        note: $('tkNote').value
      };
      if (!fields.no && !fields.from && !fields.to) { toast('请至少填写车次或出发/到达站'); return; }
      if (t) S.ticketUpdate(pid, tid, fields);
      else S.ticketAdd(pid, fields);
      closeSheet();
      toast(t ? '已保存' : '已添加车票');
    });
    if (t) {
      $('tkDel').addEventListener('click', function () {
        confirmDo('删除车票', '将删除这张车票的记录与票据照片，确定？', true, function () {
          S.ticketRemove(pid, tid);
          closeSheet();
          toast('已删除');
        });
      });
    }
  }

  /* ---------- 详情页行内操作 ---------- */
  function doAddItem(pid, box, date) {
    var txt = box.querySelector('.it-in').value;
    var time = box.querySelector('.time-in').value;
    if (!txt.trim()) { toast('请输入安排内容'); return; }
    S.itemAdd(pid, date, txt, time); // bump 后自动重渲染，输入框随整块刷新清空
  }
  function doPackAdd(pid, box) {
    var txt = box.querySelector('.pk-in').value;
    if (!txt.trim()) { toast('请输入物品名称'); return; }
    S.packAdd(pid, txt, state.packCat);
  }

  /* ---------- 备份 ---------- */
  function exportBackup() {
    var name = 'travel-plan_' + S.todayStr().replace(/-/g, '') + '_v' + VERSION + '.json';
    var json = JSON.stringify(S.exportJSON(), null, 2);
    if (window.AndroidBridge && window.AndroidBridge.saveBackup) {
      try {
        window.AndroidBridge.saveBackup(json, name);
        toast('已保存到 bak 目录：' + name);
        return;
      } catch (e) { /* 回退浏览器下载 */ }
    }
    var blob = new Blob([json], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    toast('已下载备份文件');
  }

  function bindImport() {
    $('importInput').addEventListener('change', function () {
      var file = this.files[0];
      this.value = '';
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var obj = null;
        try { obj = JSON.parse(reader.result); } catch (e) { /* 忽略 */ }
        if (!obj || !Array.isArray(obj.plans)) {
          toast('备份文件格式不对');
          return;
        }
        confirmDo('导入备份', '将按计划 id 并集合并到现有数据（不覆盖已有内容），确定？', false, function () {
          S.importJSON(obj);
          toast('导入完成');
        });
      };
      reader.readAsText(file, 'utf-8');
    });
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    document.querySelectorAll('.tabbar button').forEach(function (b) {
      b.addEventListener('click', function () {
        state.tab = b.dataset.tab;
        render();
      });
    });

    $('fab').addEventListener('click', sheetNewPlan);

    $('btnHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });

    // 旅行列表：点卡片进详情
    $('ongoingWrap').addEventListener('click', function (e) {
      var card = e.target.closest('.plan-card');
      if (!card) return;
      state.curId = card.dataset.pid;
      state.view = 'detail';
      state.packCat = CATS[0];
      render();
    });
    $('doneWrap').addEventListener('click', function (e) {
      var card = e.target.closest('.plan-card');
      if (!card) return;
      state.curId = card.dataset.pid;
      state.view = 'detail';
      state.packCat = CATS[0];
      render();
    });

    // 详情页事件委托（click）
    $('detailWrap').addEventListener('click', function (e) {
      var act = e.target.closest('[data-act]');
      if (!act) return;
      var pid = state.curId;
      var p = S.plan(pid);
      if (!p && act.dataset.act !== 'back') return;
      var a = act.dataset.act;
      if (a === 'back') {
        state.view = 'list';
        state.curId = null;
        render();
      } else if (a === 'status') {
        var next = ORDER[(ORDER.indexOf(p.status) + 1) % ORDER.length];
        S.planUpdate(pid, { status: next });
        if (next === 'done') toast('恭喜完成！记得记录花费与印象');
      } else if (a === 'addDay') {
        var date = S.dayAdd(pid);
        if (date) toast('已添加 ' + fmtShort(date) + ' ' + weekday(date));
      } else if (a === 'delDay') {
        var day = act.closest('.day-block');
        var dd = day ? day.dataset.date : '';
        confirmDo('删除这一天', '将删除 ' + fmtShort(dd) + ' 及其全部安排，确定？', true, function () {
          S.dayRemove(pid, dd);
        });
      } else if (a === 'itemAdd') {
        var box = act.closest('.it-add');
        if (box) doAddItem(pid, box, act.dataset.date);
      } else if (a === 'itemToggle') {
        var row = act.closest('.it-row');
        var day2 = row.closest('.day-block');
        S.itemToggle(pid, day2.dataset.date, row.dataset.iid);
      } else if (a === 'itemEdit') {
        var row2 = act.closest('.it-row');
        var day3 = row2.closest('.day-block');
        sheetEditItem(pid, day3.dataset.date, row2.dataset.iid);
      } else if (a === 'packAdd') {
        var pbox = act.closest('.pk-add');
        if (pbox) doPackAdd(pid, pbox);
      } else if (a === 'packToggle') {
        var prow = act.closest('.pk-row');
        S.packToggle(pid, prow.dataset.pid);
      } else if (a === 'packDel') {
        var prow2 = act.closest('.pk-row');
        S.packRemove(pid, prow2.dataset.pid);
      } else if (a === 'packClear') {
        var dn = p.packing.filter(function (pk) { return pk.done; }).length;
        if (!dn) { toast('没有已带走的物品'); return; }
        confirmDo('清空已带', '将移除 ' + dn + ' 件已勾选的物品，确定？', true, function () {
          S.packClearDone(pid);
        });
      } else if (a === 'tkAdd') {
        sheetTicketForm(pid, null);
      } else if (a === 'tkEdit') {
        var tkR = act.closest('.tk-row');
        if (tkR) sheetTicketForm(pid, tkR.dataset.tid);
      } else if (a === 'tkDel') {
        var tkR2 = act.closest('.tk-row');
        if (!tkR2) return;
        var tkTid = tkR2.dataset.tid;
        confirmDo('删除车票', '将删除这张车票的记录与票据照片，确定？', true, function () {
          S.ticketRemove(pid, tkTid);
          toast('已删除');
        });
      } else if (a === 'tkView') {
        // 票据照片走统一预览组件：带票据名 / 备注 / 行程分类
        var tkRow = act.closest('.tk-row');
        var tkObj = null;
        if (tkRow && p.tickets) p.tickets.forEach(function (x) { if (x.id === tkRow.dataset.tid) tkObj = x; });
        if (tkObj && tkObj.photo && window.XJImgViewer) {
          var nm = tkObj.no || ((tkObj.from || '?') + '→' + (tkObj.to || '?'));
          XJImgViewer.open([{ dataUrl: tkObj.photo, name: nm || '车票', note: tkObj.note, category: p.title }], 0);
        }
      } else if (a === 'delPlan') {
        confirmDo('删除计划', '将删除「' + p.title + '」及全部行程与清单，并同步到其他设备，确定？', true, function () {
          S.planRemove(pid);
          state.curId = null;
          state.view = 'list';
          render();
          toast('已删除');
        });
      }
    });

    // 详情页：分类 chips 选择（click 在 pack-block 内，无 data-act）
    $('detailWrap').addEventListener('click', function (e) {
      var chip = e.target.closest('.cat-chip');
      if (!chip) return;
      state.packCat = chip.dataset.cat;
      render();
    });

    // 详情页：输入类控件 change（预算/花费/备注/印象，失焦保存）
    $('detailWrap').addEventListener('change', function (e) {
      var t = e.target;
      var pid = state.curId;
      if (!S.plan(pid)) return;
      if (t.id === 'dtBudget') S.planUpdate(pid, { budget: t.value });
      else if (t.id === 'dtSpent') S.planUpdate(pid, { spent: t.value });
      else if (t.id === 'dtNotes') S.planUpdate(pid, { notes: t.value });
      else if (t.id === 'dtImpression') S.planUpdate(pid, { impression: t.value });
    });

    // 详情页：行内输入回车直接添加
    $('detailWrap').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var t = e.target;
      if (t.classList.contains('it-in')) {
        var box = t.closest('.it-add');
        if (box) doAddItem(state.curId, box, t.dataset.date);
      } else if (t.classList.contains('pk-in')) {
        var pbox = t.closest('.pk-add');
        if (pbox) doPackAdd(state.curId, pbox);
      }
    });

    // 我的页
    $('opHome').addEventListener('click', function () {
      if (window.XJ) location.href = '../../index.html';
    });
    $('opExport').addEventListener('click', exportBackup);
    $('opImport').addEventListener('click', function () { $('importInput').click(); });
    $('opClear').addEventListener('click', function () {
      confirmDo('清空数据', '将删除全部旅行计划并同步到其他设备，确定？', true, function () {
        S.clearAll();
        toast('已清空');
      });
    });

    bindImport();

    // 弹层关闭
    $('sheetMask').addEventListener('click', function (e) {
      if (e.target === this) closeSheet();
    });
    $('modalCancel').addEventListener('click', closeModal);
    $('modalOk').addEventListener('click', function () {
      var cb = confirmCb;
      closeModal();
      if (cb) cb();
    });
  }

  function init() {
    bind();
    render();
    // 存储写满提示
    S.onQuota = function () { toast('存储空间不足，最新修改可能未保存'); };
    S.onChange = render;
    if (window.XJSync) {
      window.XJSync.onChange = render;
      window.XJSync.init();
    }
    window.addEventListener('focus', render);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) render();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
