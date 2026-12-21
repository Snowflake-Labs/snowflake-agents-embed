#!/usr/bin/env bash
# Copyright 2026 Snowflake Inc.
# SPDX-License-Identifier: Apache-2.0
# video-to-gif.sh — turn a Playwright capture video into a docs GIF (two-pass palette, looped).
#
#   bash scripts/docs/video-to-gif.sh <in.webm> <out.gif> [--start S] [--end S] [--crop W:H:X:Y]
#                                     [--speed 2] [--width 1200] [--fps 12]
#
# --start/--end trim in source seconds (e.g. from apps/powerbi/e2e/.state/gif-marks.json). --crop is applied
# before scaling, in source pixels. Needs ffmpeg. Warns if the result is over 5 MB.

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/log.sh"

[[ $# -ge 2 ]] || die "usage: video-to-gif.sh <in.webm> <out.gif> [--start S] [--end S] [--crop W:H:X:Y] [--speed N] [--width PX] [--fps N]"
IN=$1; OUT=$2; shift 2
START=""; END=""; CROP=""; SPEED=2; WIDTH=1200; FPS=12
while [[ $# -gt 0 ]]; do
  case $1 in
    --start) START=$2; shift 2 ;;
    --end) END=$2; shift 2 ;;
    --crop) CROP=$2; shift 2 ;;
    --speed) SPEED=$2; shift 2 ;;
    --width) WIDTH=$2; shift 2 ;;
    --fps) FPS=$2; shift 2 ;;
    *) die "unknown option $1" ;;
  esac
done
command -v ffmpeg >/dev/null || die "ffmpeg not found (brew install ffmpeg)"
[[ -f $IN ]] || die "no such video: $IN"

TRIM=()
[[ -n $START ]] && TRIM+=(-ss "$START")
[[ -n $END ]] && TRIM+=(-to "$END")
FILTER="${CROP:+crop=$CROP,}setpts=PTS/$SPEED,fps=$FPS,scale=$WIDTH:-1:flags=lanczos"
PALETTE=$(mktemp -t gifpalette).png
trap 'rm -f "$PALETTE"' EXIT

step "Encoding $OUT"
ffmpeg -v error -y "${TRIM[@]}" -i "$IN" -vf "$FILTER,palettegen=stats_mode=diff" "$PALETTE"
ffmpeg -v error -y "${TRIM[@]}" -i "$IN" -i "$PALETTE" \
  -lavfi "$FILTER[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" -loop 0 "$OUT"

BYTES=$(wc -c < "$OUT" | tr -d ' ')
info "$OUT: $((BYTES / 1024)) KB"
(( BYTES <= 5 * 1024 * 1024 )) || warn "over 5 MB; try --fps 8, --width 960 or a tighter --start/--end"
