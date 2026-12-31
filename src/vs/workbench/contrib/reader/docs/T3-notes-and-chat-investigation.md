# T3 调查记录：Reader 笔记列表、右键菜单与聊天（DEMOW-0122 / DEMOW-0128）

本文件是 T3（修 Reader 笔记列表、右键菜单、聊天集成）开工前的调查记录，只记录事实与定位，不含代码改动。
负责文件：`browser/readerNotesView.ts`、`common/readerNotes.ts`、`browser/readerContextMenu.ts`、`browser/readerChatHost.ts`。

## 一、代码现状（调查时的基线）

- 仓库：`/Users/aimery/repos/any_agent_wt/reader`，分支 `reader-component`，调查时 HEAD `f37ebb00bb7`，工作树干净。
- 负责目录：`src/vs/workbench/contrib/reader/`，共 7 个 browser/common 源文件 + 4 个测试文件（约 4064 行）。
- 已确认存在的项目 API（逐个搜索确认，避免再犯「用了不存在的函数」的错）：
  - `workspacesExplorer/common/workspaceLifecycle.ts` `readTopLevelMetadata(text, key)`
  - `workspacesExplorer/common/ticketDescription.ts` `readTicketReadmeDescription`、`encodeTicketDescription`、`decodeTicketDescription`、`replaceTicketReadmeDescription`
  - `workspacesExplorer/common/ticketFieldStore.ts` `decodeTicketFieldText`、`TICKET_FIELD_REFERENCE_RE`、`parseTicketFieldReference`、`ticketFieldCurrentValueRelativePath`
  - `quickNotes/common/selectionTicket.ts` `orderSelectionTicketTypes`
  - `quickNotes/browser/quickNotesConversionService.ts` `getTicketTypes(workspaceUri?)`、`createTicketFromText(options)`（返回 `{ ticketId, folder, status, statusWarning }`）
  - `workspacesExplorer/browser/workspaceRevealInPane.ts` `revealResourceInPane(viewsService, uri)`（只在树里选中，不打开票）
  - `centeredChat/browser/centeredChatWidget.ts` `attachDocked(host)`(2682)、`restoreFocusTab()`(2695)、`show(context)`、`IChatSessionRecord.messages`(527)、`IChatMessageRecord`(445，`role: 'user' | 'assistant'`、`content: string`)
  - 聊天控件**没有** `getLatestResponse()`（DEMOW-0122 说的根因），`sessions` / `currentSessionId` 是 private getter（630、643），所以 `readerChatHost.latestAnswer()` 走 `unknown` 转换取当前会话最后一条 assistant 消息，这个做法本身成立。

## 二、DEMOW-0122 每一条 → 代码位置与缺陷

| 票里的问题 | 代码位置 | 缺陷 |
| --- | --- | --- |
| 1. `getLatestResponse` 不存在，取不到回答 | `browser/readerChatHost.ts:77-96` `latestAnswer()` | 现状已改为读 `sessions` 当前会话的最后一条 assistant 消息，逻辑成立；**但**菜单是否出现取决于第 2 条，所以票里「菜单项很可能不会出现」仍成立 |
| 2. 追加时新建一条笔记，而不是追加到已有的一条 | `browser/readerContextMenu.ts:139-155` `addToNote()`、`:158-184` `pickNoteTarget()` | `pickNoteTarget` 在 `notes.length === 0` 时只给「New note」一项；且没有「用户指定追加到哪一条」的路径。票里要求追加到**一条已有笔记**，需要保证已有笔记时默认追加到它（多条时让用户选），无笔记时才新建 |
| 3. Make note 标题框按 Esc 仍会建笔记 | `browser/readerContextMenu.ts:104-131` `makeNote()` | `const title = (edited ?? '').trim() || suggested;` —— `quickInputService.input` 按 Esc 返回 `undefined`，这里用 `suggested` 兜底继续建票，与「取消就什么都不做」不符。Make ticket 已做（`:267`），Make note 没做 |
| 4. 建完笔记后列表是否立刻刷新未测准 | `readerContextMenu.ts:126` `host.refreshNotes?.()`；`readerWidget.ts:306` `refreshNotes: () => { void this.notesView.refresh(); }` | 代码已接（Make note、addToNote、makeNoteFromAnswer 三处都调），但**未在真实程序里量过**：刷新发生在 `createTicketFromText` 返回之后，票文件夹是否已落盘要实测 |

## 三、DEMOW-0128 每一条 → 代码位置与缺陷

