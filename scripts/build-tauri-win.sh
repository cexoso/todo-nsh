#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR/src-tauri"

VSWHERE="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
MSVC_AVAILABLE=0
if [ -f "$VSWHERE" ]; then
  if "$VSWHERE" -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 \
      -format value -property installationPath | grep -q .; then
    MSVC_AVAILABLE=1
  fi
fi

if [ "$MSVC_AVAILABLE" = "1" ]; then
  # MSVC 工具链：WebView2Loader 会被静态链接进 exe，产物只有单个可执行文件
  echo "检测到 Visual Studio C++ 工具链，使用 MSVC 工具链构建"
  TOOLCHAIN="+stable-x86_64-pc-windows-msvc"
  # MSVC 使用默认的 link.exe，清空 GNU 专用的 rust-lld 设置
  export RUSTFLAGS=""
else
  # GNU 工具链：需要 MinGW-w64（windres / gcc / dlltool）
  if [ -d "/d/ProgramFiles/mingw64/bin" ]; then
    export PATH="/d/ProgramFiles/mingw64/bin:$PATH"
  fi
  if ! command -v gcc >/dev/null 2>&1; then
    echo "未找到 gcc，请安装 MinGW-w64 或 Visual Studio C++ 工具链" >&2
    exit 1
  fi
  echo "未检测到 Visual Studio C++ 工具链，使用 GNU(MinGW) 工具链构建"
  TOOLCHAIN="+stable-x86_64-pc-windows-gnu"
fi

cargo $TOOLCHAIN build --release

OUT_DIR="$ROOT_DIR/dist/tauri-win"
mkdir -p "$OUT_DIR"

if ! cp "target/release/todo-list-desktop.exe" "$OUT_DIR/待办.exe"; then
  echo "复制失败：目标文件可能正在运行，请先关闭「待办.exe」后重试" >&2
  exit 1
fi

# 仅当 exe 仍依赖 WebView2Loader.dll 时才附带该 DLL（MSVC 工具链下已静态链接，无需附带）
NEEDS_DLL=1
if [ "$MSVC_AVAILABLE" = "1" ]; then
  # MSVC 下 webview2-com-sys 静态链接 WebView2LoaderStatic
  NEEDS_DLL=0
elif command -v objdump >/dev/null 2>&1; then
  if ! objdump -p "target/release/todo-list-desktop.exe" | grep -q "DLL Name: WebView2Loader.dll"; then
    NEEDS_DLL=0
  fi
fi

if [ "$NEEDS_DLL" = "1" ] && [ -f "target/release/WebView2Loader.dll" ]; then
  cp "target/release/WebView2Loader.dll" "$OUT_DIR/WebView2Loader.dll"
else
  rm -f "$OUT_DIR/WebView2Loader.dll"
fi

echo "构建完成：$OUT_DIR/待办.exe"
