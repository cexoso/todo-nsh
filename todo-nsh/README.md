# 待办（NSH / TSX + SQLite）

这是原 Tauri 待办应用的 NSH 重构版本。旧的 `src-tauri/`、`renderer/` 和 `scripts/` 暂时保留，方便对照和回退；新实现全部放在 `todo-nsh/`。

## 重构目标

- 用 NSH 的 `mixed` 模式：TSX 负责界面、状态和业务动作，Rust 只负责 SQLite 持久化。
- 使用 SQLx 操作本地 SQLite，不使用 mock 取代真实数据库。
- 用 `nsh test` 驱动真实 TSX 界面和真实 SQLite，做行为级 BDD。
- 尽量减少自写 Rust 的体积和改动频率，降低 Rust 重建成本。

## TSX 与 Rust 的边界

NSH 的 TSX 不是 WebView 页面，而是编译到 NSH 的 Rust 渲染引擎中运行。因此“TSX 驱动 Rust 渲染”可以理解为：

- 应用声明、布局、交互和业务规则由 TSX 表达；
- 真正的绘制、窗口、输入和平台适配由 NSH 自身的 Rust 引擎完成；
- 本项目的 Rust 不参与绘制，只作为 `todo-native` 原生模块提供数据库能力。

这样可以避免把业务逻辑重新写进 Rust。TSX 修改可热更新；只有 SQLite 接口变化时才需要重新编译 Rust。

需要注意：NSH 运行时、SQLx 和 Tokio 的首次 Rust 构建仍然会产生较大的 `target/`；这部分是生成物，已由 `.gitignore` 忽略。少写 Rust 能减少业务层的 Rust 改动和重复编译，但不会消除框架本身的首次构建成本。

## 目录

```text
App.tsx                          NSH 应用入口
src/store.ts                     signal 状态与应用动作
src/pages/                       页面
src/components/                  待办列表、详情、已完成列表
src/ui/                          通用按钮
ext/todo-native/src/lib.rs       SQLx + SQLite 原生模块
ext/todo-native/migrations/      数据库 schema
tests/features/todo.feature      可读的行为规格
tests/features/todo.test.tsx     执行入口
tests/steps/todo.ts              真实 UI 操作步骤
tests/bdd.ts                     轻量 Given/When/Then DSL
vendor/nsh-platform-macos/       NSH 0.11.1 的原生弹窗延迟补丁（见下）
```

## 数据存储

正式运行时数据库位于 NSH 提供的应用数据目录：

```text
<nsh_core::data_dir()>/todos.sqlite3
```

表结构在 `ext/todo-native/migrations/0001_init.sql`：

```sql
todos(id, title, body, priority, status, created_at, updated_at, completed_at)
```

SQLx 只启用当前需要的 feature：`runtime-tokio`、`sqlite`、`derive`，没有引入 MySQL/PostgreSQL 依赖。

`nsh test` 的 headless 引擎按设计不提供 `data_dir`。测试会在 NSH 应用 storage 中写入一个测试数据库文件名，Rust 只在 `data_dir` 不存在时读取它，并在系统临时目录为每个场景创建独立 SQLite 文件。正式运行始终优先使用 `nsh_core::data_dir()`，不会走测试分支。

## BDD 与测试

运行：

```sh
cd todo-nsh
nsh check
nsh test
```

测试不是组件快照，也不是 mock 数据库，而是通过 `nsh/test`：

- 打开真实应用引擎；
- 输入文字、点击按钮、操作删除确认框；
- 观察列表、详情、提示和页面状态；
- 让 Rust 模块读写真实 SQLite；
- 关闭并重新打开应用，验证数据持久化。

当前共有 18 个行为/持久化测试：

- 13 个 UI 行为场景；
- 5 个 Rust/SQLite 单元测试；
- 其中 1 个 UI 场景验证删除确认期间的用户反馈。

