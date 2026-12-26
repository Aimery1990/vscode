# Reader 回归检查汇总（T6）

分支 reader-component，代码在 /Users/aimery/repos/any_agent_wt/reader。本汇总是五个修复（DEMOW-0133～0137）做完之后的回归检查，确认原有功能没有坏。提交号记录在 DEMOW-0116 的 worklog。

## 本轮实际跑过的验证（都有本次运行的结果）

- 编译：`npm run transpile-client` 退出 0；`tsc -p src/tsconfig.json --noEmit` 全仓 123 个错误（预算 ≤126），contrib/reader 目录 0 个。
- 官方检查 `reader_review_run.mjs` dark 与 light 各跑一遍，均退出 0；截图在 scripts/anyag_autotest/results/reader_review/dark/ 与 light/（各 8 张 + facts.json）。
- 三组测试：node 入口 reader 组 49 passing、0 failing；customModules 与 workspacesExplorer 的 browser suite 在 node 替身下 DOM 断言不成立（测试基建已知限制，T5 引入的最小 window 替身），换 browser 入口后 customModules 161 passing ×2 浏览器、workspacesExplorer 215 passing，全部 0 failing。
- 真实程序检查（scripts/reader/，均退出 0）：reader_t3_check dark（笔记 / Ask AI / Add to note / Esc 取消 / 通知 Open）、reader_t4_tts_check dark（浏览器语音 + 模型语音、播放、带音频附件的笔记）、reader_t6_regression_check dark（本轮新写：txt 打开 / 滚动 / 切 md / 切 pdf / 翻页 / Ask AI / Make note / Read aloud / 回 txt）。
- 亲眼看过截图：dark 1-txt、4-note；light 7-md、8-pdf；dark-t3 t3-4-note-list；dark-t4 t4-13-playing-model。

## 逐张清单

### DEMOW-0133 PDF 缩放 —— 做完并看到结果
- 默认 fit、放大缩小真正改变页宽、放大后横滚左缘不切、窄化变宽自动跟随、页码保持：T1 提交 a295dc3311f 的 21 条检查全过；本轮官方 pdf facts 确认 12 页、3 画布、标签 Page 1 of 12、工具条按钮齐全（Import / Previous / Next / Zoom out / Zoom in）。
- 做了但本轮没验证：缩放每一步的页宽数值（234→280→327→374）依赖 T1 的提交验证，本轮没有重跑 reader_t1_zoom_check.mjs。

### DEMOW-0134 PDF 选字和右键菜单 —— 做完并看到结果
- 三种拖法（字上开始、空白处开始、拖到行尾外）只选中本行、右键菜单四项：T2 提交 a524116ab9c 的 60 条检查全过（dark+light）。
- 本轮官方 facts 的菜单四项（Ask AI / Make note / Read aloud / Make ticket...）与 T6 脚本在 pdf 页上 Ask AI 都确认菜单可用。
- 做了但本轮没验证：三种拖选没有在本轮重跑，依赖 T2 的提交验证。

### DEMOW-0135 聊天消息区高度 —— 做完并看到结果
- 聊天区至少 80px 且可滚动：T3 提交 32f5fa34831；本轮 T6 脚本 askAi / makeNote 的 chat host 都有内容、T3 脚本 addToNote 的聊天回答写入笔记。

### DEMOW-0136 窄窗口上下排列 —— 做完并看到结果
- 1600 / 1000 / 760 三档窗口上下排列、原文至少 200px、很窄时卡片横滚：T4 提交 d4a52378350 + ec21b539e8c 的 25 项检查全过（dark+light）。
- 本轮官方 1600 宽两栏（stacked=false）与 T6 脚本确认宽窗口布局不变。
- 做了但本轮没验证：窄窗口档位没有在本轮重跑，依赖 T4 的提交验证。

### DEMOW-0137 Read aloud 回退浏览器语音 —— 做完并看到结果
- 无语音模型用浏览器语音并说明原因、设语音模型后生成 wav + 带音频附件的 Note 子票、播放按钮 codicon：T5 提交 3b946b51c21；本轮 reader_t4_tts_check dark 退出 0，官方 readAloudNoVoice 通知正确，T4 截图 t4-13-playing-model 确认播放中状态。

## 做了但没验证的（本轮没重跑的专项脚本）

- 各子票的专项检查脚本（t1_zoom / t2_pdf_selection / t4_narrow / 0137_tts_fallback）本轮只在 dark 下重跑了 t3、t4_tts 和新写的 t6；light 的专项脚本没有重跑，light 布局靠官方 light 截图确认。
- 真实付费语音 API 的实际声音质量（检查脚本用本地假接口，只验证流程和数据落盘）。
- 窄窗口下 Read aloud 生成音频、Make note / Make ticket 真正建票的逐项结果（T4 报告已说明只看到菜单弹出）。

## 没做的

- 没有重跑 light 主题的 reader_t1 / reader_t2 / reader_t4_narrow 专项脚本。
- 没有改任何源码（本轮只新增 scripts/reader/reader_t6_regression_check.mjs 与登记 .eslint-allowed-javascript-files）；五个修复的代码改动在各自子票的提交里。