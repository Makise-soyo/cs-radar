# CS 雷达 · CS2 六维数据雷达

一个独立的静态小站：把 5E（自动拉取）或截图 / 手填的个人数据，做成一张**选手数据图卡片**（左六维雷达 + 环绕数值，右 ID / 段位排名，16:9 暗红电竞风），支持两人叠加对比、导出 1600×900 PNG，朋友打开就能自己用。

- 线上：**https://makise-soyo.github.io/cs-radar/**
- 仓库：https://github.com/Makise-soyo/cs-radar

## 能做什么

- **数据图卡片**（首屏主视觉）：仿 B 站 CS「数据图」视频的选手卡片形式——左边六边形雷达，六个维度各带大号数值环绕四周（火力 ADR / 枪法 爆头率 / 效率 Rating / 拼枪 K/D / 团队 助攻·回合 / 关键 RWS）；底部一条 IMPACT 回合影响条；右上是 ID 和赛季，中间是段位徽章（可换成自己的照片），右下是排名大字和胜率场次；最底一条数据条（K/D、KAST、KPR、存活率、场均、狙杀、首杀、残局、多杀 3/4/5）。
- **对比**：右上角「对比」选另一个人，两条雷达叠加显示（金 = 当前，青色虚线 = 对比）
- **导出数据图**：一键导出 1600×900 的 PNG 卡片，直接发开黑群
- **换照片**：卡片右侧可放一张自己的照片（只存浏览器本地，不上传）
- **3 种导入方式**
  1. **5E 自动**（推荐）：仓库 `players.json` 里填 5E uuid，GitHub Actions 每天定时拉最近对局算好写进 `data/`，页面自动出现「5E 自动」档案，含最近 10 场对局列表、KAST、首杀率、段位、胜率
  2. **截图识别**：上传 / Ctrl+V 粘贴一张 5E 或完美的个人数据截图，页面内离线 OCR（tesseract.js，本地资源、图片不上传）自动填表，核对后保存
  - 另：内置了一条「我」的 5E 档案（2025 S4 优先排位：Rating 1.17、ADR 92.4、RWS 12.04、KPR 0.84、IMPACT 1.09、存活率 0.32、K/D 1.22、爆头率 51%、KAST 69%、排名 6W+ 等，来自截图导入），在 `data/demo.json` 里可直接改
  3. **手动填写**：直接填 ADR / 爆头率 / Rating / K/D / 助攻回合 / RWS（最少 3 项就能成图）
- **朋友也能用**
  - 截图 / 手填在任何人浏览器里都能直接生成（数据存本机）
  - JSON 互相传：把档案 JSON 复制发给朋友，对方在「JSON 导入导出」里粘贴导入，就能和你叠加对比
  - 想让朋友也有「5E 自动」：让他点页面右上角「申请收录 5E」提 Issue，或把他的 uuid 加到 `players.json`，同一份数组里可以放很多人

## 六维刻度（固定基准）

| 维度 | 指标 | 0 分 | 100 分 |
|---|---|---|---|
| 火力 | ADR（场均伤害） | 35 | 105 |
| 枪法 | 爆头率 HS% | 15% | 65% |
| 效率 | Rating | 0.50 | 1.50 |
| 拼枪 | K/D | 0.40 | 1.60 |
| 团队 | 助攻 / 回合 | 0.05 | 0.30 |
| 关键 | RWS | 3 | 15 |

分数 =（数值 − 0 分线）÷（100 分线 − 0 分线）× 100，超出按 0 / 100 封顶。刻度是固定基准，只适合自己纵向看变化和朋友间娱乐对比。

数据图里多出来的那些字段放在档案的 `ext` 里（都可缺省）：`season` 赛季、`rank` 排名、`roleMain` / `role` 角色定位、`grade` 段位字母、`kpr` / `impact` / `surviving`、`avgKill` / `avgDeath` / `avgAssist`、`awp` / `firstKill` / `clutch`、`mk3` / `mk4` / `mk5`。

## 配置 5E 自动拉取

1. 打开 5E 网页版 `https://www.5eplay.com/`，登录后进自己的个人战绩页，按 F12 看 Network：
   - 找 `gate.5eplay.com` 的请求，参数里的 `uuid`（36 位，形如 `00000000-0000-4000-8000-000000000000`）就是你账号的 uuid；
   - 请求头 `Authorization: Bearer xxxxx` 里的那一串是 token（没有的话脚本会只带 uuid 试一次）。
