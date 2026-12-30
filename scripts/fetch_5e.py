#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CS 雷达 · 5E 数据拉取脚本（GitHub Actions 定时跑 / 本地手动跑）

流程：
  1. 读仓库根目录 players.json：[{"label": "阿伟", "uuid": "<5E uuid>"}]
  2. 用 5E 网关接口（gate.5eplay.com，网页版 5E 竞技场同一套接口）按 uuid 拉最近 N 场对局
  3. 需要时再拉前若干场详情补齐 KAST / 首杀
  4. 聚合成六维原始值，写 data/players/<slug>.json 和 data/index.json

凭据（可选，但通常需要）：
  环境变量 FIVE_E_TOKEN = 5E 登录令牌（Bearer）；不填就只带 uuid 试一次。
  没有任何玩家配置时脚本直接退出 0，不会让 Actions 变红。

可调环境变量：
  FIVE_E_DAYS=60        往前拉多少天
  FIVE_E_MAX_MATCHES=30 每人最多取多少场（按时间倒序）
  FIVE_E_DETAIL=10      取前多少场详情补 KAST / 首杀（0 = 不拉详情，更快）
  FIVE_E_TOKEN=...      5E Bearer token
  FIVE_E_API_BASE=...   接口根地址（调试用）
"""
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
PLAYERS_DIR = os.path.join(DATA_DIR, "players")
CONFIG_PATH = os.path.join(ROOT, "players.json")
API_BASE = os.environ.get("FIVE_E_API_BASE", "https://gate.5eplay.com/crane/http/api/data").rstrip("/")
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- 基础工具
def to_float(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace("%", "").replace(",", "")
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def to_int(v):
    f = to_float(v)
    return int(f) if f is not None else None


def deep_get(d, keys, depth=2):
    """在 dict（含一层嵌套 dict）里按候选 key 找值。"""
    if not isinstance(d, dict):
        return None
    for k in keys:
        if k in d and d[k] not in (None, ""):
            return d[k]
    if depth > 0:
        for v in d.values():
            if isinstance(v, dict):
                got = deep_get(v, keys, depth - 1)
                if got not in (None, ""):
                    return got
    return None


def pct(v):
    """把 0.46 / 46 / '46%' 统一成 46.0"""
    f = to_float(v)
    if f is None:
        return None
    if 0 < f <= 1.0:
        f *= 100.0
    return f


def make_slug(uuid):
    return "p" + hashlib.sha1(uuid.encode("utf-8")).hexdigest()[:10]


# ---------------------------------------------------------------- HTTP
def api_get(endpoint, params, token=None, timeout=25, retries=2):
    url = API_BASE + "/" + endpoint.lstrip("/")
    if params:
        url += "?" + urllib.parse.urlencode(params)
    headers = {"User-Agent": UA, "Referer": "https://view-arena.5eplay.com/", "Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token.strip()
    last = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read().decode("utf-8", "replace")
            return json.loads(body)
        except Exception as e:  # noqa: BLE001
            last = e
            if attempt < retries:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError("5E 请求失败 %s: %s" % (endpoint, last))


def api_error(resp):
    if not isinstance(resp, dict):
        return "响应不是 JSON 对象"
    if resp.get("success") is False or (resp.get("code") not in (0, 200, None)):
        return "%s (code=%s)" % (resp.get("message") or resp.get("errorMessage") or "接口报错", resp.get("code"))
    return None


# ---------------------------------------------------------------- 解析（纯函数，方便单测）
def extract_row(item):
    """把 match/list 里的单行转成统一结构；字段缺失时返回 None 字段。"""
    if not isinstance(item, dict):
        return None
    main = item.get("main") if isinstance(item.get("main"), dict) else {}
    src = dict(item)
    if main:
        src.update({k: v for k, v in main.items() if k not in src or src[k] in (None, "")})
    lvl = item.get("level_info") if isinstance(item.get("level_info"), dict) else {}
    win = src.get("is_win")
    if win is None:
        win = src.get("win")
    kill = to_int(deep_get(src, ["kill", "kills", "total_kill"]))
    death = to_int(deep_get(src, ["death", "deaths", "total_death"]))
    assist = to_int(deep_get(src, ["assist", "assists", "total_assist"]))
    rounds = to_int(deep_get(src, ["round_total", "rounds", "total_round"]))
    change = to_float(src.get("change_elo"))
    origin = to_float(lvl.get("origin_elo") if lvl else None)
    elo = (origin + change) if (origin is not None and change is not None) else to_float(lvl.get("elo") if lvl else None)
    return {
        "match_id": str(src.get("match_id") or src.get("id") or ""),
        "map": src.get("map") or src.get("map_name") or "",
        "win": bool(win) if win is not None else None,
        "t": to_int(src.get("start_time") or src.get("end_time") or src.get("timestamp")),
        "kill": kill, "death": death, "assist": assist, "rounds": rounds,
        "adr": to_float(src.get("adr")),
        "hs": pct(src.get("per_headshot") if src.get("per_headshot") is not None else src.get("hs")),
        "rating": to_float(src.get("rating") if src.get("rating") is not None else src.get("rating2")),
        "rws": to_float(src.get("rws")),
        "elo_change": change, "elo": elo,
        "level": (lvl.get("level_name") if lvl else None) or src.get("level_name") or "",
    }


def extract_detail_player(detail, uuid, nickname=None):
    """从 match/{id} 详情里找出目标玩家的 KAST / 首杀等补充字段。"""
    data = detail.get("data") if isinstance(detail, dict) else None
    if not isinstance(data, dict):
        return None
    cands = []
    for g in ("group_1", "group_2"):
        arr = data.get(g)
        if isinstance(arr, list):
            cands.extend(arr)
    picked = None
    for p in cands:
        if not isinstance(p, dict):
            continue
        ud = {}
        ui = p.get("user_info")
        if isinstance(ui, dict):
            ud = ui.get("user_data") if isinstance(ui.get("user_data"), dict) else {}
        puid = str(ud.get("uid") or p.get("uid") or "")
        pnick = ud.get("nickname") or p.get("nickname") or ""
        if (uuid and puid == str(uuid)) or (nickname and pnick and pnick == nickname):
            picked = p
            break
    if picked is None:
        return None
    # 详情里的字段可能挂在 player 顶层或 fight / sts 子对象里，用 deep_get 兜底找
    kast = to_float(deep_get(picked, ["kast", "KAST"], depth=2))
    fk = to_int(deep_get(picked, ["first_kill", "first_kills", "firstkill"], depth=2))
    fd = to_int(deep_get(picked, ["first_death", "first_deaths", "firstdeath"], depth=2))
    rounds = to_int(deep_get(picked, ["round_total", "rounds"], depth=2))
    if rounds is None and isinstance(data.get("main"), dict):
        rounds = to_int(deep_get(data["main"], ["round_total", "rounds"], depth=1))
    return {"kast": kast, "first_kill": fk, "first_death": fd, "rounds": rounds}


def _avg(vals):
    vals = [v for v in vals if v is not None]
    return sum(vals) / len(vals) if vals else None


def aggregate(rows, details=None, nickname=None):
    """把若干场次原始行聚合成雷达数据。rows 已按时间倒序。details: {match_id: detail_player}"""
    details = details or {}
    rows = [r for r in rows if r]
    n = len(rows)
    if not n:
        return None

    def sumf(k):
        return sum(r[k] for r in rows if r.get(k) is not None)

    rounds_all = sumf("rounds")
    kd = None
    if sumf("death") > 0:
        kd = round(sumf("kill") / sumf("death"), 2)
    apr = round(sumf("assist") / rounds_all, 2) if rounds_all > 0 else None

    kast_vals, fk_sum, fk_rounds = [], 0, 0
    for r in rows:
        d = details.get(r.get("match_id") or "")
        if not d:
            continue
        if d.get("kast") is not None:
            kast_vals.append(d["kast"])
        rd = d.get("rounds") or r.get("rounds")
        if d.get("first_kill") is not None and rd:
            fk_sum += d["first_kill"]
            fk_rounds += rd

    raw = {
        "adr": round(_avg([r.get("adr") for r in rows]), 1) if _avg([r.get("adr") for r in rows]) is not None else None,
        "hs": round(_avg([r.get("hs") for r in rows]), 1) if _avg([r.get("hs") for r in rows]) is not None else None,
        "rating": round(_avg([r.get("rating") for r in rows]), 2) if _avg([r.get("rating") for r in rows]) is not None else None,
        "kd": kd,
        "apr": apr,
        "rws": round(_avg([r.get("rws") for r in rows]), 1) if _avg([r.get("rws") for r in rows]) is not None else None,
        "kast": round(_avg(kast_vals), 1) if kast_vals else None,
        "fkr": round(fk_sum / fk_rounds * 100, 1) if fk_rounds > 0 else None,
    }
    wins = sum(1 for r in rows if r.get("win") is True)
    decided = sum(1 for r in rows if r.get("win") is not None)
    latest = rows[0] if rows else {}
    elo = latest.get("elo")
    level = latest.get("level") or ""
    recent = []
    for r in rows[:10]:
        recent.append({
            "t": r.get("t"), "map": r.get("map") or "—", "win": bool(r.get("win")),
            "rating": r.get("rating"), "adr": r.get("adr"), "hs": r.get("hs"),
            "kill": r.get("kill"), "death": r.get("death"),
            "kd": (round(r["kill"] / r["death"], 2) if r.get("kill") is not None and r.get("death") else None),
            "elo_change": r.get("elo_change"),
        })
    out = {
        "name": nickname or "5E 玩家",
        "source": "5E",
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "matches": n,
        "wins": wins,
        "winRate": round(wins / decided * 100, 1) if decided else None,
        "raw": raw,
        "recent": recent,
        "elo": ({"level": level, "value": int(elo) if elo is not None else None} if (level or elo is not None) else None),
        "note": "",
    }
    return out


# ---------------------------------------------------------------- 拉取
def fetch_rows(uuid, token, days, max_matches):
    now = int(time.time())
    start = now - days * 86400
    rows, seen = [], set()
    page = 1
    while page <= 4 and len(rows) < max_matches:
        resp = api_get("match/list", {
            "match_type": -1, "page": page, "date": 0, "start_time": start, "end_time": now,
            "uuid": uuid, "limit": 30, "cs_type": 0,
        }, token)
        err = api_error(resp)
        if err:
            raise RuntimeError("match/list: " + err)
        data = resp.get("data") or []
        if not isinstance(data, list) or not data:
            break
        for it in data:
            row = extract_row(it)
            if not row or not row["match_id"] or row["match_id"] in seen:
                continue
            seen.add(row["match_id"])
            rows.append(row)
        if len(data) < 30:
            break
        page += 1
        time.sleep(1.0)
    rows.sort(key=lambda r: r.get("t") or 0, reverse=True)
    return rows[:max_matches]


def fetch_details(rows, uuid, token, n):
    out = {}
    if n <= 0:
        return out
    for r in rows[:n]:
        mid = r.get("match_id")
        if not mid:
            continue
        try:
            resp = api_get("match/" + urllib.parse.quote(str(mid)), None, token)
            if api_error(resp):
                continue
            d = extract_detail_player(resp, uuid)
            if d:
                out[mid] = d
        except Exception as e:  # noqa: BLE001
            log("  详情失败 %s: %s" % (mid, e))
        time.sleep(0.8)
    return out


def load_config():
    if not os.path.exists(CONFIG_PATH):
        return []
    try:
        arr = json.load(open(CONFIG_PATH, encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        log("players.json 解析失败:", e)
        return []
    out = []
    if isinstance(arr, list):
        for it in arr:
            if isinstance(it, dict) and (it.get("uuid") or it.get("steamid")):
                out.append(it)
    return out


def main():
    players = load_config()
    if not players:
        log("players.json 里还没有配置任何 5E 玩家（uuid 为空），跳过。")
        return 0
    token = (os.environ.get("FIVE_E_TOKEN") or "").strip() or None
    days = int(os.environ.get("FIVE_E_DAYS", "60"))
    max_matches = int(os.environ.get("FIVE_E_MAX_MATCHES", "30"))
    detail_n = int(os.environ.get("FIVE_E_DETAIL", "10"))
    os.makedirs(PLAYERS_DIR, exist_ok=True)

    index = []
    ok_any = False
    for i, cfg in enumerate(players):
        uuid = str(cfg.get("uuid") or "").strip()
        label = str(cfg.get("label") or cfg.get("name") or ("玩家%d" % (i + 1))).strip()
        slug = cfg.get("slug") or make_slug(uuid)
        out_path = os.path.join(PLAYERS_DIR, slug + ".json")
        log("== 拉取 %s (%s) ..." % (label, slug))
        try:
            rows = fetch_rows(uuid, token, int(cfg.get("days", days)), int(cfg.get("max_matches", max_matches)))
            if not rows:
                raise RuntimeError("接口返回 0 场对局（uuid 不对 / 没打够时间范围 / token 过期）")
            details = fetch_details(rows, uuid, token, int(cfg.get("detail", detail_n)))
            prof = aggregate(rows, details, nickname=label)
            if not prof or not any(prof["raw"].get(k) is not None for k in ("adr", "hs", "rating", "kd", "apr", "rws")):
                raise RuntimeError("聚合后六维全空（返回字段和预期不符）")
            prof["slug"] = slug
            with open(out_path, "w", encoding="utf-8") as f:
                json.dump(prof, f, ensure_ascii=False, indent=1)
            ok_any = True
            log("  OK：%d 场，ADR=%s HS=%s Rating=%s K/D=%s APR=%s RWS=%s KAST=%s 首杀率=%s" % (
                prof["matches"], prof["raw"].get("adr"), prof["raw"].get("hs"), prof["raw"].get("rating"),
                prof["raw"].get("kd"), prof["raw"].get("apr"), prof["raw"].get("rws"),
                prof["raw"].get("kast"), prof["raw"].get("fkr")))
        except Exception as e:  # noqa: BLE001
            log("  失败：%s" % e)
            if os.path.exists(out_path):
                log("  保留上一次的旧数据：%s" % out_path)
        # 汇总索引：优先本次结果，没有则用旧文件
        if os.path.exists(out_path):
            try:
                old = json.load(open(out_path, encoding="utf-8"))
                index.append({"slug": slug, "name": old.get("name") or label, "source": old.get("source") or "5E",
                              "updated": old.get("updated"), "matches": old.get("matches")})
            except Exception:  # noqa: BLE001
                pass

    if index:
        idx_path = os.path.join(DATA_DIR, "index.json")
        with open(idx_path, "w", encoding="utf-8") as f:
            json.dump({"updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "players": index}, f,
                      ensure_ascii=False, indent=1)
        log("写入 %s（%d 人）" % (idx_path, len(index)))
    if not ok_any and not index:
        log("本次没有拉到任何玩家数据（全部失败）。")
        return 1
    if not ok_any:
        log("警告：本次没有拉到新数据（全部失败），已保留旧数据；检查 FIVE_E_TOKEN 是否过期 / uuid 是否正确。")
    return 0


if __name__ == "__main__":
    sys.exit(main())