| 票里的问题 | 代码位置 | 缺陷 |
| --- | --- | --- |
| 1. 列表显示 `# ACC-0007 ## Overview...`，没有引用、来源、Go to page | `common/readerNotes.ts:66-119` `readNoteChildren` / `readNoteMeta`；`browser/readerNotesView.ts:154-188` `renderList()` | 读票逻辑已按真实字段，但列表行只有 `title` + `excerpt`，**没有出处页码以外的来源文件名**，点开详情（`:190-219` `showNote`）用 `whiteSpace: pre-wrap` 直接贴原文，Markdown 引用行原样显示成 `> ...`，没有渲染，也没有「打开这张票」 |
| 2. 聊天回答右键没有 Add to note；按代码会新建而不是追加 | `browser/readerChatHost.ts:52-63`（聊天宿主自己的 CONTEXT_MENU）+ `browser/readerContextMenu.ts:83-88` | 聊天控件自己已经 attach 了 UI-177 的菜单（`centeredChatWidget.ts:2928` `selectionTicketService.attach(messagesEl, ...)`），它 `preventDefault()` + `stopPropagation()`，**Reader 的 CONTEXT_MENU 监听根本收不到聊天里的右键**，所以聊天回答只有 Copy / Make ticket...，没有 Add to note。这是「没有 Add to note」的真正根因，必须让聊天里的选区走 Reader 菜单（或在 Reader 菜单里补全四项） |
| 3. 点通知里的 Open，新票没打开 | `browser/readerContextMenu.ts:288-298` `notifyOpenedTicket()` | 只用 `revealResourceInPane`（在树里选中）。对照 UI-177 的做法（`selectionTicketService.ts:134-140`）：先 `editorService.openEditor(new EntityDetailEditorInput(folder, ticketId), { pinned: true })` 再 reveal。Reader 缺第一步 |
| 4. Esc 仍建笔记 | 同 0122 第 3 条 | 同 0122 第 3 条 |
| 5. 卡片里的聊天只显示 32px | `browser/readerWidget.ts:160-162`（`.reader-chat-host`）；`browser/media/reader.css:217-225`（`flex:1; min-height:220px`）；`browser/readerChatHost.ts:41-47`（`.reader-chat-docked` 只有 `height:100%`） | `.reader-chat-docked` 没有 `flex:1 / min-height:0`，docked 模式下 CenteredChatWidget 的内部高度没被撑开；实际像素要在真实程序里量 |

## 四、真实 Note 票的字段格式（必须照抄，见文件末尾「五」）

`common/readerNotes.ts` 的解析要照真实票文件写，所以先从真实程序里建出一张 note 子票、读它的 `.agents/README.md`，把字段行抄进本文件（下一步做，抄完补在下面）。

判类型用的行：`- **Ticket Type**: note`
标题用的行：`- **Title**: <标题>`
正文用的行：`- **Description**: <正文>`（单行，多行用 `<br>` 连接；长正文存成 `@file(.agents/fields/<key>.txt) sha256:... chars:...` 引用）

## 五、真实 note 票文件实样（从真实程序建出的票里读到的）

来源：临时探针脚本 `/tmp/reader_t3/reader_note_probe.mjs` 在真实程序（dark）里打开一张合成工作区 `RDR-Reader`（票号前缀 **RDR**，不是 DEMOW）的 Reader 票，用真实右键 + 真实键盘（`.quick-input-widget input` 里 fill 标题后按 Enter）执行 Make note，然后读程序建出的票文件夹。日志 `/tmp/reader_t3/probe-dark.log`，截图 `/tmp/reader_t3/probe-dark/1-note-title.png`、`2-note-made.png`，事实 `/tmp/reader_t3/probe-dark/facts.json`。

程序建出的票：**RDR-0002**（父票 RDR-0001 下）。文件夹里只有 `.agents`，内容是 `README.md`、`Worklogs`、`instruction.md`、`template_snapshot.json`、`ticket.md`、`worklog.md`；**没有 `fields/` 目录**（短描述的 note 不生成字段文件）。

`.agents/README.md` 逐字照抄（这是单测夹具要照的样子）：

```
# RDR-0002

- **Workspace ID**: RDR-0000
- **Ticket ID**: RDR-0002
- **Ticket Path**: RDR-0001/RDR-0002
- **Ticket Type**: note
- **Title**: My own note title
- **Description**: > Line 1: the quick brown<br>(Source: a.txt)<br><br>## My notes
- **Ego MDs Paths**:
  - [instruction.md](RDR-0001/RDR-0002/.agents/instruction.md)
  - [README.md](RDR-0001/RDR-0002/.agents/README.md)
  - [ticket.md](RDR-0001/RDR-0002/.agents/ticket.md)
  - [worklog.md](RDR-0001/RDR-0002/.agents/worklog.md)
```

