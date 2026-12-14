#!/bin/sh
# OpenCognit CLI installer for Linux and macOS:
#   curl -fsSL https://opencognit.com/install.sh | sh
# Needs Node.js 22 or newer. Installs the npm package "opencognit" for the current user.
set -e

gold() { printf '\033[38;2;197;160;89m%s\033[0m\n' "$1"; }
fail() { printf '\033[31m%s\033[0m\n' "$1" >&2; exit 1; }

gold "OpenCognit CLI"

command -v node >/dev/null 2>&1 || fail "Node.js 22 or newer is needed: https://nodejs.org (or: curl -fsSL https://fnm.vercel.app/install | bash, then fnm install 22)"
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 22 ] || fail "Node.js $major found, 22 or newer is needed: https://nodejs.org"

# Global install without sudo: use npm's prefix when it is writable, otherwise ~/.local
prefix=$(npm config get prefix)
if [ -w "$prefix/lib" ] 2>/dev/null || [ -w "$prefix" ]; then
  npm install -g opencognit
  bin="$prefix/bin"
else
  npm install -g --prefix "$HOME/.local" opencognit
  bin="$HOME/.local/bin"
fi

if command -v opencognit >/dev/null 2>&1; then
  gold "Installed $(opencognit --version). Start it in a project folder: opencognit"
else
  echo "Installed to $bin. Add it to your PATH, e.g.:"
  echo "  echo 'export PATH=\"$bin:\$PATH\"' >> ~/.profile && . ~/.profile"
fi
