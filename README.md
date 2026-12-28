# Todo NSH

一个完全本地运行的桌面待办应用，使用 [NSH](https://nsh.dev/) 的 TSX 界面与 SQLite 持久化。界面、状态和业务动作由 TSX 表达，Rust 只提供数据库访问。

## 功能

- 快速创建待办；
- 编辑标题、Markdown 正文和优先级（P0–P7）；
- 按优先级排序；
- 完成、已完成列表、重做；
- 取消或确认删除；
- 待办和已完成视图切换；
- 数据在应用重启后保留。

当前版本聚焦本地核心流程。Markdown 预览、专注计时、导入与同步等功能不在这一版范围内。

## 技术边界

NSH 的 TSX 不是 WebView 页面，而是由 NSH 编译并运行在其 Rust 渲染引擎中：

- 应用声明、布局、交互和业务规则由 TSX 表达；
- 绘制、窗口、输入和平台适配由 NSH 自身的 Rust 引擎负责；
- 项目的 Rust 原生模块 `todo-native` 只负责 SQLx + SQLite 持久化。

因此，TSX 修改可以热更新；只有数据库接口或原生模块变化时才需要重新编译 Rust。NSH、SQLx 和 Tokio 的首次构建仍会产生较大的 `target/`，该目录不会提交到 Git。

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
tests/features/todo.test.tsx     行为场景执行入口
tests/steps/todo.ts              真实 UI 操作步骤
tests/bdd.ts                     轻量 Given/When/Then DSL
vendor/nsh-platform-macos/       NSH 0.11.1 的 macOS 弹窗补丁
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

SQLx 只启用当前需要的 feature：`runtime-tokio`、`sqlite`、`derive`。

`nsh test` 的 headless 引擎按设计不提供 `data_dir`。测试会在 NSH 应用 storage 中写入一个测试数据库文件名，Rust 只在 `data_dir` 不存在时读取它，并在系统临时目录为每个场景创建独立 SQLite 文件。正式运行始终优先使用 `nsh_core::data_dir()`。

## 开发与测试

需要已安装 NSH CLI 和 Rust stable：

```sh
nsh check
nsh test
```

也可以在真实 macOS host 上运行同一组行为场景：

```sh
nsh test --target macos
```

测试通过 `nsh/test` 打开真实应用引擎，执行输入、点击、删除确认和页面观察，并直接读写真实 SQLite。关闭再打开应用也由同一个行为场景验证。

`tests/features/todo.feature` 是可读的产品规格；执行入口是与它对应的 TSX 场景，因为 NSH 0.11 没有内建 Gherkin runner。新增或修改场景时，应同时更新 `.feature`、场景函数和步骤。

构建与运行：

```sh
nsh run
nsh build
nsh test --coverage
```

如需回收构建缓存，可在仓库根目录或 `ext/todo-native/` 执行 `cargo clean`。

## macOS 弹窗补丁

NSH 0.11.1 在 macOS 上把普通 `AlertDialog` 作为 `NSAlert` sheet 展示。AppKit 的 sheet 打开路径会在 `NSSheetMoveHelper`/`NSMoveHelper` 中停留约 250–400 ms 才发布首帧，用户会先看到短暂停顿，再看到弹窗淡入。

项目通过 `Cargo.toml` 的 `[patch.crates-io]` 指向 `vendor/nsh-platform-macos`：

- 普通警示框仍由 `nsh/base` 的 `AlertDialog` 创建，仍是原生 `NSAlert`；
- 原生警示框显式使用应用图标，避免 development host 回退到系统通用文件夹图标；
- 普通警示框改用 app-modal `runModal()`，并设置 `NSWindowAnimationBehavior::None`；
- action sheet 继续保留 sheet 语义。

这个补丁依赖 stable 渠道的 `nsh 0.11.1 (9b9260c)`。nightly 构建会把自己的 Git revision 写入所有 NSH crate，忽略本项目的 `[patch.crates-io]`；可用 `nsh upgrade stable` 切回并重新运行 `nsh check` 确认补丁未被忽略。

这是对 NSH 0.11.1 的最小本地补丁，集中修改在 `vendor/nsh-platform-macos/src/system.rs`。升级 NSH 或上游修复后应删除 vendored crate 和 `Cargo.toml` 中的 patch，并重新做真实 host 时序验证。