`.agents/ticket.md` 逐字照抄（Profile 部分，判类型也用得到）：

```
# RDR-0002

## Overview

- **Workspace ID**: RDR-0000
- **Ticket ID**: RDR-0002
- **Ticket Path**: RDR-0001/RDR-0002
- **Ticket Type**: note
- **Type Definition**: A Note stores unstructured research, memos, and knowledge-base items.

### Profile Data
- **Created By**: User
- **Owner Account**: autotest
- **Created At**: 2026-12-26 04:03
- **Ticket Code**: RDR
- **Last Updated At**: 2026-12-26 04:03
- **Last Updated By**: User

### Self Defined Data (If any)
- **Self Defined Data Structure**: None
- **Self Defined Data Value**: None

- **Current AI Agent**: None
- **Status**: Todo
- **Priority**: Medium
```

由此确认的真实约定（单测按这个写，不自己编格式）：
1. 判类型看 `- **Ticket Type**: note`，README 和 ticket.md 两个文件都写这一行。
2. 标题看 `- **Title**:`（真实值就是我敲进去的 `My own note title`，说明标题输入框真的生效）。
3. 正文看 `- **Description**:`，是**单行**、多行用 `<br>` 连接；Make note 写出的正文形如 `> <引用首行><br>(Source: <文件名>)<br><br>## My notes`。
4. 票号前缀由工作区决定（这次是 `RDR-`），所以读票逻辑里不能出现任何写死的前缀。

## 五之二、探针顺带看到的界面事实（dark，截图 `2-note-made.png`）

- 笔记列表**已经**显示真实标题 `My own note title` 和摘录 `Line 1: the quick brown`（`listed: 1`，行标题数组 `["My own note title"]`）——0128 第 1 条的「列表显示原始票数据」在当前代码上已不复现，但仍要在两种主题下各看一遍。
- 通知 `Note RDR-0002 created under this ticket.` 带一个 **Open** 按钮（截图右下角）——按钮在，点了会不会真打开票要单独测（现在代码只 reveal 不 open）。
- 聊天宿主实测高度：`.reader-chat-host` 261px、`.reader-chat-docked` 259px，卡片本身 560px、笔记区 261px。截图里 Agent Central 的消息区只露出很窄一条、输入框被下沿切掉——0128 第 5 条的「聊天太小」确实存在，但不是 32px，而是右栏被笔记和音频挤掉后聊天只剩约 1/3 高度。
- 控制台只有内置扩展未编译的 `Cannot find module .../out/extension.js` 一类噪音，没有 Reader 自己的报错。

## 六、编译与测试基线（实测）

- 命令：`cd /Users/aimery/repos/any_agent_wt/reader && npm run transpile-client`
- 结果：退出码 0，日志 `/tmp/t3_compile_base.log`，`grep -c "error TS" /tmp/t3_compile_base.log` = **0**（提交预算 126，余量 126）。
- 单测基线：`node --test out/vs/workbench/contrib/reader/test/common/readerNotes.test.js` → 12 tests / 12 pass / 0 fail。
  注意：必须从仓库根目录跑，测试文件里的相对导入（`../../../../../base/common/uri.js`）依赖 `out/` 的目录结构，把编译后的测试文件复制到别处会 `ERR_MODULE_NOT_FOUND`。

## 七、官方检查脚本覆盖了什么（不改这个脚本）

`scripts/anyag_autotest/reader_review_run.mjs`（只读）已覆盖：txt/md/pdf 三张票、`.reader-doc-text` 右键菜单项、Ask AI、Make note（Enter 接受建议标题）、`.reader-notes-refresh` 计数、读 note 票 README 前 700 字、Make ticket 后按 Esc、Read aloud 无语音、`audio` 播放器计数、PDF 页面/按钮/控制台。
**没覆盖、要在 reader 分支自己补检查的**：Add to note 追加到已有笔记、笔记详情里的右键、通知 Open 打开新票、Make note 标题框改标题与 Esc 取消、聊天宿主实际高度、非 DEMOW 票号的工作区（脚本支持 `RDR_CODE` 环境变量换票号前缀）。
脚本用法：`ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_review_run.mjs [dark|light]`，结果写 `scripts/anyag_autotest/results/reader_review/<theme>/`（`facts.json` + 截图）。
