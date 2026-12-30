#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fetch_5e.py 的离线单测：不联网，用样例 JSON 验证字段解析与聚合。运行：python3 scripts/test_fetch_5e.py"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fetch_5e as F  # noqa: E402

FAILS = []


def chk(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else " :: %s" % detail))
    if not cond:
        FAILS.append(name)


SAMPLE_LIST = [
    {"match_id": "m1", "map": "Mirage", "is_win": True, "start_time": 1798500000, "kill": 22, "death": 15, "assist": 5,
     "round_total": 24, "adr": "92.4", "per_headshot": "0.52", "rating": "1.24", "rating2": "1.30", "rws": "11.6",
     "change_elo": 18, "level_info": {"level_name": "A+", "origin_elo": 2120}},
    {"match_id": "m2", "map": "Inferno", "is_win": False, "start_time": 1798400000, "kill": 14, "death": 18, "assist": 3,
     "round_total": 26, "adr": "70.2", "per_headshot": "44", "rating": "0.88", "rws": "8.2", "change_elo": -15,
     "level_info": {"level_name": "A+", "origin_elo": 2135}},
    {"match_id": "m3", "map": "Nuke", "is_win": True, "start_time": 1798300000, "kill": 19, "death": 12, "assist": 6,
     "round_total": 20, "adr": "85.0", "per_headshot": "0.48", "rating": "1.15", "rws": "10.4", "change_elo": 16,
     "level_info": {"level_name": "A+", "origin_elo": 2119}},
]
SAMPLE_DETAIL = {"data": {"main": {"round_total": 24}, "group_1": [
    {"user_info": {"user_data": {"uid": "u-1", "nickname": "阿伟"}}, "fight": {"kast": "74.5", "first_kill": 4, "first_death": 2}, "round_total": 24},
    {"user_info": {"user_data": {"uid": "u-2", "nickname": "别人"}}, "fight": {"kast": "50", "first_kill": 0}},
], "group_2": []}}


def main():
    rows = [F.extract_row(x) for x in SAMPLE_LIST]
    chk("列表行解析：map/胜负/时间", rows[0]["map"] == "Mirage" and rows[0]["win"] is True and rows[0]["t"] == 1798500000, rows[0])
    chk("爆头率 0.52 → 52%", abs(rows[0]["hs"] - 52.0) < 1e-6, rows[0]["hs"])
    chk("爆头率 44 保持 44", abs(rows[1]["hs"] - 44.0) < 1e-6, rows[1]["hs"])
    chk("ELO = origin + change", rows[0]["elo"] == 2138 and rows[1]["elo"] == 2120, (rows[0]["elo"], rows[1]["elo"]))
    chk("等级名", rows[0]["level"] == "A+", rows[0]["level"])

    d = F.extract_detail_player(SAMPLE_DETAIL, "u-1")
    chk("详情里按 uuid 找到玩家", d is not None and d["kast"] == 74.5 and d["first_kill"] == 4 and d["first_death"] == 2, d)
    chk("详情里不会误取别人", F.extract_detail_player(SAMPLE_DETAIL, "u-2")["kast"] == 50.0)
    chk("找不到返回 None", F.extract_detail_player(SAMPLE_DETAIL, "u-x") is None)

    agg = F.aggregate(rows, {"m1": d}, nickname="阿伟")
    raw = agg["raw"]
    chk("场次/胜率", agg["matches"] == 3 and agg["wins"] == 2 and abs(agg["winRate"] - 66.7) < 0.01, agg)
    chk("ADR 均值", abs(raw["adr"] - round((92.4 + 70.2 + 85.0) / 3, 1)) < 1e-6, raw["adr"])
    chk("Rating 均值（优先 rating 字段）", abs(raw["rating"] - round((1.24 + 0.88 + 1.15) / 3, 2)) < 1e-6, raw["rating"])
    chk("K/D = 总击杀/总死亡", abs(raw["kd"] - round(55 / 45, 2)) < 1e-6, raw["kd"])
    chk("助攻/回合", abs(raw["apr"] - round(14 / 70, 2)) < 1e-6, raw["apr"])
    chk("RWS 均值", abs(raw["rws"] - round((11.6 + 8.2 + 10.4) / 3, 1)) < 1e-6, raw["rws"])
    chk("KAST 来自详情", raw["kast"] == 74.5, raw["kast"])
    chk("首杀率 = 首杀/回合*100", abs(raw["fkr"] - round(4 / 24 * 100, 1)) < 1e-6, raw["fkr"])
    chk("最近对局 3 条且带 kd", len(agg["recent"]) == 3 and abs(agg["recent"][0]["kd"] - round(22 / 15, 2)) < 1e-6, agg["recent"][0])
    chk("ELO 取最近一场", agg["elo"] == {"level": "A+", "value": 2138}, agg["elo"])

    agg2 = F.aggregate(rows, {}, nickname="阿伟")
    chk("无详情时 kast/fkr 为 None 不报错", agg2["raw"]["kast"] is None and agg2["raw"]["fkr"] is None, agg2["raw"])
    chk("空列表返回 None", F.aggregate([], {}) is None)
    chk("api_error 识别失败响应", F.api_error({"code": 500, "success": False, "message": "user not found"}) is not None)
    chk("api_error 通过正常响应", F.api_error({"code": 0, "success": True, "data": []}) is None)
    print("\n==== %d 项，失败 %d ====" % (17 + 3, len(FAILS)))
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
