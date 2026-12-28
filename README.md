# 上岸

**把二十万道真题装进手机的考公刷题 App。断网能刷，没有广告，解析不用会员。**

面向公务员考试、事业单位招聘、三支一扶的离线刷题工具，覆盖行测 / 职测 / 公基 / 申论 / 综应。题库、解析、公式图片全部内置在安装包里，跑在手机本地 SQLite 上，不联网也能做题。

题源两块：粉笔（16.6 万道，含官方难度与全站正确率）+ 华图（3.3 万道真题卷，按官方试卷结构导入，带官方模块树与五档难度）。

| 下载 | 版本 | 体积 | 平台 |
|---|---|---|---|
| [下载正式版 APK](https://github.com/CHAOYUE116/shangan/releases/download/v1.0.2/shangan-1.0.2-release.apk) | 1.0.2（302） · 题库 0.5.60 | 约 547 MiB | Android |
| [历史正式包](https://github.com/CHAOYUE116/shangan/releases/tag/v1.0) | 1.0.1（301） · 题库 0.5.60 | 约 511 MiB | Android |

> **已安装正式版的用户**请打开「我的 → 检查 App 新版本」，下载后按系统提示确认更新。也可以直接下载上方的 APK 覆盖安装。请保留旧版和应用数据，切勿先卸载或清除存储。重要记录建议先通过「我的 → 数据与备份 → 导出备份」另存到应用之外。

[发布说明与文件校验值](https://github.com/CHAOYUE116/shangan/releases/tag/v1.0.2) · 安装需要 Android API 22 或更高版本，练习页面需要 Chromium 80 或更高版本的系统 WebView。

更新记录 [CHANGELOG.md](CHANGELOG.md) · Android 壳 [shangan-app](https://github.com/CHAOYUE116/shangan-app) · 开发约定 [AGENTS.md](AGENTS.md)

| 首页 | 题库 | 模考 |
|---|---|---|
| ![首页](docs/screens/home.png) | ![题库](docs/screens/library.png) | ![模考](docs/screens/exam.png) |

| 学习统计 | 学习报告 | 答题 |
|---|---|---|
| ![学习统计](docs/screens/stats.png) | ![学习报告](docs/screens/report.png) | ![答题](docs/screens/review.png) |

---

## 这是什么

市面上的考公 App 大致两种：大厂产品题库全，但要联网、有广告，解析分免费和会员；个人整理的题库内容好，但只是 PDF 和网盘链接，没法刷——没有错题本、没有统计、在手机上翻 PDF 做五百道题是折磨。

中间那块空地很明显：**一个真正能刷题的工具，内容全、离线、没有商业干扰**。

技术上它不难，难的是三件事，这个项目的大部分工程量都花在这里：

1. 怎么把二十万道题塞进一个安装包，还要保证 WebView 打开不卡
2. 怎么在题目不断新增的情况下，让更新只有几十 MB 而不是重下 600 MB
3. 怎么让题目质量过得去——答案解析不符、图丢了、公式被吞，这些比数量更劝退

---

## 题量

当前核对的静态题库为 `0.5.60-20261117-2140`。251,081 行题目包含 200,109 个题号。其中 6,283 个题号至少有一条被屏蔽的卷内记录，不能直接用总量减去这个数推算可练题数。

| 科目 | 全部可练 | 近十年真题 |
|---|---:|---:|
| 事业编·职测 | 103,810 | 83,960 |
| 公务员·行测 | 42,583 | 24,721 |
| 事业编·公基 | 38,671 | 31,112 |
| 公务员·申论 | 4,482 | 2,538 |
| 事业编·综应 | 2,802 | 2,464 |

以上数字在各科范围内按题号去重。练习入口排除屏蔽题和缺少有效答案的客观题，申论和综应保留可以练习的主观题。默认范围为近十年真题。切换范围后，模块计数和出题使用同一批题号。超大集合分页浏览，不能直接作为一张限时卷打开。

---

## 能做什么

**刷题**
随机刷题 / 按试卷练 / 按考点练 / 错题再练 / 限时模考；五科全覆盖；按省份、年份、卷型筛卷，卷子带难度与「未完成 N/M」角标。
支持**背题模式**（不答题，直接连题带解析往下翻）和**答对自动跳下一题**（答错停在解析页）。

**解析**
逐选项说明错在哪，正确选项标绿；考点标签可点，跳到同考点的其他题；公式与图形离线内置。

**学习统计**（看数据 + 要方案）
估分环、六维能力雷达（我的 vs 目标）、模块正确率带目标刻线、近 7 天趋势，支持近 7 天 / 30 天 / 全部切换。
下面是 **AI 学情分析**：点一下，把这段数据的数字摘要交给自己的 AI，换回「先补哪、这周怎么练、今天先做哪三组」——六维评分、带数字依据的诊断、根因与误区、每日动作、三张可直接开练的卡。只发数字，不发题目正文。

**学习报告**（看结论）
一句话诊断（这周还没开张 / 还在打底 / 进入提分期 / 节奏稳了）→ 跟上周比 → 这周做三件事，每条都能一键直达。

**每日任务**
每天 = 到期复习 + 新题，按考试组合的科目权重分配。新题按章节能力账本抽——优先出预测正确率落在 70%–80% 的题，留 15% 给没练过的章节做探索。

**基础测评**
六模块各 6 题（2 易 3 中 1 难），共 36 题约 25 分钟；交卷出能力画像与最弱 8 个考点，结果喂给每日任务。引导页可跳过，随时在「考试 → 基础测评」补做。

**时政**
每月一组，已读置灰，可只看未读；每篇配 3 道练习题。

**AI（可选）**
用自己的 Key 直连服务商，不经过中间服务器；能做讲错题、批改申论、以及上面的学情分析。不配也完全不影响刷题。

---

## 装和用

1. 下载 APK 安装，打开「上岸」
2. 五步引导：考试类型 → 省份 → 目标与节奏 → 接一个 AI（可选）→ 基础测评（36 题，可跳过）
3. 回首页点「开始今天的 N 题」；想先摸底就走测评，交卷出能力画像

| 想做的事 | 从哪进 |
|---|---|
| 随便练几题 | 题库 →「随机刷题，不设终点」 |
| 按模块 / 考点练 | 题库 → 勾模块，或「按考点练」 |
| 练一整套卷 | 题库 →「按试卷练习」，按地区 / 年份 / 卷型筛 |
| 重做错题 | 题库 →「错题再练」，可按模块筛 |
| 摸底考试 | 考试 → 选一套（10 / 20 / 50 题，按科目自动配时） |
| 看这周学得怎样 | 我的 → 学习统计 / 学习报告 |

默认点选项立即判对错，答对约 1.2 秒后自动进下一题，答错停在解析页。这些都能在「我的 → 阅读与练习」里改，字号也在那里调。

**更新题库**　从“我的”手动检查。只有匹配本机版本且能直达目标版本的增量包才可选。其他旧版使用完整包。实际下载大小以清单为准。

**换机前**　在“我的 → 数据与备份”导出并确认可读取。历史作答、收藏、笔记、考试记录、批改记录、学习计划和自定义题目随所选分区迁移。密钥默认不导出。勾选迁移密钥时，整个文件必须设置至少 10 个字符的密码。备份遗失或密码遗忘时无法代为找回。

**自动备份**　应用在前台检查七日周期，内容未变时跳过，答题或交卷中推迟到结束后再执行。只保留最近四份，回读通过后才标记成功。备份在应用私有目录内，不含密钥。换机、清除应用数据或卸载之前仍需手工把文件保存到应用之外。

**纠错**　公开通道只在本人确认后发送界面列明的摘要。文字说明、建议答案和旧队列留在本机。私有接收端的配置和保存期限见 [反馈说明](tools/feedback-worker/README.md)。

---

## 怎么做的

- `NativeDbBridge` 访问只读 SQLite。题库约 929 MiB，图片库约 399 MiB。图片库含 117,487 张图片，另有 1,787 份本地图形。大图以分段方式读取。
- 题号可能在不同试卷有不同选项，作答和复盘同时使用题号与卷号。同一作答的重试按事件标识去重。错题状态独立于历史记录。
- 导入时先校验引用并保存恢复信息。中断后的启动流程会核对日志。旧版备份仍可读，缺失的分区保留原数据。
- 增量对比使用数据行主键 `id`，包含分类表和内容字段。出现结构变更、部分试卷副本删除或无法表达的辅助表变化时使用全量包。
- 仅在完整性、数据行数与摘要核对成功后切换候选库。手动更新、后台下载及安装通知分开处理。

### 题目质量怎么保证

历史数据检查按以下类别记录异常。出题侧统一使用 `q_bad` 和作答条件过滤，原始题目保留以便核对。

| 闸门 | 抓什么 | 怎么修 |
| --- | --- | --- |
| 结构体检 | 空题干、选项缺失、没答案、下标越界 | 直接丢弃，不进库 |
| 图文体检 | 提到「如图 / 下表」但整题没图；材料缺失 | 回源站按题号或按卷重取 |
| 公式体检 | 解析里「进价为＿，而…」数字被吞 | 拉回带公式图的解析覆盖 |
| 答案一致性 | 解析写的字母与库里答案冲突 | 以官方答案为准，整段替换解析 |
| 内容打码 | 题干含 `****`（平台对未购课内容的遮挡） | 标为不可用，不出题 |
| 重复度 | 同一题被多省卷收录 | 按内容指纹去重 |
| R8 选项图丢失 | 选项只有 A/B/C/D（图没给） | 备份后隔离删除，可用同考点题补位 |
| R11 资料分析空壳 | 资料分析题没有材料、题干也没数据 | 先按父题回填材料，补不上的屏蔽 |

---

## 数据来源

**[粉笔题库](https://tiku.fenbi.com)** — 主体。网页端没做请求签名，带自己的登录 Cookie 就能取题。三条路径按代价从低到高：

| 接口 | 拿到什么 | 代价 |
| --- | --- | --- |
| `GET /api/{course}/questions?ids=` | 题干、材料、选项、答案、官方难度 | 纯 GET，单次 200 题 |
| `GET /api/{course}/solutions?ids=` | 解析、考点、全站正确率 | 纯 GET，单次 30 题 |
| `POST /api/{course}/exercises` + `/combine/static/solution` | 整卷题目与解析 | 吃「创建练习」额度，约 25 次/小时 |

**[华图题库](https://www.huatu.com/tiku/)** — 3.3 万道真题卷（2021–2026、浙江 + 全国事业单位 A/B/C 类）。`POST /p/v1/practices/papers` 建练习拿试卷结构（`moduleTrees` 是官方模块分段、`questions` 是题序），`GET /q/v4/questions?ids=` 按批取题（带 `pointList` 考点路径、`difficult` 五档难度、分值）。资料分析的材料挂在父题上，要按 `parent` 回填。

**[linfukai186-arch/gongkao-tiku](https://github.com/linfukai186-arch/gongkao-tiku)** — 公基早期底子。作者把事业单位真题整理成静态 JSON 挂在 GitHub Pages 上，早期导入 2,722 题；后来公基主要由粉笔整卷补到两万多题。

**考点体系** 自建：粉笔给考点，我们映射到章节；公基没有考点树，用 8 个模块兜底。

仓库里 `data/` 有导出的纯文本数据（十余万题 + 卷元信息，`gzip -d` + `jq` 直接读），字段是 `qid / paper / ch / t / s / o / a / ai / d / e / m / kp`，导出脚本 `node tools/export-quality-data.mjs`。图片不在里面。

---

## 开发

### 源码和生成目录

| 目录 | 作用 |
|---|---|
| `public/next/` | 当前页面、样式和实验功能的编辑入口 |
| `public/lib/` | 判分、出题、目录、材料、会话、记录、图片、异步状态与备份规则 |
| `public/local-api.js`、`public/local-handler.js` | 设备端离线请求和存储接入 |
| `server.mjs`、`lib/` | 回环地址上的本机服务，与离线端共用核心规则 |
| `release/manifest.json`、`release/politics.json` | 当前发布清单和时政源 |
| `../webapp/`、`../app-shangan/android/app/src/main/assets/public/` | 同步生成的页面和静态资源 |

历史页面仅保留兼容和回看用途。请勿在生成目录单独修复。网页复用脚本可在 `public/` 根目录维护，构建清单见 `tools/lib/asset-plan.mjs`。

### 复核本地改动

建议 Node.js 22.22.2，兼容 22.16 以上的 22.x 及 24 以上版本。浏览器测试使用 Edge，其他环境用 `SHANGAN_BROWSER` 指定 Chromium 可执行文件。首次准备依赖时在本仓库和 Android 壳各运行一次 `npm ci --ignore-scripts`。

```powershell
npm.cmd run test:ci
npm.cmd run version:check
node tools/sync-webapp.mjs --check
npm.cmd run test:release
```

- 单独验证界面可运行 `node test-interface.mjs`。它在临时浏览器中加载合成题库，检查练习、回顾和首页交互。手机验证另用隔离模拟器，真机验收前先导出学习记录。
- `test:ci` 使用合成数据，可单独检出核心仓库执行。`npm test` 根据本地快照是否齐备自动选择测试。`test:local` 要求有本地题库。`test:release` 进一步核对真实数据库摘要、完整资源、两个接口、Android 的前端镜像和浏览器图片解码。
- Android 校验需要同级壳工程、JDK 17 和 SDK 34。工作流的可选壳任务从仓库变量 `SHANGAN_ANDROID_REPO` 和 `SHANGAN_ANDROID_SHA` 读取可访问的仓库及固定的 40 位提交号。单独检出核心仓库可运行 `node tools/sync-webapp.mjs --web-only --no-assets` 检查公共资源。已有同级 Android 工程时去掉 `--web-only`。`--no-assets` 跳过本机题图、技能包、数据库和报告，保留题图索引格式检查，不能用于完整打包。
- 完整构建还需要本机备份中的 `public/next/app-assets/figures/`、`public/app-assets/skill-*.json` 和 `app-assets/`。请按同一题库版本恢复并核验摘要，不要把这些文件加入 Git。
- `npm start` 在本机回环地址启动服务。需要访问口令时设置环境变量 `SHANGAN_LOCAL_PASSWORD`，用户名为 `shangan`。不要把口令写进仓库、脚本或 URL。

### 打包

修改页面后先运行 `npm run sync`，再运行 `npm run sync:check`。初次组装或更换原生插件后，还需在壳目录执行 `node node_modules/@capacitor/cli/bin/capacitor sync android`，再回到本仓库检查。普通网页改动不需要手工镜像删除。

```powershell
node tools/build-apk.mjs --variant prod --debug
node tools/build-apk.mjs --variant lab --debug
node tools/build-apk.mjs --variant prod --debug --verify-only
node tools/release-source.mjs --debug --apk ../app-shangan/android/app/build/outputs/apk/prod/debug/app-prod-debug.apk
```

发布前先用 `node tools/bump-version.mjs <版本> <代码> --dry-run` 检查两个仓库的七个版本文件（含导出备份中的应用版本），确认后去掉预演选项。应用版本和题库版本分开。正式包需要正式签名，可设置 `SHANGAN_RELEASE_CERT_SHA256` 固定发布证书。核验脚本会按 APK 的实际包名、版本、调试标识、签名、资产列表及逐文件摘要检查。核验正式包时还需保留同一构建变体的 Gradle 中间产物，以便独立比对 `baseline.prof` 和 `baseline.profm`。构建来源 JSON 同时包含两个提交号、工作区是否有未提交内容、题库与资产摘要。工作区有改动时，仅凭提交号无法重现该包。

`tools/publish-app.mjs --version <版本> --code <代码> --dry` 只打印计划。`tools/release-app.mjs --tag <标签> --apk <文件> --dry` 只验证已有正式包。`--no-upload` 只生成本地候选。`--no-push` 仍可能上传，不能用作离线演练。实际发布会影响远端，须单独核准目标和文件。

### 题库与时政

1. 先备份当前数据库、版本标记和索引。对照 `app-assets/report.json` 核验现有成品。旧桌面源库 `tiku.db` 缺少增补题和扩展列，`build-app-assets.mjs` 只能在独立空目录做历史对照。
2. `node tools/analysis-cycle.mjs --dry` 默认只核查。显式 `--apply` 会先验证备份，再以事务补充源库中的空解析。达到阈值后生成独立候选，不能直接覆盖现有离线库。
3. 在隔离副本核验成品，运行 `node tools/write-db-version.mjs --check`、`node tools/report-assets.mjs --check` 和 `node tools/build-figures.mjs`。新版题库需同步刷新 `report.json`、`qc-counts.json`、`image-index.json` 和测试快照，核对后再构建。分类统计由 `tools/build-qc-counts.mjs` 生成。
4. 生成发布候选使用 `tools/build-release-manifest.mjs --base <GitHub 下载前缀> --out <独立目录>`。单独更新题库时保留已发布的应用信息。使用 `tools/publish-release.mjs --tag <标签> --dir <独立目录> --files <文件列表> --dry` 在本地验证，不上传。
5. `tools/politics-daily.mjs --no-push` 只更新本地文件。时政内容从 `release/politics.json` 统一同步，不从历史镜像反写。

---

## 已知限制

- 题库有不同来源的卷内副本，不能只按题号认定所有副本答案一致。旧记录没有卷号时，无法凭空还原原卷。
- 当前快照的题目与材料关系表中，10,618 个带材料编号的题号有 121 个找不到原题。计数、出题及判分跳过缺失项，保留源数据待核实。不要用相邻题补位。
- 少量题目仍缺答案、解析或有效选项。主观题由用户自评或使用可选的批改功能。AI 请求只在启用后发给用户选择的服务。
- 自动备份和应用数据处在同一台设备内。换机或卸载前需要确认另存的文件可读取。
- 离线入口需要可用的系统 WebView。经过调试包与模拟器验证的功能仍需在实际设备上检查安装、通知、存储空间和厂商后台限制。

---

## 参考与致谢

借的是信息架构和「接口长什么样」，界面全部按本项目自己的排版体系重画，代码自己写。

- **[ERRRC/kaogong-shuati](https://github.com/ERRRC/kaogong-shuati)**（「没钱考什么公」）— 主要参考实现：Capacitor 套壳 + 本地 SQLite 题库 + 离线刷题的整体路线、AI 配置页与数据备份页的信息组织
- **[Jacqueline-Sun/fenbi-practice-data](https://github.com/Jacqueline-Sun/fenbi-practice-data)** — 最早写清「练习历史 → 取解析 → 取报告」这条链；顺着它找到 `GET /api/{course}/questions?ids=`，0.7 这轮九万道题的题干、材料、官方难度靠它补齐
- **[deckcode/BQ_Spider](https://github.com/deckcode/BQ_Spider)** — 代码没用上，但它 XPath 里那列「正确率」提醒我们粉笔每题都有全站正确率，顺着挖到 `getMeta`
- **[EricPeng1027/fenbi-crawler](https://github.com/EricPeng1027/fenbi-crawler)** — 验证了「未做过的卷要交白卷才能拿解析」，让我们确定只能走接口
- **[XUpdate](https://github.com/xuexiangjys/XUpdate) / [AppUpdate](https://github.com/azhon/AppUpdate)** — App 内更新的分层，以及 Android 10+ 安装器、13 通知权限、断点续传这些坑
- **[AnkiDroid](https://github.com/ankidroid/Anki-Android)** — 错题债务的三计数表达；界面参考还有 [Learn-N-Mobile](https://github.com/learnn/Learn-N-Mobile) 的卡片式手势

如果上面任何一位作者认为这里的使用方式越界，欢迎提 issue，我们会在 72 小时内撤掉对应部分。

---

## 免责

这是一个个人学习项目：不收费、无广告、不提供商业服务。题库与解析来自公开渠道，版权归原平台与原命题机构所有，本项目不主张任何权利；权利人提出异议会在 72 小时内删除相关内容。代码许可见 [LICENSE](LICENSE)（仅覆盖代码，不覆盖题库），其余条款见 [DISCLAIMER.md](DISCLAIMER.md)。

<sub>如果这个项目有用，欢迎 Star；问题请提 Issue。</sub>
