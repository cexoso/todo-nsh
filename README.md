# Todo List（桌面版）

基于 Tauri（Rust 后端 + WebView2 前端）的桌面待办程序。每个待办项都是一个 Markdown 文件，不依赖数据库。界面样式、交互与图标与 Electron 版本保持一致。

## 构建环境

- Rust 工具链：`stable-x86_64-pc-windows-gnu`（见 `rust-toolchain.toml`）
- MinGW-w64（需要 `gcc`、`windres`、`dlltool` 等），构建时加入 `PATH`
- Windows 已内置 WebView2 运行时

`src-tauri/.cargo/config.toml` 已配置使用 `rust-lld` 链接，避免旧版 MinGW gcc 链接导致导入表异常。

## 开发运行

```bash
export PATH="/d/ProgramFiles/mingw64/bin:$PATH"
cd src-tauri
cargo run
```

## 打包 Windows 目录版

```bash
bash scripts/build-tauri-win.sh
```

产物位于 `dist/tauri-win/`。打包脚本会自动选择工具链：

- 检测到 Visual Studio C++ 工具链（`cl.exe`，需安装「使用 C++ 的桌面开发」工作负载）时使用 MSVC 工具链，`webview2-com-sys` 会把 `WebView2Loader` 静态链接进 exe，**产物只有单个 `待办.exe`**。
- 未检测到时回退到 GNU（MinGW）工具链，同时产出 `WebView2Loader.dll`，两者必须放在同一目录，否则 WebView2 初始化会报「找不到 WebView2Loader.dll」。

整个目录可直接拷贝到 Windows 电脑运行，无需安装。打包不会带上 `data/` 中的个人数据。

若需要单文件 exe，请以管理员身份执行一次（Visual Studio 安装需要提权）：

```powershell
& "C:\Program Files (x86)\Microsoft Visual Studio\Installer\setup.exe" modify `
  --installPath "D:\Program Files\Microsoft Visual Studio\18\Community" `
  --add Microsoft.VisualStudio.Workload.VCTools --quiet --norestart
```

安装完成后重新执行 `bash scripts/build-tauri-win.sh` 即可得到单文件版本。

## 功能

