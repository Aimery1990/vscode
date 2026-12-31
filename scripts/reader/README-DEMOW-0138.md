# DEMOW-0138 缩放后空白页：原因结论（T1）

票：DEMOW-0138「Reader：缩放后往后翻，有时整页是空白」。
代码：`src/vs/workbench/contrib/reader/browser/readerDocumentView.ts`（PDF 文档视图）。
设计文档：`/Users/aimery/repos/jobs/any_agent_202607/docs/design_reader_component.md` 第 6、7 节（PDF 渲染的做法和风险）。

## 问题复述

打开 14～15 页的 PDF，点 Zoom out 或 Zoom in，再滚到第 10 页以后，页面空白；等 10 秒、再滚动也画不出来，只有第 1～3 页有画面。启动 4 次出现 3 次，所以时有时无。不缩放时滚动都正常。

## 原因（已在真实程序里复现并定位）

空白不是缩放本身画坏了，而是**滚动处理里的两个条件把「重画」整个跳过了**，页面停在缩放后只剩视口附近几页的状态，往下滚多远都看不到画面：

1. **有文字选区时滚动一页都不重画（时有时无的主因）。**
   旧代码的滚动处理里有一个 `isSelectionOrDragUnderWay()`：只要窗口里存在**任何非折叠的文字选区**，就直接 `return`，既不重画视口附近的页，也不释放远处的 canvas。
   - 用户做过一次选字（拖选、或右键选行后留下的选区），选区就一直留在窗口里；之后每次滚动都走这条早退路径，第 4 页以后永远不画。这就是「缩放后往下翻整页空白、等再久也不画」。
   - 如果这一轮用户恰好没有留下选区（比如直接滚轮浏览、没有点选文字），同样的滚动就一切正常——**这就是时有时无的开关：取决于程序打开后用户有没有先选过字**，与缩放本身无关。
   - 复现证据：情形 B（真实鼠标拖选一行后缩放再滚动）、情形 C（右键菜单后缩放再滚动）里，探针记录到非折叠选区 `"Page 1"`，滚动 8 步期间视口页的渲染全靠初始那 3 页；情形 A（纯缩放+滚轮，无选区）是唯一每步都正常重画的。

2. **拖拽在文档外释放后，拖拽标记不落下（次要原因，放大问题）。**
   `MOUSE_UP` 只监听在文档容器 `host` 上。从页面里开始拖、在笔记面板/聊天区/工具栏上松手时，`host` 收不到 MOUSE_UP，`pdfDragUnderWay` 一直为 true。之后所有滚动都被当成「拖拽进行中」，同样一页都不重画。
   - 复现证据：情形 D（从第 1 页拖到文档外释放）后，探针记录到跨多行的选区，且后续滚动的重画路径被拖拽标记挡住。

也就是说：**画不出来的情况 = 滚动时存在文字选区（或拖拽标记没落下），旧代码直接 return、一页都不重画**；不是 canvas 被清掉没补画、不是 worker 只起一个、也不是渲染请求被丢弃（情形 F 连点两次 Zoom in 后视口页照常画出，渲染错误数为 0）。

## 修复方向（T2 落实）

- 滚动时**始终重画视口附近的页**（`renderVisiblePdfPages`），选区存在也不再早退；有文字选区不再是跳过重画的理由。
- 拖拽进行中只**跳过释放远处 canvas**（`releaseDistantPdfPages`），因为释放会替换选区所在的节点、把选区丢掉（DEMOW-0125 的约束保留）。新增 `isDragUnderWay()`，与旧的 `isSelectionOrDragUnderWay()` 区分开。
- `MOUSE_UP` 增加 window 级监听：任何地方松手都落下拖拽标记，页面随后经 `onPdfMouseUp` 正常重画。

## 证据

复现脚本：`scripts/reader/reader_t1_0138_blank_repro.mjs`（7 种情形 A–G，深浅两个主题各启动一次，真实鼠标键盘；只记录事实不判断对错，结果写 facts.json + 截图）。

结果目录（检查脚本自己的输出，不入库）：

- `results/reader_review/dark-0138/`、`results/reader_review/light-0138/`（在 `/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/` 下）
  - `facts.json`：每种情形缩放前后、每步滚动后的探针数据（已画页数、视口页、选区文本、canvas 尺寸、墨量）。
  - 截图：`A-run1-2-after-zoom.png`、`A-run1-4-after-scroll.png`、`B-run1-1-after-drag.png`、`D-run1-1-drag-outside.png`、`G-run1-2-scrolled-down.png`、`G-run1-4-back-at-top.png` 等。
- 两种主题的事实一致：有选区的情形（B/C/D）缩放后视口只有 3 页画出、滚动期间不再增加；无选区的情形（A/F/G）每步滚动都正常重画。

## 本任务（T1）改了什么、没改什么

- 已改：`readerDocumentView.ts` 滚动处理（见上「修复方向」）、新增 `isDragUnderWay()`、window 级 MOUSE_UP；新增单测 `src/vs/workbench/contrib/reader/test/browser/readerDocumentView.test.ts`；新增复现脚本并登记进 `.eslint-allowed-javascript-files`。
- 未做：DEMOW-0138 的票状态不动（留给 T2 验收时改）；不 push、不合并。
