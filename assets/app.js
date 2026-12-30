/* CS 雷达 · 应用逻辑（无框架，纯静态） */
(function () {
  'use strict';

  var REPO = 'Makise-soyo/cs-radar';
  var LS_KEY = 'csradar.v1';
  var SVGNS = 'http://www.w3.org/2000/svg';

  // 六维：key / 名称 / 说明 / 原始值下限(0分) / 上限(100分) / 小数位
  var AXES = [
    { key: 'adr',    label: '火力', sub: 'ADR',       min: 35,   max: 105,  dec: 1, unit: '' },
    { key: 'hs',     label: '枪法', sub: '爆头率 %',  min: 15,   max: 65,   dec: 1, unit: '%' },
    { key: 'rating', label: '效率', sub: 'Rating',    min: 0.50, max: 1.50, dec: 2, unit: '' },
    { key: 'kd',     label: '拼枪', sub: 'K/D',       min: 0.40, max: 1.60, dec: 2, unit: '' },
    { key: 'apr',    label: '团队', sub: '助攻/回合', min: 0.05, max: 0.30, dec: 2, unit: '' },
    { key: 'rws',    label: '关键', sub: 'RWS',       min: 3,    max: 15,   dec: 1, unit: '' }
  ];

  var state = {
    server: [],      // 仓库里由 Actions 拉的 5E 档案
    demo: [],        // 示例档案（没有真实数据时展示）
    local: [],       // 本机/导入的档案
    activeId: null,
    compareId: null,
    ocrWorker: null,
    ocrBusy: false,
    ocrParsed: null
  };

  // ---------- 小工具 ----------
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(v) { if (v === '' || v == null) return null; var n = Number(v); return isFinite(n) ? n : null; }
  function clamp01(x) { return Math.max(0, Math.min(1, x)); }
  function fmtVal(axis, v) { if (v == null || !isFinite(v)) return '—'; return Number(v).toFixed(axis.dec); }
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('on'); }, 2200);
  }
  function allProfiles() { return state.server.concat(state.local, state.demo); }
  function getProfile(id) { var a = allProfiles(); for (var i = 0; i < a.length; i++) if (a[i].id === id) return a[i]; return null; }
  function score(axis, v) { if (v == null || !isFinite(v)) return null; return clamp01((v - axis.min) / (axis.max - axis.min)); }

  // ---------- 本地存储 ----------
  function loadLS() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (Array.isArray(d.profiles)) state.local = d.profiles.filter(function (p) { return p && p.name && p.raw; });
      state.activeId = d.activeId || null;
      state.compareId = d.compareId || null;
    } catch (e) {}
  }
  function saveLS() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ profiles: state.local, activeId: state.activeId, compareId: state.compareId }));
    } catch (e) {}
  }

  // ---------- 远程档案 ----------
  function normalizeProfile(p, id, extra) {
    if (!p || typeof p !== 'object') return null;
    var raw = p.raw && typeof p.raw === 'object' ? p.raw : {};
    var out = {
      id: id, name: String(p.name || '无名').slice(0, 24), source: p.source || '手动',
      updated: p.updated || '', matches: num(p.matches), wins: num(p.wins),
      winRate: num(p.winRate != null ? p.winRate : raw.winRate),
      note: p.note || '', raw: {}, recent: Array.isArray(p.recent) ? p.recent : [],
      elo: p.elo || null, demo: !!p.demo
    };
    ['adr', 'hs', 'rating', 'kd', 'apr', 'rws', 'kast', 'fkr'].forEach(function (k) { out.raw[k] = num(raw[k]); });
    if (extra) Object.keys(extra).forEach(function (k) { out[k] = extra[k]; });
    return out;
  }

  function loadRemote() {
    var jobs = [];
    jobs.push(fetch('data/index.json', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('no index');
      return r.json();
    }).then(function (idx) {
      var list = (idx && idx.players) || [];
      return Promise.all(list.map(function (it) {
        return fetch('data/players/' + encodeURIComponent(it.slug) + '.json', { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (p) {
            var prof = normalizeProfile(p, 'srv:' + it.slug, { server: true, slug: it.slug });
            return prof;
          }).catch(function () { return null; });
      }));
    }).then(function (arr) {
      state.server = arr.filter(Boolean);
      if (!state.server.length) throw new Error('empty');
    }).catch(function () {
      state.server = [];
      return fetch('data/demo.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (p) {
        var arr = Array.isArray(p) ? p : (p ? [p] : []);
        state.demo = arr.map(function (it, i) { return normalizeProfile(it, 'demo:' + i, { demo: true }); }).filter(Boolean);
      }).catch(function () { state.demo = []; });
    }));
    return Promise.all(jobs);
  }

  // ---------- 渲染：列表 ----------
  function renderList() {
    var box = $('profileList');
    var list = state.server.concat(state.local, state.demo);
    $('profCount').textContent = list.length ? list.length + ' 人' : '';
    if (!list.length) {
      box.innerHTML = '<div class="side-tip" style="border:0;padding:8px 2px">还没有档案，点右上角「导入数据」。</div>';
      return;
    }
    box.innerHTML = list.map(function (p) {
      var tag = p.demo ? '<span class="pi-tag tdemo">示例</span>' : (p.server ? '<span class="pi-tag t5e">5E</span>' : '<span class="pi-tag tw">' + esc(p.source) + '</span>');
      var initial = esc((p.name || '?').trim().charAt(0).toUpperCase());
      var sub = [];
      if (p.raw.rating != null) sub.push('R ' + fmtVal(AXES[2], p.raw.rating));
      if (p.raw.adr != null) sub.push('ADR ' + fmtVal(AXES[0], p.raw.adr));
      if (p.matches != null) sub.push(p.matches + ' 场');
      var on = p.id === state.activeId;
      return '<button class="pitem' + (on ? ' on' : '') + '" data-id="' + esc(p.id) + '" role="option" aria-selected="' + on + '">' +
        '<span class="av">' + initial + '</span>' +
        '<span class="pi-t"><span class="pi-n">' + esc(p.name) + tag + '</span><span class="pi-s">' + esc(sub.join(' · ') || '暂无数据') + '</span></span>' +
        '</button>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('.pitem'), function (el) {
      el.addEventListener('click', function () {
        state.activeId = el.getAttribute('data-id');
        if (state.compareId === state.activeId) state.compareId = null;
        saveLS(); renderAll();
      });
    });
  }

  function renderCompareSelect() {
    var sel = $('cmpSel');
    var list = allProfiles().filter(function (p) { return p.id !== state.activeId; });
    var cur = state.compareId || '';
    if (cur && !list.some(function (p) { return p.id === cur; })) { state.compareId = null; cur = ''; }
    sel.innerHTML = '<option value="">不对比</option>' + list.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === cur ? ' selected' : '') + '>' + esc(p.name) + (p.demo ? '（示例）' : '') + '</option>';
    }).join('');
  }

  // ---------- 渲染：头部 ----------
  function renderHeader() {
    var p = getProfile(state.activeId);
    var cmp = getProfile(state.compareId);
    if (!p) {
      $('pName').textContent = '还没有档案';
      $('pSource').hidden = true;
      $('pMeta').innerHTML = '点右上角「导入数据」，用 5E 截图识别或手动填写生成第一张雷达。';
      return;
    }
    $('pName').textContent = p.name;
    var b = $('pSource'); b.hidden = false;
    b.textContent = p.demo ? '示例数据' : (p.server ? '5E 自动' : p.source);
    b.className = 'badge' + (p.demo ? ' demo' : (p.server ? '' : ' tw'));
    var meta = [];
    if (p.matches != null) meta.push('场次 <b class="mnum">' + p.matches + '</b>');
    var wr = p.winRate != null ? p.winRate : (p.wins != null && p.matches ? Math.round(p.wins / p.matches * 1000) / 10 : null);
    if (wr != null) meta.push('胜率 <b class="mnum">' + Number(wr).toFixed(1) + '%</b>');
    if (p.elo && (p.elo.level || p.elo.value != null)) meta.push('段位 <b>' + esc((p.elo.level || '') + (p.elo.value != null ? ' · ' + p.elo.value : '')) + '</b>');
    if (p.note) meta.push('<span>' + esc(p.note) + '</span>');
    if (p.updated) meta.push('<span class="dim">更新 ' + esc(fmtDate(p.updated)) + '</span>');
    if (p.demo) meta = ['<span style="color:#ffb98c">示例数据，仅演示版式；在 players.json 填 5E uuid 后这里会变成你的真实数据</span>'];
    if (cmp) meta.push('<span style="color:var(--cmp)">对比中：' + esc(cmp.name) + '</span>');
    $('pMeta').innerHTML = meta.join('');
  }

  function fmtDate(s) {
    var d = new Date(s); if (isNaN(d.getTime())) return s;
    function z(n) { return n < 10 ? '0' + n : '' + n; }
    return (d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes());
  }

  // ---------- 雷达图 ----------
  var GEO = { w: 620, h: 520, cx: 310, cy: 258, R: 148 };
  var lastScores = { p: null, c: null };
  var animId = 0;

  function axisAngle(i) { return -Math.PI / 2 + i * Math.PI / 3; }
  function polar(cx, cy, r, ang) { return [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]; }

  function scoresOf(p) {
    return AXES.map(function (a) { return p ? score(a, p.raw[a.key]) : null; });
  }

  function renderRadar() {
    var wrap = $('radarWrap');
    var p = getProfile(state.activeId);
    var c = getProfile(state.compareId);
    var legend = $('legend');
    if (!p) { wrap.innerHTML = '<div class="radar-empty">还没有档案 · 点右上角「导入数据」</div>'; legend.innerHTML = ''; renderAxisGrid(null, null); return; }

    var sp = scoresOf(p), sc = c ? scoresOf(c) : null;
    var fromP = lastScores.p, fromC = lastScores.c;
    var valid = sp.filter(function (x) { return x != null; }).length;
    legend.innerHTML = '<span class="lg p"><i></i>' + esc(p.name) + '</span>' + (c ? '<span class="lg c"><i></i>' + esc(c.name) + '</span>' : '');

    if (valid < 3) {
      wrap.innerHTML = '<div class="radar-empty">六维里至少填 3 项才能成图（当前 ' + valid + ' 项）<br>点「导入数据」补齐 ADR / 爆头率 / Rating 等</div>';
      renderAxisGrid(p, c); return;
    }

    if (!wrap.querySelector('svg') || wrap.getAttribute('data-sig') !== makeSig(p, c)) {
      wrap.innerHTML = buildRadarSvg(p, c);
      wrap.setAttribute('data-sig', makeSig(p, c));
    }
    var svg = wrap.querySelector('svg');
    var polyP = svg.querySelector('.rpoly.p'), polyC = svg.querySelector('.rpoly.c');
    var dotsP = svg.querySelectorAll('.rdot.p'), dotsC = svg.querySelectorAll('.rdot.c');
    var t0 = performance.now(), dur = 380;
    if (!fromP || fromP.length !== 6) fromP = sp;
    if (sc && (!fromC || fromC.length !== 6)) fromC = sc;
    animId++;
    var myAnim = animId;
    function frame(now) {
      if (myAnim !== animId) return;
      var t = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - t, 3);
      setPoly(polyP, mix(fromP, sp, e)); setDots(dotsP, mix(fromP, sp, e));
      if (sc && polyC) { setPoly(polyC, mix(fromC || sc, sc, e)); setDots(dotsC, mix(fromC || sc, sc, e)); }
      if (t < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    lastScores = { p: sp, c: sc };
    renderAxisGrid(p, c);
  }

  function makeSig(p, c) { return [p.id, c ? c.id : '', p.name, c ? c.name : '', JSON.stringify(p.raw), c ? JSON.stringify(c.raw) : ''].join('|'); }
  function mix(a, b, e) {
    return b.map(function (v, i) { var av = a ? a[i] : null; if (av == null) av = v; if (v == null) return null; return av + (v - av) * e; });
  }
  function polyPoints(arr, R) {
    var pts = [];
    for (var i = 0; i < arr.length; i++) { if (arr[i] == null) continue; var q = polar(GEO.cx, GEO.cy, arr[i] * R, axisAngle(i)); pts.push(q[0].toFixed(1) + ',' + q[1].toFixed(1)); }
    return pts.join(' ');
  }
  function setPoly(el, arr) { if (el) el.setAttribute('points', polyPoints(arr, GEO.R)); }
  function setDots(list, arr) {
    if (!list) return;
    Array.prototype.forEach.call(list, function (el) {
      var i = +el.getAttribute('data-i'), v = arr[i];
      if (v == null) { el.setAttribute('opacity', '0'); return; }
      var q = polar(GEO.cx, GEO.cy, v * GEO.R, axisAngle(i));
      el.setAttribute('cx', q[0].toFixed(1)); el.setAttribute('cy', q[1].toFixed(1)); el.setAttribute('opacity', '1');
    });
  }

  function buildRadarSvg(p, c) {
    var g = GEO, s = [];
    s.push('<svg viewBox="0 0 ' + g.w + ' ' + g.h + '" role="img" aria-label="六维雷达图">');
    s.push('<defs>' +
      '<radialGradient id="rgBg" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="rgba(255,122,47,.10)"/><stop offset="100%" stop-color="rgba(255,122,47,0)"/></radialGradient>' +
      '<linearGradient id="rgP" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="rgba(255,122,47,.34)"/><stop offset="100%" stop-color="rgba(255,122,47,.10)"/></linearGradient>' +
      '<linearGradient id="rgC" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="rgba(63,212,208,.30)"/><stop offset="100%" stop-color="rgba(63,212,208,.08)"/></linearGradient>' +
      '</defs>');
    s.push('<circle cx="' + g.cx + '" cy="' + g.cy + '" r="' + (g.R + 6) + '" fill="url(#rgBg)"/>');
    // 环
    s.push('<g class="rgrid">');
    for (var lv = 1; lv <= 5; lv++) {
      var pts = [];
      for (var i = 0; i < 6; i++) { var q = polar(g.cx, g.cy, g.R * lv / 5, axisAngle(i)); pts.push(q[0].toFixed(1) + ',' + q[1].toFixed(1)); }
      s.push('<polygon points="' + pts.join(' ') + '"' + (lv === 5 ? ' class="ring0"' : '') + '/>');
    }
    // 刻度（20 分一档）
    for (var k = 1; k <= 5; k++) {
      var ty = g.cy - g.R * k / 5;
      s.push('<text x="' + (g.cx + 6) + '" y="' + (ty + 3) + '" fill="rgba(255,255,255,.22)" font-size="9" font-family="monospace">' + (k * 20) + '</text>');
    }
    s.push('</g>');
    // 轴线
    for (var j = 0; j < 6; j++) { var e = polar(g.cx, g.cy, g.R, axisAngle(j)); s.push('<line class="rspoke" x1="' + g.cx + '" y1="' + g.cy + '" x2="' + e[0].toFixed(1) + '" y2="' + e[1].toFixed(1) + '"/>'); }
    // 多边形
    var sp = scoresOf(p), sc = c ? scoresOf(c) : null;
    if (sc) s.push('<polygon class="rpoly c" points="' + polyPoints(sc, g.R) + '" fill="url(#rgC)" stroke="#3fd4d0" stroke-width="2" stroke-linejoin="round" style="filter:drop-shadow(0 0 6px rgba(63,212,208,.5))"/>');
    s.push('<polygon class="rpoly p" points="' + polyPoints(sp, g.R) + '" fill="url(#rgP)" stroke="#ff7a2f" stroke-width="2.4" stroke-linejoin="round" style="filter:drop-shadow(0 0 7px rgba(255,122,47,.55))"/>');
    for (var d = 0; d < 6; d++) {
      if (sc && sc[d] != null) { var qc = polar(g.cx, g.cy, sc[d] * g.R, axisAngle(d)); s.push('<circle class="rdot c" data-i="' + d + '" cx="' + qc[0].toFixed(1) + '" cy="' + qc[1].toFixed(1) + '" r="4" fill="#0b0d10" stroke="#3fd4d0" stroke-width="2"/>'); }
      if (sp[d] != null) { var qp = polar(g.cx, g.cy, sp[d] * g.R, axisAngle(d)); s.push('<circle class="rdot p" data-i="' + d + '" cx="' + qp[0].toFixed(1) + '" cy="' + qp[1].toFixed(1) + '" r="4.6" fill="#ff7a2f" stroke="#0b0d10" stroke-width="1.6"/>'); }
    }
    // 轴标签
    for (var m = 0; m < 6; m++) {
      var a = AXES[m], ang = axisAngle(m);
      var lp = polar(g.cx, g.cy, g.R + 36, ang);
      var lx = lp[0], ly = lp[1];
      var anchor = m === 0 || m === 3 ? 'middle' : (lx > g.cx ? 'start' : 'end');
      if (m === 0) { lx = g.cx; ly = g.cy - g.R - 64; }
      if (m === 3) { lx = g.cx; ly = g.cy + g.R + 22; }
      if (m === 1 || m === 2) lx += 10;
      if (m === 4 || m === 5) lx -= 10;
      var vp = p.raw[a.key], vc = c ? c.raw[a.key] : null;
      s.push('<g text-anchor="' + anchor + '">');
      s.push('<text class="rl-label" x="' + lx + '" y="' + ly + '">' + esc(a.label) + '</text>');
      s.push('<text class="rl-sub" x="' + lx + '" y="' + (ly + 15) + '">' + esc(a.sub) + '</text>');
      s.push('<text class="rl-val' + (vp == null ? ' none' : '') + '" x="' + lx + '" y="' + (ly + 35) + '">' + (vp == null ? '—' : fmtVal(a, vp) + a.unit) + (sc && vc != null && vp != null ? '<tspan class="rl-val c" dx="8">/ ' + fmtVal(a, vc) + a.unit + '</tspan>' : '') + '</text>');
      if (vp == null && vc != null) s.push('<text class="rl-val c" x="' + lx + '" y="' + (ly + 35) + '">' + fmtVal(a, vc) + a.unit + '</text>');
      s.push('</g>');
    }
    s.push('</svg>');
    return s.join('');
  }

  function renderAxisGrid(p, c) {
    var box = $('axisGrid');
    if (!p) { box.innerHTML = ''; return; }
    box.innerHTML = AXES.map(function (a) {
      var v = p.raw[a.key], s = score(a, v);
      var vc = c ? c.raw[a.key] : null;
      var bar = s == null ? 0 : Math.round(s * 100);
      return '<div class="axis-cell">' +
        '<div class="ac-n">' + esc(a.label) + ' · ' + esc(a.sub) + '</div>' +
        '<div class="ac-v">' + fmtVal(a, v) + '<small>' + a.unit + '</small></div>' +
        (c ? '<div class="ac-c">' + (vc == null ? '—' : fmtVal(a, vc) + a.unit) + '</div>' : '') +
        '<div class="ac-bar"><i style="width:' + bar + '%"></i></div>' +
        '</div>';
    }).join('');
  }

  function renderBench() {
    $('benchList').innerHTML = AXES.map(function (a) {
      return '<div>' + esc(a.label) + '（' + esc(a.sub) + '）<span>' + a.min + ' → 0 分 · ' + a.max + ' → 100 分</span></div>';
    }).join('') + '<div>超过刻度封顶 100、低于封底 0；六维分数只用于相对比较。<span>分数 = (数值 − 下限) ÷ (上限 − 下限) × 100</span></div>';
  }

  function renderRecent() {
    var p = getProfile(state.activeId);
    var card = $('recentCard');
    if (!p || !p.recent || !p.recent.length) { card.hidden = true; return; }
    card.hidden = false;
    var rows = p.recent.slice(0, 10);
    $('recentCount').textContent = '最近 ' + rows.length + ' 场';
    $('recentList').innerHTML = rows.map(function (r) {
      var d = r.t ? new Date(r.t * 1000) : null;
      var ds = d && !isNaN(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() : '';
      return '<div class="rrow">' +
        '<span class="rw ' + (r.win ? 'W' : 'L') + '">' + (r.win ? '胜' : '负') + '</span>' +
        '<span class="rmap">' + esc(r.map || '—') + '<small>' + ds + '</small></span>' +
        '<span class="rstat hi"><small>Rating</small>' + (r.rating != null ? Number(r.rating).toFixed(2) : '—') + '</span>' +
        '<span class="rstat"><small>ADR</small>' + (r.adr != null ? Number(r.adr).toFixed(1) : '—') + '</span>' +
        '<span class="rstat"><small>HS%</small>' + (r.hs != null ? Number(r.hs).toFixed(1) : '—') + '</span>' +
        '<span class="rstat"><small>K/D</small>' + (r.kd != null ? Number(r.kd).toFixed(2) : (r.kill != null && r.death != null ? (r.kill + '/' + r.death) : '—')) + '</span>' +
        '</div>';
    }).join('');
  }

  function renderExtra() {
    var p = getProfile(state.activeId);
    var card = $('extraCard'), box = $('extraPills');
    if (!p) { card.hidden = true; return; }
    var pills = [];
    var wr = p.winRate != null ? p.winRate : (p.wins != null && p.matches ? Math.round(p.wins / p.matches * 1000) / 10 : null);
    if (p.matches != null) pills.push('场次<b>' + p.matches + '</b>');
    if (wr != null) pills.push('胜率<b>' + Number(wr).toFixed(1) + '%</b>');
    if (p.raw.kast != null) pills.push('KAST<b>' + Number(p.raw.kast).toFixed(1) + '%</b>');
    if (p.raw.fkr != null) pills.push('首杀率<b>' + Number(p.raw.fkr).toFixed(1) + '%</b>');
    if (p.elo && (p.elo.level || p.elo.value != null)) pills.push('段位<b>' + esc((p.elo.level || '') + (p.elo.value != null ? ' · ' + p.elo.value : '')) + '</b>');
    if (p.note) pills.push('备注<b>' + esc(p.note) + '</b>');
    if (!pills.length) { card.hidden = true; return; }
    card.hidden = false;
    box.innerHTML = pills.map(function (h) { return '<span class="pill">' + h + '</span>'; }).join('');
  }

  function renderAll() {
    if (!state.activeId || !getProfile(state.activeId)) {
      var list = allProfiles(); state.activeId = list.length ? list[0].id : null;
    }
    renderList(); renderCompareSelect(); renderHeader(); renderRadar(); renderRecent(); renderExtra();
  }

  // ---------- 分享图 ----------
  function exportShare() {
    var p = getProfile(state.activeId);
    if (!p) { toast('先导入一个档案'); return; }
    var c = getProfile(state.compareId);
    var W = 1080, H = 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var x = cv.getContext('2d');
    // 背景
    var bg = x.createLinearGradient(0, 0, W, H); bg.addColorStop(0, '#121820'); bg.addColorStop(1, '#080a0d');
    x.fillStyle = bg; x.fillRect(0, 0, W, H);
    var rg = x.createRadialGradient(W * 0.8, 0, 0, W * 0.8, 0, 700); rg.addColorStop(0, 'rgba(255,122,47,.18)'); rg.addColorStop(1, 'rgba(255,122,47,0)');
    x.fillStyle = rg; x.fillRect(0, 0, W, H);
    x.strokeStyle = 'rgba(255,255,255,.045)'; x.lineWidth = 1;
    for (var gx = 0; gx < W; gx += 60) { x.beginPath(); x.moveTo(gx, 0); x.lineTo(gx, H); x.stroke(); }
    for (var gy = 0; gy < H; gy += 60) { x.beginPath(); x.moveTo(0, gy); x.lineTo(W, gy); x.stroke(); }
    x.strokeStyle = 'rgba(255,255,255,.12)'; x.strokeRect(28, 28, W - 56, H - 56);

    x.fillStyle = '#8b98a8'; x.font = '600 26px "PingFang SC","Microsoft YaHei",sans-serif'; x.textAlign = 'left';
    x.fillText('CS 雷达 · 六维数据', 72, 104);
    x.textAlign = 'right'; x.fillStyle = '#5e6b7a'; x.font = '22px monospace'; x.fillText('CS2 RADAR', W - 72, 104);

    x.textAlign = 'left'; x.fillStyle = '#f2f6fa'; x.font = '800 64px "PingFang SC","Microsoft YaHei",sans-serif';
    x.fillText(p.name, 72, 200);
    var nameW = x.measureText(p.name).width;
    x.fillStyle = '#ff7a2f'; x.font = '700 24px monospace';
    x.fillText(p.demo ? '示例' : (p.server ? '5E 自动' : String(p.source)), 72 + nameW + 24, 182);
    var meta = [];
    if (p.matches != null) meta.push('场次 ' + p.matches);
    var wr = p.winRate != null ? p.winRate : (p.wins != null && p.matches ? Math.round(p.wins / p.matches * 1000) / 10 : null);
    if (wr != null) meta.push('胜率 ' + Number(wr).toFixed(1) + '%');
    if (p.elo && (p.elo.level || p.elo.value != null)) meta.push((p.elo.level || '') + (p.elo.value != null ? ' ' + p.elo.value : ''));
    if (c) meta.push('对比 ' + c.name);
    x.fillStyle = '#8b98a8'; x.font = '26px monospace'; x.fillText(meta.join('  ·  ') || '手填档案', 72, 246);

    // 雷达
    var cx = W / 2, cy = 668, R = 250, sc = scoresOf(p), sc2 = c ? scoresOf(c) : null;
    function pt(i, r) { var a = -Math.PI / 2 + i * Math.PI / 3; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]; }
    for (var lv = 1; lv <= 5; lv++) {
      x.beginPath();
      for (var i = 0; i < 6; i++) { var q = pt(i, R * lv / 5); if (i === 0) x.moveTo(q[0], q[1]); else x.lineTo(q[0], q[1]); }
      x.closePath(); x.strokeStyle = lv === 5 ? 'rgba(255,255,255,.28)' : 'rgba(255,255,255,.10)'; x.lineWidth = lv === 5 ? 2 : 1.4; x.stroke();
    }
    for (var sp = 0; sp < 6; sp++) { var e = pt(sp, R); x.beginPath(); x.moveTo(cx, cy); x.lineTo(e[0], e[1]); x.strokeStyle = 'rgba(255,255,255,.10)'; x.lineWidth = 1.4; x.stroke(); }
    function drawPoly(scs, stroke, fill) {
      var started = false; x.beginPath();
      for (var i = 0; i < 6; i++) { if (scs[i] == null) continue; var q = pt(i, scs[i] * R); if (!started) { x.moveTo(q[0], q[1]); started = true; } else x.lineTo(q[0], q[1]); }
      x.closePath(); x.fillStyle = fill; x.fill(); x.strokeStyle = stroke; x.lineWidth = 6; x.lineJoin = 'round'; x.stroke();
    }
    if (sc2) drawPoly(sc2, '#3fd4d0', 'rgba(63,212,208,.14)');
    drawPoly(sc, '#ff7a2f', 'rgba(255,122,47,.20)');
    // 顶点 & 标签
    for (var ax = 0; ax < 6; ax++) {
      var A = AXES[ax], ang = -Math.PI / 2 + ax * Math.PI / 3;
      if (sc[ax] != null) { var d = pt(ax, sc[ax] * R); x.beginPath(); x.arc(d[0], d[1], 7, 0, Math.PI * 2); x.fillStyle = '#ff7a2f'; x.fill(); x.strokeStyle = '#0b0d10'; x.lineWidth = 3; x.stroke(); }
      var lp = [cx + Math.cos(ang) * (R + 78), cy + Math.sin(ang) * (R + 78)];
      x.textAlign = ax === 0 || ax === 3 ? 'center' : (Math.cos(ang) > 0 ? 'left' : 'right');
      var lx = lp[0], ly = lp[1];
      if (ax === 0) ly -= 28;
      x.fillStyle = '#d5dde6'; x.font = '700 32px "PingFang SC","Microsoft YaHei",sans-serif'; x.fillText(A.label, lx, ly - 14);
      x.fillStyle = '#7d8b9b'; x.font = '20px monospace'; x.fillText(A.sub, lx, ly + 14);
      var v = p.raw[A.key];
      x.fillStyle = '#ffb98c'; x.font = '700 34px monospace'; x.fillText(v == null ? '—' : fmtVal(A, v) + A.unit, lx, ly + 54);
      if (c && c.raw[A.key] != null) { x.fillStyle = '#8de9e5'; x.font = '700 26px monospace'; x.fillText('/ ' + fmtVal(A, c.raw[A.key]) + A.unit, lx, ly + 86); }
    }

    // 底部六格
    x.textAlign = 'left';
    x.fillStyle = 'rgba(255,255,255,.06)'; x.fillRect(72, 1120, W - 144, 1);
    x.fillStyle = '#7d8b9b'; x.font = '22px monospace';
    x.fillText('CS 雷达 · 六维数据', 72, 1180);
    x.textAlign = 'right'; x.fillText('makise-soyo.github.io/cs-radar', W - 72, 1180);
    x.textAlign = 'left'; x.fillStyle = '#4d5a69'; x.font = '20px monospace';
    var dt = new Date(); x.fillText('生成于 ' + dt.getFullYear() + '-' + (dt.getMonth() + 1) + '-' + dt.getDate() + ' · 刻度为固定基准，仅供娱乐对比', 72, 1228);

    cv.toBlob(function (blob) {
      if (!blob) { toast('导出失败'); return; }
      var a = document.createElement('a'); var url = URL.createObjectURL(blob);
      a.href = url; a.download = 'cs-radar-' + p.name.replace(/[\\/:*?"<>|\s]+/g, '_') + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
      toast('已导出分享图');
    }, 'image/png');
  }

  // ---------- 弹窗 / Tabs ----------
  function openModal(tab) {
    $('modal').hidden = false;
    document.body.style.overflow = 'hidden';
    switchTab(tab || 'ocr');
    fillJsonArea();
  }
  function closeModal() { $('modal').hidden = true; document.body.style.overflow = ''; }
  function switchTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) { t.classList.toggle('on', t.getAttribute('data-tab') === name); });
    ['ocr', 'manual', 'json'].forEach(function (k) { $('pane-' + k).hidden = k !== name; });
    $('profForm').style.display = name === 'json' ? 'none' : '';
  }

  // ---------- 表单 ----------
  function fillForm(fields) {
    fields = fields || {};
    var map = { name: 'fName', source: 'fSource', adr: 'fAdr', hs: 'fHs', rating: 'fRating', kd: 'fKd', apr: 'fApr', rws: 'fRws', matches: 'fMatches', winRate: 'fWin', kast: 'fKast', fkr: 'fFkr', level: 'fLevel', note: 'fNote' };
    Object.keys(map).forEach(function (k) { if (fields[k] != null) $(map[k]).value = fields[k]; });
  }
  function resetForm() {
    ['fName', 'fAdr', 'fHs', 'fRating', 'fKd', 'fApr', 'fRws', 'fMatches', 'fWin', 'fKast', 'fFkr', 'fLevel', 'fNote'].forEach(function (id) { $(id).value = ''; });
    $('fSource').value = '手动';
  }
  function onSave(e) {
    e.preventDefault();
    var name = $('fName').value.trim();
    if (!name) { toast('先填个昵称'); $('fName').focus(); return; }
    var raw = { adr: num($('fAdr').value), hs: num($('fHs').value), rating: num($('fRating').value), kd: num($('fKd').value), apr: num($('fApr').value), rws: num($('fRws').value), kast: num($('fKast').value), fkr: num($('fFkr').value) };
    var valid = AXES.filter(function (a) { return raw[a.key] != null; }).length;
    if (valid < 3) { toast('六维里至少填 3 项（ADR / 爆头率 / Rating / K/D / 助攻 / RWS）'); return; }
    var p = {
      id: 'loc:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name, source: $('fSource').value, updated: new Date().toISOString(),
      matches: num($('fMatches').value), winRate: num($('fWin').value),
      raw: raw, recent: [], note: $('fNote').value.trim(), local: true,
      elo: $('fLevel').value.trim() ? { level: $('fLevel').value.trim(), value: null } : null
    };
    state.local.push(p); state.activeId = p.id; state.compareId = null;
    saveLS(); closeModal(); renderAll();
    toast('已生成「' + name + '」的雷达');
  }

  // ---------- OCR ----------
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var ex = document.querySelector('script[data-src="' + src + '"]');
      if (ex) { if (ex.getAttribute('data-ok') === '1') return res(); ex.addEventListener('load', function () { res(); }); ex.addEventListener('error', rej); return; }
      var s = document.createElement('script'); s.src = src; s.setAttribute('data-src', src);
      s.onload = function () { s.setAttribute('data-ok', '1'); res(); }; s.onerror = function () { rej(new Error('加载 OCR 脚本失败')); };
      document.head.appendChild(s);
    });
  }
  function abs(u) { return new URL(u, location.href).href; }
  function ocrStatusText(m) {
    var map = { 'loading tesseract core': '加载识别内核…', 'initializing tesseract': '初始化…', 'loading language traineddata': '加载语言包…', 'initializing api': '准备识别…', 'recognizing text': '识别文字中…' };
    return map[m.status] || m.status || '识别中…';
  }
  function ensureOcrWorker() {
    if (state.ocrWorker) return Promise.resolve(state.ocrWorker);
    return loadScript('assets/vendor/tesseract/tesseract.min.js').then(function () {
      if (!window.Tesseract) throw new Error('Tesseract 未加载');
      return window.Tesseract.createWorker('eng+chi_sim', 1, {
        workerPath: abs('assets/vendor/tesseract/worker.min.js'),
        corePath: abs('assets/vendor/tesseract'),
        langPath: abs('assets/vendor/tesseract'),
        workerBlobURL: false,
        logger: function (m) {
          if (!m || !m.status) return;
          var bar = $('ocrBarFill'), st = $('ocrStatus');
          st.textContent = ocrStatusText(m);
          if (typeof m.progress === 'number' && m.status === 'recognizing text') bar.style.width = Math.round(m.progress * 100) + '%';
        }
      });
    }).then(function (w) { state.ocrWorker = w; return w; });
  }

  function normalizeOcrText(t) {
    return String(t || '')
      .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[．。]/g, '.')
      .replace(/：/g, ':')
      .replace(/％/g, '%')
      .replace(/[ \t]+/g, ' ');
  }
  function grab(patterns, text) {
    for (var i = 0; i < patterns.length; i++) {
      var m = patterns[i].exec(text);
      if (m) { var v = parseFloat(m[1]); if (isFinite(v)) return v; }
    }
    return null;
  }
  function parseOcr(rawText) {
    var t = normalizeOcrText(rawText);
    var out = {};
    out.adr = grab([/(?:ADR|Adr|平均伤害|场均伤害|回合伤害)[^\d\n]{0,10}(\d{1,3}(?:\.\d{1,2})?)/i], t);
    out.hs = grab([/(?:HS\s*%?|爆头率|爆头)[^\d\n]{0,10}(\d{1,3}(?:\.\d{1,2})?)/i], t);
    out.rating = grab([/(?:Rat(?:i|1|I|l)ng|RATING|Rating|综合评分|评分)[^\d\n]{0,10}(\d(?:\.\d{1,2})?)/], t);
    out.kd = grab([/(?:K\s*\/\s*D|K\/D|K\.D\.|KD|击杀死亡比|战损比|击杀比)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/i], t);
    out.apr = grab([/(?:助攻\s*\/\s*回合|每回合助攻|助攻\/回合|APR)[^\d\n]{0,10}(\d(?:\.\d{1,2})?)/i], t);
    out.rws = grab([/(?:RWS)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/i], t);
    out.kast = grab([/(?:KAST)[^\d\n]{0,10}(\d{1,3}(?:\.\d{1,2})?)/i], t);
    out.fkr = grab([/(?:首杀率|首杀成功率|首杀)[^\d\n]{0,10}(\d{1,3}(?:\.\d{1,2})?)/], t);
    out.winRate = grab([/(?:胜率)[^\d\n]{0,10}(\d{1,3}(?:\.\d{1,2})?)/], t);
    out.matches = grab([/(?:场次|总场次|比赛数|对局数|已完赛|场数)[^\d\n]{0,10}(\d{1,4})/], t);
    if (out.kd == null) {
      var k = grab([/(?:场均击杀|平均击杀)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/], t);
      var d = grab([/(?:场均死亡|平均死亡)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/], t);
      if (k != null && d) out.kd = Math.round(k / d * 100) / 100;
    }
    // 范围校验
    if (out.hs != null && out.hs > 100) out.hs = null;
    if (out.kast != null && out.kast > 100) out.kast = null;
    if (out.fkr != null && out.fkr > 100) out.fkr = null;
    if (out.winRate != null && out.winRate > 100) out.winRate = null;
    if (out.adr != null && (out.adr < 5 || out.adr > 400)) out.adr = null;
    if (out.rating != null && (out.rating < 0.1 || out.rating > 5)) out.rating = null;
    if (out.kd != null && (out.kd < 0 || out.kd > 10)) out.kd = null;
    if (out.rws != null && out.rws > 100) out.rws = null;
    if (out.apr != null && out.apr > 3) out.apr = null;
    return out;
  }

  // 把截图放大到 ~1400px 宽再交给 OCR（小字段字号放大后识别率明显更好）
  function preprocessImage(file) {
    return new Promise(function (res) {
      try {
        var img = new Image();
        var u = URL.createObjectURL(file);
        img.onload = function () {
          try {
            var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
            var k = Math.max(1, Math.min(2, 1400 / Math.max(1, w)));
            var cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
            var x = cv.getContext('2d');
            x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height);
            x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
            x.drawImage(img, 0, 0, cv.width, cv.height);
            URL.revokeObjectURL(u);
            cv.toBlob(function (b) { res(b || file); }, 'image/png');
          } catch (e) { URL.revokeObjectURL(u); res(file); }
        };
        img.onerror = function () { URL.revokeObjectURL(u); res(file); };
        img.src = u;
      } catch (e) { res(file); }
    });
  }

  function runOcr(file) {
    if (!file) return;
    if (state.ocrBusy) return;
    state.ocrBusy = true;
    var url = URL.createObjectURL(file);
    $('ocrImg').src = url; $('ocrPreview').hidden = false;
    $('ocrBar').hidden = false; $('ocrBarFill').style.width = '0%'; $('ocrStatus').textContent = '准备中…';
    $('ocrOut').hidden = true;
    ensureOcrWorker().then(function (w) {
      return preprocessImage(file).then(function (blob) { return w.recognize(blob); });
    }).then(function (res) {
      var text = (res && res.data && res.data.text) || '';
      $('ocrText').textContent = text.trim() || '（没有识别到文字）';
      $('ocrOut').hidden = false;
      var parsed = parseOcr(text);
      state.ocrParsed = parsed;
      var filled = [];
      var fields = {};
      ['adr', 'hs', 'rating', 'kd', 'apr', 'rws', 'kast', 'fkr', 'winRate', 'matches'].forEach(function (k) {
        if (parsed[k] != null) { fields[k] = parsed[k]; filled.push(k); }
      });
      if ($('fName').value.trim()) fields.name = $('fName').value.trim();
      if (!$('fSource').value || $('fSource').value === '手动') fields.source = '截图识别';
      fillForm(fields);
      $('ocrStatus').textContent = filled.length ? ('识别完成，已自动填入 ' + filled.length + ' 项，请核对') : '识别完成，但没对上已知字段，请手动填';
      toast(filled.length ? '已识别 ' + filled.length + ' 项数据' : '没认出数据，试试更清晰的截图或手动填');
    }).catch(function (err) {
      $('ocrStatus').textContent = '识别失败：' + (err && err.message ? err.message : err);
      toast('OCR 失败，可直接手动填');
    }).then(function () { state.ocrBusy = false; URL.revokeObjectURL(url); });
  }

  function handleOcrFile(file) { if (file && /^image\//.test(file.type || '')) runOcr(file); }

  // ---------- JSON 导入导出 ----------
  function fillJsonArea() {
    var p = getProfile(state.activeId);
    if (!p) { $('jsonArea').value = ''; return; }
    var obj = { name: p.name, source: p.source, updated: p.updated, matches: p.matches, winRate: p.winRate, raw: p.raw, recent: p.recent || [], elo: p.elo || null, note: p.note || '' };
    $('jsonArea').value = JSON.stringify(obj, null, 2);
  }
  function importJsonString(str) {
    try {
      var o = JSON.parse(str);
      if (!o || typeof o !== 'object' || !o.name) throw new Error('缺少 name');
      var p = normalizeProfile(o, 'loc:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), { local: true });
      var valid = AXES.filter(function (a) { return p.raw[a.key] != null; }).length;
      if (valid < 3) throw new Error('六维不足 3 项');
      p.updated = new Date().toISOString();
      state.local.push(p); state.activeId = p.id; state.compareId = null;
      saveLS(); closeModal(); renderAll();
      toast('已导入「' + p.name + '」');
    } catch (e) { toast('JSON 不对：' + (e.message || e)); }
  }

  // ---------- 初始化 ----------
  function bind() {
    $('btnImport').addEventListener('click', function () { openModal('ocr'); });
    $('btnModalClose').addEventListener('click', closeModal);
    $('modal').addEventListener('click', function (e) { if (e.target && e.target.getAttribute('data-close')) closeModal(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('modal').hidden) closeModal(); });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) { t.addEventListener('click', function () { switchTab(t.getAttribute('data-tab')); }); });
    $('cmpSel').addEventListener('change', function () { state.compareId = this.value || null; saveLS(); renderAll(); });
    $('btnShare').addEventListener('click', exportShare);
    $('profForm').addEventListener('submit', onSave);
    $('btnFormReset').addEventListener('click', function () { resetForm(); toast('已清空表单'); });
    $('btnPickImg').addEventListener('click', function () { $('ocrFile').click(); });
    $('ocrFile').addEventListener('change', function () { handleOcrFile(this.files && this.files[0]); this.value = ''; });
    $('dropZone').addEventListener('dragover', function (e) { e.preventDefault(); this.classList.add('drag'); });
    $('dropZone').addEventListener('dragleave', function () { this.classList.remove('drag'); });
    $('dropZone').addEventListener('drop', function (e) { e.preventDefault(); this.classList.remove('drag'); handleOcrFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]); });
    document.addEventListener('paste', function (e) {
      if ($('modal').hidden || $('pane-ocr').hidden) return;
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) { if (items[i].type && items[i].type.indexOf('image') === 0) { var f = items[i].getAsFile(); if (f) { e.preventDefault(); handleOcrFile(f); toast('已粘贴截图，开始识别…'); } break; } }
    });
    $('btnOcrToForm').addEventListener('click', function () {
      if (!state.ocrParsed) { toast('先识别一张截图'); return; }
      var f = {}, n = 0;
      Object.keys(state.ocrParsed).forEach(function (k) { if (state.ocrParsed[k] != null) { f[k] = state.ocrParsed[k]; n++; } });
      if (!f.source) f.source = '截图识别';
      fillForm(f); toast(n ? '已填入 ' + n + ' 项' : '没有可填的项');
    });
    $('btnJsonCopy').addEventListener('click', function () {
      var ta = $('jsonArea'); ta.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
      if (navigator.clipboard && !ok) { navigator.clipboard.writeText(ta.value).then(function () { toast('已复制档案 JSON'); }, function () { toast('复制失败，手动全选复制'); }); }
      else toast(ok ? '已复制档案 JSON' : '复制失败，手动全选复制');
    });
    $('btnJsonFile').addEventListener('click', function () {
      var p = getProfile(state.activeId); if (!p) { toast('还没有档案'); return; }
      var blob = new Blob([$('jsonArea').value], { type: 'application/json' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cs-radar-' + p.name + '.json';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    });
    $('btnJsonImport').addEventListener('click', function () { importJsonString($('jsonArea').value); });
    // 申请收录链接
    var body = encodeURIComponent('我想把自己的 5E 数据加到 CS 雷达：\n\n- 昵称：\n- 5E 个人主页链接：https://www.5eplay.com/player/xxxx\n- （或）我的 5E uuid：\n- 备注：\n');
    $('linkApply').href = 'https://github.com/' + REPO + '/issues/new?title=' + encodeURIComponent('【收录】我的 5E 数据') + '&body=' + body;
  }

  function init() {
    bind();
    renderBench();
    loadLS();
    loadRemote().then(function () {
      renderAll();
      // 首次没有数据时自动打开导入弹窗？不打扰，保持安静
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // 暴露给测试
  window.CSRadar = { AXES: AXES, parseOcr: parseOcr, state: state, score: score };
})();