#!/usr/bin/env bash
# Kênh Video: cài hoặc cập nhật trên macOS và Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/TBROS68/youtube-automation-agent/master/install/install.sh | bash
#   bash install.sh [--no-launch] [--dir <thư mục>] [--branch <nhánh>]
#
# Cài Node.js, FFmpeg, Chrome, Git và Python nếu máy thiếu, tải mã, cài thư viện và giọng đọc, tạo biểu tượng
# rồi mở ứng dụng. Chạy lại để cập nhật: cài đặt, video và lịch đăng được giữ nguyên.
# macOS cần có Homebrew. Linux dùng apt, dnf hoặc pacman và có thể hỏi mật khẩu sudo.

# Cả file nằm trong main() để bản tải dở không chạy nửa chừng
main() {
  set -uo pipefail

  local repo="${KENH_REPO:-https://github.com/TBROS68/youtube-automation-agent.git}"
  local branch='master' dir="$HOME/.kenh-video/app" launch=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --no-launch) launch=0 ;;
      --dir) dir="${2:?--dir cần một thư mục}"; shift ;;
      --branch) branch="${2:?--branch cần tên nhánh}"; shift ;;
      *) echo "Không hiểu tuỳ chọn: $1" >&2; exit 2 ;;
    esac
    shift
  done
  case "$dir" in /*) ;; *) dir="$PWD/$dir" ;; esac

  local base runtime os arch
  base="$(dirname "$dir")"
  runtime="$base/node"
  os="$(uname -s)"
  arch="$(uname -m)"
  mkdir -p "$base"
  log="$base/install.log"
  echo "==== $(date)" >>"$log"

  echo 'Kênh Video: cài đặt tự động'
  echo "Thư mục cài: $dir"

  step '1/5 Kiểm tra máy'
  case "$os" in Darwin|Linux) ;; *) die "Chưa hỗ trợ hệ điều hành $os. Trên Windows dùng KenhVideo-Setup.cmd." ;; esac
  local free
  free="$(df -Pk "$base" | awk 'NR==2 {print int($4 / 1048576)}')"
  [ "$free" -ge 5 ] || die "Ổ đĩa chỉ còn $free GB, cần ít nhất 5 GB."
  ok "Còn trống $free GB"
  if pgrep -f "$dir/scripts/launch.js" >/dev/null 2>&1; then
    die 'Ứng dụng đang chạy. Tắt ứng dụng rồi chạy lại.'
  fi

  step '2/5 Phần mềm cần có'
  if [ "$os" = Darwin ]; then
    for path in /opt/homebrew/bin /usr/local/bin; do
      [ -x "$path/brew" ] && PATH="$path:$PATH"
    done
  fi
  [ -x "$runtime/bin/node" ] && PATH="$runtime/bin:$PATH"
  have_git || install_package Git git git git git
  have_git || die 'Chưa cài được Git.'
  ok 'Git'
  have curl || install_package curl curl curl curl curl
  have ffmpeg || install_ffmpeg
  have ffmpeg || die 'Chưa cài được FFmpeg.'
  ok 'FFmpeg'
  have_node || install_node "$runtime" "$os" "$arch"
  have_node || die 'Chưa cài được Node.js 22.'
  ok "Node.js $(node --version)"
  have_chrome || install_chrome "$os" "$arch"
  have_chrome || die 'Chưa cài được Google Chrome. Cài ở https://www.google.com/chrome/ rồi chạy lại.'
  ok 'Chrome'

  step '3/5 Tải ứng dụng'
  if [ -d "$dir/.git" ]; then
    # npm có thể tự sửa file này, làm git không cập nhật được
    run git -C "$dir" checkout -- package-lock.json studio/package-lock.json
    update_app "$dir" "$branch" \
      || die 'Không cập nhật được: mất mạng, hoặc mã trong thư mục cài đã bị sửa.'
    ok 'Đã cập nhật'
  else
    [ -z "$(ls -A "$dir" 2>/dev/null)" ] || die "Thư mục $dir đã có file khác."
    run git clone --branch "$branch" --single-branch "$repo" "$dir" \
      || die 'Không tải được ứng dụng từ GitHub. Kiểm tra mạng rồi chạy lại.'
    ok 'Đã tải'
  fi
  # Tạo .env từ file mẫu nếu chưa có. Chạy lại để cập nhật không ghi đè.
  [ -f "$dir/.env" ] || cp "$dir/.env.example" "$dir/.env"
  [ -f "$dir/studio/.env" ] || cp "$dir/studio/.env.example" "$dir/studio/.env"

  step '4/5 Cài thư viện (lần đầu mất vài phút)'
  (cd "$dir" && run npm install --no-audit --no-fund) || die 'Cài thư viện bị lỗi. Kiểm tra mạng rồi chạy lại.'
  [ -d "$dir/studio/node_modules/hyperframes" ] || die 'Xưởng video cài chưa xong. Kiểm tra mạng rồi chạy lại.'
  ok 'Đã cài thư viện'

  step '5/5 Giọng đọc'
  install_voice "$base/voice" "$dir" || note 'Ứng dụng vẫn chạy, nhưng video sẽ không có lời đọc.'

  create_launcher "$os" "$dir" "$base"
  if [ "$launch" = 1 ]; then
    echo 'Đang mở ứng dụng. Bấm Ctrl+C hoặc đóng cửa sổ này là tắt.'
    exec "$base/start.command" </dev/null
  fi
}

step() { printf '\n%s\n' "$1"; }
ok() { printf '  [OK] %s\n' "$1"; }
note() { printf '  [!] %s\n' "$1"; }
die() { printf '\n  [X] %s\n  Chi tiết: %s\n' "$1" "$log" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
run() { echo "> $*" >>"$log"; "$@" </dev/null >>"$log" 2>&1; }

as_root() {
  if [ "$(id -u)" = 0 ]; then run "$@"
  elif have sudo; then
    echo "  Cần quyền quản trị để chạy: $*"
    # sudo đọc mật khẩu từ terminal nên vẫn hỏi được khi chạy qua curl | bash
    sudo "$@" </dev/null >>"$log" 2>&1
  else return 1; fi
}

# install_package <tên hiện ra> <brew> <apt> <dnf> <pacman>
install_package() {
  echo "  Đang cài $1"
  if [ "$(uname -s)" = Darwin ]; then
    have brew || die "Máy thiếu $1 và chưa có Homebrew. Cài Homebrew theo hướng dẫn ở https://brew.sh rồi chạy lại."
    run brew install $2
  elif have apt-get; then
    as_root apt-get update; as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y $3
  elif have dnf; then as_root dnf install -y $4
  elif have pacman; then as_root pacman -S --needed --noconfirm $5
  else die "Không biết cách cài $1 trên máy này. Cài tay rồi chạy lại."; fi
}

# Git có sẵn của macOS chỉ là lối tắt cho tới khi cài Command Line Tools
have_git() {
  have git || return 1
  [ "$(uname -s)" != Darwin ] || [ "$(command -v git)" != /usr/bin/git ] || xcode-select -p >/dev/null 2>&1
}

# Kho của Fedora chỉ có bản ffmpeg-free
install_ffmpeg() { install_package FFmpeg ffmpeg ffmpeg ffmpeg-free ffmpeg; }

have_node() {
  have node && have npm && node -e 'process.exit(parseInt(process.versions.node) >= 22 ? 0 : 1)' 2>/dev/null
}

# Kho của nhiều bản Linux chỉ có Node cũ, nên lấy bản chính thức vào thư mục riêng, không đụng Node của máy
install_node() {
  local target="$1" system arch name url temp
  case "$2" in Darwin) system=darwin ;; *) system=linux ;; esac
  case "$3" in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) die "Chưa hỗ trợ loại máy $3." ;; esac
  echo '  Đang cài Node.js'
  url='https://nodejs.org/dist/latest-v22.x'
  temp="$(mktemp -d)"
  run curl -fsSL -o "$temp/sums" "$url/SHASUMS256.txt" || return 1
  name="$(awk -v end="-$system-$arch.tar.gz" 'index($2, end) {print $2}' "$temp/sums")"
  [ -n "$name" ] && run curl -fsSL -o "$temp/$name" "$url/$name" || return 1
  grep " $name\$" "$temp/sums" >"$temp/sum"
  if have sha256sum; then (cd "$temp" && run sha256sum -c sum) || return 1
  else (cd "$temp" && run shasum -a 256 -c sum) || return 1; fi
  rm -rf "$target"
  mkdir -p "$target"
  run tar -xzf "$temp/$name" -C "$target" --strip-components 1 || return 1
  rm -rf "$temp"
  PATH="$target/bin:$PATH"
}

have_chrome() {
  local name
  for name in google-chrome google-chrome-stable chromium chromium-browser; do have "$name" && return 0; done
  for name in 'Google Chrome' Chromium; do
    [ -x "/Applications/$name.app/Contents/MacOS/$name" ] || [ -x "$HOME/Applications/$name.app/Contents/MacOS/$name" ] && return 0
  done
  return 1
}

install_chrome() {
  local temp
  if [ "$1" = Darwin ]; then install_package 'Google Chrome' '--cask google-chrome' '' '' ''; return; fi
  if [ "$2" = x86_64 ] && have apt-get; then
    echo '  Đang cài Google Chrome'
    temp="$(mktemp -d)"
    run curl -fsSL -o "$temp/chrome.deb" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb || return 1
    chmod 755 "$temp"
    as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "$temp/chrome.deb"
    rm -rf "$temp"
  else install_package Chromium '' chromium chromium chromium; fi
}

good_python() {
  local name
  for name in python3 python3.14 python3.13 python3.12 python3.11 python3.10; do
    have "$name" && "$name" -c 'import sys, ensurepip, venv; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null \
      && { command -v "$name"; return 0; }
  done
  return 1
}

install_voice() {
  local venv="$1" python
  if [ ! -x "$venv/bin/python" ]; then
    good_python >/dev/null || install_package Python python@3.12 'python3 python3-venv' 'python3' python
    python="$(good_python)" || { note 'Không có Python 3.10 trở lên.'; return 1; }
    run "$python" -m venv "$venv" || { note 'Không tạo được môi trường Python.'; return 1; }
  fi
  run "$venv/bin/python" -m pip install --upgrade edge-tts || { note 'Không cài được giọng đọc edge-tts.'; return 1; }
  if run "$venv/bin/python" -m pip install --upgrade vieneu; then ok 'Giọng VieNeu (đọc trên máy) và edge-tts'
  else note 'Chỉ cài được giọng edge-tts, cần mạng khi đọc.'; fi
  run node "$2/scripts/set-env.js" LUMREELS_PYTHON "$venv/bin/python"
}

update_app() {
  local dir="$1" branch="$2" current
  run git -C "$dir" fetch origin "$branch" || return 1
  current="$(git -C "$dir" branch --show-current)"
  if [ "$current" != "$branch" ]; then
    # Chuyển sang nhánh được yêu cầu, không bỏ các commit riêng trong máy
    run git -C "$dir" merge-base --is-ancestor HEAD FETCH_HEAD || return 1
    if git -C "$dir" show-ref --verify --quiet "refs/heads/$branch"; then
      run git -C "$dir" merge-base --is-ancestor "refs/heads/$branch" FETCH_HEAD || return 1
      run git -C "$dir" checkout "$branch" -- || return 1
    else
      run git -C "$dir" checkout -b "$branch" FETCH_HEAD || return 1
    fi
  fi
  run git -C "$dir" merge --ff-only FETCH_HEAD
}

create_launcher() {
  local start="$3/start.command" menu
  # PATH lúc cài được giữ lại vì biểu tượng không đọc cấu hình của terminal
  {
    echo '#!/usr/bin/env bash'
    printf 'export PATH=%q:"$PATH"\n' "$(dirname "$(command -v node)"):$(dirname "$(command -v ffmpeg)")"
    # Worker chạy nền cùng ứng dụng, tắt theo khi ứng dụng tắt
    printf 'cd %q\n' "$2"
    echo 'mkdir -p logs'
    echo 'node scripts/worker.js >>logs/worker.log 2>&1 &'
    echo 'worker=$!'
    echo "trap 'kill \"\$worker\" \"\$app\" 2>/dev/null' EXIT"
    # Chạy nền rồi wait: bash chỉ xử lý tín hiệu ngay khi đang wait, nên đóng cửa sổ mới tắt được cả hai
    printf 'node %q "$@" &\n' "$2/scripts/launch.js"
    echo 'app=$!'
    echo "trap 'exit 0' HUP INT TERM"
    echo 'wait "$app"'
  } >"$start"
  chmod +x "$start"

  if [ "$1" = Darwin ]; then
    [ -d "$HOME/Desktop" ] && ln -sf "$start" "$HOME/Desktop/Kenh Video.command"
    printf '\nCài xong. Mở bằng "Kenh Video" trên màn hình, hoặc chạy: %s\n' "$start"
    printf 'MCP cho agent: node %s/src/factory/mcp/server.js (stdio)\n' "$2"
  else
    menu="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
    mkdir -p "$menu"
    printf '[Desktop Entry]\nType=Application\nName=Kênh Video\nExec="%s"\nTerminal=true\nCategories=AudioVideo;\n' "$start" >"$menu/kenh-video.desktop"
    printf '\nCài xong. Mở "Kênh Video" trong danh sách ứng dụng, hoặc chạy: %s\n' "$start"
    printf 'MCP cho agent: node %s/src/factory/mcp/server.js (stdio)\n' "$2"
  fi
}

main "$@"
