/* CS 雷达 · 应用逻辑（无框架，纯静态） */
(function () {
  'use strict';

  var REPO = 'Makise-soyo/cs-radar';
  var LS_KEY = 'csradar.v1';
  var SVGNS = 'http://www.w3.org/2000/svg';

  // 六维：key / 名称 / 说明 / 原始值下限(0分) / 上限(100分) / 小数位
  // 布局照 BV1ChCRzQE4Q 视频的数据图，顺时针从顶部：KPR / Surviving / ADR / KAST / IMPACT / Rating
  // （RWS 不放雷达，做雷达下方那条「起点 10」的条）
  var AXES = [
    { key: 'kpr',       label: 'KPR',        sub: '每回合击杀', min: 0.40, max: 1.10, dec: 2, unit: '' },
    { key: 'surviving', label: 'Surviving',  sub: '存活率',     min: 0.20, max: 0.50, dec: 2, unit: '' },
    { key: 'adr',       label: 'ADR',        sub: '场均伤害',   min: 35,   max: 105,  dec: 1, unit: '' },
    { key: 'kast',      label: 'KAST',       sub: '不白给率',   min: 50,   max: 85,   dec: 1, unit: '%' },
    { key: 'impact',    label: 'IMPACT',     sub: '回合影响',   min: 0.40, max: 1.60, dec: 2, unit: '' },
    { key: 'rating',    label: 'Rating',     sub: '综合评分',   min: 0.50, max: 1.50, dec: 2, unit: '' }
  ];
  var RWS_BASE = 10, RWS_SPAN = 5;   // RWS 条：起点 10，量程 5~15
  var MIN_YEAR = 2024;               // 站点只保留 2024 年及以后的数据，更早的年份一律不进榜单/不接收

  var state = {
    server: [],      // 仓库里由 Actions 拉的 5E 档案
    demo: [],        // 示例档案（没有真实数据时展示）
    local: [],       // 本机/导入的档案（登录后 = 我名下的云端档案 + 未上传成功的本机档案）
    cloud: [],       // 登录后其他成员的云端档案（只读，共享榜单用）
    token: null,     // 云端登录 token
    account: null,   // 云端账号 {id, name, role, created}
    activeId: null,
    compareId: null,
    ocrWorker: null,
    ocrBusy: false,
    ocrParsed: null,
    pendingExt: null, // OCR 识别出的扩展字段，保存档案时并入 ext
    mode: 'season',   // 'season' 单赛季 | 'year' 全年
    photos: {},     // id -> dataURL（本机照片；登录后同步到云端）
    photoHashes: [], // 已导入过的截图指纹（重复照片不重复计数）
    accounts: [],   // 兼容旧字段（已改为云端账号，见 account）
    me: null,       // 当前登录的账号 id
    accTab: 'login',// 账号弹窗 tab：login | reg
    editingId: null, // 正在编辑的档案 id
    pendingDraft: null, // 未登录时点了保存的表单草稿，登录/注册后恢复
    pendingPhotoHash: null, // 刚上传的截图指纹
    boardSeason: null, // 榜单当前选中的赛季
    boardMetric: 'comp', // 榜单当前指标：comp 综合 | fkrAvg 场均首杀 | clutchAvg 残局 | awpAvg 狙杀 | killAvg 击杀
    search: '' // 侧栏档案搜索词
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
  function yearOk(y) { return y != null && y !== '' && isFinite(Number(y)) && Number(y) >= MIN_YEAR; }
  function is2026(p) { if (!p) return false; var si = seasonInfo(p); return yearOk(si.year); }
  function allProfiles() { return state.server.concat(state.local, state.cloud || [], state.demo).filter(is2026); }
  function getProfile(id) { var a = allProfiles(); for (var i = 0; i < a.length; i++) if (a[i].id === id) return a[i]; return null; }
  function score(axis, v) { if (v == null || !isFinite(v)) return null; return clamp01((v - axis.min) / (axis.max - axis.min)); }
  function axisOf(k) { for (var i = 0; i < AXES.length; i++) if (AXES[i].key === k) return AXES[i]; return null; }

  // ---------- 本地存储 ----------
  function loadLS() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (Array.isArray(d.profiles)) state.local = d.profiles.filter(function (p) { return p && p.name && p.raw; }).map(function (p, i) { return normalizeProfile(p, p.id || ('loc:' + i), { local: true }); }).filter(Boolean);
      state.activeId = d.activeId || null;
      state.compareId = d.compareId || null;
    } catch (e) {}
    try { var ph = JSON.parse(localStorage.getItem('csradar.photoHash.v1') || '[]'); if (Array.isArray(ph)) state.photoHashes = ph; } catch (e) {}
  }
  function saveLS() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ profiles: state.local, activeId: state.activeId, compareId: state.compareId }));
    } catch (e) {}
  }

  // ---------- 云端后端（Supabase：昵称 + 口令账号 / 共享档案 / 头像照片） ----------
  var CLOUD_URL = 'https://almjvjsqoblyczrcagte.supabase.co';
  var CLOUD_KEY = 'sb_publishable_z7_My-bpFNS9EPGNUagtiQ_OTN8fbM_';
  var CLOUD_TOKEN_KEY = 'csradar.token.v1';
  function cloudRpc(fn, args) {
    var opt = { method: 'POST', headers: { 'apikey': CLOUD_KEY, 'Authorization': 'Bearer ' + CLOUD_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) };
    return fetch(CLOUD_URL + '/rest/v1/rpc/' + fn, opt).then(function (r) {
      return r.text().then(function (t) {
        var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) {}
        if (!r.ok) {
          var msg = (d && (d.message || d.msg || d.error_description || d.hint)) || ('请求失败 ' + r.status);
          var err = new Error(msg); err.status = r.status; err.code = d && d.code; err.fn = fn;
          throw err;
        }
        return d;
      });
    });
  }
  function cloudErrText(err) {
    var m = (err && err.message) || '网络错误';
    if (err && (err.status === 404 || err.code === 'PGRST202' || /Could not find the function/i.test(m))) return '云端后端还没初始化（请站长先在 Supabase 跑一次初始化 SQL）';
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return '连不上云端，检查一下网络';
    return m;
  }
  function cloudOnline() { return !!(state.token && state.account && state.me); }
  function isAdmin() { return !!(state.account && state.account.role === 'admin'); }
  function meAccount() { return state.account; }
  function loadCloudToken() { try { state.token = localStorage.getItem(CLOUD_TOKEN_KEY) || null; } catch (e) {} }
  function saveCloudToken(t) { state.token = t || null; try { if (state.token) localStorage.setItem(CLOUD_TOKEN_KEY, state.token); else localStorage.removeItem(CLOUD_TOKEN_KEY); } catch (e) {} }
  function isMine(p) {
    if (!p || !p.local) return false;
    if (p.cloudId) return !!(p.owner && p.owner === state.me);
    return state.me ? p.owner === state.me : !p.owner;   // 游客本机档案：未登录时归自己
  }
  function myProfiles() { return state.local.filter(isMine); }
  function cloudSaveData(p) {
    var o = {};
    ['name', 'source', 'updated', 'matches', 'wins', 'winRate', 'raw', 'recent', 'note', 'elo', 'ext'].forEach(function (k) { if (p[k] !== undefined) o[k] = p[k]; });
    return o;
  }
  function cloudRowToProfile(row, mine) {
    if (!row || !row.data) return null;
    var extra = { local: !!mine, cloud: true, cloudId: row.id, client_key: row.client_key || null, owner: row.owner_id, ownerName: row.owner_name || '', updated: row.updated_at || row.data.updated || '' };
    if (!mine) extra.server = false;
    return normalizeProfile(row.data, 'cld:' + row.id, extra);
  }
  function applyCloudRows(rows, failedLocals, idMap) {
    var mine = [], other = [];
    (rows || []).forEach(function (row) {
      var pr = cloudRowToProfile(row, row.owner_id === state.me);
      if (!pr) return;
      if (pr.local) mine.push(pr); else other.push(pr);
    });
    idMap = idMap || {};
    Object.keys(idMap).forEach(function (oldId) {
      var nid = 'cld:' + idMap[oldId];
      if (state.activeId === oldId) state.activeId = nid;
      if (state.compareId === oldId) state.compareId = nid;
      if (state.editingId === oldId) state.editingId = nid;
      if (state.photos && state.photos[oldId]) { state.photos[nid] = state.photos[oldId]; delete state.photos[oldId]; }
    });
    state.local = mine.concat(failedLocals || []);
    state.cloud = other;
    saveLS(); savePhotos();
  }
  function applyCloudPhotos(pmap) {
    pmap = pmap || {};
    Object.keys(state.photos || {}).forEach(function (k) { if (k.indexOf('cld:') === 0) delete state.photos[k]; });
    Object.keys(pmap).forEach(function (pid) { if (pmap[pid]) state.photos['cld:' + pid] = pmap[pid]; });
    savePhotos();
  }
  // 把本机还没上云的档案（游客档案 / 旧数据 / 之前离线保存失败的）上传；同人同赛季同数据的直接合并
  function cloudUploadPending(rows) {
    var pend = state.local.filter(function (p) { return p && !p.cloudId && is2026(p) && p.raw; });
    var res = { idMap: {}, failed: [] };
    if (!pend.length || !state.token) return Promise.resolve(res);
    var myRows = (rows || []).filter(function (r) { return r.owner_id === state.me; });
    var chain = Promise.resolve();
    pend.forEach(function (p) {
      chain = chain.then(function () {
        var sig = rawSig(p.raw), nk = String(p.name || '').trim().toLowerCase(), bk = seasonBucketOf(p).key;
        for (var i = 0; i < myRows.length; i++) {
          var q = myRows[i], qp = cloudRowToProfile(q, true);
          if (qp && String(qp.name || '').trim().toLowerCase() === nk && seasonBucketOf(qp).key === bk && rawSig(qp.raw) === sig) {
            res.idMap[p.id] = q.id;
            return null;
          }
        }
        return cloudRpc('csr_profile_save', { p_token: state.token, p_id: null, p_data: cloudSaveData(p), p_client_key: p.id }).then(function (r) {
          if (!r || !r.id) throw new Error('云端保存失败');
          res.idMap[p.id] = r.id;
          myRows.push({ id: r.id, owner_id: state.me, data: cloudSaveData(p) });
          var ph = state.photos && state.photos[p.id];
          if (ph) return cloudRpc('csr_photo_set', { p_token: state.token, p_profile: r.id, p_data: ph }).catch(function () {});
        }).catch(function (e) { res.failed.push({ p: p, err: e }); });
      });
    });
    return chain.then(function () { return res; });
  }
  function cloudLoad() {
    if (!state.token) return Promise.resolve();
    return cloudRpc('csr_state', { p_token: state.token }).then(function (res) {
      if (!res || !res.account) throw new Error('云端返回异常');
      state.account = res.account; state.me = res.account.id;
      return cloudUploadPending(res.profiles || []).then(function (up) {
        return cloudRpc('csr_state', { p_token: state.token }).then(function (res2) {
          applyCloudRows((res2 && res2.profiles) || [], up.failed.map(function (x) { return x.p; }), up.idMap);
          if (up.failed.length) toast('有 ' + up.failed.length + ' 条本机档案上传失败，已保留在本机，稍后重试');
        });
      });
    }).then(function () {
      return cloudRpc('csr_photos', { p_token: state.token }).catch(function () { return {}; });
    }).then(function (pmap) {
      applyCloudPhotos(pmap);
      renderAll();
      if (!$('accModal').hidden) renderAccountModal();
    }).catch(function (err) {
      var msg = cloudErrText(err);
      if (/登录已过期/.test(msg)) {
        saveCloudToken(null); state.account = null; state.me = null; state.cloud = [];
        toast('云端登录已过期，请重新登录');
        renderAll();
      } else if (/还没初始化/.test(msg)) {
        console.warn('[cs-radar] cloud not ready:', msg);
      } else {
        toast('云端同步失败：' + msg);
      }
    });
  }
  // 立刻同步一次：上传本机未上云档案 → 重新拉全站状态
  function cloudSyncNow() {
    if (!cloudOnline()) return Promise.resolve();
    return cloudRpc('csr_state', { p_token: state.token }).then(function (res) {
      return cloudUploadPending((res && res.profiles) || []);
    }).then(function (up) {
      return cloudRpc('csr_state', { p_token: state.token }).then(function (res2) {
        applyCloudRows((res2 && res2.profiles) || [], up.failed.map(function (x) { return x.p; }), up.idMap);
        return cloudRpc('csr_photos', { p_token: state.token }).catch(function () { return {}; });
      });
    }).then(function (pmap) {
      applyCloudPhotos(pmap);
      renderAll(); if (!$('accModal').hidden) renderAccountModal();
    }).catch(function (err) { toast('云端同步失败：' + cloudErrText(err)); });
  }
  function finishCloudLogin(res) {
    if (!res || !res.token || !res.account) throw new Error('登录返回异常');
    saveCloudToken(res.token); state.account = res.account; state.me = res.account.id;
    return cloudLoad();
  }
  function registerAcc(name, pass) {
    name = String(name || '').trim(); pass = String(pass || '');
    if (name.length < 2) return Promise.reject(new Error('昵称至少 2 个字'));
    if (pass.length < 4) return Promise.reject(new Error('口令至少 4 位'));
    return cloudRpc('csr_register', { p_name: name, p_pass: pass }).then(finishCloudLogin);
  }
  function loginAcc(name, pass) {
    name = String(name || '').trim();
    if (!name || !pass) return Promise.reject(new Error('昵称和口令都要填'));
    return cloudRpc('csr_login', { p_name: name, p_pass: pass }).then(finishCloudLogin);
  }
  function logoutAcc() {
    if (state.token) { try { cloudRpc('csr_logout', { p_token: state.token }).catch(function () {}); } catch (e) {} }
    saveCloudToken(null);
    state.account = null; state.me = null; state.cloud = [];
    state.local = state.local.filter(function (p) { return p && !p.cloudId; });
    state.local.forEach(function (p) { if (p.owner) delete p.owner; });
    Object.keys(state.photos || {}).forEach(function (k) { if (k.indexOf('cld:') === 0) delete state.photos[k]; });
    saveLS(); savePhotos();
  }
  function cloudPersistProfile(p) {
    if (!p || !cloudOnline() || !state.token) return Promise.resolve(true);
    var req = p.cloudId
      ? cloudRpc('csr_profile_save', { p_token: state.token, p_id: p.cloudId, p_data: cloudSaveData(p), p_client_key: p.client_key || null })
      : cloudRpc('csr_profile_save', { p_token: state.token, p_id: null, p_data: cloudSaveData(p), p_client_key: p.id });
    return req.then(function (r) {
      if (!r || !r.id) throw new Error('云端保存失败');
      if (!p.cloudId) {
        var oldId = p.id, nid = 'cld:' + r.id;
        p.cloudId = r.id; p.client_key = r.client_key || oldId; p.id = nid; p.owner = state.me; p.local = true; p.cloud = true;
        if (r.updated_at) p.updated = r.updated_at;
        if (state.activeId === oldId) state.activeId = nid;
        if (state.compareId === oldId) state.compareId = nid;
        if (state.editingId === oldId) state.editingId = nid;
        if (state.photos && state.photos[oldId]) { state.photos[nid] = state.photos[oldId]; delete state.photos[oldId]; savePhotos(); }
        saveLS(); renderAll();
        var ph = state.photos && state.photos[nid];
        if (ph) cloudRpc('csr_photo_set', { p_token: state.token, p_profile: r.id, p_data: ph }).catch(function () {});
        if (!$('accModal').hidden) renderAccountModal();
      }
      return true;
    }).catch(function (err) {
      toast('云端保存失败：' + cloudErrText(err) + '（已先存本机，联网后会自动重传）');
      return false;
    });
  }
  function wipeLocalAll() {
    if (!window.confirm('确定清空这台设备上的本机缓存吗？\n（清掉登录状态、本机游客档案和照片缓存；已经同步到云端的档案不会被删除）')) return;
    if (state.token) { try { cloudRpc('csr_logout', { p_token: state.token }).catch(function () {}); } catch (e) {} }
    saveCloudToken(null);
    state.local = []; state.cloud = []; state.account = null; state.me = null; state.photos = {}; state.photoHashes = [];
    state.activeId = null; state.compareId = null; state.editingId = null; state.pendingDraft = null;
    state.boardSeason = null; state.search = ''; state.accTab = 'login';
    if ($('profSearch')) $('profSearch').value = '';
    try { localStorage.removeItem(LS_KEY); localStorage.removeItem('csradar.accounts.v1'); localStorage.removeItem('csradar.session.v1'); localStorage.removeItem(PHOTO_KEY); localStorage.removeItem('csradar.photoHash.v1'); } catch (e) {}
    closeAccountModal(); if (!$('modal').hidden) closeModal();
    renderAll();
    toast('已清空本机缓存，回到游客状态');
  }
  function delProfile(id) {
    var q = getProfile(id); if (!q) return;
    var mine = isMine(q), adminDel = isAdmin() && q.cloud && q.owner !== state.me;
    if (!mine && !adminDel) { toast('只能删除自己账号下的档案'); return; }
    if (!window.confirm('确定删除「' + q.name + '」这条档案吗？删了就找不回了')) return;
    function done() {
      state.local = state.local.filter(function (x) { return x.id !== id; });
      state.cloud = state.cloud.filter(function (x) { return x.id !== id; });
      if (state.photos && state.photos[id]) { delete state.photos[id]; savePhotos(); }
      if (state.activeId === id) { var rest = allProfiles(); state.activeId = rest.length ? rest[0].id : null; }
      if (state.compareId === id) state.compareId = null;
      saveLS(); renderAll(); if (!$('accModal').hidden) renderAccountModal();
      toast('已删除「' + q.name + '」');
    }
    if (q.cloudId && cloudOnline()) {
      cloudRpc('csr_profile_delete', { p_token: state.token, p_id: q.cloudId }).then(done).catch(function (err) { toast('云端删除失败：' + cloudErrText(err)); });
    } else done();
  }
  function editProfile(id) {
    var q = getProfile(id); if (!q) return;
    if (!isMine(q)) { toast('只能编辑自己账号下的档案'); return; }
    resetForm();
    state.editingId = id;
    openModal('manual');
    state.editingId = id;
    $('modalTitle').textContent = '编辑档案 · ' + q.name;
    $('btnFormSave').textContent = '保存修改';
    var e = extOf(q);
    fillForm({ name: q.name, source: q.source || '手动', adr: q.raw.adr, hs: q.raw.hs, rating: q.raw.rating, kd: q.raw.kd, apr: q.raw.apr, rws: q.raw.rws, kpr: q.raw.kpr, surviving: q.raw.surviving, impact: q.raw.impact, matches: q.matches, winRate: q.winRate, kast: q.raw.kast, fkr: q.raw.fkr, note: q.note || '', season: e.season || '' });
    if (q.elo && q.elo.level) $('fLevel').value = q.elo.level;
    state.pendingExt = (e && typeof e === 'object') ? e : null;
  }

  // 存活率反推：存活率 = 1 − 每回合阵亡；每回合阵亡 = KPR ÷ K/D（K/D = 场均击杀 ÷ 场均死亡）
  // （5E 的存活率偶尔 OCR 认不出，KPR 和 K/D 一般能稳定读出，反推误差约 ±0.01）
  function deriveSurviving(raw, ext) {
    raw = raw || {}; ext = ext || {};
    var kpr = raw.kpr != null ? Number(raw.kpr) : null;
    if (kpr == null || !(kpr > 0.05 && kpr < 2.5)) return null;
    var kd = raw.kd != null ? Number(raw.kd) : null;
    if (kd == null && ext.avgKill && ext.avgDeath) kd = Number(ext.avgKill) / Number(ext.avgDeath);
    if (kd == null || !(kd > 0.2 && kd < 5)) return null;
    var sv = 1 - kpr / kd;
    if (!(sv >= 0.05 && sv <= 0.95)) return null;
    return Math.round(sv * 100) / 100;
  }

  // 多杀回合 % =（3杀 + 4杀 + 5杀）÷ 总回合；总回合 ≈ 场均击杀 × 场次 ÷ KPR
  function multiFromExt(ext, matches, kpr) {
    if (!ext || ext.mk3 == null || !matches || !ext.avgKill || !kpr) return null;
    var rounds = Number(ext.avgKill) * Number(matches) / Number(kpr);
    if (!(rounds > 0)) return null;
    var mc = Number(ext.mk3) + (Number(ext.mk4) || 0) + (Number(ext.mk5) || 0);
    var v = Math.round(mc / rounds * 100 * 100) / 100;
    return isFinite(v) ? v : null;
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
      elo: p.elo || null, demo: !!p.demo, owner: p.owner || null,
      ext: (p.ext && typeof p.ext === 'object') ? p.ext : {}   // 附加数据：KPR / IMPACT / 排名 / 角色定位 等
    };
    ['adr', 'hs', 'rating', 'kd', 'apr', 'rws', 'kast', 'fkr', 'kpr', 'impact', 'surviving', 'multi'].forEach(function (k) { out.raw[k] = num(raw[k]); });
    ['kpr', 'impact', 'surviving'].forEach(function (k) {
      if (out.raw[k] == null && out.ext[k] != null) out.raw[k] = num(out.ext[k]);
      if (out.raw[k] != null) out.ext[k] = out.raw[k];
    });
    if (out.raw.multi == null) { var mm = multiFromExt(out.ext, out.matches, out.raw.kpr); if (mm != null) out.raw.multi = mm; }
    if (out.raw.kd == null && out.ext.avgKill && out.ext.avgDeath) out.raw.kd = Math.round(out.ext.avgKill / out.ext.avgDeath * 100) / 100;
    if (out.raw.surviving == null) { var dsN = deriveSurviving(out.raw, out.ext); if (dsN != null) { out.raw.surviving = dsN; out.ext.surviving = dsN; } }
    if (out.raw.apr == null && out.ext.avgAssist != null && out.ext.avgKill && out.raw.kpr) {
      var rdsN = Number(out.ext.avgKill) / Number(out.raw.kpr);
      if (rdsN > 0) out.raw.apr = Math.round(Number(out.ext.avgAssist) / rdsN * 100) / 100;
    }
    if (extra) Object.keys(extra).forEach(function (k) { out[k] = extra[k]; });
    return out;
  }

  // 只保留 2024 年及以后：清掉本机里更早年份的旧档案（连带照片），并回写本地存储
  function purgeNon2026() {
    var drop = {};
    var kept = state.local.filter(function (p) { if (p && is2026(p)) return true; if (p) drop[p.id] = 1; return false; });
    var changed = kept.length !== state.local.length;
    if (changed) {
      state.local = kept;
      Object.keys(drop).forEach(function (id) { if (state.photos && state.photos[id]) delete state.photos[id]; });
      if (state.activeId && drop[state.activeId]) state.activeId = state.local.length ? state.local[0].id : null;
      if (state.compareId && drop[state.compareId]) state.compareId = null;
      saveLS(); savePhotos();
    }
    state.server = (state.server || []).filter(is2026);
    state.demo = (state.demo || []).filter(is2026);
    state.cloud = (state.cloud || []).filter(is2026);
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
      state.server = arr.filter(Boolean).filter(is2026);
      if (!state.server.length) throw new Error('empty');
    }).catch(function () {
      state.server = [];
      return fetch('data/demo.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (p) {
        var arr = Array.isArray(p) ? p : (p ? [p] : []);
        state.demo = arr.map(function (it, i) { return normalizeProfile(it, 'demo:' + i, { demo: it.demo !== false, server: false }); }).filter(Boolean).filter(is2026);
      }).catch(function () { state.demo = []; });
    }));
    return Promise.all(jobs);
  }

  // ---------- 渲染：列表 ----------
  function renderList() {
    var box = $('profileList');
    var all = state.server.concat(state.local, state.cloud || [], state.demo);
    var q = String(state.search || '').trim().toLowerCase();
    var list = !q ? all : all.filter(function (p) {
      var si = seasonInfo(p);
      var hay = [p.name, p.source, p.note, (si.year ? si.year + ' ' : '') + (si.code || ''), (si.code || '')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    $('profCount').textContent = q ? (list.length + ' / ' + all.length + ' 人') : (all.length ? all.length + ' 人' : '');
    if (!all.length) {
      box.innerHTML = '<div class="side-tip" style="border:0;padding:8px 2px">还没有档案，点右上角「导入数据」。</div>';
      return;
    }
    if (!list.length) {
      box.innerHTML = '<div class="side-tip" style="border:0;padding:8px 2px">没有匹配「' + esc(q) + '」的档案，换个词试试。</div>';
      return;
    }
    box.innerHTML = list.map(function (p) {
      var tag = p.demo ? '<span class="pi-tag tdemo">示例</span>' : (p.server ? '<span class="pi-tag t5e">5E</span>' : '<span class="pi-tag tw">' + esc(p.source) + '</span>');
      if (p.cloud && p.owner && p.owner !== state.me && p.ownerName) tag += '<span class="pi-tag">' + esc(p.ownerName) + '</span>';
      var psi = seasonInfo(p);
      var stag = (psi.code || psi.year) ? '<span class="pi-tag tseason">' + esc((psi.code || '') + (psi.year && !psi.code ? psi.year : '')) + '</span>' : '';
      var initial = esc((p.name || '?').trim().charAt(0).toUpperCase());
      var sub = [];
      if (p.raw.rating != null) sub.push('R ' + fmtVal(axisOf('rating'), p.raw.rating));
      if (p.raw.adr != null) sub.push('ADR ' + fmtVal(axisOf('adr'), p.raw.adr));
      if (p.matches != null) sub.push(p.matches + ' 场');
      var on = p.id === state.activeId;
      return '<button class="pitem' + (on ? ' on' : '') + '" data-id="' + esc(p.id) + '" role="option" aria-selected="' + on + '">' +
        '<span class="av">' + initial + '</span>' +
        '<span class="pi-t"><span class="pi-n">' + esc(p.name) + stag + tag + '</span><span class="pi-s">' + esc(sub.join(' · ') || '暂无数据') + '</span></span>' +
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
      if ($('btnEditProf')) $('btnEditProf').hidden = true;
      if ($('btnDelProf')) $('btnDelProf').hidden = true;
      $('pSource').hidden = true;
      $('pMeta').innerHTML = '点右上角「导入数据」，用 5E 截图识别或手动填写生成第一张雷达。';
      return;
    }
    $('pName').textContent = p.name;
    var mine = isMine(p);
    var adminDel = isAdmin() && p.cloud && p.owner && p.owner !== state.me;
    if ($('btnEditProf')) $('btnEditProf').hidden = !mine;
    if ($('btnDelProf')) $('btnDelProf').hidden = !(mine || adminDel);
    var b = $('pSource'); b.hidden = false;
    b.textContent = p.demo ? '示例数据' : (p.server ? '5E 自动' : p.source);
    b.className = 'badge' + (p.demo ? ' demo' : (p.server ? '' : ' tw'));
    var meta = [];
    var hsi = seasonInfo(p);
    if (hsi.code || hsi.year) meta.push('赛季 <b>' + esc((hsi.year ? hsi.year + ' ' : '') + (hsi.code || '')) + '</b>');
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

  function dcDefsSvg() {
    var d = '<defs>' +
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
      '</defs>';
    return d;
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
    s.push(dcDefsSvg());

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
      var ltx = A.label + ' · ' + String(A.sub).replace(/\s+%/, '%');
      var lsz = fitFont(ltx, 184, 22, 13);
      s.push('<text x="' + L.x + '" y="' + (L.y + 30) + '" text-anchor="' + L.a + '" font-size="' + lsz + '" font-weight="600" fill="#cf9f86" letter-spacing="1">' + esc(ltx) + '</text>');
    }

    // 角色徽章（左区右上）
    var roleMain = ex.roleMain || 'PLAYER';
    s.push('<text x="862" y="128" text-anchor="end" font-size="34" font-weight="900" font-style="italic" fill="#ffffff" letter-spacing="2">' + esc(roleMain) + '</text>');
    if (ex.role) s.push('<text x="862" y="160" text-anchor="end" font-size="22" font-weight="700" fill="#e2b596" letter-spacing="1">' + esc(ex.role) + '</text>');

    // 底部条：RWS（起点 10，量程 5~15；低于 10 往左红，高于 10 往右绿）
    if (p.raw.rws != null && isFinite(Number(p.raw.rws))) {
      var rws = Number(p.raw.rws), bx0 = 222, bx1 = 642, bmid = (bx0 + bx1) / 2, by = 806;
      s.push('<text x="' + cx + '" y="786" text-anchor="middle" font-size="24" font-weight="800" fill="#f5e2cf"><tspan fill="#ffd684">RWS</tspan> ' + rws.toFixed(2) + '<tspan fill="#a58b7f" font-weight="600" font-size="20" dx="6">（回合价值 · 起点 10）</tspan></text>');
      s.push('<rect x="' + bx0 + '" y="' + by + '" width="' + (bx1 - bx0) + '" height="8" rx="4" fill="rgba(255,255,255,.10)"/>');
      s.push('<rect x="' + (bmid - 2) + '" y="' + (by - 5) + '" width="4" height="18" rx="2" fill="rgba(255,255,255,.55)"/>');
      var delta = Math.max(-1, Math.min(1, (rws - RWS_BASE) / RWS_SPAN));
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
    if (p.raw.apr != null) items.push(['助攻/回合', nfmt(p.raw.apr, 2)]);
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

  // ---------- 赛季 / 全年汇总 ----------
  function parseSeason(str) {
    str = String(str || '');
    var year = null, code = '';
    var my = /(20\d{2})/.exec(str); if (my) year = parseInt(my[1], 10);
    if (year == null) { var my2 = /(?:^|\D)(2[0-9])\s*[Ss]\s*[1-5](?!\d)/.exec(str); if (my2) year = 2000 + parseInt(my2[1], 10); }
    var mc = /[Ss]\s*([1-5])(?!\d)/.exec(str) || /第?\s*([1-5])\s*赛\s*季/.exec(str) || /(?:赛季|季)\s*([1-5])(?!\d)/.exec(str);
    if (mc) code = 'S' + mc[1];
    return { year: year, code: code };
  }
  function seasonInfo(p) {
    var ex = extOf(p);
    var year = ex.year != null && ex.year !== '' ? Number(ex.year) : null;
    if (year != null && !isFinite(year)) year = null;
    var code = ex.seasonCode ? String(ex.seasonCode).toUpperCase() : '';
    if (code && !/^S[1-5]$/.test(code)) { var mm = /([1-5])/.exec(code); code = mm ? 'S' + mm[1] : ''; }
    if (!year || !code) {
      var ps = parseSeason(String(ex.season || '') + ' ' + String((p && p.note) || ''));
      if (!year) year = ps.year;
      if (!code) code = ps.code;
    }
    return { year: year, code: code };
  }
  function annualOf(p) {
    if (!p) return null;
    var si = seasonInfo(p);
    if (!si.year) return null;
    var nm = String(p.name || '').trim().toLowerCase();
    var list = allProfiles().filter(function (q) {
      return q && String(q.name || '').trim().toLowerCase() === nm && seasonInfo(q).year === si.year;
    });
    if (!list.some(function (q) { return q.id === p.id; })) list.push(p);
    var byCode = {};
    list.forEach(function (q) { var c = seasonInfo(q).code; if (c && !byCode[c]) byCode[c] = q; });
    var seasons = [1, 2, 3, 4, 5].map(function (n) { var c = 'S' + n; return { code: c, p: byCode[c] || null }; });
    function avg(get) {
      var sum = 0, n = 0;
      list.forEach(function (q) { var v = get(q); if (v != null && v !== '' && isFinite(Number(v))) { sum += Number(v); n++; } });
      return n ? Math.round(sum / n * 100) / 100 : null;
    }
    var raw = {}, ext = { year: si.year, season: si.year + ' 全年' };
    ['adr', 'hs', 'rating', 'kd', 'apr', 'rws', 'kast', 'fkr', 'kpr', 'impact', 'surviving', 'multi'].forEach(function (k) { raw[k] = avg(function (q) { return q.raw ? q.raw[k] : null; }); });
    ['kpr', 'impact', 'surviving', 'avgKill', 'avgDeath', 'avgAssist', 'awp', 'firstKill', 'clutch', 'mk3', 'mk4', 'mk5'].forEach(function (k) {
      var v = avg(function (q) { var e = extOf(q); return e[k]; });
      if (v != null) ext[k] = v;
    });
    var matches = 0, wins = 0, hasWin = false;
    list.forEach(function (q) {
      if (q.matches != null && isFinite(Number(q.matches))) matches += Number(q.matches);
      var wr = q.winRate != null ? q.winRate : (q.wins != null && q.matches ? q.wins / q.matches * 100 : null);
      if (wr != null && q.matches != null) { wins += Number(wr) / 100 * Number(q.matches); hasWin = true; }
    });
    var filled = seasons.filter(function (x) { return x.p; }).length;
    var best = null;
    seasons.forEach(function (x) {
      if (x.p && x.p.raw && x.p.raw.rating != null && (!best || Number(x.p.raw.rating) > Number(best.p.raw.rating))) best = x;
    });
    return {
      name: p.name, year: si.year, seasons: seasons, raw: raw, ext: ext,
      matches: matches || null, winRate: (hasWin && matches) ? Math.round(wins / matches * 1000) / 10 : null,
      count: filled, total: 5, best: best
    };
  }

  function buildAnnualCardSvg(y) {
    var W = DC.w, H = DC.h, s = [];
    var cx = 432, cy = 452, R = 178;
    var sc = scoresOf(y);
    var valid = sc.filter(function (v) { return v != null; }).length;
    var nm = y.name || '无名';
    var year = String(y.year);
    var ratingTxt = y.raw.rating != null ? Number(y.raw.rating).toFixed(2) : '—';

    s.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" font-family="' + F_SANS + '">');
    s.push(dcDefsSvg());

    // 背景
    s.push('<rect width="' + W + '" height="' + H + '" fill="url(#dcBg)"/>');
    s.push('<rect width="' + W + '" height="' + H + '" fill="url(#dcRed)"/>');
    s.push('<polygon points="930,0 1010,0 1420,900 1250,900" fill="url(#dcBeam)"/>');
    s.push('<polygon points="1090,0 1112,0 1560,900 1470,900" fill="url(#dcBeam)" opacity=".7"/>');
    s.push('<polygon points="0,660 0,742 380,900 560,900" fill="url(#dcBeam)" opacity=".28"/>');
    s.push('<text x="26" y="892" font-size="252" font-weight="900" font-style="italic" fill="rgba(255,255,255,.028)" letter-spacing="4">' + esc(year) + '</text>');
    s.push('<text x="1576" y="128" text-anchor="end" font-size="112" font-weight="900" font-style="italic" fill="rgba(255,255,255,.03)">YEAR</text>');

    // 顶部条
    s.push('<text x="48" y="52" font-size="24" font-weight="800" fill="#f0d2b4" letter-spacing="2">CS2 年度数据图</text>');
    s.push('<text x="1552" y="52" text-anchor="end" font-size="19" fill="rgba(255,255,255,.36)" letter-spacing="1">CS 雷达 · makise-soyo.github.io/cs-radar</text>');
    s.push('<line x1="48" y1="72" x2="1552" y2="72" stroke="rgba(255,255,255,.14)" stroke-width="1.5"/>');

    // 左侧：六维雷达（全年均值）
    s.push('<circle cx="' + cx + '" cy="' + cy + '" r="' + (R + 52) + '" fill="url(#dcGold)"/>');
    s.push('<text x="' + cx + '" y="' + (cy + 30) + '" text-anchor="middle" font-size="104" font-weight="900" font-style="italic" fill="rgba(255,255,255,.035)" letter-spacing="6">' + esc(year) + '</text>');
    for (var lv = 1; lv <= 5; lv++) {
      s.push('<polygon points="' + hexPts(cx, cy, R * lv / 5) + '" fill="' + (lv === 5 ? 'rgba(255,255,255,.022)' : 'none') + '" stroke="rgba(255,255,255,' + (lv === 5 ? '.34' : '.10') + ')" stroke-width="' + (lv === 5 ? 2 : 1.2) + '"/>');
    }
    for (var sp = 0; sp < 6; sp++) {
      var ea = -Math.PI / 2 + sp * Math.PI / 3;
      s.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + (cx + Math.cos(ea) * R).toFixed(1) + '" y2="' + (cy + Math.sin(ea) * R).toFixed(1) + '" stroke="rgba(255,255,255,.11)" stroke-width="1.2"/>');
    }
    if (valid >= 3) {
      s.push('<polygon points="' + scorePoly(sc, cx, cy, R) + '" fill="url(#dcPoly)" stroke="#ffd684" stroke-width="5" stroke-linejoin="round" filter="url(#dcGlow)"/>');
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
      var A = AXES[m], L = LBL[m], v = y.raw[A.key];
      var vt = v == null ? '—' : (fmtVal(A, v) + A.unit);
      var vsz = fitFont(vt, 190, 58, 34);
      s.push('<text x="' + L.x + '" y="' + L.y + '" text-anchor="' + L.a + '" font-size="' + vsz + '" font-weight="900" font-style="italic" fill="#fff7e8" letter-spacing="-1">' + esc(vt) + '</text>');
      var ltx = A.label + ' · ' + String(A.sub).replace(/\s+%/, '%');
      var lsz = fitFont(ltx, 184, 22, 13);
      s.push('<text x="' + L.x + '" y="' + (L.y + 30) + '" text-anchor="' + L.a + '" font-size="' + lsz + '" font-weight="600" fill="#cf9f86" letter-spacing="1">' + esc(ltx) + '</text>');
    }

    // 左区右上：年度标识
    s.push('<text x="862" y="128" text-anchor="end" font-size="34" font-weight="900" font-style="italic" fill="#ffffff" letter-spacing="2">' + esc(year + ' 全年') + '</text>');
    s.push('<text x="862" y="160" text-anchor="end" font-size="22" font-weight="700" fill="#e2b596" letter-spacing="1">' + esc('已录 ' + y.count + ' / ' + y.total + ' 个赛季 · S1–S5') + '</text>');

    // 左区底部：S1–S5 五个赛季胶囊
    for (var n2 = 0; n2 < 5; n2++) {
      var se = y.seasons[n2];
      var px = 222 + n2 * 85, pw = 80, py = 782, ph = 42;
      if (se.p) {
        var rv = se.p.raw && se.p.raw.rating != null ? Number(se.p.raw.rating).toFixed(2) : '—';
        s.push('<rect x="' + px + '" y="' + py + '" width="' + pw + '" height="' + ph + '" rx="12" fill="url(#dcGoldTxt)" stroke="#fff3c9" stroke-width="1.5"/>');
        s.push('<text x="' + (px + pw / 2) + '" y="' + (py + 28) + '" text-anchor="middle" font-size="19" font-weight="800" fill="#2a1206" font-family="' + F_MONO + '">' + esc(se.code + ' ' + rv) + '</text>');
      } else {
        s.push('<rect x="' + px + '" y="' + py + '" width="' + pw + '" height="' + ph + '" rx="12" fill="rgba(255,255,255,.05)" stroke="rgba(255,255,255,.20)" stroke-width="1.5" stroke-dasharray="5 4"/>');
        s.push('<text x="' + (px + pw / 2) + '" y="' + (py + 28) + '" text-anchor="middle" font-size="18" font-weight="700" fill="#8b7a72" font-family="' + F_MONO + '">' + se.code + ' —</text>');
      }
    }

    // 分隔线
    s.push('<line x1="900" y1="96" x2="900" y2="836" stroke="rgba(255,255,255,.10)" stroke-width="1.5"/>');

    // 右侧：ID / 年份徽章 / 年度平均 Rating
    s.push('<circle cx="1250" cy="418" r="330" fill="url(#dcGold)" opacity=".85"/>');
    s.push('<polygon points="' + hexPts(1250, 418, 268) + '" fill="none" stroke="rgba(255,210,122,.07)" stroke-width="26"/>');
    var nsz = fitFont(nm, 560, 98, 44);
    s.push('<text x="1250" y="190" text-anchor="middle" font-size="' + nsz + '" font-weight="900" font-style="italic" fill="#fff8ee" letter-spacing="1">' + esc(nm) + '</text>');
    var ysub = year + ' 全年 · S1–S5 五个赛季';
    var ssz = fitFont(ysub, 560, 25, 18);
    s.push('<text x="1250" y="228" text-anchor="middle" font-size="' + ssz + '" font-weight="700" fill="#e7b79a" letter-spacing="3">' + esc(ysub) + '</text>');
    var ecy = 415, er = 142;
    s.push('<polygon points="' + hexPts(1250, ecy, er + 16) + '" fill="none" stroke="rgba(255,210,122,.35)" stroke-width="3"/>');
    s.push('<polygon points="' + hexPts(1250, ecy, er) + '" fill="url(#dcBadge)" stroke="#ffe0a3" stroke-width="4" stroke-linejoin="round"/>');
    s.push('<polygon points="' + hexPts(1250, ecy, er - 26) + '" fill="url(#dcBadgeIn)" stroke="rgba(255,224,163,.45)" stroke-width="2"/>');
    var ysz = fitFont(year, 190, 92, 52);
    s.push('<text x="1250" y="' + (ecy + ysz * 0.06) + '" text-anchor="middle" font-size="' + ysz + '" font-weight="900" font-style="italic" fill="#fff8e6">' + esc(year) + '</text>');
    s.push('<text x="1250" y="' + (ecy + 86) + '" text-anchor="middle" font-size="21" font-weight="700" fill="#ffe3b8" letter-spacing="3">全年 · S1–S5</text>');

    s.push('<text x="1250" y="616" text-anchor="middle" font-size="22" font-weight="600" fill="#c9a08e" letter-spacing="6">年度平均 Rating</text>');
    var rsz = fitFont(ratingTxt, 480, 118, 56);
    s.push('<text x="1250" y="' + (616 + rsz * 0.86) + '" text-anchor="middle" font-size="' + rsz + '" font-weight="900" font-style="italic" fill="url(#dcGoldTxt)" letter-spacing="2" stroke="#2a0d0f" stroke-width="3" paint-order="stroke">' + esc(ratingTxt) + '</text>');
    var subBits = ['已录 ' + y.count + '/' + y.total + ' 赛季'];
    if (y.matches != null) subBits.push(y.matches + ' 场');
    if (y.winRate != null) subBits.push('胜率 ' + Number(y.winRate).toFixed(1) + '%');
    s.push('<text x="1250" y="774" text-anchor="middle" font-size="26" font-weight="700" fill="#f0d6c2" letter-spacing="2">' + esc(subBits.join('  ·  ')) + '</text>');

    // 底部数据条（年度汇总）
    var items = [];
    items.push(['已录赛季', y.count + ' / ' + y.total]);
    if (y.matches != null) items.push(['总场次', y.matches]);
    if (y.raw.rating != null) items.push(['平均 Rating', nfmt(y.raw.rating, 2)]);
    if (y.raw.adr != null) items.push(['平均 ADR', nfmt(y.raw.adr, 1)]);
    if (y.raw.rws != null) items.push(['平均 RWS', nfmt(y.raw.rws, 2)]);
    if (y.raw.kpr != null) items.push(['平均 KPR', nfmt(y.raw.kpr, 2)]);
    if (y.raw.kast != null) items.push(['平均 KAST', nfmt(y.raw.kast, 1) + '%']);
    if (y.raw.impact != null) items.push(['平均 IMPACT', nfmt(y.raw.impact, 2)]);
    if (y.raw.surviving != null) items.push(['平均存活率', nfmt(y.raw.surviving, 2)]);
    if (y.best) items.push(['最佳赛季', y.best.code + ' ' + nfmt(y.best.p.raw.rating, 2)]);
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
    var legend = $('legend'), grid = $('axisGrid'), ant = $('annualTable');
    var yearMode = state.mode === 'year';
    if (ant) ant.hidden = true;
    if (grid) grid.style.display = '';
    if (!p) {
      wrap.innerHTML = '<div class="radar-empty">还没有档案 · 点右上角「导入数据」</div>';
      if (legend) legend.innerHTML = '';
      if (grid) renderAxisGrid(null, null);
      return;
    }
    if (yearMode) {
      var yr = annualOf(p);
      if (legend) legend.innerHTML = '<span class="lg p"><i></i>' + esc(p.name + ' · ' + (yr ? yr.year + ' 全年' : '全年')) + '</span>';
      if (!yr) {
        wrap.innerHTML = '<div class="radar-empty">这条档案没有赛季信息，没法汇总全年。<br>在「导入数据 → 手动填写」里把「赛季」填成 <code>2025 S4</code> 这种格式再保存。</div>';
        if (grid) { grid.innerHTML = ''; grid.style.display = 'none'; }
        return;
      }
      wrap.innerHTML = buildAnnualCardSvg(yr);
      if (grid) grid.style.display = 'none';
      if (ant) { renderAnnualTable(yr); ant.hidden = false; }
      return;
    }
    if (legend) legend.innerHTML = '<span class="lg p"><i></i>' + esc(p.name) + '</span>' + (c ? '<span class="lg c"><i></i>' + esc(c.name) + '</span>' : '');
    wrap.innerHTML = buildDataCardSvg(p, c);
    if (grid) renderAxisGrid(p, c);
  }

  function renderAnnualTable(yr) {
    var box = $('annualTable'); if (!box) return;
    function fv(v, d) { return (v == null || !isFinite(Number(v))) ? '—' : Number(v).toFixed(d); }
    var rows = yr.seasons.map(function (s) {
      var q = s.p, e = q ? extOf(q) : {};
      var rank = e.rank || (q && q.elo && q.elo.level) || '';
      return '<div class="arow' + (q ? '' : ' empty') + '">' +
        '<span class="aseas">' + s.code + '</span>' +
        '<span class="astat"><small>段位/排名</small>' + (q ? esc(String(rank || '—')) : '未录入') + '</span>' +
        '<span class="astat"><small>场次</small>' + (q && q.matches != null ? q.matches : '—') + '</span>' +
        '<span class="astat hi"><small>Rating</small>' + (q ? fv(q.raw && q.raw.rating, 2) : '—') + '</span>' +
        '<span class="astat"><small>ADR</small>' + (q ? fv(q.raw && q.raw.adr, 1) : '—') + '</span>' +
        '<span class="astat"><small>RWS</small>' + (q ? fv(q.raw && q.raw.rws, 2) : '—') + '</span>' +
        '<span class="astat"><small>KPR</small>' + (q ? fv(q.raw && q.raw.kpr, 2) : '—') + '</span>' +
        '<span class="astat"><small>IMPACT</small>' + (q ? fv(q.raw && q.raw.impact, 2) : '—') + '</span>' +
        '<span class="astat"><small>存活率</small>' + (q ? fv(q.raw && q.raw.surviving, 2) : '—') + '</span>' +
        '</div>';
    }).join('');
    box.innerHTML = '<div class="ahead"><h2>' + esc(yr.year) + ' 全年 · 各赛季明细</h2><span class="muted">一年 5 个赛季（S1–S5），已录 ' + yr.count + ' 个 · 同名档案自动汇总</span></div>' + rows;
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
    }).join('') +
      '<div>超过刻度封顶 100、低于封底 0；六维分数只用来画雷达图的形状。<span>雷达分数 = (数值 − 下限) ÷ (上限 − 下限) × 100</span></div>' +
      '<div>榜单「综合分」不用六维平均，按「<span>段位第一、数据第二</span>」算：每个段位占一段固定区间，<span>段位基分</span> 按 5E 官方区间从低到高折算 D / C / C+ / C++ / B / B+ / B++ / A / A+ / A++ / S / SS / SSS（+、++ 各占 1/3 档 = 3.33 分；2025 旧体系 S+ 按半档；纯天梯分按赛季对应官方区间查表），D=30 分、SSS=90 分，一个大段 10 分；没填段位 / 没识别出段位就进<span>未定级区</span>（20~23.3 分），排在所有有段位的人后面。</div>' +
      '<div>数据分（HLTV Rating 2.0 近似，1.00 = 平均水平）：<span>Rating ≈ 0.0073×KAST + 0.3591×KPR − 0.5329×(1−存活率) + 0.2372×IMPACT + 0.0032×ADR + 0.1587</span>，再叠三项修正：<span>首杀修正 = (首杀率% − 10) × 0.02（封顶 ±0.10；没填首杀率时用 首杀数 ÷ (场次×21 回合) 估算）</span><span>残局修正 = (残局÷场 − 0.35) × 0.15（封顶 ±0.08）</span><span>多杀修正 = (多杀回合% − 5) × 0.015（封顶 ±0.06）</span>，哪项没数据按 0 计、不扣分。</div>' +
      '<div>数据分 = 50 + (基础 Rating + 三项修正 − 1) × 100 × 场次倍率。场次档位（50 场起步，每 20 场一级）：不满 50 场按最低档打底，偏离只留三成并向 50 分收；50–69 场 1 级（×1.0）、70–89 场 2 级（×1.1）、90–109 场 3 级（×1.2）、≥110 场 4 级封顶（×1.3）。不计分的项：Rating 轴（平台综合值，不重复计分）、狙杀（已含在 KPR / ADR / IMPACT）、胜率（团队结果）、爆头率（打法风格）。</div>' +
      '<div>综合分 = 段位基分 + 数据分 × 0.033（最多 3.3 分，只在本段位内排先后，改不了段位排序）；例：B 档 50.0~53.3、B++ 档 56.7~60.0、A 档 60.0~63.3，段位高的永远排前面，同段位再比数据；未定级（无段位）统一排在最后，只在未定级内部按数据分排；核心五项（KPR / 存活率 / ADR / KAST / IMPACT）缺一项不进综合榜；RWS 只展示不计分；分项榜（场均首杀 / 残局 / 狙杀 / 击杀）全部按场均排（残局数、狙杀数、总击杀都 ÷ 场次），同样按赛季分开排；站点只保留 2024 年及以后赛季的数据。</div>';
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

  // ---------- 榜单（把所有人档案按昵称合并后按综合分排名） ----------
  // 榜单综合分（v28：段位第一、数据第二）：段位基分按 5E 官方区间折算（D=30 … SSS=90，每档 10 分，+、++ 各 1/3 档），
  //   数据分（HLTV Rating 2.0 近似；Rating ≈ 0.0073×KAST + 0.3591×KPR − 0.5329×DPR + 0.2372×IMPACT + 0.0032×ADR + 0.1587，
  //   DPR ≈ 1 − 存活率）折成百分制（平均 50）后，以 0~3.3 分只在本段位内排先后，保证段位高的永远排前面
  // Rating 轴本身是平台给的综合值，不参与计算（避免重复计分）；五项核心缺任意一项不进榜
  var ROUNDS_PER_MATCH = 21;   // 首杀数 → 首杀率估算用的场均回合（CS2 MR12 约 21 回合/场）
  var FKR_BASE = 10;           // 首杀率基准 10%
  var CLUTCH_BASE = 0.35;      // 残局基准 0.35 个/场
  var MULTI_BASE = 5;          // 多杀回合占比基准 5%
  var BASE_MATCHES = 50;       // 场次基线：不满 50 场按最低档打底；50 场起步，每 20 场一级
  var TIER_SCORE_BASE = 30;    // 段位基分起点：D 档 30 分
  var TIER_SCORE_STEP = 10;    // 每档位占 10 分区间：D=30 … SSS=90（+、++ 各占 1/3 档 = 3.33 分）
  var DATA_IN_BAND = 0.033;    // 段内排序带宽：数据分 0~100 → 0~3.3 分，小于最小段位间距 3.33，保证段位高的永远排前面
  var UNRANKED_BASE = 20;      // 未定级（没填/没识别出段位）基分：20~23.3 分，排在所有有段位的人之后
  var BOARD_METRICS = [
    { key: 'comp',       label: '综合榜' },
    { key: 'fkrAvg',     label: '场均首杀' },
    { key: 'clutchAvg',  label: '残局' },
    { key: 'awpAvg',     label: '狙杀' },
    { key: 'killAvg',    label: '击杀' }
  ];
  function clampNum(x, a, b) { return Math.max(a, Math.min(b, x)); }
  // 段位档位（0~6，含小段，越高段位越高）：
  //   D=0；C=1 / C+=4/3 / C++=5/3；B=2 / B+=7/3 / B++=8/3；A=3 / A+=10/3 / A++=11/3；S=4、SS=5、SSS=6；2025 旧体系 S+=4.5
  var TIER_TEXT = { D: 0, C: 1, B: 2, A: 3, S: 4, SS: 5, SSS: 6 };
  // 天梯分 → 档位（按 5E 官方区间；2025 旧体系与 2026 新体系分表）
  function tierByScore(n, year) {
    var x = Number(n);
    if (year === 2025) {
      // 2025 S2–S5：D 0–1300 / C 1301–1800 / B 1801–2200 / A 2201–2600 / S 2601–2800 / S+ 2800+
      if (x <= 1000) return 0;
      if (x <= 1300) return 1 / 3;
      if (x <= 1600) return 1;
      if (x <= 1800) return 4 / 3;
      if (x <= 2000) return 2;
      if (x <= 2200) return 7 / 3;
      if (x <= 2400) return 3;
      if (x <= 2600) return 10 / 3;
      if (x <= 2800) return 4;
      return 4.5;
    }
    // 2026 S1 起：D 0–1200；C 1201–1600；B 1601–2000；A 2001–2400；S 2401–2600；≥2601 按 SS（无星数信息，封顶到 SS）
    if (x <= 1200) return 0;
    if (x <= 1350) return 1;
    if (x <= 1500) return 4 / 3;
    if (x <= 1600) return 5 / 3;
    if (x <= 1750) return 2;
    if (x <= 1900) return 7 / 3;
    if (x <= 2000) return 8 / 3;
    if (x <= 2150) return 3;
    if (x <= 2300) return 10 / 3;
    if (x <= 2400) return 11 / 3;
    if (x <= 2600) return 4;
    return 5;
  }
  // 段位文本/分数 → 档位；识别不了返回 null；year 用于天梯分区间选表（2025 旧体系 / 2026 新体系）
  function tierOfLevel(str, year) {
    var s = String(str == null ? '' : str).toUpperCase().replace(/\s+/g, '');
    if (!s) return null;
    // 容错：带「段位 / 5E / 优先排位 / 冒号 / 全角符号」等前后缀时，先剔除字母数字加号以外的字符再识别
    if (!/^(SSS|SS|S|A|B|C|D)(\d{1,2})?星?(\+{0,2})?$/.test(s) && !/^\d{3,4}(\.\d+)?$/.test(s)) {
      var cleaned = s.replace(/[^A-Z0-9+]/g, '');
      if (cleaned && /^(SSS|SS|S|A|B|C|D)(\d{1,2})?(\+{0,2})?$/.test(cleaned)) s = cleaned;
    }
    var star = /^(SSS|SS|S)(\d{1,2})?星?$/.exec(s);
    if (star) {
      var baseS = star[1] === 'SSS' ? 6 : star[1] === 'SS' ? 5 : 4;
      var st = star[2] ? Math.min(2, parseInt(star[2], 10) / 20) : 0;   // S 段 0/20/40 星 → S/SS/SSS 的细分
      return Math.min(6, baseS + st);
    }
    var m = /^(SSS|SS|S|A|B|C|D)(\+{0,2})$/.exec(s);
    if (m) {
      var base = TIER_TEXT[m[1]];
      var plus = m[2].length / 3;   // +、++ 各占 1/3 档，小段之间分数有区别
      var t = base + plus;
      if (m[1] === 'S' && plus) t = 4.5;   // 旧体系 S+ 按 S 上面半档
      return Math.min(6, t);
    }
    if (/^\d{3,4}(\.\d+)?$/.test(s)) return clampNum(tierByScore(Number(s), year), 0, 6);
    return null;
  }
  function tierOfProfile(p) {
    if (!p) return null;
    var ex = extOf(p), elo = p.elo || {};
    var yr = seasonInfo(p).year;
    var cands = [elo.level, ex.grade, elo.value, ex.tier];
    for (var i = 0; i < cands.length; i++) { var t = tierOfLevel(cands[i], yr); if (t != null) return t; }
    return null;
  }
  // HLTV 2.0 近似基础 Rating（1.00 = 平均水平）；段位独立成段位基分，数据只在段内排先后
  function hltvRatingOf(raw) {
    if (!raw) return null;
    var need = ['kpr', 'surviving', 'adr', 'kast', 'impact'];
    for (var i = 0; i < need.length; i++) { var x = raw[need[i]]; if (x == null || x === '' || !isFinite(Number(x))) return null; }
    var kpr = Number(raw.kpr), dpr = 1 - Number(raw.surviving), adr = Number(raw.adr), kast = Number(raw.kast), impact = Number(raw.impact);
    return 0.0073 * kast + 0.3591 * kpr - 0.5329 * dpr + 0.2372 * impact + 0.0032 * adr + 0.1587;
  }
  // 首杀率：优先 raw.fkr；没有就用 首杀数 ÷（场次 × 21 回合）
  function firstKillRateOf(raw, ext, matches) {
    if (raw && raw.fkr != null && raw.fkr !== '' && isFinite(Number(raw.fkr))) return Number(raw.fkr);
    if (ext && ext.firstKill != null && matches > 0 && isFinite(Number(ext.firstKill))) return Number(ext.firstKill) / (Number(matches) * ROUNDS_PER_MATCH) * 100;
    return null;
  }
  function clutchPerMatchOf(ext, matches) {
    if (ext && ext.clutch != null && matches > 0 && isFinite(Number(ext.clutch))) return Number(ext.clutch) / Number(matches);
    return null;
  }
  // 场次档位（乙：50 场起步，每 20 场一级；不满 50 场按最低档打底，数据偏离只留三成并向 50 分收）
  function matchesTier(matches) {
    var n = matches != null && matches !== '' && isFinite(Number(matches)) ? Number(matches) : 0;
    if (n < BASE_MATCHES) return { level: 0, mult: 0.3, label: '不足 50 场打底' };
    var lvl = Math.min(4, 1 + Math.floor((n - BASE_MATCHES) / 20));
    return { level: lvl, mult: 1 + 0.1 * (lvl - 1), label: '第 ' + lvl + ' 级' };
  }
  // 段位档位 0~6 → 段位基分（D=30，SSS=90，+、++ 各占 1/3 档 = 3.33 分）
  function tierScoreOf(tier) {
    if (tier == null || !isFinite(Number(tier))) return null;
    return TIER_SCORE_BASE + clampNum(Number(tier), 0, 6) * TIER_SCORE_STEP;
  }
  // 综合分（v28：段位第一、数据第二，段位区间内用数据排先后）：
  //   段位侧：档位基分决定所在区间 [基分, 基分+10)，一个大段 = 10 分，小段（+、++）= 3.33 分
  //   数据侧：HLTV 2.0 基础 + 首杀/残局/多杀修正，折成百分制（平均 50），偏离量乘场次倍率放大/收缩，
  //           再按 0~100 映射成 0~9.9 分的段内次序（永远跨不过下一个档位）
  //   没填段位就只走纯数据分，不掺段位打底
  //   首杀修正 = (首杀率% − 10) × 0.02，封顶 ±0.10；残局修正 = (残局÷场 − 0.35) × 0.15，封顶 ±0.08；
  //   多杀修正 = (多杀回合% − 5) × 0.015，封顶 ±0.06；哪项没数据按 0 计不扣分；狙杀/胜率/爆头率不计分
  function ratingPartsOf(raw, extra) {
    var base = hltvRatingOf(raw);
    if (base == null) return null;
    extra = extra || {};
    var fkr = extra.fkr != null && extra.fkr !== '' && isFinite(Number(extra.fkr)) ? Number(extra.fkr)
      : (raw && raw.fkr != null && raw.fkr !== '' && isFinite(Number(raw.fkr)) ? Number(raw.fkr) : null);
    var cpm = extra.clutchPerMatch != null && extra.clutchPerMatch !== '' && isFinite(Number(extra.clutchPerMatch)) ? Number(extra.clutchPerMatch) : null;
    var multi = extra.multi != null && extra.multi !== '' && isFinite(Number(extra.multi)) ? Number(extra.multi)
      : (raw && raw.multi != null && raw.multi !== '' && isFinite(Number(raw.multi)) ? Number(raw.multi) : null);
    var openAdj = fkr == null ? 0 : clampNum((fkr - FKR_BASE) * 0.02, -0.10, 0.10);
    var clutchAdj = cpm == null ? 0 : clampNum((cpm - CLUTCH_BASE) * 0.15, -0.08, 0.08);
    var multiAdj = multi == null ? 0 : clampNum((multi - MULTI_BASE) * 0.015, -0.06, 0.06);
    openAdj = Math.round(openAdj * 1000) / 1000; clutchAdj = Math.round(clutchAdj * 1000) / 1000; multiAdj = Math.round(multiAdj * 1000) / 1000;
    var tier = extra.tier != null && extra.tier !== '' && isFinite(Number(extra.tier)) ? Number(extra.tier) : null;
    var bonus = Math.round((openAdj + clutchAdj + multiAdj) * 1000) / 1000;
    var rawFinal = base + bonus;
    var mMatch = extra.matches != null && extra.matches !== '' && isFinite(Number(extra.matches)) ? Number(extra.matches) : null;
    var mt = matchesTier(mMatch);
    // 数据分：以平均 50 为中心，偏离量按场次档位倍率放大（满档 1.0 起，每级 +0.1，封顶 1.3；不满 50 只留三成）
    var dev = (rawFinal - 1) * 100;
    var dataScore = clampNum(50 + dev * mt.mult, 0, 100);
    var tSc = tierScoreOf(tier);
    var inBand = clampNum(dataScore, 0, 100) * DATA_IN_BAND;   // 0~3.3 分，只在所属段位区间内排序
    var comp = tSc == null ? UNRANKED_BASE + inBand : tSc + inBand;   // 未定级：垫底区间，只在自己人里按数据排
    comp = Math.round(clampNum(comp, 0, 100) * 1000) / 1000;
    return { base: base, openAdj: openAdj, clutchAdj: clutchAdj, multiAdj: multiAdj, rankAdj: 0, tier: tier, bonus: bonus, rawFinal: rawFinal,
      matchesTier: mt, conf: mt.mult, smallSample: mt.level === 0, tierScore: tSc, unranked: tSc == null, inBand: inBand, dataScore: dataScore,
      final: rawFinal, comp: comp, fkr: fkr, clutchPerMatch: cpm, multi: multi };
  }
  function compositeOf(avgRaw, extra) {
    var d = ratingPartsOf(avgRaw, extra);
    if (!d) return null;
    return Math.round(clampNum(d.comp, 0, 100) * 10) / 10;
  }
  function seasonBucketOf(p) {
    var si = seasonInfo(p);
    if (si.year && si.code) return { key: si.year + '-' + si.code, label: String(si.year).slice(2) + ' ' + si.code, rank: si.year * 10 + parseInt(si.code.slice(1), 10) };
    if (si.code) return { key: 'x-' + si.code, label: si.code, rank: parseInt(si.code.slice(1), 10) };
    return { key: 'none', label: '未填赛季', rank: -1 };
  }
  function rawSig(raw) {
    raw = raw || {};
    return ['kpr', 'surviving', 'adr', 'kast', 'impact', 'rating', 'rws'].map(function (k) { return raw[k] == null ? '-' : Number(raw[k]).toFixed(2); }).join('|');
  }
  function dedupeProfiles(list) {
    // 同一赛季里数据完全一样的档案（重复照片/重复导入）只算一条
    var seen = {}, out = [];
    list.forEach(function (q) { var sg = seasonBucketOf(q).key + '#' + rawSig(q.raw); if (!seen[sg]) { seen[sg] = 1; out.push(q); } });
    return out;
  }
  function metricValueOf(r, metric) {
    if (metric === 'comp') return r.comp;
    return r.mv ? r.mv[metric] : null;
  }
  function boardSeasons() {
    var map = {}, order = [];
    allProfiles().forEach(function (p) {
      if (!p) return;
      var b = seasonBucketOf(p);
      if (!map[b.key]) { map[b.key] = { key: b.key, label: b.label, rank: b.rank }; order.push(map[b.key]); }
    });
    order.sort(function (a, b) { return b.rank - a.rank; });
    return order.filter(function (s) { return allBoardRows(s.key).length > 0; });
  }
  // 把同赛季同名档案合并成一行（含综合分与各分项榜数据）；不因综合分为空而丢弃，方便单项榜使用
  function allBoardRows(seasonKey) {
    var map = {}, order = [];
    allProfiles().forEach(function (p) {
      if (!p) return;
      var b = seasonBucketOf(p);
      if (seasonKey && seasonKey !== '__all__' && b.key !== seasonKey) return;
      var k = String(p.name || '').trim().toLowerCase();
      if (!k) return;
      // 总排名：同名不合并，每个赛季单独占一行
      if (seasonKey === '__all__') k = k + '|' + b.key;
      if (!map[k]) { map[k] = { name: p.name, list: [] }; order.push(k); }
      map[k].list.push(p);
    });
    var rows = [];
    order.forEach(function (k) {
      var g = map[k], list = dedupeProfiles(g.list), avg = {};
      AXES.forEach(function (a) {
        var s = 0, n = 0;
        list.forEach(function (q) { var v = q.raw ? q.raw[a.key] : null; if (v != null && isFinite(Number(v))) { s += Number(v); n++; } });
        if (n) avg[a.key] = Math.round(s / n * 100) / 100;
      });
      // RWS 只展示不计分
      var rs = 0, rn = 0;
      list.forEach(function (q) { var v = q.raw ? q.raw.rws : null; if (v != null && isFinite(Number(v))) { rs += Number(v); rn++; } });
      avg.rws = rn ? Math.round(rs / rn * 100) / 100 : null;
      // 首杀 / 残局 / 多杀 / 狙杀 / 击杀 汇总
      var fka = 0, fkn = 0, cSum = 0, cM = 0, muA = 0, muN = 0;
      var fkSum = 0, fkM = 0, awpSum = 0, awpM = 0, kSum = 0, kM = 0, matches = 0, hasM = false;
      list.forEach(function (q) {
        var exq = extOf(q);
        if (q.raw && q.raw.fkr != null && q.raw.fkr !== '' && isFinite(Number(q.raw.fkr))) { fka += Number(q.raw.fkr); fkn++; }
        if (q.raw && q.raw.multi != null && q.raw.multi !== '' && isFinite(Number(q.raw.multi))) { muA += Number(q.raw.multi); muN++; }
        if (q.matches != null && isFinite(Number(q.matches))) { matches += Number(q.matches); hasM = true; }
        var mq = q.matches != null && isFinite(Number(q.matches)) && Number(q.matches) > 0 ? Number(q.matches) : 0;
        if (mq > 0) {
          if (exq.firstKill != null && isFinite(Number(exq.firstKill))) { fkSum += Number(exq.firstKill); fkM += mq; }
          if (exq.clutch != null && isFinite(Number(exq.clutch))) { cSum += Number(exq.clutch); cM += mq; }
          if (exq.awp != null && isFinite(Number(exq.awp))) { awpSum += Number(exq.awp); awpM += mq; }
          if (exq.avgKill != null && isFinite(Number(exq.avgKill))) { kSum += Number(exq.avgKill) * mq; kM += mq; }
        }
      });
      var gFkr = fkn ? fka / fkn : (fkM > 0 ? fkSum / (fkM * ROUNDS_PER_MATCH) * 100 : null);
      var gCpm = cM > 0 ? cSum / cM : null;
      var gMulti = muN ? Math.round(muA / muN * 100) / 100 : null;
      var tiers = [];
      list.forEach(function (q) { var tq = tierOfProfile(q); if (tq != null) tiers.push(tq); });
      var gTier = tiers.length ? Math.max.apply(null, tiers) : null;
      var comp = compositeOf(avg, { fkr: gFkr, clutchPerMatch: gCpm, multi: gMulti, tier: gTier, matches: hasM ? matches : null });
      var mv = {
        fkrAvg: fkM > 0 ? Math.round(fkSum / fkM * 100) / 100 : null,
        fkrTotal: fkM > 0 ? fkSum : null,
        clutchTotal: cM > 0 ? cSum : null,
        clutchAvg: cM > 0 ? Math.round(cSum / cM * 100) / 100 : null,
        awpTotal: awpM > 0 ? awpSum : null,
        awpAvg: awpM > 0 ? Math.round(awpSum / awpM * 100) / 100 : null,
        killTotal: kM > 0 ? Math.round(kSum) : null,
        killAvg: kM > 0 ? Math.round(kSum / kM * 10) / 10 : null
      };
      var rep = list.slice().sort(function (a, b) { return String(b.updated || '').localeCompare(String(a.updated || '')); })[0];
      var bk = seasonBucketOf(rep);
      // 总排名里标出这个人打过哪些赛季
      var seasons = [], seenS = {};
      list.forEach(function (q) { var b2 = seasonBucketOf(q); if (!seenS[b2.key]) { seenS[b2.key] = 1; seasons.push({ key: b2.key, label: b2.label, rank: b2.rank }); } });
      seasons.sort(function (a, b) { return b.rank - a.rank; });
      rows.push({
        name: g.name, comp: comp, avg: avg, mv: mv, tier: gTier, matches: hasM ? matches : null, rep: rep,
        seasonKey: bk.key, seasonLabel: bk.label, seasons: seasons,
        demo: list.every(function (q) { return q.demo; }),
        server: list.some(function (q) { return q.server; }),
        count: list.length
      });
    });
    return rows;
  }
  // 按指标出榜（综合榜只保留综合分有效的行；单项榜只保留该项有数据的行），数值高的在前，同分场次多在前
  function boardRowsOf(seasonKey, metric) {
    metric = metric || 'comp';
    var rows = allBoardRows(seasonKey).filter(function (r) { return metricValueOf(r, metric) != null; });
    rows.sort(function (a, b) { return metricValueOf(b, metric) - metricValueOf(a, metric) || (b.matches || 0) - (a.matches || 0); });
    return rows;
  }
  function boardOf(seasonKey) { return boardRowsOf(seasonKey, 'comp'); }
  function metricDesc(metric) {
    if (metric === 'fkrAvg') return '场均首杀 = 首杀数合计 ÷ 场次合计（按场均排，越高越好）';
    if (metric === 'clutchAvg') return '残局榜 = 残局数合计 ÷ 场次合计（按场均残局排，同分场次多在前）';
    if (metric === 'awpAvg') return '狙杀榜 = 狙杀数合计 ÷ 场次合计（按场均狙杀排，同分场次多在前）';
    if (metric === 'killAvg') return '击杀榜 = 总击杀数合计 ÷ 场次合计（按场均击杀排，同分场次多在前）';
    return '综合分 = 段位基分 + 数据分 × 0.033（段位第一、数据第二：段位高的必排前面，同段位再比数据，没段位的排最后）；段位按 5E 官方区间折算 D=30 … SSS=90（+、++ 各 1/3 档）；数据分按 HLTV Rating 2.0 近似（KPR / 存活率 / ADR / KAST / IMPACT 加权）叠首杀（±0.10）/ 残局（±0.08）/ 多杀（±0.06）修正，场次按 50 场起步每 20 场一档放大 · Rating 轴不重复计分，核心五项缺一不进榜 · RWS 只展示不计分';
  }
  function metricBigSmall(r, metric) {
    var mv = r.mv || {};
    if (metric === 'fkrAvg') return { big: mv.fkrAvg.toFixed(2), small: '场均首杀' };
    if (metric === 'clutchAvg') return { big: mv.clutchAvg.toFixed(2), small: '场均残局' };
    if (metric === 'awpAvg') return { big: mv.awpAvg.toFixed(2), small: '场均狙杀' };
    if (metric === 'killAvg') return { big: mv.killAvg.toFixed(1), small: '场均击杀' };
    return { big: r.comp.toFixed(1), small: '综合' };
  }
  function renderBoard() {
    var box = $('boardList'), hint = $('boardHint'), tabs = $('boardTabs'), mTabs = $('boardMetrics');
    if (!box) return;
    var metric = state.boardMetric || 'comp';
    if (!BOARD_METRICS.some(function (m) { return m.key === metric; })) metric = 'comp';
    if (mTabs) {
      mTabs.innerHTML = BOARD_METRICS.map(function (m) {
        return '<button class="btab mtab' + (m.key === metric ? ' on' : '') + '" type="button" data-metric="' + m.key + '">' + esc(m.label) + '</button>';
      }).join('');
      Array.prototype.forEach.call(mTabs.querySelectorAll('.mtab'), function (el) {
        el.addEventListener('click', function () { state.boardMetric = el.getAttribute('data-metric'); renderBoard(); });
      });
    }
    var seasons = boardSeasons();
    var tabList = (seasons.length ? [{ key: '__all__', label: '总排名', rank: 99999 }] : []).concat(seasons);
    var actP = getProfile(state.activeId);
    var actKey = actP ? seasonBucketOf(actP).key : null;
    var cur = state.boardSeason;
    if (!cur || !tabList.some(function (s) { return s.key === cur; })) {
      cur = (actKey && seasons.some(function (s) { return s.key === actKey; })) ? actKey : (tabList.length ? tabList[0].key : null);
      state.boardSeason = cur;
    }
    if (tabs) {
      tabs.innerHTML = tabList.map(function (s) { return '<button class="btab' + (s.key === cur ? ' on' : '') + '" type="button" data-sk="' + esc(s.key) + '">' + esc(s.label) + '</button>'; }).join('');
      tabs.hidden = !tabList.length;
      Array.prototype.forEach.call(tabs.querySelectorAll('.btab'), function (el) {
        el.addEventListener('click', function () { state.boardSeason = el.getAttribute('data-sk'); renderBoard(); });
      });
    }
    var isAll = cur === '__all__';
    var rows = cur ? boardRowsOf(cur, metric) : [];
    var curLabel = isAll ? '总排名' : (tabList.filter(function (s) { return s.key === cur; })[0] || tabList[0] || { label: '' }).label;
    var mLabel = (BOARD_METRICS.filter(function (m) { return m.key === metric; })[0] || BOARD_METRICS[0]).label;
    var myRank = 0;
    if (actP) {
      var an = String(actP.name || '').trim().toLowerCase();
      rows.forEach(function (r, i) { if (actKey === r.seasonKey && an === String(r.name || '').trim().toLowerCase() && !myRank) myRank = i + 1; });
    }
    if (hint) hint.textContent = rows.length
      ? (curLabel + (isAll ? '（全部赛季拉通，每人每赛季单独排名）' : ' 赛季榜') + ' · ' + mLabel + ' · ' + rows.length + ' 条上榜' + (myRank ? ' · 你当前第 ' + myRank + ' 名' : '') + ' · ' + metricDesc(metric) + ' · ' + (isAll ? '不跨赛季综合，每个赛季各占一行；同赛季重复照片/相同数据只算一条' : '按赛季分开排，同名同赛季多条自动合并，重复照片不重复计数') + ' · 只保留 2024 年及以后赛季数据')
      : '';
    if (!rows.length) {
      var emptyTxt = metric === 'comp' ? '这里还没有能上榜的 2024 年及以后档案（综合分需要 KPR / 存活率 / ADR / KAST / IMPACT 五项齐全才进榜）'
        : '这个赛季还没有「' + mLabel + '」数据（' + (metric === 'fkrAvg' ? '需要截图里的首杀数和场次' : metric === 'killAvg' ? '需要场均击杀和场次' : metric === 'awpAvg' ? '需要截图里的狙杀数和场次' : '需要截图里的残局数和场次') + '，重新识别 5E 截图或手动补填即可）';
      box.innerHTML = '<div class="radar-empty" style="padding:26px 10px">' + esc(emptyTxt) + '</div>'; return;
    }
    var actName = actP ? String(actP.name || '').trim().toLowerCase() : '';
    box.innerHTML = rows.map(function (r, i) {
      var rk = i + 1;
      var cls = rk === 1 ? ' g1' : rk === 2 ? ' g2' : rk === 3 ? ' g3' : '';
      var tags = '';
      if (r.demo) tags += '<span class="pi-tag tdemo">示例</span>';
      if (r.server) tags += '<span class="pi-tag t5e">5E</span>';
      if (!r.demo && !r.server) tags += '<span class="pi-tag tw">' + esc(r.rep.source || '本机') + '</span>';
      if (r.rep && r.rep.cloud && r.rep.owner && r.rep.owner !== state.me && r.rep.ownerName) tags += '<span class="pi-tag">' + esc(r.rep.ownerName) + '</span>';
      var tierTxt = (r.rep && r.rep.elo && r.rep.elo.level) ? String(r.rep.elo.level) : ((r.rep && extOf(r.rep).grade) ? String(extOf(r.rep).grade) : '');
      if (tierTxt) {
        var tierOk = tierOfProfile(r.rep) != null;
        tags += '<span class="pi-tag">段位 ' + esc(tierTxt) + (tierOk ? '' : '（未识别，按未定级排）') + '</span>';
      }
      if (isAll) r.seasons.forEach(function (s) { tags += '<span class="pi-tag tseason">' + esc(s.label) + '</span>'; });
      if (r.count > 1) tags += '<span class="pi-tag">' + r.count + ' 条</span>';
      var stats;
      if (metric === 'comp') {
        stats = AXES.map(function (a) {
          var v = r.avg[a.key];
          return '<span class="bstat"><small>' + esc(a.label) + '</small><b>' + (v == null ? '—' : fmtVal(a, v) + a.unit) + '</b></span>';
        }).join('') + '<span class="bstat brws"><small>RWS</small><b>' + (r.avg.rws == null ? '—' : Number(r.avg.rws).toFixed(2)) + '</b></span>';
      } else {
        var mv = r.mv || {};
        var cells = [
          ['首杀/场', mv.fkrAvg == null ? '—' : Number(mv.fkrAvg).toFixed(2)],
          ['共首杀', mv.fkrTotal == null ? '—' : String(mv.fkrTotal)],
          ['残局/场', mv.clutchAvg == null ? '—' : Number(mv.clutchAvg).toFixed(2)],
          ['共残局', mv.clutchTotal == null ? '—' : String(mv.clutchTotal)],
          ['狙杀/场', mv.awpAvg == null ? '—' : Number(mv.awpAvg).toFixed(2)],
          ['共狙杀', mv.awpTotal == null ? '—' : String(mv.awpTotal)],
          ['击杀/场', mv.killAvg == null ? '—' : Number(mv.killAvg).toFixed(1)],
          ['共击杀', mv.killTotal == null ? '—' : String(mv.killTotal)]
        ];
        stats = cells.map(function (c) { return '<span class="bstat"><small>' + c[0] + '</small><b>' + c[1] + '</b></span>'; }).join('');
      }
      var bs = metricBigSmall(r, metric);
      var on = actName && actKey === r.seasonKey && actName === String(r.name || '').trim().toLowerCase();
      return '<button class="brow' + cls + (on ? ' on' : '') + '" type="button" data-id="' + esc(r.rep.id) + '">' +
        '<span class="brank">' + rk + '</span>' +
        '<span class="bwho"><span class="bn">' + esc(r.name) + '</span><span class="btags">' + tags + '</span></span>' +
        '<span class="bscore"><b>' + bs.big + '</b><small>' + esc(bs.small) + '</small></span>' +
        '<span class="bstats">' + stats + '</span>' +
        '</button>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('.brow'), function (el) {
      el.addEventListener('click', function () {
        state.activeId = el.getAttribute('data-id');
        if (state.compareId === state.activeId) state.compareId = null;
        saveLS(); renderAll();
        var dc = document.querySelector('.datacard'); if (dc && dc.scrollIntoView) dc.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  function renderAll() {
    if (!state.activeId || !getProfile(state.activeId)) {
      var list = allProfiles(); state.activeId = list.length ? list[0].id : null;
    }
    renderList(); renderCompareSelect(); renderHeader(); renderDataCard(); renderBoard(); renderRecent(); renderExtra(); renderAccountChip();
  }

  // ---------- 复制战绩文案（发群里用） ----------
  function buildShareText(p) {
    if (!p) return '';
    var si = seasonInfo(p);
    var season = ((si.year || '') + ' ' + (si.code || '')).trim();
    var bk = seasonBucketOf(p);
    var lines = [];
    lines.push('【CS 雷达】' + (p.name || '无名') + (season ? ' · ' + season : ''));
    var pEx = { fkr: firstKillRateOf(p.raw || {}, extOf(p), p.matches), clutchPerMatch: clutchPerMatchOf(extOf(p), p.matches), multi: p.raw ? p.raw.multi : null, tier: tierOfProfile(p), matches: p.matches };
    var comp = compositeOf(p.raw || {}, pEx);
    var pRp = ratingPartsOf(p.raw || {}, pEx);
    var nk = String(p.name || '').trim().toLowerCase();
    var rows = boardOf(bk.key), rank = 0;
    rows.forEach(function (r, i) { if (String(r.name || '').trim().toLowerCase() === nk) rank = rank || (i + 1); });
    var allRows = boardOf('__all__'), allRank = 0;
    allRows.forEach(function (r, i) { if (String(r.name || '').trim().toLowerCase() === nk && r.seasonKey === bk.key) allRank = allRank || (i + 1); });
    var head = [];
    if (comp != null && pRp) {
      var adjTxt = pRp.bonus ? '，首杀/残局/多杀修正 ' + (pRp.bonus > 0 ? '+' : '') + pRp.bonus.toFixed(2) : '';
      var smpTxt = pRp.smallSample ? '，不足 50 场打底计入' : (pRp.matchesTier && pRp.matchesTier.level > 0 ? '，场次 ' + pRp.matchesTier.label : '');
      var lvTxt = (p.elo && p.elo.level) ? '，段位 ' + p.elo.level : (extOf(p).grade ? '，段位 ' + extOf(p).grade : '');
      if (pRp.tierScore != null) {
        head.push('综合 ' + comp.toFixed(1) + ' 分（段位基分 ' + pRp.tierScore.toFixed(1) + ' + 段内数据 ' + pRp.inBand.toFixed(2) + '，数据分 ' + pRp.dataScore.toFixed(1) + adjTxt + smpTxt + lvTxt + '）');
      } else {
        head.push('综合 ' + comp.toFixed(1) + ' 分（未定级：数据分 ' + pRp.dataScore.toFixed(1) + '，排在所有有段位玩家之后' + adjTxt + smpTxt + ')');
      }
    }
    if (rank) head.push(bk.label + ' 赛季榜第 ' + rank + ' 名');
    if (allRank) head.push('总排名第 ' + allRank + ' 名');
    if (head.length) lines.push(head.join(' · '));
    var sc = [];
    AXES.forEach(function (a) { var v = p.raw ? p.raw[a.key] : null; if (v != null && isFinite(Number(v))) sc.push(a.label + ' ' + fmtVal(a, v) + a.unit); });
    if (p.raw && p.raw.rws != null && isFinite(Number(p.raw.rws))) sc.push('RWS ' + Number(p.raw.rws).toFixed(2));
    if (sc.length) lines.push(sc.join(' · '));
    var extra = [];
    if (p.matches != null) extra.push('场次 ' + p.matches);
    var wr = p.winRate != null ? p.winRate : (p.wins != null && p.matches ? Math.round(p.wins / p.matches * 1000) / 10 : null);
    if (wr != null) extra.push('胜率 ' + Number(wr).toFixed(1) + '%');
    if (p.raw && p.raw.hs != null) extra.push('爆头率 ' + Number(p.raw.hs).toFixed(1) + '%');
    if (p.raw && p.raw.kd != null) extra.push('K/D ' + Number(p.raw.kd).toFixed(2));
    if (extra.length) lines.push(extra.join(' · '));
    var exP = extOf(p), mP = p.matches > 0 ? Number(p.matches) : 0;
    if (mP > 0) {
      var sp = [];
      if (exP.firstKill != null) sp.push('场均首杀 ' + (Number(exP.firstKill) / mP).toFixed(2) + '（共 ' + exP.firstKill + '）');
      if (exP.clutch != null) sp.push('残局 ' + exP.clutch + '（' + (Number(exP.clutch) / mP).toFixed(2) + '/场）');
      if (exP.awp != null) sp.push('狙杀 ' + exP.awp + '（' + (Number(exP.awp) / mP).toFixed(2) + '/场）');
      if (exP.avgKill != null) sp.push('场均击杀 ' + Number(exP.avgKill).toFixed(1) + '（共 ' + Math.round(Number(exP.avgKill) * mP) + '）');
      if (sp.length) lines.push(sp.join(' · '));
    }
    lines.push('https://' + REPO.split('/')[0].toLowerCase() + '.github.io/' + REPO.split('/')[1] + '/');
    return lines.join('\n');
  }
  function copyShareText() {
    var p = getProfile(state.activeId);
    if (!p) { toast('先选一个档案'); return; }
    var txt = buildShareText(p);
    function fallback() {
      try {
        var ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy'); ta.remove();
        toast(ok ? '战绩文案已复制，去群里粘贴吧' : '复制失败，长按选择复制');
      } catch (e) { toast('复制失败'); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { toast('战绩文案已复制，去群里粘贴吧'); }).catch(fallback);
    } else fallback();
  }

  // ---------- 分享图（导出数据图卡片 1600×900 PNG） ----------
  function exportShare() {
    var p = getProfile(state.activeId);
    if (!p) { toast('先导入一个档案'); return; }
    var c = getProfile(state.compareId);
    var svgStr, fname;
    var safeName = String(p.name || 'data').replace(/[\\/:*?"<>|\s]+/g, '_');
    if (state.mode === 'year') {
      var yr = annualOf(p);
      if (!yr) { toast('这条档案没写赛季，先补个赛季再导全年图'); return; }
      svgStr = buildAnnualCardSvg(yr);
      fname = 'cs-radar-' + safeName + '-' + yr.year + '全年.png';
    } else {
      svgStr = buildDataCardSvg(p, c);
      fname = 'cs-radar-' + safeName + '.png';
    }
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
        a.href = u; a.download = fname;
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
        renderDataCard();
        if (cloudOnline() && p.cloudId) {
          cloudRpc('csr_photo_set', { p_token: state.token, p_profile: p.cloudId, p_data: state.photos[p.id] }).then(function () { toast('照片已换上（已同步云端）'); }, function (err) { toast('照片已换上，但云端同步失败：' + cloudErrText(err)); });
        } else toast(cloudOnline() ? '照片已换上（保存档案后会一起上云）' : '照片已换上（只存在本机，登录后自动同步）');
      } catch (e) { toast('这张图处理失败，换一张试试'); }
    };
    img.onerror = function () { toast('图片打不开'); };
    img.src = u;
  }

  // ---------- 弹窗 / Tabs ----------
  // ---------- 账号 UI ----------
  function renderAccountChip() {
    var b = $('btnAccount'); if (!b) return;
    var a = meAccount();
    b.textContent = a ? ('账号：' + a.name) : '登录 / 注册';
    b.classList.toggle('on', !!a);
  }
  function renderAccountModal() {
    var box = $('accModal'); if (!box) return;
    var a = meAccount();
    $('accGuest').hidden = !!a; $('accUser').hidden = !a;
    if (!a) {
      Array.prototype.forEach.call(box.querySelectorAll('[data-acctab]'), function (t) { t.classList.toggle('on', t.getAttribute('data-acctab') === state.accTab); });
      $('btnAccSubmit').textContent = state.accTab === 'reg' ? '注册并登录' : '登录';
      $('accHint').textContent = state.accTab === 'reg'
        ? '账号存在云端：手机、电脑登录同一个账号就能看到同一份档案、头像和共享榜单。第一个注册的账号是站长，能删任何人的档案；其他人只能改 / 删自己的。'
        : '登录后管理自己名下的档案，榜单全站共享；没登录也能先记在本机（游客模式），登录后自动上传合并。';
      $('accErr').textContent = '';
      return;
    }
    $('accWho').textContent = a.name;
    $('accAv').textContent = (a.name || '?').trim().charAt(0).toUpperCase();
    var mine = myProfiles();
    $('accMeta').textContent = '共 ' + mine.length + ' 条档案 · ' + (a.role === 'admin' ? '站长 · ' : '') + '注册于 ' + fmtDate(a.created);
    $('accCount').textContent = mine.length ? mine.length + ' 条' : '';
    $('accList').innerHTML = mine.length ? mine.map(function (q) {
      var si = seasonInfo(q);
      var lb = ((si.year ? si.year + ' ' : '') + (si.code || '')).trim() || (q.source || '');
      var sub = [];
      if (q.raw.rating != null) sub.push('R ' + fmtVal(axisOf('rating'), q.raw.rating));
      if (q.raw.adr != null) sub.push('ADR ' + fmtVal(axisOf('adr'), q.raw.adr));
      return '<div class="acc-row" data-id="' + esc(q.id) + '">' +
        '<div class="acc-row-t"><b>' + esc(q.name) + '</b><small>' + esc(lb + (sub.length ? ' · ' + sub.join(' · ') : '')) + '</small></div>' +
        '<button class="btn ghost sm" type="button" data-aact="edit">编辑</button>' +
        '<button class="btn ghost sm danger" type="button" data-aact="del">删除</button></div>';
    }).join('') : '<div class="muted" style="padding:10px 2px">账号下还没有档案，关掉这个窗口点「导入数据」建第一条。</div>';
    Array.prototype.forEach.call($('accList').querySelectorAll('.acc-row'), function (row) {
      var id = row.getAttribute('data-id');
      row.querySelector('[data-aact="edit"]').addEventListener('click', function () { closeAccountModal(); editProfile(id); });
      row.querySelector('[data-aact="del"]').addEventListener('click', function () { delProfile(id); });
    });
  }
  function openAccountModal(tab) {
    if (!state.me && !tab) tab = state.accTab || 'login';
    if (tab) state.accTab = tab;
    $('accModal').hidden = false; document.body.style.overflow = 'hidden';
    $('accName').value = ''; $('accPass').value = '';
    renderAccountModal();
  }
  function closeAccountModal() { $('accModal').hidden = true; document.body.style.overflow = ''; }

  function openModal(tab) {
    state.editingId = null;
    $('modalTitle').textContent = '导入数据';
    if ($('btnFormSave')) $('btnFormSave').textContent = '保存并生成雷达';
    $('modal').hidden = false;
    document.body.style.overflow = 'hidden';
    switchTab(tab || 'ocr');
    fillJsonArea();
  }
  function closeModal() { state.editingId = null; $('modal').hidden = true; document.body.style.overflow = ''; }
  function switchTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) { t.classList.toggle('on', t.getAttribute('data-tab') === name); });
    ['ocr', 'manual', 'json'].forEach(function (k) { $('pane-' + k).hidden = k !== name; });
    $('profForm').style.display = name === 'json' ? 'none' : '';
  }

  // ---------- 表单 ----------
  function fillForm(fields) {
    fields = fields || {};
    var map = { name: 'fName', source: 'fSource', adr: 'fAdr', hs: 'fHs', rating: 'fRating', kd: 'fKd', apr: 'fApr', rws: 'fRws', kpr: 'fKpr', surviving: 'fSurv', impact: 'fMulti', matches: 'fMatches', winRate: 'fWin', kast: 'fKast', fkr: 'fFkr', level: 'fLevel', note: 'fNote', season: 'fSeason' };
    Object.keys(map).forEach(function (k) { if (fields[k] != null) $(map[k]).value = fields[k]; });
  }
  function resetForm() {
    ['fName', 'fAdr', 'fHs', 'fRating', 'fKd', 'fApr', 'fRws', 'fKpr', 'fSurv', 'fMulti', 'fMatches', 'fWin', 'fKast', 'fFkr', 'fLevel', 'fNote', 'fSeason'].forEach(function (id) { if ($(id)) $(id).value = ''; });
    $('fSource').value = '手动';
    Array.prototype.forEach.call(document.querySelectorAll('.seas-btn'), function (x) { x.classList.remove('on'); });
    state.pendingExt = null;
  }
  function onSave(e) {
    e.preventDefault();
    var name = $('fName').value.trim();
    if (!name && meAccount()) { name = meAccount().name; $('fName').value = name; }   // 截图里没昵称时用账号名
    if (!name) { toast('先填个昵称'); $('fName').focus(); return; }
    var mMatches = num($('fMatches').value);
    var raw = {
      adr: num($('fAdr').value), rating: num($('fRating').value), rws: num($('fRws').value),
      kpr: num($('fKpr').value), surviving: num($('fSurv').value), kast: num($('fKast').value), impact: num($('fMulti').value),
      hs: num($('fHs').value), kd: num($('fKd').value), apr: num($('fApr').value), fkr: num($('fFkr').value)
    };
    if (raw.surviving != null && raw.surviving > 1) raw.surviving = Math.round(raw.surviving) / 100;
    var ext = {};
    if (state.pendingExt && typeof state.pendingExt === 'object') Object.keys(state.pendingExt).forEach(function (k) { if (state.pendingExt[k] != null) ext[k] = state.pendingExt[k]; });
    ['kpr', 'surviving', 'impact'].forEach(function (k) { if (raw[k] != null) ext[k] = raw[k]; });
    var lvInput = $('fLevel') ? $('fLevel').value.trim() : '';
    if (lvInput) ext.grade = lvInput.toUpperCase(); else delete ext.grade;
    if (raw.multi == null) { var mCalc = multiFromExt(ext, mMatches, raw.kpr); if (mCalc != null) raw.multi = mCalc; }
    if (raw.kd == null && ext.avgKill && ext.avgDeath) raw.kd = Math.round(ext.avgKill / ext.avgDeath * 100) / 100;
    if (raw.surviving == null) { var dsS = deriveSurviving(raw, ext); if (dsS != null) raw.surviving = dsS; }
    if (raw.apr == null && ext.avgAssist != null && ext.avgKill && raw.kpr) {
      var rdsS = Number(ext.avgKill) / Number(raw.kpr);
      if (rdsS > 0) raw.apr = Math.round(Number(ext.avgAssist) / rdsS * 100) / 100;
    }
    var valid = AXES.filter(function (a) { return raw[a.key] != null; }).length;
    if (valid < 3) { toast('六维里至少填 3 项（KPR / Surviving / ADR / KAST / IMPACT / Rating）'); return; }
    var seasonStr = ($('fSeason') && $('fSeason').value ? $('fSeason').value : '').trim();
    var si = parseSeason(seasonStr);
    if (seasonStr) {
      ext.season = seasonStr + (ext.mode ? ' · ' + ext.mode : '');
      if (si.year) ext.year = si.year;
      if (si.code) ext.seasonCode = si.code;
    } else if (ext.season) {
      var pss = parseSeason(ext.season);
      if (pss.year && ext.year == null) ext.year = pss.year;
      if (pss.code && !ext.seasonCode) ext.seasonCode = pss.code;
    }
    var chkYear = ext.year != null && ext.year !== '' ? Number(ext.year) : (si.year || null);
    if (!yearOk(chkYear)) { toast('只保留 2024 年及以后的数据，赛季请填「2024 S1」~「2026 S5」这种格式'); return; }
    var editP = state.editingId ? getProfile(state.editingId) : null;
    if (editP && isMine(editP)) {
      editP.name = name; editP.source = $('fSource').value; editP.updated = new Date().toISOString();
      editP.matches = mMatches; editP.winRate = num($('fWin').value);
      editP.raw = raw; editP.note = $('fNote').value.trim(); editP.ext = ext;
      editP.elo = lvInput ? { level: lvInput, value: null } : null;
      state.pendingExt = null; state.editingId = null; state.activeId = editP.id;
      saveLS(); closeModal(); renderAll();
      if (editP.cloudId && cloudOnline()) cloudPersistProfile(editP);
      toast('已保存「' + name + '」的修改' + (cloudOnline() && editP.cloudId ? '（已同步云端）' : '（存在本机）'));
      return;
    }
    var p = {
      id: 'loc:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name, source: $('fSource').value, updated: new Date().toISOString(),
      matches: mMatches, winRate: num($('fWin').value),
      raw: raw, recent: [], note: $('fNote').value.trim(), local: true, ext: ext, owner: state.me || null,
      elo: lvInput ? { level: lvInput, value: null } : null
    };
    state.pendingExt = null;
    state.local.push(p); state.activeId = p.id; state.compareId = null;
    notePhotoHash(state.pendingPhotoHash); state.pendingPhotoHash = null;
    state.boardSeason = null;
    saveLS(); closeModal(); renderAll();
    if (cloudOnline()) {
      toast('已生成「' + name + '」的雷达（账号：' + (meAccount() ? meAccount().name : '') + '）');
      cloudPersistProfile(p);
    } else {
      toast('已生成「' + name + '」的雷达（已存本机 · 游客模式，登录后自动上云）');
    }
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
  function grabStr(patterns, text) {
    for (var i = 0; i < patterns.length; i++) {
      var m = patterns[i].exec(text);
      if (m && m[1]) {
        var v = String(m[1]).trim().replace(/^[\s:：\-–—|]+|[\s:：\-–—|]+$/g, '');
        if (v.length >= 2 && v.length <= 20 && !/^(?:游戏|玩家|昵称|名称|名字|ID|角色|数据|战绩|主页|个人|暂无)$/i.test(v)) return v;
      }
    }
    return null;
  }
  function numsInLine(line) {
    var out = [], re = /(\d+(?:\.\d+)?)\s*(%?)/g, m;
    while ((m = re.exec(line))) out.push(parseFloat(m[1]));
    return out;
  }
  function parseOcr(rawText) {
    var t = normalizeOcrText(rawText);
    var tl = t.replace(/([A-Za-z])\s+(?=[A-Za-z])/g, '$1');   // 把 OCR 拆散的字母标签（S U R V I V I N G）捏回去
    var out = {};
    // 游戏昵称 / 游戏名称（截图里带「昵称：xxx」「游戏ID：xxx」这类字样时读出）
    out.name = grabStr([
      /(?:游戏昵称|游戏名称|游戏\s*ID|玩家昵称|玩家名称|玩家\s*ID|角色名称|昵称|名称)\s*[::]?\s*([^\s\n]{2,20})/i,
      /(?:^|\n)\s*ID\s*[:：]\s*([^\s\n]{2,20})/i
    ], t);
    // 赛季（“2025 S4 赛季” / “S4赛季”）
    var sm = /(20\d{2})\s*[-·]?\s*[Ss]\s*([1-5])(?!\d)/.exec(t) || /(20\d{2})[^\n]{0,4}?赛\s*季\s*([1-5])/.exec(t);
    if (sm) { out.season = sm[1] + ' S' + sm[2]; out.year = parseInt(sm[1], 10); out.seasonCode = 'S' + sm[2]; }
    else {
      var sm2 = /[Ss]\s*([1-5])(?:\d)?\s*赛\s*季/.exec(t);
      if (sm2) { out.season = 'S' + sm2[1]; out.seasonCode = 'S' + sm2[1]; }
    }
    var mmd = /(优先排位|优先匹配|对战匹配|天梯|完美排位)/.exec(t.replace(/\s+/g, '')); if (mmd) out.mode = mmd[1];
    // 段位（截图里带「段位：A+」「等级 A」「优先排位 B+」这类字样时读；没标签不乱猜）
    var gv = grabStr([
      /(?:段位|排位等级|天梯等级|等级|当前段位)\s*[::]?\s*(SSS|SS|S\+?|[DCBA]\+{0,2})(?![A-Za-z])/i,
      /(?:优先排位|排位|天梯)\s*(?:分段|段位)?\s*[::]?\s*(SSS|SS|S\+?|[DCBA]\+{0,2})(?![A-Za-z])/i
    ], t);
    // 截图里段位徽章单独占一行（只有「A+」「S」「B」或「S 23星」）也认
    if (!gv) {
      var gLines = t.split(/\n/);
      for (var gi = 0; gi < gLines.length; gi++) {
        var gl = String(gLines[gi] || '').trim().replace(/\s+/g, ' ');
        var gm = /^(SSS|SS|S\+?|[DCBA]\+{0,2})(?:\s*\d{1,2}\s*星)?$/.exec(gl);
        if (gm) { gv = gm[0].replace(/\s*\d{1,2}\s*星/, '').replace(/\s+/g, ''); break; }
      }
    }
    // 截图里只给天梯分（「天梯 1680」「优先排位 2450 分」）→ 存成数字段位，按赛季官方区间换算
    if (!gv) {
      var gs = grab([/(?:天梯分?|优先排位分?|排位分|ELO分?)\s*[::]?\s*(\d{3,4})(?!\d)/i], t);
      if (gs != null && Number(gs) >= 500 && Number(gs) <= 5000) gv = String(Math.round(Number(gs)));
    }
    if (gv) out.grade = gv.toUpperCase();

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
    out.kpr = grab([/(?:KPR|每回合击杀)[^\d\n]{0,10}(\d(?:\.\d{1,2})?)/i], t);
    out.impact = grab([/(?:IMPACT|回合影响)[^\d\n]{0,10}(\d(?:\.\d{1,2})?)/i], t);
    out.surviving = grab([/(?:SURVIV\w*|存活率)[^\d\n]{0,10}(\d{1,3}(?:\.\d{1,2})?)/i], t);
    if (out.surviving != null && out.surviving > 1) out.surviving = Math.round(out.surviving) / 100;
    out.multi = grab([/(?:多杀回合|多杀率|多杀占比|Multi[\s-]?kill)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/i], t);
    if (out.kd == null) {
      var k = grab([/(?:场均击杀|平均击杀)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/], t);
      var d = grab([/(?:场均死亡|平均死亡)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/], t);
      if (k != null && d) out.kd = Math.round(k / d * 100) / 100;
    }

    // 兜底扫描（同行成对 + 跨行窗口）：OCR 认错的字母（0→O、1→I、5→S、7→T、4→A、AOR≈ADR、SURV1V1NG）尽量认回来
    (function () {
      function fixTok(tok) {
        tok = String(tok || '');
        return tok.length >= 3 ? tok.replace(/0/g, 'O').replace(/1/g, 'I').replace(/5/g, 'S').replace(/7/g, 'T').replace(/4/g, 'A') : tok;
      }
      function applyLabelVal(rawLabel, val) {
        if (!isFinite(val)) return;
        var k = fixTok(String(rawLabel || '').toUpperCase().replace(/[^A-Z0-9\u4e00-\u9fa5]/g, ''));
        if (/SURV|SURU|S[UVW]R|5URV|SURW|存活|生存/.test(k)) { var sv = val > 1 ? val / 100 : val; if (out.surviving == null && sv >= 0.05 && sv <= 1) out.surviving = Math.round(sv * 1000) / 1000; return; }
        if (/KAST|KA5T|不白给/.test(k)) { if (out.kast == null && val > 10 && val <= 100) out.kast = val; return; }
        if (/IMPAC/.test(k)) { if (out.impact == null && val >= 0.2 && val <= 3) out.impact = val; return; }
        if (/KPR/.test(k)) { if (out.kpr == null && val >= 0.05 && val <= 2.5) out.kpr = val; return; }
        if (/MULTIK|MULTI/.test(k) || /多杀/.test(k)) { if (out.multi == null && val > 0.5 && val <= 40) out.multi = val; return; }
        if (/^A[OD][RB]/.test(k) || /ADR/.test(k)) { if (out.adr == null && val >= 5 && val <= 400) out.adr = val; return; }
        if (/RWS/.test(k)) { if (out.rws == null && val > 0 && val <= 100) out.rws = val; return; }
        if (/RAT/.test(k)) { var rr = val; if (rr > 5) rr = rr >= 50 ? rr / 100 : rr / 10; if (out.rating == null && rr >= 0.1 && rr <= 5) out.rating = Math.round(rr * 100) / 100; return; }
      }
      // 1) 同行「标签 + 数字」成对（标签允许夹数字，如 SURV1V1NG / 1MPACT / A0R）
      [t, tl].forEach(function (tx) {
        String(tx || '').split(/\n/).forEach(function (ln) {
          var re = /([A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5\/\.\-]{1,15})\s*[:：]?\s*(\d+(?:\.\d+)?)/g, m;
          while ((m = re.exec(ln))) {
            var lbl = m[1];
            if (!/[A-Za-z\u4e00-\u9fa5]/.test(lbl)) continue;
            if (/^\d/.test(lbl) && !/^1[A-Za-z]/.test(lbl)) continue;
            applyLabelVal(lbl, parseFloat(m[2]));
          }
        });
      });
      // 2) 跨行窗口：标签和数字被 OCR 拆到两行时，标签后 24 个非数字字符内出现的数字也算
      var tz = String(t || '').replace(/\n+/g, ' ').replace(/\b[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*\b/g, fixTok);
      function flat(labelSrc, ok, set) {
        var m = new RegExp('(?:' + labelSrc + ')[^\\d]{0,24}?(\\d+(?:\\.\\d+)?)', 'i').exec(tz);
        if (!m) return;
        var v = parseFloat(m[1]);
        if (isFinite(v) && ok(v)) set(v);
      }
      if (out.adr == null) flat('ADR|A[OD][RB]', function (v) { return v >= 5 && v <= 400; }, function (v) { out.adr = v; });
      if (out.surviving == null) flat('S[UVW0O]R[VW]?[A-Z0-9]*|SURV\\w*|5URV\\w*|存活率?|生存率?|存活', function (v) { var s = v > 1 ? Math.round(v) / 100 : v; return s >= 0.05 && s <= 1; }, function (v) { out.surviving = v > 1 ? Math.round(v) / 100 : v; });
      if (out.kast == null) flat('KAST|KA5T|不白给率?', function (v) { return v > 20 && v <= 100; }, function (v) { out.kast = v; });
      if (out.kpr == null) flat('KPR', function (v) { return v >= 0.05 && v <= 2.5; }, function (v) { out.kpr = v; });
      if (out.multi == null) flat('MULTI[\\s-]?KILL|多杀回合率?', function (v) { return v >= 0.5 && v <= 40; }, function (v) { out.multi = v; });
      if (out.rating == null) flat('RATING', function (v) { return v >= 0.1 && v <= 5; }, function (v) { out.rating = Math.round(v * 100) / 100; });
    })();

    // ---------- 5E App 战绩页布局（“同水平均值”六格 + 下方数据格：值在标签上一行） ----------
    if (/KPR/i.test(tl) && (/surv/i.test(tl) || /同\s*水\s*平/.test(tl) || /IMPAC|1MPACT/i.test(tl) || /场均击杀|平均击杀/.test(tl) || /[345]\s*杀/.test(tl))) {
      var ext = {};
      var r = grab([/Rat\w*\s*(\d{1,3}(?:\.\d{1,2})?)/i], t);
      if (r != null && r > 5) r = r >= 50 ? r / 100 : r / 10;
      if (r != null && r >= 0.1 && r <= 5) out.rating = Math.round(r * 100) / 100;
      var rws2 = grab([/RWS\s*(\d{1,2}(?:\.\d{1,2})?)/i], t); if (rws2 != null) out.rws = rws2;
      var adr2 = grab([/ADR\s*(\d{1,3}(?:\.\d{1,2})?)/i], t); if (adr2 != null) out.adr = adr2;
      var kpr = grab([/KPR\s*(\d(?:\.\d{1,2})?)/i], t); if (kpr == null) kpr = grab([/KPR\s*(\d(?:\.\d{1,2})?)/i], tl);
      var imp = grab([/(?:IMPACT|1MPACT|IMPAC)\s*(\d(?:\.\d{1,2})?)/i], t); if (imp == null) imp = grab([/(?:IMPACT|1MPACT|IMPAC)\s*(\d(?:\.\d{1,2})?)/i], tl);
      var surv = grab([/(?:surv\w*|s[uvw]rv\w*|5urv\w*|存活率?)\s*[:：]?\s*(\d(?:\.\d{1,3})?)/i], t); if (surv == null) surv = grab([/(?:surv\w*|s[uvw]rv\w*|5urv\w*|存活率?)\s*[:：]?\s*(\d(?:\.\d{1,3})?)/i], tl);
      if (kpr != null) { ext.kpr = kpr; out.kpr = kpr; }
      if (imp != null) { ext.impact = imp; out.impact = imp; }
      if (surv != null) { ext.surviving = surv; out.surviving = surv; }
      // 去掉空行（不同 OCR 版本有的会在每行之间插空行，导致“上一行”取到空串）
      var lines = t.split(/\n/).map(function (ln) { return String(ln || '').replace(/\s+/g, ' ').trim(); }).filter(function (ln) { return ln.length > 0; });
      function nearLine(idx, step) { for (var q = idx + step; q >= 0 && q < lines.length; q += step) { if (lines[q]) return lines[q]; } return ''; }
      var i, j;
      // K/D、爆头率、KAST：值在标签上一行（“1.22 51% 69%” 在 “K/D 爆头率 KAST” 上面），也兼容值在下一行
      for (i = 0; i < lines.length; i++) {
        var lab = lines[i].replace(/\s+/g, '').replace(/[\d%]+/g, '');
        var nLab = ((/(K[\/.1]?D)/i.test(lab)) ? 1 : 0) + ((/爆头|爆頭/.test(lab)) ? 1 : 0) + ((/KAST/i.test(lab)) ? 1 : 0);
        if (nLab >= 2) {
          [nearLine(i, -1), nearLine(i, 1)].forEach(function (vl) {
            if (!vl) return;
            var ns = numsInLine(vl);
            if (ns.length >= 3) {
              var a3 = ns[ns.length - 3], b3 = ns[ns.length - 2], c3 = ns[ns.length - 1];
              if (out.kd == null && a3 > 0 && a3 < 10) out.kd = a3;
              if (out.hs == null && b3 > 0 && b3 <= 100) out.hs = b3;
              if (out.kast == null && c3 > 0 && c3 <= 100) out.kast = c3;
            }
          });
        }
      }
      // 同一行三个均值：场均击杀 / 场均死亡 / 场均助攻
      for (j = 0; j < lines.length; j++) {
        var line = lines[j] || '';
        if (ext.avgKill == null) {
          var m3 = /(?:^|\s)(\d{1,2}\.\d)\s+(\d{1,2}\.\d)\s+(\d{1,2}\.\d)(?:\s|$)/.exec(line);
          if (m3) {
            var kk = parseFloat(m3[1]), dd = parseFloat(m3[2]), aa = parseFloat(m3[3]);
            if (kk >= 5 && kk <= 45 && dd >= 5 && dd <= 45 && aa >= 0 && aa <= 20) { ext.avgKill = kk; ext.avgDeath = dd; ext.avgAssist = aa; }
          }
        }
        // 狙杀 / 首杀 / 残局：纯三个整数一行，下一行标签含“残局 + 首杀”
        if (ext.firstKill == null && j + 1 < lines.length) {
          var m4 = /^\s*(\d{1,3})\s+(\d{1,4})\s+(\d{1,3})\s*$/.exec(line);
          var nextLab = (lines[j + 1] || '').replace(/\s+/g, '');
          if (m4 && /残局/.test(nextLab) && /首杀/.test(nextLab)) {
            ext.awp = parseInt(m4[1], 10); ext.firstKill = parseInt(m4[2], 10); ext.clutch = parseInt(m4[3], 10);
          }
        }
        // 3杀 / 4杀 / 5杀：纯数字行最后三个整数且 3杀>=4杀>=5杀
        if (ext.mk3 == null && /^[\s\d]+$/.test(line)) {
          var ints = [], re2 = /\d+/g, m5;
          while ((m5 = re2.exec(line))) ints.push(parseInt(m5[0], 10));
          if (ints.length >= 3) {
            var c3 = ints[ints.length - 3], c4 = ints[ints.length - 2], c5 = ints[ints.length - 1];
            if (c3 >= c4 && c4 >= c5 && c3 >= 10 && c5 <= 20) { ext.mk3 = c3; ext.mk4 = c4; ext.mk5 = c5; }
          }
        }
      }
      // 3杀/4杀/5杀 另一种写法（“3杀 136 4杀 25 5杀 5”）
      if (ext.mk3 == null) {
        var flat0 = t.replace(/\s+/g, ' ');
        var f3 = /3\s*杀[^\d]{0,8}(\d{1,3})/.exec(flat0), f4 = /4\s*杀[^\d]{0,8}(\d{1,3})/.exec(flat0), f5 = /5\s*杀[^\d]{0,8}(\d{1,3})/.exec(flat0);
        if (f3) { ext.mk3 = parseInt(f3[1], 10); if (f4) ext.mk4 = parseInt(f4[1], 10); if (f5) ext.mk5 = parseInt(f5[1], 10); }
      }
      // 多杀回合 %：由 3杀/4杀/5杀 + 场均击杀 + 场次 + KPR 算（5E 截图不直接给）
      // 排名 / 胜率 / 场次：“6W+ 46% 118”（OCR 常把 6W+ 认成 BW+）
      var mr = /(?:^|\n)\s*([0-9A-Za-z\.]{1,5}W\+?)\s+(\d{1,3})%\s+(\d{1,4})(?:\s|$)/.exec(t);
      if (mr) {
        ext.rank = mr[1].toUpperCase().replace(/\./g, '').replace(/^B(?=W)/, '6');
        out.winRate = parseFloat(mr[2]);
        out.matches = parseInt(mr[3], 10);
      }
      // 角色定位：补枪手 / 清道夫 这类
      var flat = t.replace(/\s+/g, '');
      var rm = /(补枪手|突破手|狙击手|自由人|指挥)/.exec(flat);
      var rs = /(清道夫|终结者|开拓者|守望者|猎手|先锋)/.exec(flat);
      var roleMap = { '突破手': 'ENTRY', '补枪手': 'RIFLER', '狙击手': 'AWP', '自由人': 'LURKER', '指挥': 'IGL' };
      if (rm) ext.roleMain = roleMap[rm[1]] || rm[1];
      if (rm || rs) ext.role = [rm && rm[1], rs && rs[1]].filter(Boolean).join(' · ');
      if (out.kpr != null && ext.avgKill != null && out.matches != null && ext.mk3 != null) out.multi = multiFromExt(ext, out.matches, out.kpr);
      // 助攻/回合 = 场均助攻 ÷ 总回合（总回合 ≈ 场均击杀 ÷ KPR）；K/D = 场均击杀 ÷ 场均死亡
      if (out.apr == null && ext.avgAssist != null && ext.avgKill && out.kpr) {
        var rds = Number(ext.avgKill) / Number(out.kpr);
        if (rds > 0) out.apr = Math.round(Number(ext.avgAssist) / rds * 100) / 100;
      }
      if (out.kd == null && ext.avgKill && ext.avgDeath) out.kd = Math.round(Number(ext.avgKill) / Number(ext.avgDeath) * 100) / 100;
      if (Object.keys(ext).length) out.ext = ext;
    }

    // 存活率兜底：OCR 没认出来时，用 KPR 与 K/D（或场均杀/死）反推
    if (out.surviving == null) {
      if (out.kd == null) {
        var dk0 = grab([/(?:场均击杀|平均击杀)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/], t);
        var dd0 = grab([/(?:场均死亡|平均阵亡|平均死亡)[^\d\n]{0,10}(\d{1,2}(?:\.\d{1,2})?)/], t);
        if (dk0 != null && dd0) out.kd = Math.round(dk0 / dd0 * 100) / 100;
      }
      var dsP = deriveSurviving(out, out.ext || {});
      if (dsP != null) { out.surviving = dsP; if (out.ext && typeof out.ext === 'object') out.ext.surviving = dsP; }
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
    if (out.kpr != null && (out.kpr < 0.05 || out.kpr > 2.5)) out.kpr = null;
    if (out.impact != null && (out.impact < 0.2 || out.impact > 3)) out.impact = null;
    if (out.surviving != null && (out.surviving < 0.05 || out.surviving > 1)) out.surviving = null;
    if (out.multi != null && (out.multi < 0.5 || out.multi > 40)) out.multi = null;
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

  // 第二套预处理：灰度 + 增强对比 + 放得更大（第一遍缺字段时补识别）
  function preprocessImageAlt(file) {
    return new Promise(function (res) {
      try {
        var img = new Image();
        var u = URL.createObjectURL(file);
        img.onload = function () {
          try {
            var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
            var k = Math.max(1.6, Math.min(2.4, 2000 / Math.max(1, w)));
            var cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
            var x = cv.getContext('2d');
            x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height);
            x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
            x.drawImage(img, 0, 0, cv.width, cv.height);
            try {
              var id = x.getImageData(0, 0, cv.width, cv.height), d = id.data, i;
              for (i = 0; i < d.length; i += 4) {
                var g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
                g = g < 110 ? g * 0.6 : (g > 170 ? Math.min(255, 170 + (g - 170) * 1.25) : g);
                d[i] = d[i + 1] = d[i + 2] = g;
              }
              x.putImageData(id, 0, 0);
            } catch (e2) { /* 跨域/污染画布则跳过增强，直接用放大图 */ }
            URL.revokeObjectURL(u);
            cv.toBlob(function (b) { res(b || file); }, 'image/png');
          } catch (e) { URL.revokeObjectURL(u); res(file); }
        };
        img.onerror = function () { URL.revokeObjectURL(u); res(file); };
        img.src = u;
      } catch (e) { res(file); }
    });
  }

  var OCR_CORE7 = ['kpr', 'surviving', 'adr', 'kast', 'impact', 'rating', 'rws'];
  function coreMissing(p) { return OCR_CORE7.filter(function (k) { return !p || p[k] == null; }); }
  function mergeParsed(a, b) {
    // 第一遍优先；缺的字段（含附加数据 ext）用第二遍补齐
    var out = {};
    Object.keys(a || {}).forEach(function (k) { out[k] = a[k]; });
    Object.keys(b || {}).forEach(function (k) {
      if (k === 'ext') return;
      if ((out[k] == null || out[k] === '') && b[k] != null && b[k] !== '') out[k] = b[k];
    });
    if (b && b.ext && typeof b.ext === 'object') {
      out.ext = (out.ext && typeof out.ext === 'object') ? out.ext : {};
      Object.keys(b.ext).forEach(function (k) { if (out.ext[k] == null && b.ext[k] != null) out.ext[k] = b.ext[k]; });
    }
    return out;
  }

  function fileHash(file) {
    return new Promise(function (res) {
      try {
        var fr = new FileReader();
        fr.onload = function () {
          try {
            var b = new Uint8Array(fr.result), h = 2166136261 >>> 0;
            for (var i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 16777619) >>> 0; }
            res(b.length.toString(36) + '-' + h.toString(36));
          } catch (e) { res(''); }
        };
        fr.onerror = function () { res(''); };
        fr.readAsArrayBuffer(file);
      } catch (e) { res(''); }
    });
  }
  function savePhotoHashes() { try { localStorage.setItem('csradar.photoHash.v1', JSON.stringify(state.photoHashes || [])); } catch (e) {} }
  function notePhotoHash(h) {
    if (!h) return;
    state.photoHashes = state.photoHashes || [];
    if (state.photoHashes.indexOf(h) < 0) state.photoHashes.push(h);
    savePhotoHashes();
  }
  // 单张识别（含缺字段时的第二遍补识别）
  function recognizeOne(w, file, onStage) {
    return preprocessImage(file).then(function (blob) { return w.recognize(blob); }).then(function (res) {
      var text = (res && res.data && res.data.text) || '';
      var parsed = parseOcr(text);
      var miss1 = coreMissing(parsed);
      if (!miss1.length) return { text: text, parsed: parsed };
      if (onStage) onStage('再识别一遍补齐（缺：' + miss1.join(' / ') + '）…');
      return preprocessImageAlt(file).then(function (blob2) { return w.recognize(blob2); }).then(function (res2) {
        var text2 = (res2 && res2.data && res2.data.text) || '';
        var parsed2 = parseOcr(text2);
        return { text: text + (text2.trim() ? '\n\n—— 第二遍 ——\n' + text2 : ''), parsed: mergeParsed(parsed, parsed2) };
      }).catch(function () { return { text: text, parsed: parsed }; });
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
    state.pendingPhotoHash = null;
    fileHash(file).then(function (h) { state.pendingPhotoHash = h; });
    ensureOcrWorker().then(function (w) {
      return recognizeOne(w, file, function (st) { $('ocrStatus').textContent = st; $('ocrBarFill').style.width = '55%'; });
    }).then(function (rr) {
      var text = rr.text || '';
      $('ocrText').textContent = text.trim() || '（没有识别到文字）';
      $('ocrOut').hidden = false;
      var parsed = rr.parsed;
      state.ocrParsed = parsed;
      var filled = [];
      var fields = {};
      ['adr', 'rating', 'rws', 'kpr', 'surviving', 'impact', 'kast', 'hs', 'kd', 'apr', 'fkr', 'winRate', 'matches'].forEach(function (k) {
        if (parsed[k] != null) { fields[k] = parsed[k]; filled.push(k); }
      });
      if (parsed.grade) { fields.level = parsed.grade; filled.push('grade'); }
      if (parsed.name && !$('fName').value.trim()) { fields.name = parsed.name; filled.push('nick'); }
      if (parsed.season) { fields.season = parsed.season; filled.push('season'); }
      if (!$('fSource').value || $('fSource').value === '手动') fields.source = '截图识别';
      fillForm(fields);
      state.pendingExt = (parsed.ext && typeof parsed.ext === 'object') ? parsed.ext : null;
      var extra = [];
      if (parsed.name) extra.push('昵称 ' + parsed.name);
      if (parsed.season) extra.push('赛季 ' + parsed.season);
      $('ocrStatus').textContent = filled.length ? ('识别完成，已自动填入 ' + filled.length + ' 项' + (extra.length ? '（' + extra.join(' · ') + '）' : '') + '，请核对') : '识别完成，但没对上已知字段，请手动填';
      toast(filled.length ? ('已识别 ' + filled.length + ' 项' + (extra.length ? ' · ' + extra.join(' · ') : '')) : '没认出数据，试试更清晰的截图或手动填');
    }).catch(function (err) {
      $('ocrStatus').textContent = '识别失败：' + (err && err.message ? err.message : err);
      toast('OCR 失败，可直接手动填');
    }).then(function () { state.ocrBusy = false; URL.revokeObjectURL(url); });
  }

  function handleOcrFile(file) { if (file && /^image\//.test(file.type || '')) runOcr(file); }

  // 批量：多张截图逐张识别并直接建档（已登录账号名下）；重复照片/同数据重复导入不算
  function buildBatchProfile(parsed, name) {
    parsed = parsed || {};
    var raw = {
      adr: parsed.adr != null ? Number(parsed.adr) : null,
      rating: parsed.rating != null ? Number(parsed.rating) : null,
      rws: parsed.rws != null ? Number(parsed.rws) : null,
      kpr: parsed.kpr != null ? Number(parsed.kpr) : null,
      surviving: parsed.surviving != null ? Number(parsed.surviving) : null,
      kast: parsed.kast != null ? Number(parsed.kast) : null,
      impact: parsed.impact != null ? Number(parsed.impact) : null,
      hs: parsed.hs != null ? Number(parsed.hs) : null,
      kd: parsed.kd != null ? Number(parsed.kd) : null,
      apr: parsed.apr != null ? Number(parsed.apr) : null,
      fkr: parsed.fkr != null ? Number(parsed.fkr) : null
    };
    if (raw.surviving != null && raw.surviving > 1) raw.surviving = Math.round(raw.surviving) / 100;
    var ext = {};
    if (parsed.ext && typeof parsed.ext === 'object') Object.keys(parsed.ext).forEach(function (k) { if (parsed.ext[k] != null) ext[k] = parsed.ext[k]; });
    ['kpr', 'surviving', 'impact'].forEach(function (k) { if (raw[k] != null) ext[k] = raw[k]; });
    var matches = parsed.matches != null ? Number(parsed.matches) : null;
    if (raw.kd == null && ext.avgKill && ext.avgDeath) raw.kd = Math.round(ext.avgKill / ext.avgDeath * 100) / 100;
    if (raw.surviving == null) { var ds = deriveSurviving(raw, ext); if (ds != null) raw.surviving = ds; }
    if (raw.apr == null && ext.avgAssist != null && ext.avgKill && raw.kpr) { var rds = Number(ext.avgKill) / Number(raw.kpr); if (rds > 0) raw.apr = Math.round(Number(ext.avgAssist) / rds * 100) / 100; }
    if (raw.multi == null) { var mc = multiFromExt(ext, matches, raw.kpr); if (mc != null) raw.multi = mc; }
    var seasonStr = (parsed.season || '').trim();
    var si = parseSeason(seasonStr);
    if (seasonStr) {
      ext.season = seasonStr + (ext.mode ? ' · ' + ext.mode : '');
      if (si.year) ext.year = si.year;
      if (si.code) ext.seasonCode = si.code;
    } else if (ext.season) {
      var pss = parseSeason(ext.season);
      if (pss.year && ext.year == null) ext.year = pss.year;
      if (pss.code && !ext.seasonCode) ext.seasonCode = pss.code;
    }
    var gradeV = parsed.grade || parsed.level || ext.grade || null;
    if (gradeV) ext.grade = String(gradeV).toUpperCase();
    return {
      id: 'loc:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name, source: '截图识别', updated: new Date().toISOString(),
      matches: matches, winRate: parsed.winRate != null ? Number(parsed.winRate) : null,
      raw: raw, recent: [], note: '', local: true, ext: ext, owner: state.me, elo: gradeV ? { level: String(gradeV).toUpperCase(), value: null } : null
    };
  }
  function isDupProfile(p) {
    var nk = String(p.name || '').trim().toLowerCase(), bk = seasonBucketOf(p).key, sg = rawSig(p.raw);
    return state.local.concat(state.cloud || [], state.server, state.demo).some(function (q) {
      if (!q) return false;
      return String(q.name || '').trim().toLowerCase() === nk && seasonBucketOf(q).key === bk && rawSig(q.raw) === sg;
    });
  }
  function runOcrBatch(files) {
    if (state.ocrBusy || !files || !files.length) return;
    if (!state.me) {
      toast('批量导入前先登录 / 注册账号（右上角账号）');
      closeModal(); openAccountModal('login');
      return;
    }
    state.ocrBusy = true;
    var imgs = [];
    for (var i = 0; i < files.length; i++) if (files[i] && /^image\//.test(files[i].type || '')) imgs.push(files[i]);
    $('ocrPreview').hidden = true;
    $('ocrBar').hidden = false; $('ocrBarFill').style.width = '0%';
    $('ocrOut').hidden = false; $('ocrText').textContent = '准备批量识别…';
    state.pendingPhotoHash = null;
    var lines = [], saved = 0, dup = 0, fail = 0, seenHash = {}, lastSavedId = null;
    var workerRef = null;
    var chain = ensureOcrWorker().then(function (w) { workerRef = w; });
    imgs.forEach(function (f, idx) {
      chain = chain.then(function () {
        var label = '第 ' + (idx + 1) + '/' + imgs.length + ' 张';
        $('ocrStatus').textContent = label + '：读取中…';
        $('ocrBarFill').style.width = Math.round(idx / imgs.length * 100) + '%';
        return fileHash(f).then(function (h) {
          var hasLocal = state.local.some(function (q) { return q.owner === state.me; });
          if (h && hasLocal && (seenHash[h] || (state.photoHashes || []).indexOf(h) >= 0)) {
            dup++; lines.push('＝ ' + label + '：重复照片，已跳过（不算数）'); return;
          }
          if (h) seenHash[h] = 1;
          $('ocrStatus').textContent = label + '：识别中…';
          return recognizeOne(workerRef, f, function (st) { $('ocrStatus').textContent = label + '：' + st; }).then(function (rr) {
            var parsed = rr.parsed || {};
            var nm = String(parsed.name || '').trim() || (meAccount() ? meAccount().name : '');
            var valid = AXES.filter(function (a) { return parsed[a.key] != null; }).length;
            if (!nm || valid < 3) {
              fail++;
              lines.push('✗ ' + label + '：' + (!nm ? '没认出昵称' : '只认出 ' + valid + ' 维数据（至少 3 维）') + '，跳过');
              return;
            }
            var p = buildBatchProfile(parsed, nm);
            if (!is2026(p)) {
              fail++;
              lines.push('✗ ' + label + '：' + nm + ' 不是 2024 年及以后的赛季（' + seasonBucketOf(p).label + '），已跳过');
              return;
            }
            var bk = seasonBucketOf(p);
            if (isDupProfile(p)) {
              dup++; lines.push('＝ ' + label + '：' + nm + '（' + bk.label + '）数据和已有档案一样，重复不算，已跳过');
              if (h) notePhotoHash(h);
              return;
            }
            state.local.push(p);
            if (h) notePhotoHash(h);
            lastSavedId = p.id;
            saved++;
            lines.push('✓ ' + label + '：' + nm + '（' + bk.label + '）Rating ' + (p.raw.rating != null ? Number(p.raw.rating).toFixed(2) : '—') + ' → 已保存');
          });
        }).catch(function (err) { fail++; lines.push('✗ ' + label + '：识别失败（' + ((err && err.message) || err) + '）'); })
          .then(function () {
            $('ocrText').textContent = lines.join('\n');
            $('ocrStatus').textContent = '批量识别中… ' + (idx + 1) + '/' + imgs.length;
            $('ocrBarFill').style.width = Math.round((idx + 1) / imgs.length * 100) + '%';
          });
      });
    });
    chain.then(function () {
      if (lastSavedId) { state.activeId = lastSavedId; state.compareId = null; state.boardSeason = null; }
      saveLS(); renderAll();
      if (cloudOnline()) cloudSyncNow();
      $('ocrStatus').textContent = '批量完成：保存 ' + saved + ' 条 · 重复跳过 ' + dup + ' 张 · 失败 ' + fail + ' 张';
      $('ocrText').textContent = lines.join('\n');
      toast('批量完成：保存 ' + saved + ' 条，重复跳过 ' + dup + ' 张' + (fail ? '，失败 ' + fail + ' 张' : ''));
    }).catch(function (err) {
      $('ocrStatus').textContent = '批量识别出错：' + ((err && err.message) || err);
    }).then(function () { state.ocrBusy = false; });
  }
  function handleOcrFiles(files) {
    var arr = [];
    if (files) for (var i = 0; i < files.length; i++) { if (files[i] && /^image\//.test(files[i].type || '')) arr.push(files[i]); }
    if (!arr.length) return;
    if (arr.length === 1) runOcr(arr[0]); else runOcrBatch(arr);
  }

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
      p.owner = state.me || null;
      var valid = AXES.filter(function (a) { return p.raw[a.key] != null; }).length;
      if (valid < 3) throw new Error('六维不足 3 项');
      if (!is2026(p)) throw new Error('只接受 2024 年及以后的档案（赛季写成 2024 S1 / 2025 S4 / 2026 S5 这种格式）');
      p.updated = new Date().toISOString();
      state.local.push(p); state.activeId = p.id; state.compareId = null;
      saveLS(); closeModal(); renderAll();
      toast('已导入「' + p.name + '」' + (cloudOnline() ? '' : '（已存本机 · 登录后自动上云）'));
      if (cloudOnline()) cloudPersistProfile(p);
    } catch (e) { toast('JSON 不对：' + (e.message || e)); }
  }

  // ---------- 初始化 ----------
  function bind() {
    $('btnImport').addEventListener('click', function () { openModal('ocr'); });
    $('btnModalClose').addEventListener('click', closeModal);
    $('modal').addEventListener('click', function (e) { if (e.target && e.target.getAttribute('data-close')) closeModal(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if (!$('modal').hidden) closeModal(); if ($('accModal') && !$('accModal').hidden) closeAccountModal(); } });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) { t.addEventListener('click', function () { switchTab(t.getAttribute('data-tab')); }); });
    // 账号
    $('btnAccount').addEventListener('click', function () { openAccountModal(); });
    $('btnAccClose').addEventListener('click', closeAccountModal);
    $('accModal').addEventListener('click', function (e) { if (e.target && e.target.getAttribute('data-close-acc')) closeAccountModal(); });
    Array.prototype.forEach.call($('accModal').querySelectorAll('[data-acctab]'), function (t) {
      t.addEventListener('click', function () { state.accTab = t.getAttribute('data-acctab'); renderAccountModal(); });
    });
    function accSubmit() {
      var nm = $('accName').value.trim(), ps = $('accPass').value;
      var wasReg = state.accTab === 'reg';
      var btn = $('btnAccSubmit'); if (btn.disabled) return;
      $('accErr').textContent = ''; btn.disabled = true; btn.textContent = '请稍候…';
      var req;
      try { req = wasReg ? registerAcc(nm, ps) : loginAcc(nm, ps); } catch (e) { req = Promise.reject(e); }
      req.then(function () {
        btn.disabled = false; btn.textContent = wasReg ? '注册并登录' : '登录';
        closeAccountModal(); renderAll();
        toast(wasReg ? ('注册成功，欢迎 ' + nm) : ('已登录：' + nm));
        // 如果之前是点了保存被拦下来登录的，把表单草稿还回去
        if (state.pendingDraft) {
          var dr = state.pendingDraft; state.pendingDraft = null;
          openModal('manual');
          Object.keys(dr.fields || {}).forEach(function (id) { if ($(id)) $(id).value = dr.fields[id]; });
          state.pendingExt = dr.ext || null;
          state.editingId = dr.editingId || null;
          if (state.editingId) { var ep = getProfile(state.editingId); if (ep) { $('modalTitle').textContent = '编辑档案 · ' + ep.name; $('btnFormSave').textContent = '保存修改'; } }
          toast('账号好了，核对下数据再点保存');
        }
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = wasReg ? '注册并登录' : '登录';
        $('accErr').textContent = cloudErrText(err);
      });
    }
    $('btnAccSubmit').addEventListener('click', accSubmit);
    $('accPass').addEventListener('keydown', function (e) { if (e.key === 'Enter') accSubmit(); });
    $('btnAccLogout').addEventListener('click', function () { logoutAcc(); state.accTab = 'login'; renderAll(); renderAccountModal(); toast('已退出登录（档案在云端，重新登录就回来）'); });
    $('btnAccRename').addEventListener('click', function () {
      var a = meAccount(); if (!a) return;
      var nm = (window.prompt('新的昵称（2~16 字）', a.name) || '').trim();
      if (!nm || nm === a.name) return;
      if (nm.length < 2) { toast('昵称至少 2 个字'); return; }
      cloudRpc('csr_rename', { p_token: state.token, p_name: nm }).then(function (res) {
        var old = a.name;
        if (res && res.account) state.account = res.account;
        state.me = state.account.id;
        state.local.forEach(function (q) { if (q.owner === state.me && q.name === old) q.name = nm; });
        state.cloud.forEach(function (q) { if (q.ownerName === old) q.ownerName = nm; });
        saveLS(); renderAll(); renderAccountModal(); toast('昵称已改为 ' + nm);
      }).catch(function (err) { toast(cloudErrText(err)); });
    });
    $('btnAccPwd').addEventListener('click', function () {
      var a = meAccount(); if (!a) return;
      var np = window.prompt('新的口令（至少 4 位）', '');
      if (np == null) return;
      if (String(np).length < 4) { toast('口令至少 4 位'); return; }
      cloudRpc('csr_change_pass', { p_token: state.token, p_new: String(np) }).then(function () { toast('口令已修改'); }, function (err) { toast(cloudErrText(err)); });
    });
    $('btnAccDel').addEventListener('click', function () {
      var a = meAccount(); if (!a) return;
      var n = myProfiles().filter(function (q) { return q.cloudId; }).length;
      if (!window.confirm('删除账号「' + a.name + '」会同时删除它名下的 ' + n + ' 条云端档案（含照片），确定吗？')) return;
      cloudRpc('csr_delete_account', { p_token: state.token }).then(function () {
        var uid = state.me;
        state.local.forEach(function (q) { if (q.owner === uid && state.photos && state.photos[q.id]) delete state.photos[q.id]; });
        state.local = state.local.filter(function (q) { return q.owner !== uid; });
        state.cloud.forEach(function (q) { if (q.owner === uid && state.photos && state.photos[q.id]) delete state.photos[q.id]; });
        state.cloud = state.cloud.filter(function (q) { return q.owner !== uid; });
        saveCloudToken(null); state.account = null; state.me = null; state.accTab = 'reg';
        savePhotos(); saveLS();
        if (!getProfile(state.activeId)) state.activeId = allProfiles().length ? allProfiles()[0].id : null;
        closeAccountModal(); renderAll(); toast('账号已删除');
      }).catch(function (err) { toast(cloudErrText(err)); });
    });
    $('btnAccWipe').addEventListener('click', wipeLocalAll);
    $('btnEditProf').addEventListener('click', function () { editProfile(state.activeId); });
    $('btnDelProf').addEventListener('click', function () { delProfile(state.activeId); });
    $('cmpSel').addEventListener('change', function () { state.compareId = this.value || null; saveLS(); renderAll(); });
    $('btnShare').addEventListener('click', exportShare);
    if ($('btnCopyText')) $('btnCopyText').addEventListener('click', copyShareText);
    if ($('profSearch')) $('profSearch').addEventListener('input', function () { state.search = this.value; renderList(); });
    Array.prototype.forEach.call(document.querySelectorAll('.seas-btn'), function (b) {
      b.addEventListener('click', function () {
        $('fSeason').value = b.getAttribute('data-season');
        Array.prototype.forEach.call(document.querySelectorAll('.seas-btn'), function (x) { x.classList.toggle('on', x === b); });
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#dcMode .segbtn'), function (b) {
      b.addEventListener('click', function () {
        var m = b.getAttribute('data-mode') || 'season';
        if (state.mode === m) return;
        state.mode = m;
        Array.prototype.forEach.call(document.querySelectorAll('#dcMode .segbtn'), function (x) { x.classList.toggle('on', x.getAttribute('data-mode') === m); });
        renderDataCard();
      });
    });
    $('btnPhoto').addEventListener('click', function () { $('photoFile').click(); });
    $('photoFile').addEventListener('change', function () { setPhotoFromFile(this.files && this.files[0]); this.value = ''; });
    $('profForm').addEventListener('submit', onSave);
    $('btnFormReset').addEventListener('click', function () { resetForm(); toast('已清空表单'); });
    $('btnPickImg').addEventListener('click', function () { $('ocrFile').click(); });
    $('ocrFile').addEventListener('change', function () { handleOcrFiles(this.files); this.value = ''; });
    $('dropZone').addEventListener('dragover', function (e) { e.preventDefault(); this.classList.add('drag'); });
    $('dropZone').addEventListener('dragleave', function () { this.classList.remove('drag'); });
    $('dropZone').addEventListener('drop', function (e) { e.preventDefault(); this.classList.remove('drag'); handleOcrFiles(e.dataTransfer && e.dataTransfer.files); });
    document.addEventListener('paste', function (e) {
      if ($('modal').hidden || $('pane-ocr').hidden) return;
      var items = (e.clipboardData && e.clipboardData.items) || [], pf = [];
      for (var i = 0; i < items.length; i++) { if (items[i].type && items[i].type.indexOf('image') === 0) { var f = items[i].getAsFile(); if (f) pf.push(f); } }
      if (pf.length) { e.preventDefault(); handleOcrFiles(pf); toast(pf.length > 1 ? ('已粘贴 ' + pf.length + ' 张截图，开始识别…') : '已粘贴截图，开始识别…'); }
    });
    $('btnOcrToForm').addEventListener('click', function () {
      if (!state.ocrParsed) { toast('先识别一张截图'); return; }
      var f = {}, n = 0;
      ['adr', 'rating', 'rws', 'kpr', 'surviving', 'impact', 'kast', 'hs', 'kd', 'apr', 'fkr', 'winRate', 'matches', 'name', 'season'].forEach(function (k) {
        if (state.ocrParsed[k] != null) { f[k] = state.ocrParsed[k]; n++; }
      });
      if (state.ocrParsed.grade) { f.level = state.ocrParsed.grade; n++; }
      state.pendingExt = (state.ocrParsed.ext && typeof state.ocrParsed.ext === 'object') ? state.ocrParsed.ext : null;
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

  var DATA_EPOCH = 'reset-v23';
  function resetDataOnce() {
    try {
      if (localStorage.getItem('csradar.epoch') === DATA_EPOCH) return;
      localStorage.removeItem(LS_KEY);
      localStorage.removeItem(PHOTO_KEY);
      localStorage.removeItem('csradar.photoHash.v1');
      localStorage.setItem('csradar.epoch', DATA_EPOCH);
    } catch (e) {}
  }
  function init() {
    resetDataOnce();
    bind();
    renderBench();
    loadLS();
    loadCloudToken();
    if (!state.token) state.local = state.local.filter(function (p) { return p && !p.cloudId; });
    loadPhotos();
    purgeNon2026();
    loadRemote().then(function () {
      purgeNon2026();
      renderAll();
      if (state.token) cloudLoad();
      // 首次没有数据时自动打开导入弹窗？不打扰，保持安静
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // 暴露给测试
  window.CSRadar = { cloudRpc: cloudRpc, cloudLoad: cloudLoad, cloudSyncNow: cloudSyncNow, cloudOnline: cloudOnline, isAdmin: isAdmin, AXES: AXES, hltvRatingOf: hltvRatingOf, ratingPartsOf: ratingPartsOf, tierOfLevel: tierOfLevel, tierOfProfile: tierOfProfile, purgeNon2026: purgeNon2026, is2026: is2026, parseOcr: parseOcr, state: state, score: score, buildDataCardSvg: buildDataCardSvg, buildAnnualCardSvg: buildAnnualCardSvg, parseSeason: parseSeason, seasonInfo: seasonInfo, annualOf: annualOf, multiFromExt: multiFromExt, boardOf: boardOf, boardRowsOf: boardRowsOf, allBoardRows: allBoardRows, compositeOf: compositeOf, meAccount: meAccount, isMine: isMine, registerAcc: registerAcc, loginAcc: loginAcc, logoutAcc: logoutAcc, delProfile: delProfile, editProfile: editProfile, wipeLocalAll: wipeLocalAll };
})();