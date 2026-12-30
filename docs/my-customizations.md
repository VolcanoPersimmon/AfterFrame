# 我的 AfterFrame 定制清单（My Customizations）

本文件记录个人定制功能、对应独立分支及每次升级上游版本时必须保留并验证的测试项。  
无论是用 GPT/Codex 还是 Gemini 协助开发或升级上游版本，都应以本清单为准，**确保所有定制项不遗漏、不互相覆盖**。

## 分支与远端约定

- `upstream`：`https://github.com/YIWANG3/AfterFrame.git`（仅拉取官方 release tag，禁止推送）
- `origin`：`https://github.com/VolcanoPersimmon/AfterFrame.git`（个人 fork）
- `main`：保持与当前选定的上游官方 release 完全一致（当前为 `v0.5.31` / `9fbe0950`），不直接写定制代码
- `custom/*`：每个定制功能一个独立分支，均基于 `main`
- `my-afterframe`：自用整合分支，由 `main` + 下列全部定制项组装而成，用于本地试运行与打包

## 定制功能清单

| # | 定制名称 | 独立分支 | 关键文件 | 必跑回归测试 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 1 | 视频空格关闭灯箱 | `custom/video-space-close` | `apps/desktop/src/components/VideoPlayer.jsx`, `apps/desktop/e2e/14-video.spec.js`, `README.md`, `README.zh-CN.md` | `npx playwright test e2e/14-video.spec.js` | 选中视频按空格打开，再按空格关闭灯箱并保持选中；播放暂停用画面点击或播放按钮 |
| 2 | RAW/JPG 同级目录配对 | `custom/raw-jpg-sibling` | `services/sidecar/src/media_workspace/db/raw_pairs.py`, `tests/test_raw_pairs.py`, `apps/desktop/e2e/93-raw-jpg-pairs.spec.js`, `docs/raw-jpg-pairing-plan.md` | `python3 -m unittest tests/test_raw_pairs.py`；`npx playwright test e2e/93-raw-jpg-pairs.spec.js` | 支持同父目录下 `jpg/` 与 `raw/`（不区分大小写）一对一配对，支持重导父目录补配 |
| 3 | 人物合并刷新与锁库提示 | `custom/people-merge-refresh` | `apps/desktop/src/utils/peopleError.js`, `apps/desktop/src/hooks/usePeopleGroups.js`, `apps/desktop/src/components/Inspector.jsx`, `apps/desktop/src/i18n/locales/{en,zh-CN}/nav.json`, `apps/desktop/e2e/172-people-drag-merge.spec.js` | `npx playwright test e2e/172-people-drag-merge.spec.js` | 分组失效时自动刷新并提示重选；SQLite 锁库时保留分组并提示稍后重试 |
| 4 | 三段试剪 → Final Cut | `custom/three-shot-fcpxml` | `apps/desktop/src/components/ThreeShot.jsx`, `apps/desktop/electron/threeShot.js`, `apps/desktop/shared/threeShot.mjs`, `apps/desktop/native/video-tool.swift`, `apps/desktop/e2e/216-three-shot.spec.js`（整合分支已改为 216 避开编号冲突） | `npm run test:electron`；`npm run test:renderer`；`npx playwright test e2e/216-three-shot.spec.js`；实机 Final Cut Pro 导入 `.fcpxml` | Mac 画廊选中 3 个视频右键进入，默认 4/3/5 秒，导出 FCPXML 1.10 链接原片保留原声 |
| 5 | 图库快照与恢复演练 | `custom/catalog-recovery` | `services/sidecar/src/media_workspace/catalog_recovery.py`, `tests/test_catalog_recovery.py`, `apps/desktop/src/components/settings/CatalogRecovery.jsx`, `apps/desktop/e2e/215-catalog-recovery.spec.js` | `python3 -m unittest tests/test_catalog_recovery.py`；`npx playwright test e2e/215-catalog-recovery.spec.js` | 在图库设置中保存日期快照，并在临时副本中演练恢复 |
| 6 | 更新源指向个人 Fork | `my-afterframe` | `apps/desktop/package.json` (`build.publish[0].url`) | `node --test electron/updater.test.js` | 改为 `VolcanoPersimmon/AfterFrame`，避免官方 `YIWANG3/AfterFrame` 自动更新覆盖定制版或误升图库 schema |

## 升级上游新版本的标准步骤

1. `git fetch upstream --tags`，先阅读新版 Release Notes（重点检查是否涉及 catalog schema 升级）。
2. 新建整合分支（如 `my-afterframe-0.6.0`），基于目标官方 tag，按上表顺序逐个 `cherry-pick` 各 `custom/*` 分支并解决冲突。
3. 执行质量门禁：`npm run build:native --prefix apps/desktop`、`npm run check`（需 Python ≥ 3.11 环境），以及上表对应的 Playwright E2E 测试。
4. 用**隔离测试图库**验证无误后（切勿直接拿真实图库试跑开发版），再决定是否更新 `my-afterframe` 或重新打包替换 `/Applications/AfterFrame.app`。
