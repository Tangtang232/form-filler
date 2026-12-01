param(
  [string]$Target = (Join-Path $env:LOCALAPPDATA 'AI-Autofill\extension'),
  [switch]$NoLaunch
)
$ErrorActionPreference = 'Stop'

function Say($text, $color = 'Gray') { Write-Host $text -ForegroundColor $color }

$src = Join-Path $PSScriptRoot 'extension'
if (-not (Test-Path (Join-Path $src 'manifest.json'))) {
  Say "找不到插件文件：$src" 'Red'
  Say '请把整个压缩包解压后，再双击 Install.bat。' 'Yellow'
  if (-not $NoLaunch) { Read-Host '按回车键退出' | Out-Null }
  exit 1
}

$isUpdate = Test-Path (Join-Path $Target 'manifest.json')
$version = (Get-Content (Join-Path $src 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version

# 1. 复制到固定目录（覆盖旧版本）
if (Test-Path $Target) { Remove-Item $Target -Recurse -Force }
New-Item -ItemType Directory -Force $Target | Out-Null
Copy-Item (Join-Path $src '*') $Target -Recurse -Force

# 2. 路径放进剪贴板
Set-Clipboard -Value $Target

Write-Host ''
Say '==================================================' 'DarkGreen'
Say "  自动填表  v$version" 'Green'
Say '==================================================' 'DarkGreen'
Say "插件已放到：$Target"
Say '（这个路径已经复制到剪贴板）' 'DarkGray'
Write-Host ''

if ($isUpdate) {
  Say '这是更新。只需要一步：' 'Cyan'
  Say '  在打开的扩展页面里，找到「自动填表」，点它下面的「重新加载」(↻)。'
} else {
  Say '第一次安装，在马上打开的 Edge 扩展页面里做 3 步：' 'Cyan'
  Say '  ① 打开左下角的「开发人员模式」开关'
  Say '  ② 点上方出现的「加载解压缩的扩展」按钮'
  Say '  ③ 在弹出的选择文件夹窗口里，点地址栏，按 Ctrl+V 粘贴，回车，再点「选择文件夹」'
  Write-Host ''
  Say '装好后会自动打开设置页，按页面上的三个步骤操作即可。' 'Green'
  Say '小提示：Edge 启动时如果提示「关闭开发人员模式扩展」，点「保留」即可。' 'DarkGray'
}
Write-Host ''

# 3. 打开 Edge 扩展页
if (-not $NoLaunch) {
  $edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) {
    Start-Process $edge 'edge://extensions/'
  } else {
    Say '没找到 Edge，请手动打开 Edge，在地址栏输入 edge://extensions 回车。' 'Yellow'
  }
  Read-Host '完成后按回车键关闭这个窗口' | Out-Null
}
