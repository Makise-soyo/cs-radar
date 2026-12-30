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
    { key: 'rws',    label: '关键', sub: 'RWS',       min: 3,    max: 15,   dec: 2, unit: '' }
  ];

  var state = {
    server: [],      // 仓库里由 Actions 拉的 5E 档案
    demo: [],        // 示例档案（没有真实数据时展示）
    local: [],       // 本机/导入的档案
    activeId: null,
    compareId: null,
    ocrWorker: null,
    ocrBusy: false,
    ocrParsed: null,
    photos: {}      // id -> dataURL（本机照片，不上传）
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
      elo: p.elo || null, demo: !!p.demo,
      ext: (p.ext && typeof p.ext === 'object') ? p.ext : {}   // 附加数据：KPR / IMPACT / 排名 / 角色定位 等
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
        state.demo = arr.map(function (it, i) { return normalizeProfile(it, 'demo:' + i, { demo: it.demo !== false, server: false }); }).filter(Boolean);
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
    if (p.ext && p.ext.rank) meta.push('排名 <b class="mnum">' + esc(p.ext.rank) + '</b>');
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

  // ---------- 数据图卡片（16:9，仿「选手数据图」形式：左雷达环绕数值 + 右 ID/排名） ----------
  var DC = { w: 1600, h: 900 };
  var F_SANS = "'Noto Sans SC','Noto Sans CJK SC','PingFang SC','Microsoft YaHei',sans-serif";
  var F_MONO = "'DejaVu Sans Mono',ui-monospace,'SFMono-Regular',Menlo,Consolas,monospace";

  function extOf(p) { return (p && p.ext && typeof p.ext === 'object') ? p.ext : {}; }
  function nfmt(v, d) { return (v == null || !isFinite(Number(v))) ? '—' : Number(v).toFixed(d); }
  function estW(str, size) {
    var w = 0; str = String(str == null ? '' : str);
    for (var i = 0; i < str.length; i++) { var c = str.charCodeAt(i); w += c > 255 ? 1.0 : (c === 46 || c === 32 || c === 47 ? 0.34 : 0.6); }
    return w * size;
  }
  function fitFont(str, maxW, size, min) { var w = estW(str, size); if (w > maxW) size = Math.max(min, Math.floor(size * maxW / w)); return size; }
  function hexPts(cx, cy, r, n) {
    var a = []; n = n || 6;
    for (var i = 0; i < n; i++) { var t = -Math.PI / 2 + i * Math.PI * 2 / n; a.push((cx + Math.cos(t) * r).toFixed(1) + ',' + (cy + Math.sin(t) * r).toFixed(1)); }
    return a.join(' ');
  }
  function scorePoly(scs, cx, cy, R) {
    var pts = [];
    for (var i = 0; i < 6; i++) { if (scs[i] == null) continue; var t = -Math.PI / 2 + i * Math.PI / 3; pts.push((cx + Math.cos(t) * scs[i] * R).toFixed(1) + ',' + (cy + Math.sin(t) * scs[i] * R).toFixed(1)); }
    return pts.join(' ');
  }
  function scoresOf(p) {
    return AXES.map(function (a) { return p ? score(a, p.raw[a.key]) : null; });
  }

  function buildDataCardSvg(p, c) {
    var W = DC.w, H = DC.h, s = [];
    var ex = extOf(p), cx = 432, cy = 452, R = 178;
    var sc = scoresOf(p), sc2 = c ? scoresOf(c) : null;
    var valid = sc.filter(function (x) { return x != null; }).length;
    var nm = p.name || '无名';
    var season = ex.season || p.note || '';
    var grade = ex.grade || (p.elo && p.elo.level) || '';
    var photo = state.photos && state.photos[p.id];

    s.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" font-family="' + F_SANS + '">');
    s.push('<defs>' +
      '<linearGradient id="dcBg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#251114"/><stop offset=".48" stop-color="#150a0c"/><stop offset="1" stop-color="#080405"/></linearGradient>' +
      '<radialGradient id="dcRed" cx="78%" cy="36%" r="64%"><stop offset="0" stop-color="#8a2027" stop-opacity=".8"/><stop offset=".55" stop-color="#431116" stop-opacity=".42"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>' +
      '<radialGradient id="dcGold" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#ffb347" stop-opacity=".22"/><stop offset="1" stop-color="#ffb347" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="dcGoldTxt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3c9"/><stop offset=".52" stop-color="#ffd06a"/><stop offset="1" stop-color="#d2841f"/></linearGradient>' +
      '<linearGradient id="dcPoly" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe1a0" stop-opacity=".68"/><stop offset="1" stop-color="#ff9b3a" stop-opacity=".30"/></linearGradient>' +
      '<linearGradient id="dcPolyC" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8df0ec" stop-opacity=".40"/><stop offset="1" stop-color="#3fd4d0" stop-opacity=".12"/></linearGradient>' +
      '<linearGradient id="dcBeam" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffd27a" stop-opacity="0"/><stop offset=".5" stop-color="#ffd27a" stop-opacity=".15"/><stop offset="1" stop-color="#ffd27a" stop-opacity="0"/></linearGradient>' +
      '<linearGradient id="dcBadge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb95e"/><stop offset=".5" stop-color="#e2492e"/><stop offset="1" stop-color="#8c1318"/></linearGradient>' +
      '<linearGradient id="dcBadgeIn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a1114" stop-opacity=".25"/><stop offset="1" stop-color="#1a0709" stop-opacity=".72"/></linearGradient>' +
      '<linearGradient id="dcFade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#150a0c" stop-opacity="0"/><stop offset="1" stop-color="#150a0c" stop-opacity=".95"/></linearGradient>' +
      '<linearGradient id="dcGreenBar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#4fd98a"/><stop offset="1" stop-color="#9cf5b9"/></linearGradient>' +
      '<linearGradient id="dcRedBar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff8a95"/><stop offset="1" stop-color="#ff4158"/></linearGradient>' +
      '<filter id="dcGlow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="9" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
      '<clipPath id="dcPhoto"><rect x="1010" y="252" width="480" height="336" rx="20"/></clipPath>' +
      '</defs>');

    // 背景
    s.push('<rect width="' + W + '" height="' + H + '" fill="url(#dcBg)"/>');
    s.push('<rect width="' + W + '" height="' + H + '" fill="url(#dcRed)"/>');
    s.push('<polygon points="930,0 1010,0 1420,900 1250,900" fill="url(#dcBeam)"/>');
    s.push('<polygon points="1090,0 1112,0 1560,900 1470,900" fill="url(#dcBeam)" opacity=".7"/>');
    s.push('<polygon points="0,660 0,742 380,900 560,900" fill="url(#dcBeam)" opacity=".28"/>');
    var ghost = (String(season).match(/\d{4}/) || ['CS2'])[0];
    s.push('<text x="26" y="892" font-size="252" font-weight="900" font-style="italic" fill="rgba(255,255,255,.028)" letter-spacing="4">' + esc(ghost) + '</text>');
    s.push('<text x="1576" y="128" text-anchor="end" font-size="112" font-weight="900" font-style="italic" fill="rgba(255,255,255,.03)">CS2</text>');

    // 顶部条
    s.push('<text x="48" y="52" font-size="24" font-weight="800" fill="#f0d2b4" letter-spacing="2">CS2 数据图</text>');
    s.push('<text x="1552" y="52" text-anchor="end" font-size="19" fill="rgba(255,255,255,.36)" letter-spacing="1">CS 雷达 · makise-soyo.github.io/cs-radar</text>');
    s.push('<line x1="48" y1="72" x2="1552" y2="72" stroke="rgba(255,255,255,.14)" stroke-width="1.5"/>');
    if (c) s.push('<text x="48" y="104" font-size="20" fill="#e4c4ad"><tspan fill="#ffb265">■</tspan> ' + esc(p.name) + '<tspan fill="#3fd4d0" dx="16">■</tspan> ' + esc(c.name) + '（对比）</text>');

    // 左侧：雷达
    s.push('<circle cx="' + cx + '" cy="' + cy + '" r="' + (R + 52) + '" fill="url(#dcGold)"/>');
    s.push('<text x="' + cx + '" y="' + (cy + 30) + '" text-anchor="middle" font-size="104" font-weight="900" font-style="italic" fill="rgba(255,255,255,.035)" letter-spacing="6">CS2</text>');
    for (var lv = 1; lv <= 5; lv++) {
      s.push('<polygon points="' + hexPts(cx, cy, R * lv / 5) + '" fill="' + (lv === 5 ? 'rgba(255,255,255,.022)' : 'none') + '" stroke="rgba(255,255,255,' + (lv === 5 ? '.34' : '.10') + ')" stroke-width="' + (lv === 5 ? 2 : 1.2) + '"/>');
    }
    for (var sp = 0; sp < 6; sp++) {
      var ea = -Math.PI / 2 + sp * Math.PI / 3;
      s.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + (cx + Math.cos(ea) * R).toFixed(1) + '" y2="' + (cy + Math.sin(ea) * R).toFixed(1) + '" stroke="rgba(255,255,255,.11)" stroke-width="1.2"/>');
    }
    if (valid >= 3) {
      s.push('<polygon points="' + scorePoly(sc, cx, cy, R) + '" fill="url(#dcPoly)" stroke="#ffd684" stroke-width="5" stroke-linejoin="round" filter="url(#dcGlow)"/>');
      if (sc2) s.push('<polygon points="' + scorePoly(sc2, cx, cy, R) + '" fill="url(#dcPolyC)" stroke="#3fd4d0" stroke-width="4" stroke-linejoin="round" stroke-dasharray="10 6"/>');
      for (var d = 0; d < 6; d++) {
        if (sc[d] == null) continue;
        var td = -Math.PI / 2 + d * Math.PI / 3;
        s.push('<circle cx="' + (cx + Math.cos(td) * sc[d] * R).toFixed(1) + '" cy="' + (cy + Math.sin(td) * sc[d] * R).toFixed(1) + '" r="7" fill="#fff6de" stroke="#ff9a3d" stroke-width="3"/>');
      }
    } else {
      s.push('<text x="' + cx + '" y="' + (cy + 8) + '" text-anchor="middle" font-size="26" fill="#c9a08e">六维里至少填 3 项才能成图</text>');
    }

    // 六维环绕数值
    var LBL = [
      { x: cx,  y: 208, a: 'middle' },
      { x: 692, y: 314, a: 'start' },
      { x: 692, y: 646, a: 'start' },
      { x: cx,  y: 712, a: 'middle' },
      { x: 196, y: 646, a: 'end' },
      { x: 196, y: 314, a: 'end' }
    ];
    for (var m = 0; m < 6; m++) {
      var A = AXES[m], L = LBL[m], v = p.raw[A.key];
      var vt = v == null ? '—' : (fmtVal(A, v) + A.unit);
      var vsz = fitFont(vt, 190, 58, 34);
      s.push('<text x="' + L.x + '" y="' + L.y + '" text-anchor="' + L.a + '" font-size="' + vsz + '" font-weight="900" font-style="italic" fill="#fff7e8" letter-spacing="-1">' + esc(vt) + '</text>');
      s.push('<text x="' + L.x + '" y="' + (L.y + 30) + '" text-anchor="' + L.a + '" font-size="22" font-weight="600" fill="#cf9f86" letter-spacing="1">' + esc(A.label + ' · ' + String(A.sub).replace(/\s+%/, '%')) + '</text>');
    }

    // 角色徽章（左区右上）
    var roleMain = ex.roleMain || 'PLAYER';
    s.push('<text x="862" y="128" text-anchor="end" font-size="34" font-weight="900" font-style="italic" fill="#ffffff" letter-spacing="2">' + esc(roleMain) + '</text>');
    if (ex.role) s.push('<text x="862" y="160" text-anchor="end" font-size="22" font-weight="700" fill="#e2b596" letter-spacing="1">' + esc(ex.role) + '</text>');

    // 回合影响条（Round Swing 位）
    if (ex.impact != null && isFinite(Number(ex.impact))) {
      var imp = Number(ex.impact), bx0 = 222, bx1 = 642, bmid = (bx0 + bx1) / 2, by = 806;
      s.push('<text x="' + cx + '" y="786" text-anchor="middle" font-size="24" font-weight="800" fill="#f5e2cf"><tspan fill="#ffd684">IMPACT</tspan> ' + imp.toFixed(2) + '<tspan fill="#a58b7f" font-weight="600" font-size="20" dx="6">（回合影响）</tspan></text>');
      s.push('<rect x="' + bx0 + '" y="' + by + '" width="' + (bx1 - bx0) + '" height="8" rx="4" fill="rgba(255,255,255,.10)"/>');
      s.push('<rect x="' + (bmid - 2) + '" y="' + (by - 5) + '" width="4" height="18" rx="2" fill="rgba(255,255,255,.55)"/>');
      var delta = Math.max(-1, Math.min(1, (imp - 1) / 0.5));
      if (delta >= 0) s.push('<rect x="' + bmid + '" y="' + by + '" width="' + ((bx1 - bmid) * delta).toFixed(1) + '" height="8" rx="4" fill="url(#dcGreenBar)"/>');
      else s.push('<rect x="' + (bmid - (bmid - bx0) * -delta).toFixed(1) + '" y="' + by + '" width="' + ((bmid - bx0) * -delta).toFixed(1) + '" height="8" rx="4" fill="url(#dcRedBar)"/>');
    }

    // 分隔线
    s.push('<line x1="900" y1="96" x2="900" y2="836" stroke="rgba(255,255,255,.10)" stroke-width="1.5"/>');

    // 右侧：ID / 照片或段位徽章 / 排名
    s.push('<circle cx="1250" cy="418" r="330" fill="url(#dcGold)" opacity=".85"/>');
    s.push('<polygon points="' + hexPts(1250, 418, 268) + '" fill="none" stroke="rgba(255,210,122,.07)" stroke-width="26"/>');
    var nsz = fitFont(nm, 560, 98, 44);
    s.push('<text x="1250" y="190" text-anchor="middle" font-size="' + nsz + '" font-weight="900" font-style="italic" fill="#fff8ee" letter-spacing="1">' + esc(nm) + '</text>');
    if (season) {
      var ssz = fitFont(season, 560, 25, 18);
      s.push('<text x="1250" y="228" text-anchor="middle" font-size="' + ssz + '" font-weight="700" fill="#e7b79a" letter-spacing="3">' + esc(season) + '</text>');
    }
    if (photo) {
      s.push('<image href="' + photo + '" x="1010" y="252" width="480" height="336" preserveAspectRatio="xMidYMid slice" clip-path="url(#dcPhoto)"/>');
      s.push('<rect x="1010" y="252" width="480" height="336" rx="20" fill="none" stroke="rgba(255,210,122,.55)" stroke-width="3"/>');
      s.push('<rect x="1010" y="520" width="480" height="68" fill="url(#dcFade)"/>');
    } else {
      var ecy = 415, er = 142;
      s.push('<polygon points="' + hexPts(1250, ecy, er + 16) + '" fill="none" stroke="rgba(255,210,122,.35)" stroke-width="3"/>');
      s.push('<polygon points="' + hexPts(1250, ecy, er) + '" fill="url(#dcBadge)" stroke="#ffe0a3" stroke-width="4" stroke-linejoin="round"/>');
      s.push('<polygon points="' + hexPts(1250, ecy, er - 26) + '" fill="url(#dcBadgeIn)" stroke="rgba(255,224,163,.45)" stroke-width="2"/>');
      if (grade) {
        var gtxt = String(grade).slice(0, 3);
        var gsz = fitFont(gtxt, 180, 128, 58);
        s.push('<text x="1250" y="' + (ecy + gsz * 0.14) + '" text-anchor="middle" font-size="' + gsz + '" font-weight="900" font-style="italic" fill="#fff8e6">' + esc(gtxt) + '</text>');
        if (ex.gradeSub) s.push('<text x="1250" y="' + (ecy + 86) + '" text-anchor="middle" font-size="21" font-weight="700" fill="#ffe3b8" letter-spacing="3">' + esc(ex.gradeSub) + '</text>');
      } else {
        var ini = (nm || '?').trim().charAt(0).toUpperCase();
        s.push('<text x="1250" y="' + (ecy + 44) + '" text-anchor="middle" font-size="128" font-weight="900" font-style="italic" fill="#fff8e6">' + esc(ini) + '</text>');
      }
    }
    var wr = p.winRate != null ? p.winRate : (p.wins != null && p.matches ? Math.round(p.wins / p.matches * 1000) / 10 : null);
    var rankTxt = ex.rank || (p.elo && p.elo.level) || '';
    var subBits = [];
    if (wr != null) subBits.push('胜率 ' + Number(wr).toFixed(1) + '%');
    if (p.matches != null) subBits.push(p.matches + ' 场');
    if (rankTxt) {
      s.push('<text x="1250" y="616" text-anchor="middle" font-size="22" font-weight="600" fill="#c9a08e" letter-spacing="6">' + (ex.rank ? '排名' : '段位') + '</text>');
      var rsz = fitFont(String(rankTxt), 480, 118, 56);
      s.push('<text x="1250" y="' + (616 + rsz * 0.86) + '" text-anchor="middle" font-size="' + rsz + '" font-weight="900" font-style="italic" fill="url(#dcGoldTxt)" letter-spacing="2" stroke="#2a0d0f" stroke-width="3" paint-order="stroke">' + esc(rankTxt) + '</text>');
      if (subBits.length) s.push('<text x="1250" y="774" text-anchor="middle" font-size="26" font-weight="700" fill="#f0d6c2" letter-spacing="2">' + esc(subBits.join('  ·  ')) + '</text>');
    } else if (subBits.length) {
      s.push('<text x="1250" y="690" text-anchor="middle" font-size="28" font-weight="700" fill="#f0d6c2" letter-spacing="2">' + esc(subBits.join('  ·  ')) + '</text>');
    }

    // 底部数据条
    var items = [];
    if (p.raw.kd != null) items.push(['K/D', nfmt(p.raw.kd, 2)]);
    if (p.raw.hs != null) items.push(['爆头率', nfmt(p.raw.hs, 1) + '%']);
    if (p.raw.kast != null) items.push(['KAST', nfmt(p.raw.kast, 1) + '%']);
    if (ex.kpr != null) items.push(['KPR', nfmt(ex.kpr, 2)]);
    if (ex.surviving != null) items.push(['存活率', Math.round(Number(ex.surviving) * 100) + '%']);
    if (ex.avgKill != null && ex.avgDeath != null) items.push(['场均 杀/死/助', nfmt(ex.avgKill, 1) + '/' + nfmt(ex.avgDeath, 1) + (ex.avgAssist != null ? '/' + nfmt(ex.avgAssist, 1) : '')]);
    if (ex.awp != null) items.push(['狙杀', ex.awp]);
    if (ex.firstKill != null) items.push(['首杀', ex.firstKill]);
    if (ex.clutch != null) items.push(['残局', ex.clutch]);
    if (ex.mk3 != null) items.push(['多杀 3/4/5', ex.mk3 + '/' + (ex.mk4 != null ? ex.mk4 : 0) + '/' + (ex.mk5 != null ? ex.mk5 : 0)]);
    if (items.length < 5) {
      if (p.raw.fkr != null) items.push(['首杀率', nfmt(p.raw.fkr, 1) + '%']);
      if (wr != null) items.push(['胜率', Number(wr).toFixed(1) + '%']);
      if (p.matches != null) items.push(['场次', p.matches]);
    }
    if (items.length > 10) items = items.slice(0, 10);
    s.push('<line x1="48" y1="838" x2="1552" y2="838" stroke="rgba(255,255,255,.14)" stroke-width="1.5"/>');
    if (items.length) {
      var rows = items.length > 5 ? 2 : 1;
      var cols = Math.ceil(items.length / rows);
      var slot = 1504 / cols;
      for (var k = 0; k < items.length; k++) {
        var rr = k % rows, cc = Math.floor(k / rows);
        var fx = 48 + slot * (cc + 0.5);
        var fy = rows === 2 ? (864 + rr * 26) : 884;
        s.push('<text x="' + fx.toFixed(1) + '" y="' + fy + '" text-anchor="middle" font-size="23"><tspan fill="#c9a08e" font-size="19" font-weight="600">' + esc(items[k][0]) + ' </tspan><tspan fill="#fff3e2" font-weight="800" font-family="' + F_MONO + '">' + esc(items[k][1]) + '</tspan></text>');
      }
    }

    s.push('</svg>');
    return s.join('');
  }

  function renderDataCard() {
    var wrap = $('dataCard');
    if (!wrap) return;
    var p = getProfile(state.activeId);
    var c = getProfile(state.compareId);
    var legend = $('legend');
    if (!p) {
      wrap.innerHTML = '<div class="radar-empty">还没有档案 · 点右上角「导入数据」</div>';
      if (legend) legend.innerHTML = '';
      renderAxisGrid(null, null);
      return;
    }
    if (legend) legend.innerHTML = '<span class="lg p"><i></i>' + esc(p.name) + '</span>' + (c ? '<span class="lg c"><i></i>' + esc(c.name) + '</span>' : '');
    wrap.innerHTML = buildDataCardSvg(p, c);
    renderAxisGrid(p, c);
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
    var ex = extOf(p);
    if (ex.role) pills.push('定位<b>' + esc(ex.role) + '</b>');
    if (ex.kpr != null) pills.push('KPR<b>' + nfmt(ex.kpr, 2) + '</b>');
    if (ex.impact != null) pills.push('IMPACT<b>' + nfmt(ex.impact, 2) + '</b>');
    if (ex.surviving != null) pills.push('存活率<b>' + Math.round(Number(ex.surviving) * 100) + '%</b>');
    if (ex.avgKill != null) pills.push('场均 杀/死/助<b>' + nfmt(ex.avgKill, 1) + '/' + nfmt(ex.avgDeath, 1) + '/' + nfmt(ex.avgAssist, 1) + '</b>');
    if (ex.awp != null) pills.push('狙杀<b>' + ex.awp + '</b>');
    if (ex.firstKill != null) pills.push('首杀<b>' + ex.firstKill + '</b>');
    if (ex.clutch != null) pills.push('残局<b>' + ex.clutch + '</b>');
    if (ex.mk3 != null) pills.push('多杀 3/4/5<b>' + ex.mk3 + '/' + (ex.mk4 != null ? ex.mk4 : 0) + '/' + (ex.mk5 != null ? ex.mk5 : 0) + '</b>');
    if (p.note) pills.push('备注<b>' + esc(p.note) + '</b>');
    if (!pills.length) { card.hidden = true; return; }
    card.hidden = false;
    box.innerHTML = pills.map(function (h) { return '<span class="pill">' + h + '</span>'; }).join('');
  }

  function renderAll() {
    if (!state.activeId || !getProfile(state.activeId)) {
      var list = allProfiles(); state.activeId = list.length ? list[0].id : null;
    }
    renderList(); renderCompareSelect(); renderHeader(); renderDataCard(); renderRecent(); renderExtra();
  }

  // ---------- 分享图（导出数据图卡片 1600×900 PNG） ----------
  function exportShare() {
    var p = getProfile(state.activeId);
    if (!p) { toast('先导入一个档案'); return; }
    var c = getProfile(state.compareId);
    var svgStr = buildDataCardSvg(p, c);
    var blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var img = new Image();
    img.onload = function () {
      var cv = document.createElement('canvas'); cv.width = DC.w; cv.height = DC.h;
      var x = cv.getContext('2d');
      x.drawImage(img, 0, 0, DC.w, DC.h);
      URL.revokeObjectURL(url);
      cv.toBlob(function (b) {
        if (!b) { toast('导出失败'); return; }
        var a = document.createElement('a'); var u = URL.createObjectURL(b);
        a.href = u; a.download = 'cs-radar-' + String(p.name || 'data').replace(/[\\/:*?"<>|\s]+/g, '_') + '.png';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(u); }, 3000);
        toast('已导出数据图 PNG（1600×900）');
      }, 'image/png');
    };
    img.onerror = function () { URL.revokeObjectURL(url); toast('导出失败'); };
    img.src = url;
  }

  // ---------- 照片（只存本机浏览器，不上传） ----------
  var PHOTO_KEY = 'csradar.photos.v1';
  function loadPhotos() {
    try { var d = JSON.parse(localStorage.getItem(PHOTO_KEY) || '{}'); if (d && typeof d === 'object') state.photos = d; } catch (e) {}
  }
  function savePhotos() {
    try { localStorage.setItem(PHOTO_KEY, JSON.stringify(state.photos || {})); } catch (e) { toast('照片太大，没存上'); }
  }
  function setPhotoFromFile(file) {
    var p = getProfile(state.activeId);
    if (!p) { toast('先选一个档案'); return; }
    if (!file || !/^image\//.test(file.type || '')) return;
    var u = URL.createObjectURL(file), img = new Image();
    img.onload = function () {
      try {
        var TW = 480, TH = 336;
        var cv = document.createElement('canvas'); cv.width = TW; cv.height = TH;
        var x = cv.getContext('2d');
        var sr = img.width / img.height, tr = TW / TH, sw, sh, sx, sy;
        if (sr > tr) { sh = img.height; sw = sh * tr; sx = (img.width - sw) / 2; sy = 0; }
        else { sw = img.width; sh = sw / tr; sx = 0; sy = (img.height - sh) / 2; }
        x.drawImage(img, sx, sy, sw, sh, 0, 0, TW, TH);
        state.photos[p.id] = cv.toDataURL('image/jpeg', 0.86);
        savePhotos(); URL.revokeObjectURL(u);
        renderDataCard(); toast('照片已换上（只存在本机）');
      } catch (e) { toast('这张图处理失败，换一张试试'); }
    };
    img.onerror = function () { toast('图片打不开'); };
    img.src = u;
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
    var obj = { name: p.name, source: p.source, updated: p.updated, matches: p.matches, winRate: p.winRate, raw: p.raw, recent: p.recent || [], elo: p.elo || null, note: p.note || '', ext: p.ext || {} };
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
    $('btnPhoto').addEventListener('click', function () { $('photoFile').click(); });
    $('photoFile').addEventListener('change', function () { setPhotoFromFile(this.files && this.files[0]); this.value = ''; });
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
    loadPhotos();
    loadRemote().then(function () {
      renderAll();
      // 首次没有数据时自动打开导入弹窗？不打扰，保持安静
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // 暴露给测试
  window.CSRadar = { AXES: AXES, parseOcr: parseOcr, state: state, score: score, buildDataCardSvg: buildDataCardSvg };
})();