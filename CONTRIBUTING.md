# 开发与目录约定

## 从源码构建

推荐使用 Windows 和 Node.js 20。执行以下命令安装锁定版本的依赖，并生成当前版本的 VSIX。

```powershell
npm ci
npm run package
```

打包会依次执行 ESLint、TypeScript 编译和 PAK 运行时检查。产物位于 `artifacts/releases/vscode-marketplace/`。本地默认使用仓库内的 M2 原生程序。修改 M2 源码后，请先安装 Visual Studio C++ x64 构建工具和 Windows SDK，再执行 `npm run build:m2-native`。

## 验证安装包

在项目根目录用 PowerShell 解压本轮安装包，验证主入口、动态 Worker、本地模块与运行库，并从包内启动 PAK 离线引擎。

```powershell
$manifest = Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json
$vsix = "artifacts/releases/vscode-marketplace/$($manifest.name)-$($manifest.version).vsix"
$dest = Join-Path $env:TEMP ("boo-vsix-" + [guid]::NewGuid())
[System.IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $vsix).Path, $dest)
$extension = Join-Path $dest 'extension'
npm run verify:packaged-dependencies -- $extension
if ($LASTEXITCODE) { throw "VSIX 依赖验证失败" }
$previous = $env:BOO_PAK_BRIDGE_BIN
try {
  $env:BOO_PAK_BRIDGE_BIN = Join-Path $extension 'tools/PakBridge/bin'
  npm run verify:pak-runtime
  if ($LASTEXITCODE) { throw "包内 PAK 运行时验证失败" }
} finally {
  $env:BOO_PAK_BRIDGE_BIN = $previous
}
```

这些检查覆盖安装包的依赖、版本和运行时。界面交互、真实服务端或游戏客户端的兼容性需要在对应环境中另行验证。

## 文件应该放在哪里

| 内容 | 目录 | 是否进入 Git |
| --- | --- | --- |
| 扩展源码 | `src/` | 是 |
| 运行数据、页面、语法、主题和图标 | `data/`、`media/`、`syntaxes/`、`themes/`、`resources/` | 是 |
| 使用指南、技术说明和历史报告 | `docs/` | 是 |
| 构建、数据维护和发布工具 | `tools/` | 是 |
| PAK、M2 运行时与 MDB 桥接脚本 | `tools/PakBridge/bin/`、`tools/M2Reloader/runtime/`、`tools/AccessBridge/` | 是 |
| npm 依赖、TypeScript 输出 | `node_modules/`、`out/` | 否 |
| 当前安装包 | `artifacts/releases/vscode-marketplace/` | 否 |
| 测试脚本、夹具、历史包、日志及个人资料 | 仓库外的本地目录 | 否 |

`data/audit-report/` 保留语言数据维护所需的审计基线。删除源码后请检查 `out/` 中是否残留旧文件。分别核查 `.gitignore` 与 `.vscodeignore`，确保源码仓库和安装包都不包含个人数据、账号凭据或用户补丁。

## PAK 运行时

维护说明见[工具目录](tools/README.md)。重新构建需要 Python 3.12、cx_Freeze、pycryptodome 和 unicorn。先在独立目录构建并完成验证，再替换 `bin/`。用 Python 3.12 运行 `tools/PakBridge/verify-frozen-source.py <bin目录>` 可核对核心冻结模块与源码。

## 提交与发布

提交前请检查改动和未跟踪的生产文件，显式暂存所需路径。推送到 `main` 后，GitHub Actions 构建 M2、编译扩展、检查代码、打包并验证 VSIX。构建成功后可在该次运行的产物中下载 `vsix`。只有推送与扩展版本匹配的 `v*` 标签才会触发商店发布。
