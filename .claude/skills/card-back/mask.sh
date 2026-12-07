#!/usr/bin/env bash
# Turns a picture into a one-colour card back: a white-on-transparent mask, 360x504, grey+alpha.
#   mask.sh <source> <out.png> <style> [crop]
# style: solid    dark parts print white (a silhouette in white on the player's colour)
#        inverse  light parts print white (the silhouette is left in the player's colour)
#        woodcut  the dark parts' texture engraved in white, the darkest solid, a white keyline round the light areas
# crop:  ffmpeg crop=w:h:x:y in the source's pixels, already 5:7 (default: the largest centred 5:7)
# Tune with the env vars CUT (light/dark split, 0-255, default 70), TEX (engraving threshold, default 12), SOLID (default 9).
set -euo pipefail
src=$1 out=$2 style=$3
crop=${4:-"crop='min(iw,ih*5/7)':'min(ih,iw*7/5)'"}
CUT=${CUT:-70} TEX=${TEX:-12} SOLID=${SOLID:-9}
pre="[0]$crop,scale=720:1008:flags=lanczos,format=gray"
case $style in
  solid)   mask="$pre,lut=y='if(lt(val,$CUT),255,0)'[a]" ;;
  inverse) mask="$pre,lut=y='if(gt(val,$CUT),255,0)'[a]" ;;
  woodcut) mask="$pre,split=3[g1][g2][g3];[g1]gblur=sigma=1.5,split[x][y];[y]gblur=sigma=6[yb];[x][yb]blend=all_mode=difference,lut=y='if(gt(val,$TEX),255,0)',median=radius=2,median=radius=2[tex];[g2]lut=y='if(lt(val,$SOLID),255,0)',median=radius=2[dark];[g3]lut=y='if(gt(val,$CUT),255,0)',edgedetect=low=0.1:high=0.3,dilation,dilation[edge];[tex][dark]blend=all_mode=lighten[td];[td][edge]blend=all_mode=lighten[a]" ;;
  *) echo "style: solid, inverse or woodcut" >&2; exit 2 ;;
esac
ffmpeg -v error -y -i "$src" -filter_complex "$mask;color=white:s=720x1008,format=rgba[w];[w][a]alphamerge,scale=360:504:flags=area,format=ya8" -frames:v 1 "$out"
