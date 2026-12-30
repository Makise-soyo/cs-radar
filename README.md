# CS 雷达 · CS2 六维数据雷达

一个独立的静态小站：把 5E（自动拉取）或截图 / 手填的个人数据，做成一张**选手数据图卡片**（左六维雷达 + 环绕数值，右 ID / 段位排名，16:9 暗红电竞风），支持两人叠加对比、导出 1600×900 PNG，朋友打开就能自己用。

- 线上：**https://makise-soyo.github.io/cs-radar/**
- 仓库：https://github.com/Makise-soyo/cs-radar

## 能做什么

- **数据图卡片**（首屏主视觉）：仿 B 站 CS「数据图」视频的选手卡片形式——左边六边形雷达照 BV1ChCRzQE4Q 视频的数据图来，顺时针从顶部：KPR（每回合击杀）/ Surviving（存活率）/ ADR（场均伤害）/ KAST（不白给率）/ Multi-kill（多杀回合 %）/ Rating，数值环绕四周；雷达下面那条横条是 **RWS**，**以 10 为起点**（高于 10 往右绿，低于 10 往左红，量程 5~15）；右上是 ID 和赛季，中间是段位徽章（可换成自己的照片），右下是排名大字和胜率场次；最底一条数据条（K/D、KAST、KPR、存活率、场均、狙杀、首杀、残局、多杀 3/4/5）。
- **单赛季 / 全年 切换**：数据图右上角分段按钮切「单赛季」和「全年」。全年图按年份把同名档案汇总——一年 5 个赛季（S1–S5），卡片上五个赛季胶囊标出每个赛季的 Rating（没录的显示 —），雷达和右侧大数字是已录赛季的平均 Rating，底部条是年度汇总（已录赛季数、总场次、平均 ADR/RWS/K/D/爆头率/KAST/KPR、最佳赛季）；卡片下方还有一张 S1–S5 明细表。全年模式导出的 PNG 也是年度图（文件名带「-2025全年」）
- **榜单**：页面下方「榜单」卡片把所有档案（5E 自动 + 本机导入 + 示例）按昵称合并后排名——同名多个赛季取各指标平均，综合分 = 六维各自按刻度折 0~100 后的平均（六维至少 3 项才进榜），并列显示 KPR / Surviving / ADR / KAST / Multi-kill / Rating / RWS 七项数值（RWS 只展示不计入综合分）、赛季标签、来源标签；OCR 截图识别会把这七项 + 附属数据（K/D、爆头率、助攻/回合、场次、胜率、赛季）一次全部自动填好，多杀回合与助攻/回合在截图没直接给时按 3/4/5 杀次数与场均数据自动推算；点榜单任意一行就切到那个人的数据图。同分时场次多的排前面
- **账号（每人一个，各管各的）**：右上角「登录 / 注册」用「昵称 + 口令（≥4 位）」注册一个账号，账号和口令只存在当前浏览器（口令只存散列）。登录后：· 新建 / 导入的档案自动记在你名下；· 自己的档案在数据图右上出现「编辑」「删除」按钮，改字段原地覆盖、删除要确认；· 账号面板里能改昵称、改口令、退出、删除账号（连带自己的档案）。别人的档案、5E 自动档案、示例档案动不了（越权调用会被拦下并提示）。未登录点保存会先弹注册，填好的表单草稿会保留，登录回来后自动还原。第一次注册的账号会认领本机此前没有主人的老档案。
- **对比**：右上角「对比」选另一个人，两条雷达叠加显示（金 = 当前，青色虚线 = 对比）；全年模式不叠加对比
- **导出数据图**：一键导出 1600×900 的 PNG 卡片，直接发开黑群
- **换照片**：卡片右侧可放一张自己的照片（只存浏览器本地，不上传）
- **3 种导入方式**
  1. **5E 自动**（推荐）：仓库 `players.json` 里填 5E uuid，GitHub Actions 每天定时拉最近对局算好写进 `data/`，页面自动出现「5E 自动」档案，含最近 10 场对局列表、KAST、首杀率、段位、胜率
  2. **截图识别**：上传 / Ctrl+V 粘贴一张 5E 或完美的个人数据截图，页面内离线 OCR（tesseract.js，本地资源、图片不上传）自动填表，核对后保存。除了六维数字，还会读：
     - **游戏昵称 / 游戏名称**：截图上有「昵称：xxx」「游戏名称：xxx」「游戏ID：xxx」这类字样时会填进「昵称」（没有这行就自己填，比如 5E App 战绩页只有数据没有昵称）；
     - **赛季**：如「2025 S4 赛季」会读成 `2025 S4` 填进表单的「赛季」，保存后就能看全年图；
     - 5E App 战绩页那套布局（同水平均值六格 + 下方数据格）会额外读出 KPR、IMPACT、存活率、场均 杀/死/助、狙杀/首杀/残局、多杀 3/4/5、排名（6W+）、角色定位，存到档案的 `ext` 里
  - 另：内置了一条「我」的 5E 档案（2025 S4 优先排位：Rating 1.17、ADR 92.4、RWS 12.04、KPR 0.84、IMPACT 1.09、存活率 0.32、K/D 1.22、爆头率 51%、KAST 69%、排名 6W+ 等，来自截图导入），在 `data/demo.json` 里可直接改
  3. **手动填写**：六维直接填 KPR / Surviving / ADR / KAST / Multi-kill / Rating（最少 3 项就能成图），RWS 单独一格（画在雷达下面那条横条，起点 10）；爆头率 / K/D / 助攻·回合 是选填附加项，进底部数据条。「赛季」填成 `2025 S4` 或 `2025 S4 优先排位` 这种格式即可参与全年汇总
