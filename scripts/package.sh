#!/usr/bin/env bash
set -euo pipefail

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64 ;;
  Linux-x86_64) platform=linux-x64 ;;
  *) echo "Unsupported release platform" >&2; exit 1 ;;
esac
name="aceace-$platform"
bun run build
mkdir -p dist/licenses
cp LICENSE dist/
for package in "@opentui/core-$platform" @opentui/core @opentui/solid solid-js s-js bun-ffi-structs diff string-width entities web-tree-sitter; do
  dest="dist/licenses/${package##*/}"
  mkdir -p "$dest"
  cp node_modules/"$package"/[Ll][Ii][Cc][Ee][Nn][Ss][Ee]* "$dest/"
done
cp node_modules/@opentui/core-"$platform"/{AUTHORS-LIBWEBP,PATENTS-LIBWEBP,FFMPEG-SOURCE.md} dist/licenses/core-"$platform"/
export COPYFILE_DISABLE=1
tar -C dist -czf "dist/$name.tar.gz" aceace LICENSE licenses
python3 scripts/smoke.py "dist/$name.tar.gz"
