#!/bin/bash
# usage: ./setup.sh /path/to/OpenMates   (a checkout with git history)
set -e; cd "$(dirname "$0")"; R="$1"; C="$R/docs/design-concepts/timeline-2026-12"; mkdir -p p3 p11 p14/w p14/em/img
git -C "$R" show c937afa:docs/design-concepts/timeline-2026-12/source/src.html > p11/src.html   # the base; patch.py applies all changes to it
cp "$C"/source/images/*.webp p14/w/; cp "$C"/source/lexend.woff2 "$C"/source/icons.js p3/
convert "$C"/website/marco.jpg -resize 1120x476^ -gravity center -extent 1120x476 p14/em/img/marco.png
chmod +x p14/make.sh; echo "ready: p14/make.sh builds the prototype, all pictures and the PDF"
