<# : Kenh Video - bam dup file nay de cai hoac cap nhat tren Windows 10/11.
@echo off
rem File nay la van ban thuong, mo bang Notepad de doc truoc khi chay.
rem Phan dau (cmd) chi goi PowerShell chay phan sau cua chinh file nay.
setlocal
chcp 65001 >nul
set "SETUP_FILE=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:SETUP_FILE, [Text.Encoding]::UTF8))) %*"
set "CODE=%ERRORLEVEL%"
if not defined SETUP_NO_PAUSE pause
exit /b %CODE%
#>
# Cài Node.js, FFmpeg, Chrome, Git và Python nếu máy thiếu (qua winget), tải mã, cài thư viện và giọng đọc,
# tạo shortcut rồi mở ứng dụng. Chạy lại để cập nhật: cài đặt, video và lịch đăng được giữ nguyên.
param(
  [switch]$NoLaunch,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'KenhVideo\app'),
  [string]$Repo = 'https://github.com/TBROS68/youtube-automation-agent.git',
  [string]$Branch = 'master'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$BaseDir = Split-Path -Parent $InstallDir
$LogFile = Join-Path $BaseDir 'install.log'
$MinNode = 22
$MinFreeGB = 5

function Write-Step([string]$text) { Write-Host "`n$text" -ForegroundColor White }
function Write-Ok([string]$text) { Write-Host "  [OK] $text" -ForegroundColor Green }
function Write-Note([string]$text) { Write-Host "  [!] $text" -ForegroundColor Yellow }

# Chạy lệnh ngoài, ghi kết quả vào log và trả mã thoát. PowerShell 5.1 coi chữ ở stderr là lỗi nên phải đặt Continue.
function Invoke-Logged([string]$exe, [string[]]$arguments) {
  $ErrorActionPreference = 'Continue'
  Add-Content -LiteralPath $LogFile -Encoding UTF8 -Value "> $exe $($arguments -join ' ')"
  & $exe @arguments 2>&1 | ForEach-Object { Add-Content -LiteralPath $LogFile -Encoding UTF8 -Value ([string]$_) }
  return $LASTEXITCODE
}

