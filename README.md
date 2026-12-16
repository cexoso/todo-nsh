# Todo List（桌面版）

基于 Electron 的桌面待办程序。每个待办项都是一个 Markdown 文件，不依赖数据库。

## 运行

```bash
npm install
npm start
```

如果 `npm install` 后 Electron 二进制未下载完成（启动报 `Electron failed to install correctly`），可设置镜像重试：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js
```

## 功能

- 左侧顶部输入框输入内容后按回车即可快速创建待办。
- 点击左侧列表项，在右侧查看详情；详情默认为 Markdown 预览模式，点击「编辑」切换为源码编辑，输入后自动保存。
- 点击待办列表项右侧的 `✓` 按钮将其移入 `done/<完成日期>/` 目录；「已完成」标签页按日期分组展示。
- 已完成的项不可编辑；点击「重做」会复制一份到 `todo/` 列表，原文件保留。复制时会自动去掉旧文件名开头的日期时间戳（如 `20261216-181718-`）；若目标目录已有同名文件，仍按 `-1`、`-2` 追加后缀。
- 点击「删除」移除对应的 Markdown 文件。
- 程序会实时监听 `data/todo/` 与 `data/done/`（含子目录）：外部新增、修改、删除 Markdown 文件后，左侧列表和当前详情会自动刷新；编辑中的文本不会被外部变更覆盖。
- 点击左上角「同步」会打开操作步骤弹窗，实时显示「检查配置 → 暂存 → 提交 → 拉取 → 推送」各步骤状态。执行期间不能关闭（点击空白处无效，无关闭按钮），只有同步完成或失败终止后才出现「关闭」按钮。若 `data/` 已关联带远程地址的 Git 仓库，会先提交本地改动（保证工作区干净）再执行 add → commit → pull --rebase → push，避免 rebase 因未暂存修改而失败；否则在弹窗中给出手动配置命令，程序不会自行初始化或改动 Git 配置。

## 数据存储

```
data/
├── todo/                 待办项，每项一个 .md 文件
└── done/YYYY-MM-DD/*.md  已完成项，按完成日期归档
```

开发运行时数据目录在项目根目录；打包后的目录版会在 exe 同级创建 `data/`。旧版根目录下的 `todo/`、`done/` 会在启动时自动迁入 `data/`。如需更换位置，可在启动前设置环境变量 `TODO_LIST_DATA_DIR` 指向新的数据目录。

文件名（去掉 `.md`）作为列表标题，Markdown 文件首个非空行用于生成文件名。快速创建的内容会以 H1 标题（`# 内容`）写入；若输入本身已是标题，会统一规范为 H1，不会重复添加 `#`。创建、完成、重做时若目标目录已有同名文件，会自动追加 `-1`、`-2` 等后缀，不会覆盖原文件。

## 打包 Windows 目录版

```bash
npm run build:win
```

产物位于 `dist/win-unpacked/`，整个目录可直接拷贝到 Windows 电脑运行 `待办.exe`，无需安装。打包不会带上 `data/` 中的个人数据。

## 测试

```bash
npm test
```
