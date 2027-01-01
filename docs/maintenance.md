# 上岸开发与维护

[返回项目首页](../README.md) · [Android 工程](https://github.com/CHAOYUE116/shangan-app) · [更新日志](../CHANGELOG.md)

以下命令从核心仓库根目录执行。修改前请阅读[开发约定](../AGENTS.md)。

## 离线练习与题库更新

- `NativeDbBridge` 访问只读 SQLite。题库约 929 MiB，图片库约 399 MiB。图片库含 117,487 张图片，另有 1,787 份本地图形。大图以分段方式读取。
- 题号可能在不同试卷有不同选项，作答和复盘同时使用题号与卷号。同一作答的重试按事件标识去重。错题状态独立于历史记录。
- 导入时先校验引用并保存恢复信息。中断后的启动流程会核对日志。旧版备份仍可读，缺失的分区保留原数据。
- 增量对比使用数据行主键 `id`，包含分类表和内容字段。出现结构变更、部分试卷副本删除或无法表达的辅助表变化时使用全量包。
- 仅在完整性、数据行数与摘要核对成功后切换候选库。手动更新、后台下载及安装通知分开处理。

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

## 参考与致谢

以下项目为上岸的离线架构、数据整理和交互设计提供了参考。

- [ERRRC/kaogong-shuati](https://github.com/ERRRC/kaogong-shuati) 提供了 Capacitor 与本地 SQLite 的离线刷题思路，以及 AI 设置和备份页面的组织方式。
- [Jacqueline-Sun/fenbi-practice-data](https://github.com/Jacqueline-Sun/fenbi-practice-data)、[deckcode/BQ_Spider](https://github.com/deckcode/BQ_Spider)、[EricPeng1027/fenbi-crawler](https://github.com/EricPeng1027/fenbi-crawler) 帮助理解练习、解析及统计数据之间的关系。
- [linfukai186-arch/gongkao-tiku](https://github.com/linfukai186-arch/gongkao-tiku) 提供了早期公共基础知识资料的整理参考。
- [XUpdate](https://github.com/xuexiangjys/XUpdate) 和 [AppUpdate](https://github.com/azhon/AppUpdate) 提供了 Android 更新、下载和安装流程的参考。
- [AnkiDroid](https://github.com/ankidroid/Anki-Android) 和 learnn 的 Learn-N-Mobile 提供了复习计数和卡片交互的参考。

数据权属、使用范围和异议处理见[免责声明](../DISCLAIMER.md)。如有异议，请通过其中列出的方式联系我们，我们会在 72 小时内删除相关内容。