- **朋友也能用**
  - 截图 / 手填在任何人浏览器里都能直接生成（数据存本机）
  - JSON 互相传：把档案 JSON 复制发给朋友，对方在「JSON 导入导出」里粘贴导入，就能和你叠加对比
  - 想让朋友也有「5E 自动」：让他点页面右上角「申请收录 5E」提 Issue，或把他的 uuid 加到 `players.json`，同一份数组里可以放很多人

## 六维刻度（固定基准）

| 位置（顺时针） | 指标 | 0 分 | 100 分 |
|---|---|---|---|
| 顶 | KPR（每回合击杀） | 0.40 | 1.10 |
| 右上 | Surviving（存活率 0~1） | 0.20 | 0.50 |
| 右下 | ADR（场均伤害） | 35 | 105 |
| 底 | KAST（不白给率 %） | 50 | 85 |
| 左下 | Multi-kill（多杀回合 %） | 2 | 14 |
| 左上 | Rating | 0.50 | 1.50 |

雷达下方横条 = **RWS**（起点 10，量程 5~15；10 对应中点，往右绿 = 高于 10，往左红 = 低于 10）。Multi-kill 多杀回合 % 5E 截图不直接给，按（3 杀 + 4 杀 + 5 杀）÷ 总回合 算，总回合 ≈ 场均击杀 × 场次 ÷ KPR；爆头率 / K/D / 助攻·回合 是附加指标，只进底部数据条。

分数 =（数值 − 0 分线）÷（100 分线 − 0 分线）× 100，超出按 0 / 100 封顶。刻度是固定基准，只适合自己纵向看变化和朋友间娱乐对比。

数据图里多出来的那些字段放在档案的 `ext` 里（都可缺省）：`season` 赛季、`year` / `seasonCode`（如 `2025` / `S4`，没写时会从 `season` 自动解析）、`mode` 模式、`rank` 排名、`roleMain` / `role` 角色定位、`grade` 段位字母、`kpr` / `impact` / `surviving`（v4 起也会同步写进 `raw`，老档案里只在 `ext` 的会在加载时自动补齐）、`avgKill` / `avgDeath` / `avgAssist`、`awp` / `firstKill` / `clutch`、`mk3` / `mk4` / `mk5`。

**全年汇总规则**：同一个昵称 + 同一年份的档案会被归到一起，按 `seasonCode` 放进 S1–S5 五个位置（同名同赛季有两条时取第一条）。六维和各 ext 数值取「已录赛季」的算术平均；胜率按场次加权；总场次是各赛季相加。想录满全年，就把 5 个赛季的截图各导入一次（昵称保持一致）。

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

- **每次发布要把 `index.html` 里 `assets/style.css?v=N` 和 `assets/app.js?v=N` 的版本号加 1**（同时 `_ingest/queue.txt` 的标题写 vN）。GitHub Pages 与手机浏览器会给 `assets/*.js` 缓存（Pages 回 `Cache-Control: max-age=600`，手机浏览器更久），不改 query 的话用户拿到的还是旧 JS，看不到新功能。
- Pages 的发布源是 **`gh-pages` 分支 / root**（「Deploy from a branch」），`pages.yml` 在每次 push main 后强制把 main 同步过去，大约 1 分钟内生效。
- 请不要在 `Settings → Pages` 里把 Source 改成「GitHub Actions」——那样推分支不会发布（`GITHUB_TOKEN` 也无权自动开启 Pages 站点）。
- `fetch.yml` 每天北京时间 06:00 跑一次（也可在 Actions 里手动 Run workflow）；没配 `players.json` 或是没设 `FIVE_E_TOKEN` 时安全跳过，不会报红。

## 隐私与限制

- 5E token 只放在 GitHub Actions Secrets，页面和仓库里没有；截图识别在本机浏览器里跑，图片不上传。
- 5E 接口是非官方的，随时可能变；失效时页面仍可用截图 / 手动 / JSON。
- OCR 对英文字段（ADR / HS% / Rating / K/D / KAST / RWS）识别最稳，中文标签（首杀率、胜率、场次）偶尔会认歪，识别完请核对一下再保存。
- 5E App 截图里 Rating 的小数点经常丢（`1.17` 认成 `117`），代码里做了还原（> 5 时按 ÷100 处理）；`6W+` 认成 `BW+` 也会纠正成 `6W+`。如果哪张截图认歪了，直接在表单里改数再保存就行。
- 「游戏昵称」只能读截图里明确出现的字样（昵称 / 游戏名称 / 游戏ID / 玩家名称 等标签后面的那一串）；5E App 战绩页截图本身不含昵称时，需要自己填一下昵称。
- 完美平台还没有做自动拉取（它的接口带签名、需要抓包）；目前用截图识别 / 手动填，后续有稳定接口再补。
- 雷达是固定刻度折算，不是官方评分，图一乐。