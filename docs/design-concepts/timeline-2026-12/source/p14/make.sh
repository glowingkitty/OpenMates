#!/bin/bash
# Builds everything from the sources: prototype (timeline.html), all pictures, "OpenMates design.pdf".
# Needs python3 with playwright + chromium + Pillow, ImageMagick, fonts Noto Color Emoji and Noto Sans CJK.
set -e; cd "$(dirname "$0")"; mkdir -p sh shd dimg gal/o em/img
(cd ../p16 && python3 go.py)
for x in einstein:00 luna:03 moon:03 eggs:06 tokyo:12 eiffel:81 grapes:09 nihon:24 tip:27 heat:18 affect:21 rain:30 cook:15 munich:40; do :; done
python3 - <<'P'
import json,os
M=json.load(open('../p16/man.json'));q={e[1]:i for i,e in enumerate(M)}
for k,s in {'einstein':'When was Albert Einstein born?','luna':'How large is the moon?','moon':'How large is the moon?','eggs':'How long do I boil eggs?','tokyo':'It is 3 in Berlin. What time is it in Tokyo?','eiffel':'How tall is the Eiffel Tower?','grapes':'Can my dog eat grapes?','nihon':'How do I ask for the station in Japanese?','tip':'How much is 15 % tip on 48 euros?','heat':'How does a heat pump work?','affect':'Affect or effect?','rain':'Do I need an umbrella today?','cook':'What can I cook with pasta and tomatoes?'}.items(): os.system(f'convert ../p16/o/{q[s]:02}.png -resize 900x -quality 88 w/{k}.webp')
i=[n for n,e in enumerate(M) if e[2].get('fact')=='Munich'][0];os.system(f'convert ../p16/o/{i:02}.png -resize 900x -quality 88 w/munich.webp')
P
python3 mems.py; python3 mkcx.py; python3 patch.py; python3 build.py
[ "$1" = "proto" ] && exit 0
python3 shots_all.py; python3 sh.py; python3 gal/sh.py l; python3 em/em.py
python3 shv.py "f1|Document" "f2|Document|S.dlm=1" "f3|Slides" "f4|Generated video" "f5|Generated picture" "f7|Document|S.tlo=1;S.mk=1" "f8|Event" "f9|Event||330" "fa|Night connection||260" "fb|Connection|S.tlo=1;S.tp=1" "fr|PDF|S.imm=1|60" "fe|Document|S.ed=1|150" "fw|Document|S.wr=1" "fL|Slides|S.dev='lap'" "fM|Document|S.dev='lap'" "g1|App" "g2|App|S.apc=1" "g3|3D model" "g4|File" "vs1|Video search" "vs2|Video search||430"
python3 doc.py 13
