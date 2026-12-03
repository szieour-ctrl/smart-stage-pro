#!/bin/bash
# Rebuilds the cloud container so HyperFrames renders work: FFmpeg + npm dependencies.
set -euo pipefail

# Only for Claude Code cloud sessions; local machines manage their own tools.
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-.}"

SUDO=""
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; fi

# --- FFmpeg (turns captured frames into the final video). Skipped when present. ---
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "session-start: FFmpeg missing, installing" >&2

  # Two stale PPAs (deadsnakes, ondrej/php) make apt-get update fail with 403.
  # Rename their files so apt ignores them, and comment out any inline entries.
  for f in /etc/apt/sources.list.d/*; do
    [ -e "$f" ] || continue
    case "$f" in *.disabled) continue ;; esac
    if grep -qiE 'deadsnakes|ondrej' "$f"; then
      echo "session-start: disabling apt source $f" >&2
      $SUDO mv "$f" "$f.disabled"
    fi
  done
  if [ -f /etc/apt/sources.list ] && grep -qiE '^[^#]*(deadsnakes|ondrej)' /etc/apt/sources.list; then
    $SUDO sed -i -E '/deadsnakes|ondrej/I s/^([^#])/# \1/' /etc/apt/sources.list
  fi

  # Short timeouts so an unreachable mirror fails in about a minute instead of hanging.
  APT_OPTS=(-o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 -o Acquire::Retries=1)
  # A failed mirror only warns; the hard cap stops a stalled proxy from holding the session.
  $SUDO timeout 120 apt-get "${APT_OPTS[@]}" update \
    || echo "session-start: apt-get update incomplete, trying the install anyway" >&2
  # --reinstall also restores the binary if the package is registered but the file is gone.
  DEBIAN_FRONTEND=noninteractive $SUDO apt-get "${APT_OPTS[@]}" install -y --reinstall ffmpeg
  command -v ffmpeg >/dev/null
fi

# --- npm dependencies, reinstalled only when their manifests change. ---
install_npm() {
  local dir="$1"
  local hashes="$dir/node_modules/.session-start.sha256"
  if ! sha256sum --check --status "$hashes" 2>/dev/null; then
    rm -f "$hashes"
    echo "session-start: npm install in $dir" >&2
    (cd "$dir" && npm install --no-audit --no-fund)
    sha256sum .claude/hooks/session-start.sh "$dir/package.json" "$dir/package-lock.json" > "$hashes" || rm -f "$hashes"
  fi
}

install_npm .          # root app and its tests
install_npm my-video   # HyperFrames project (gsap; vendor/gsap.min.js is committed)