2. 把 uuid 填进仓库根目录 `players.json`（`label` 是显示的名字，可以一项一人）：
   ```json
   [{ "label": "阿伟", "uuid": "你的-uuid-36位" }]
   ```
3. token 放进仓库 Secrets：`Settings → Secrets and variables → Actions → New repository secret`，名字 **`FIVE_E_TOKEN`**。不提交、不进页面、只在 Actions 里用。
4. 到 `Actions → fetch-5e → Run workflow` 手动跑一次（之后每天北京时间 06:00 自动跑）。跑完 `data/index.json` 和 `data/players/*.json` 会更新并自动重新部署。

可调环境变量（写在 `fetch.yml` 的 env 里或本地跑时设）：`FIVE_E_DAYS=60`（往前拉多少天）、`FIVE_E_MAX_MATCHES=30`、`FIVE_E_DETAIL=10`（拉前多少场详情补 KAST / 首杀，0 = 不拉）。

> 说明：5E 没有公开的官方开放 API，脚本用的是网页版 5E 竞技场同一套网关接口（`gate.5eplay.com/crane/http/api/data`，开源项目 `5E_Play_CS-GO` 同款）。token 会过期、接口字段可能变：脚本写得很宽容（缺字段就留空 / 保留上一次的旧数据），Actions 日志里会打印每一维的结果，出问题看日志就行。

## 本地跑

```bash
# 起静态服务（站点是纯静态的，没有构建步骤）
python3 -m http.server 8765
# 打开 http://127.0.0.1:8765/

# 5E 拉取脚本的离线单测（不联网）
python3 scripts/test_fetch_5e.py

# 本地试拉（先配好 players.json，token 可选）
FIVE_E_TOKEN=xxx python3 scripts/fetch_5e.py
```

## 目录

```
index.html                 页面（唯一入口）
assets/style.css           样式
assets/app.js              全部逻辑（数据图 SVG / 对比 / 导出 PNG / 换照片 / OCR / 本地存储）
assets/vendor/tesseract/   离线 OCR：tesseract.js + 核心 + eng / chi_sim 语言包（仅点「截图识别」时才加载）
data/demo.json             内置档案：我的 5E 数据（demo:false）+ 两条示例（没有真实 5E 自动数据时展示）
data/index.json            5E 自动档案的索引（由脚本生成）
data/players/<slug>.json   5E 自动档案（由脚本生成 / 覆盖）
players.json               5E 自动拉取名单（uuid 填这里）
scripts/fetch_5e.py        5E 拉取 + 聚合脚本
scripts/test_fetch_5e.py   脚本的离线单测
.github/workflows/pages.yml   推到 main → 同步 gh-pages 分支（Pages 发布源）
.github/workflows/fetch.yml   每天定时拉 5E → 提交 data → 同步 gh-pages
.github/workflows/ingest.yml  从 CDN tar 包整包同步（维护用）
```

## 部署说明（不用改）

- Pages 的发布源是 **`gh-pages` 分支 / root**（「Deploy from a branch」），`pages.yml` 在每次 push main 后强制把 main 同步过去，大约 1 分钟内生效。
- 请不要在 `Settings → Pages` 里把 Source 改成「GitHub Actions」——那样推分支不会发布（`GITHUB_TOKEN` 也无权自动开启 Pages 站点）。
- `fetch.yml` 每天北京时间 06:00 跑一次（也可在 Actions 里手动 Run workflow）；没配 `players.json` 或是没设 `FIVE_E_TOKEN` 时安全跳过，不会报红。

## 隐私与限制

- 5E token 只放在 GitHub Actions Secrets，页面和仓库里没有；截图识别在本机浏览器里跑，图片不上传。
- 5E 接口是非官方的，随时可能变；失效时页面仍可用截图 / 手动 / JSON。
- OCR 对英文字段（ADR / HS% / Rating / K/D / KAST / RWS）识别最稳，中文标签（首杀率、胜率、场次）偶尔会认歪，识别完请核对一下再保存。
- 完美平台还没有做自动拉取（它的接口带签名、需要抓包）；目前用截图识别 / 手动填，后续有稳定接口再补。
- 雷达是固定刻度折算，不是官方评分，图一乐。