function Update-SessionPath {
  $env:Path = @(
    [Environment]::GetEnvironmentVariable('Path', 'Machine'),
    [Environment]::GetEnvironmentVariable('Path', 'User'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links')
  ) -join ';'
}

function Find-Exe([string]$name) {
  $command = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($command) { return $command.Source }
}

function Find-Node {
  $exe = Find-Exe 'node'
  if ($exe -and (& $exe --version) -match '^v(\d+)' -and [int]$Matches[1] -ge $MinNode) { return $exe }
}

function Find-Chrome {
  foreach ($root in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if (-not $root) { continue }
    $exe = Join-Path $root 'Google\Chrome\Application\chrome.exe'
    if (Test-Path -LiteralPath $exe) { return $exe }
  }
}

# "python" có thể chỉ là lối tắt mở Microsoft Store, nên phải chạy thử
function Find-Python {
  $ErrorActionPreference = 'Continue'
  $candidates = @(Find-Exe 'python')
  $candidates += Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python3*\python.exe'), (Join-Path $env:ProgramFiles 'Python3*\python.exe') -ErrorAction SilentlyContinue |
    ForEach-Object { $_.FullName }
  foreach ($exe in $candidates) {
    if (-not $exe) { continue }
    & $exe -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { return $exe }
  }
}

function Install-Missing([string]$label, [string]$id, [scriptblock]$find, [string]$page) {
  $exe = & $find
  if ($exe) { Write-Ok "$label đã có"; return $exe }
  if (-not (Find-Exe 'winget')) {
    throw "Máy thiếu $label và không có winget. Cài $label ở $page rồi chạy lại file này. (Hoặc cập nhật `"App Installer`" trong Microsoft Store.)"
  }
  Write-Host "  Đang cài $label. Windows hỏi quyền thì bấm Yes."
  $common = @('install', '--id', $id, '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
  # Thử cài riêng cho người dùng trước vì không cần quyền quản trị
  $code = Invoke-Logged 'winget' ($common + @('--scope', 'user'))
  if ($code -ne 0) { $code = Invoke-Logged 'winget' $common }
  Update-SessionPath
  $exe = & $find
  if (-not $exe) { throw "Chưa cài được $label (mã $code). Cài tay ở $page rồi chạy lại file này." }
  Write-Ok "$label đã cài"
  return $exe
}

function New-Shortcut([string]$path) {
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
  $shortcut.TargetPath = Join-Path $InstallDir 'install\start.cmd'
  $shortcut.WorkingDirectory = $InstallDir
  $shortcut.WindowStyle = 7
  $shortcut.Save()
}

function Install-App {
  Write-Host 'Kênh Video: cài đặt tự động' -ForegroundColor Cyan
  Write-Host "Thư mục cài: $InstallDir"

  Write-Step '1/5 Kiểm tra máy'
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'Cần Windows 64-bit.' }
  $drive = New-Object System.IO.DriveInfo ([IO.Path]::GetPathRoot($InstallDir))
  $free = [math]::Round($drive.AvailableFreeSpace / 1GB, 1)
  if ($free -lt $MinFreeGB) { throw "Ổ $($drive.Name) chỉ còn $free GB, cần ít nhất $MinFreeGB GB." }
  Write-Ok "Còn trống $free GB"
  $running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($InstallDir) }
  if ($running) { throw 'Ứng dụng đang chạy. Đóng cửa sổ của ứng dụng rồi chạy lại file này.' }

  Write-Step '2/5 Phần mềm cần có'
  Update-SessionPath
  $git = Install-Missing 'Git' 'Git.Git' { Find-Exe 'git' } 'https://git-scm.com/download/win'
  $node = Install-Missing "Node.js $MinNode+" 'OpenJS.NodeJS.LTS' { Find-Node } 'https://nodejs.org'
  $ffmpeg = Install-Missing 'FFmpeg' 'Gyan.FFmpeg' { Find-Exe 'ffmpeg' } 'https://www.gyan.dev/ffmpeg/builds/'
  Install-Missing 'Google Chrome' 'Google.Chrome' { Find-Chrome } 'https://www.google.com/chrome/' | Out-Null

  Write-Step '3/5 Tải ứng dụng'
  if (Test-Path -LiteralPath (Join-Path $InstallDir '.git')) {
    # npm có thể tự sửa file này, làm git không cập nhật được
    Invoke-Logged $git @('-C', $InstallDir, 'checkout', '--', 'package-lock.json', 'studio/package-lock.json') | Out-Null
    $code = Invoke-Logged $git @('-C', $InstallDir, 'fetch', 'origin', $Branch)
    if ($code -eq 0) {
      $head = [IO.File]::ReadAllText((Join-Path $InstallDir '.git\HEAD')).Trim()
      if ($head -cne "ref: refs/heads/$Branch") {
        # Chuyển sang nhánh được yêu cầu, không bỏ các commit riêng trong máy
        $code = Invoke-Logged $git @('-C', $InstallDir, 'merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD')
        if ($code -eq 0) {
          if ((Invoke-Logged $git @('-C', $InstallDir, 'show-ref', '--verify', '--quiet', "refs/heads/$Branch")) -eq 0) {
            $code = Invoke-Logged $git @('-C', $InstallDir, 'merge-base', '--is-ancestor', "refs/heads/$Branch", 'FETCH_HEAD')
            if ($code -eq 0) { $code = Invoke-Logged $git @('-C', $InstallDir, 'checkout', $Branch, '--') }
          } else {
            $code = Invoke-Logged $git @('-C', $InstallDir, 'checkout', '-b', $Branch, 'FETCH_HEAD')
          }
        }
      }
    }
    if ($code -eq 0) { $code = Invoke-Logged $git @('-C', $InstallDir, 'merge', '--ff-only', 'FETCH_HEAD') }
    if ($code -ne 0) { throw 'Không cập nhật được: mất mạng, hoặc mã trong thư mục cài đã bị sửa.' }
    Write-Ok 'Đã cập nhật'
  } else {
    if ((Test-Path -LiteralPath $InstallDir) -and (Get-ChildItem -LiteralPath $InstallDir -Force | Select-Object -First 1)) {
      throw "Thư mục $InstallDir đã có file khác."
    }
    $code = Invoke-Logged $git @('clone', '--branch', $Branch, '--single-branch', $Repo, $InstallDir)
    if ($code -ne 0) { throw 'Không tải được ứng dụng từ GitHub. Kiểm tra mạng rồi chạy lại.' }
    Write-Ok 'Đã tải'
  }
  # Tạo .env từ file mẫu nếu chưa có. Chạy lại để cập nhật không ghi đè.
  foreach ($rel in @('.env', 'studio\.env')) {
    $target = Join-Path $InstallDir $rel
    if (-not (Test-Path -LiteralPath $target)) { Copy-Item -LiteralPath "$target.example" -Destination $target }
  }

  Write-Step '4/5 Cài thư viện (lần đầu mất vài phút)'
  Push-Location $InstallDir
  try { $code = Invoke-Logged (Join-Path (Split-Path -Parent $node) 'npm.cmd') @('install', '--no-audit', '--no-fund') }
  finally { Pop-Location }
  if ($code -ne 0) { throw 'Cài thư viện bị lỗi. Kiểm tra mạng rồi chạy lại.' }
  if (-not (Test-Path -LiteralPath (Join-Path $InstallDir 'studio\node_modules\hyperframes'))) {
    throw 'Xưởng video cài chưa xong. Kiểm tra mạng rồi chạy lại.'
  }
  # Chương trình đang mở chưa biết PATH mới, nên ứng dụng tự nhớ chỗ của FFmpeg
  if ((Invoke-Logged $node @((Join-Path $InstallDir 'scripts\set-env.js'), 'EXTRA_PATH', (Split-Path -Parent $ffmpeg))) -ne 0) { throw 'Không lưu được cài đặt.' }
  Write-Ok 'Đã cài thư viện'

  Write-Step '5/5 Giọng đọc'
  try {
    $python = Install-Missing 'Python' 'Python.Python.3.12' { Find-Python } 'https://www.python.org/downloads/'
    $venv = Join-Path $BaseDir 'voice'
    $voicePython = Join-Path $venv 'Scripts\python.exe'
    if (-not (Test-Path -LiteralPath $voicePython) -and (Invoke-Logged $python @('-m', 'venv', $venv)) -ne 0) { throw 'Không tạo được môi trường Python.' }
    if ((Invoke-Logged $voicePython @('-m', 'pip', 'install', '--upgrade', 'edge-tts')) -ne 0) { throw 'Không cài được giọng đọc edge-tts.' }
    if ((Invoke-Logged $voicePython @('-m', 'pip', 'install', '--upgrade', 'vieneu')) -eq 0) { Write-Ok 'Giọng VieNeu (đọc trên máy) và edge-tts' }
    else { Write-Note 'Chỉ cài được giọng edge-tts, cần mạng khi đọc' }
    if ((Invoke-Logged $node @((Join-Path $InstallDir 'scripts\set-env.js'), 'LUMREELS_PYTHON', $voicePython)) -ne 0) { throw 'Không lưu được cài đặt giọng đọc.' }
  } catch {
    Write-Note "$($_.Exception.Message) Ứng dụng vẫn chạy, nhưng video sẽ không có lời đọc."
  }

  foreach ($folder in @('Desktop', 'Programs')) {
    New-Shortcut (Join-Path ([Environment]::GetFolderPath($folder)) 'Kenh Video.lnk')
  }
  Write-Host "`nCài xong. Mở bằng biểu tượng `"Kenh Video`" trên màn hình." -ForegroundColor Green
  Write-Host "MCP cho agent: node `"$InstallDir\src\factory\mcp\server.js`" (stdio)"
  if (-not $NoLaunch) { Start-Process -FilePath (Join-Path $InstallDir 'install\start.cmd') -WorkingDirectory $InstallDir }
}

New-Item -ItemType Directory -Force -Path $BaseDir | Out-Null
Add-Content -LiteralPath $LogFile -Encoding UTF8 -Value "==== $(Get-Date -Format s)"
try {
  Install-App
  exit 0
} catch {
  Add-Content -LiteralPath $LogFile -Encoding UTF8 -Value ($_ | Out-String)
  Write-Host "`n  [X] $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "  Chi tiết: $LogFile"
  exit 1
}