`todo.feature` 是可读的产品规格；执行入口是与它对应的 TSX 场景，因为 NSH 0.11 没有内建 Gherkin runner。新增或修改场景时，应同时更新 `.feature`、场景函数和步骤，保持三者一致。

## 已覆盖的旧功能

- 快速创建待办；
- 编辑标题、正文和优先级；
- 按优先级排序；
- 完成、已完成列表、重做；
- 取消删除、确认删除；
- 切换待办/已完成视图；
- 数据在应用重启后保留。

## 尚未迁移

以下旧功能尚未进入当前重构版本，不能把当前目录当作完整功能替换：

- Markdown 渲染/预览与双击编辑；
- 专注 25 分钟计时；
- Windows 打印；
- Gitee 同步和加密配置；
- 文件监听、拖拽导入；
- 在系统文件管理器中打开数据目录；
- 旧 Markdown 文件数据导入 SQLite。

旧项目中有两个 Rust 测试，分别位于 `src-tauri/src/markdown.rs` 和 `src-tauri/src/sync.rs`。它们针对 Markdown/frontmatter 和 Gitee 同步，与新的 SQLite schema 不直接复用；新实现用 SQLite 单元测试和真实 UI BDD 覆盖当前已经迁移的核心行为。

## 构建与运行

```sh
nsh run                         # 当前平台
nsh build                       # 生成可分发 bundle
nsh test                        # Rust 测试 + headless BDD
nsh test --coverage             # TypeScript 覆盖率
nsh test --target macos         # 在真实 macOS host 上跑同一组步骤
```

如需回收构建缓存，可在 `todo-nsh/` 或 `ext/todo-native/` 执行 `cargo clean`；不建议把 `target/` 提交到仓库。

父仓库根目录的 Rust 工具链和 `rust-lld` 配置原本是 Windows Tauri 专用的。新目录使用自己的 `rust-toolchain.toml`（`stable`），根 `.cargo/config.toml` 已收窄为只对 `x86_64-pc-windows-gnu` 生效，避免影响 NSH 在其他平台构建。

## macOS 系统删除确认框补丁

NSH 0.11.1 在 macOS 上把普通 `AlertDialog` 作为 `NSAlert` sheet 展示。AppKit 的 sheet 打开路径会先在 `NSSheetMoveHelper`/`NSMoveHelper` 中做约 250–400 ms 的动画准备，期间窗口服务器没有可发布的中间帧，所以用户看到的是“先卡住、再快速淡入”。

项目通过 `Cargo.toml` 的 `[patch.crates-io]` 指向 `vendor/nsh-platform-macos`：

- 普通警示框仍由 `nsh/base` 的 `AlertDialog` 创建，仍是原生 `NSAlert`；
- 原生警示框显式使用应用图标，避免 development host 回退到系统通用文件夹图标；
- 普通警示框改用 app-modal `runModal()`，并设置 `NSWindowAnimationBehavior::None`；
- action sheet 继续保留 sheet 语义。

这个补丁需要 stable 渠道的 `nsh 0.11.1 (9b9260c)`。nightly 构建会把自己的 Git revision 强制写入所有 NSH crate，忽略本项目的 `[patch.crates-io]`，卡顿会重新出现；可用 `nsh upgrade stable` 切回并重新运行 `nsh check` 确认没有补丁被忽略的警告。

这是对 NSH 0.11.1 的最小本地补丁，集中修改在 `vendor/nsh-platform-macos/src/system.rs`。升级 NSH 或上游修复后应删除 vendored crate 和 `Cargo.toml` 中的 patch，并重新做真实 host 时序验证。

## 后续建议

1. 先确定产品优先级：Markdown 预览、专注计时和导入，哪个先恢复。
2. 为 Markdown 导入定义从旧文件到 SQLite 的稳定迁移规则。
3. 视需要把 `todo.feature` 接入正式 Gherkin parser；目前优先保留清晰的 TSX 行为测试。
4. 功能对齐并通过验收后，再删除旧的 `src-tauri/`、`renderer/` 和 `scripts/`。