- 左侧顶部输入框输入内容后按回车即可快速创建待办。
- 点击「专注」开始 25 分钟倒计时，整个界面弹出专注遮罩显示大号倒计时；遮罩不可手动关闭、点击空白处无效，只能点击「停止专注」结束（或倒计时自然归零）。倒计时仅在内存中运行，不写文件、不做记录。
- 详情页工具栏的「专注」按钮用于专注完成当前任务：点击后弹出同一专注浮层，上方显示 25 分钟倒计时，下方以只读方式展示该待办的 Markdown 内容（可选择复制，不可编辑），点击「停止专注」结束。
- 点击左侧列表项，在右侧查看详情；详情默认为 Markdown 预览模式，双击预览内容即可进入源码编辑并将光标定位到双击处，输入后自动保存；点击「完成」或按 `Esc` 返回预览模式。
- 待办详情页可通过「优先级」下拉框设置 0–7 级（数字越大优先级越高），列表按优先级从高到低展示，并显示 `P0`–`P7` 标记。优先级写在 Markdown 文件的 frontmatter（`---` 区块）中，默认 0；预览时该区块不会显示。
- 点击待办列表项右侧的 `✓` 按钮将其移入 `done/<完成日期>/` 目录；「已完成」标签页按日期分组展示。
- 已完成的项不可编辑；点击「重做」会复制一份到 `todo/` 列表，原文件保留。复制时会自动去掉旧文件名开头的日期时间戳（如 `20261216-181718-`）；若目标目录已有同名文件，仍按 `-1`、`-2` 追加后缀。
- 双击详情页顶部的待办名称可直接重命名（对应 Markdown 文件同步改名，同名自动追加后缀）；按 `Enter` 或失焦保存，按 `Esc` 取消。
- 点击「删除」并在弹窗中确认后移除对应的 Markdown 文件（取消或按 `Esc` 不删除）。
- 点击详情页工具栏的「打印」会弹出标题为「打印 - 待办名称」的打印预览框（撑满窗口高度，A4 纸张预览）：可预览打印内容，选择打印机、单双面打印（单面打印 / 双面长边翻转）与份数，点击「打印」后通过 Rust 直接调用 Windows 打印接口（GDI）提交给所选打印机。若正处于编辑模式会先保存并切回预览再打开打印框。
- 支持将 `.md` / `.txt` 文件拖入窗口添加待办：`.md` 保持原文与优先级，文件名取原文件名；`.txt` 自动转为 Markdown，以文件名作为一级标题写入 `todo/` 目录；同名自动追加 `-1`、`-2` 后缀。
- 左下角悬浮的文件夹按钮可在 Windows 资源管理器中打开 `data` 目录。
- 程序会实时监听 `data/todo/` 与 `data/done/`（含子目录）：外部新增、修改、删除 Markdown 文件后，左侧列表和当前详情会自动刷新；编辑中的文本不会被外部变更覆盖。
- 同步通过 Gitee REST API 实现，**不依赖本地 Git 客户端**。配置以独立加密文件 `sync-config.enc` 保存在系统应用数据目录（不写入 `data/`、不会被同步），内容使用内置高强度口令经 scrypt 派生密钥 + AES-256-GCM 加密。首次点击「同步」或点击左下角悬浮的齿轮设置按钮时弹出配置框，填写 git remote 地址（如 `https://gitee.com/your-name/repo.git` 或 `git@gitee.com:your-name/repo.git`）、分支、仓库内目录（可选）及 Gitee 私人令牌（`access_token`）；再次打开设置会回显已保存的令牌。
- 点击「同步」会打开操作步骤弹窗，依次显示「校验配置 → 下载服务器更新 → 自动合并冲突文件 → 上传本地变更 → 完成同步」，执行期间不能关闭，完成后显示下载/上传/合并数量摘要。同步依据文件 Git blob SHA 与上次同步基线做双向增量同步：本地与远端同时被修改的文件会**自动按行合并**（保留双方内容），合并结果同时写回本地并提交到服务器，不再因冲突而中断同步。

## 数据存储

```
data/
├── todo/                 待办项，每项一个 .md 文件
└── done/YYYY-MM-DD/*.md  已完成项，按完成日期归档
```

数据目录默认在 exe 同级目录下创建 `data/`；旧版根目录下的 `todo/`、`done/` 会在启动时自动迁入 `data/`。如需更换位置，可在启动前设置环境变量 `TODO_LIST_DATA_DIR` 指向新的数据目录。

文件名（去掉 `.md`）作为列表标题，Markdown 文件首个非空行用于生成文件名。快速创建的内容会以 H1 标题（`# 内容`）写入；若输入本身已是标题，会统一规范为 H1，不会重复添加 `#`。创建、完成、重做时若目标目录已有同名文件，会自动追加 `-1`、`-2` 等后缀，不会覆盖原文件。

## 项目结构

```
src-tauri/            Rust 后端（Tauri 2）
  src/main.rs         命令注册与窗口初始化
  src/storage.rs      文件存储（todo / done、优先级、导入、重命名等）
  src/markdown.rs     frontmatter 与优先级解析
  src/gitee.rs        Gitee REST API 客户端
  src/sync.rs         双向增量同步与冲突自动合并
  src/secure.rs       AES-256-GCM 配置加密
  src/watcher.rs      目录实时监听
  src/print.rs        Windows 打印机枚举与 GDI 打印
  icons/              应用图标
renderer/             前端页面（index.html / styles.css / renderer.js）
  tauri-shim.js       前端 todoApi 到 Tauri 命令的桥接
  vendor/marked.umd.js Markdown 渲染库
scripts/build-tauri-win.sh  目录版打包脚本
```

## 测试

```bash
cd src-tauri
export PATH="/d/ProgramFiles/mingw64/bin:$PATH"
cargo test
```
