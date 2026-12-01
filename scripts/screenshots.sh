#!/bin/sh
# Regenerates the README's Linux TUI screenshots: the seven pages of the fleet fixture
# (scripts/fleet-fixture.ts) at 212x50. Each page is drawn as an ANSI frame (screenshot-frames.ts),
# laid out as an HTML grid of fixed cells (ansi2html.py) and photographed by a headless Firefox at
# 3840x2096. Needs python3, firefox, ImageMagick (magick) and the Source Code Pro font: another
# font moves the pixels.
# usage: scripts/screenshots.sh [directory]   (default: screenshots/linux-tui)
set -eu
root=$(dirname "$(dirname "$(readlink -f "$0")")")
out=$(readlink -f "${1:-$root/screenshots/linux-tui}")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Firefox gets a profile of its own: one that is already open holds the default profile.
mkdir "$work/profile"
node "$root/scripts/screenshot-frames.ts" "$work"
for index in 1 2 3 4 5 6 7; do
	python3 "$root/scripts/ansi2html.py" "$work/screenshot$index.ansi" "$work/screenshot$index.html" 212 50
	timeout 120 firefox --headless --no-remote --profile "$work/profile" --window-size=3840,2096 --screenshot="$work/screenshot$index.png" "file://$work/screenshot$index.html" >/dev/null 2>&1
	magick "$work/screenshot$index.png" -strip -define png:compression-level=9 "$out/screenshot$index.png"
done
