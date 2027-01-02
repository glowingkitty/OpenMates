# Repository note

`source/p11`, `source/p14`, `source/p16` and `source/setup.sh` are the design sources as delivered,
unchanged. Python files carry the ending `.py.txt`, because they are one-off design tooling and not
product code (the repository lint and the backend language check apply to `.py` files).
`source/src.html`, `prototype.html`, `concept.pdf` and `screens/` are built from them.

To build: copy `source/` to an empty folder outside the repository, rename every `*.py.txt` back to
`*.py`, then run `setup.sh <path of this repository>` and `p14/make.sh` (`make.sh proto` builds only
the prototype). It needs Python with Playwright, Chromium and Pillow, ImageMagick, Noto Color Emoji
and Noto Sans CJK, so run it on a test machine and not on the development server.
