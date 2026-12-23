#!/bin/sh
# Installs the lens binary for this computer, after checking its SHA-256.
#
#   curl -fsSL https://raw.githubusercontent.com/AksharP5/lens/main/install.sh | sh
#
# LENS_VERSION=0.1.0 picks a version, and LENS_DIR=/some/bin another place than ~/.local/bin.
set -eu

fail() { echo "lens: $1" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

main() {
  case "$(uname -s) $(uname -m)" in
    "Linux x86_64" | "Linux amd64") file=lens-linux-x64 ;;
    "Linux aarch64" | "Linux arm64") file=lens-linux-arm64 ;;
    "Darwin arm64") file=lens-macos-arm64 ;;
    *) fail "there is no build for $(uname -s) $(uname -m). Build it from source: https://github.com/AksharP5/lens#get-started" ;;
  esac
  if [ -n "${LENS_VERSION:-}" ]; then part="download/v${LENS_VERSION#v}"; else part=latest/download; fi
  from=${LENS_RELEASES:-https://github.com/AksharP5/lens/releases}/$part
  dir=${LENS_DIR:-$HOME/.local/bin}

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$from/$file" -o "$tmp/$file" || fail "couldn't download $from/$file"
  curl -fsSL "$from/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "couldn't download $from/SHA256SUMS"
  want=$(awk -v f="$file" '$2 == f { print $1 }' "$tmp/SHA256SUMS")
  if have sha256sum; then got=$(sha256sum "$tmp/$file"); else got=$(shasum -a 256 "$tmp/$file"); fi
  [ -n "$want" ] && [ "$want" = "${got%% *}" ] || fail "$file isn't the file that was released, so nothing was installed"

  chmod +x "$tmp/$file"
  mkdir -p "$dir"
  mv "$tmp/$file" "$dir/lens"
  echo "Installed Lens $("$dir/lens" --version) as $dir/lens"

  case ":$PATH:" in *":$dir:"*) ;; *) echo "Add $dir to your PATH to run it." ;; esac
  have ffmpeg || echo "Lens also needs ffmpeg."
  have node || echo "Lens also needs Node 22.18 or newer, to film web apps."
}

main
