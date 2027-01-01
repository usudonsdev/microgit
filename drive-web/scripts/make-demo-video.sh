#!/usr/bin/env bash
# 動画の見本（?demo=video）の 4 つの版を ffmpeg で作る（設計 §5.4。0.4.0）。
# 出来るもの: static/demo/video-0.webm 〜 video-3.webm（VP9 + Opus・192 × 108・12 コマ/秒。合わせて 0.7 MB ほど）
#
# 絵も音も ffmpeg の作り物（lavfi の testsrc2・mandelbrot・life・cellauto・smptebars と、場面ごとに高さの違う、
# だんだん高くなる音。一定の高さの音だと、頭を切ったときに音のどこが消えたか決まらないため）。
# 人の作った映像・音は入れない（権利の確かめが要らないように）。作り直すとバイトは変わってよい（見本は版の差分だけを見せる）。
#   版 0: A B C（各 3 秒・9 秒）
#   版 1: A のあとに D を挟む（12 秒）
#   版 2: B を E に差し替える（12 秒）
#   版 3: A の頭の 1 秒を切る（11 秒）
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=static/demo
mkdir -p "$OUT"
S=192x108
R=12

# 場面: 名前 → lavfi の絵の元と音の高さ（Hz）
src() {
    case "$1" in
        A) echo "testsrc2=s=$S:r=$R" ;;
        B) echo "mandelbrot=s=$S:r=$R" ;;
        C) echo "life=s=$S:r=$R:seed=7:mold=10:life_color=#3a7bd5:death_color=#101820" ;;
        D) echo "cellauto=s=$S:r=$R:seed=3:rule=110" ;;
        E) echo "smptebars=s=$S:r=$R" ;;
    esac
}
# 場面ごとの音の高さ（Hz）。1 オクターブずつ離す（音の差分は帯域ごとの強さで比べるので、近い高さは同じに聞こえる）
tone() { case "$1" in A) echo 220 ;; B) echo 440 ;; C) echo 880 ;; D) echo 1760 ;; E) echo 3000 ;; esac; }

# make <出力> <場面:始め:長さ>...
make() {
    local out=$1; shift
    local args=() graph="" cat="" i=0
    for part in "$@"; do
        IFS=: read -r name start len <<<"$part"
        args+=(-f lavfi -i "$(src "$name")" -f lavfi -i "aevalsrc=0.5*sin(2*PI*$(tone "$name")*(t+0.15*t*t)):s=48000:d=4")
        graph+="[$((i*2))]trim=start=$start:duration=$len,setpts=PTS-STARTPTS,format=yuv420p[v$i];"
        graph+="[$((i*2+1))]atrim=start=$start:duration=$len,asetpts=PTS-STARTPTS,volume=0.3[a$i];"
        cat+="[v$i][a$i]"
        i=$((i+1))
    done
    graph+="${cat}concat=n=$i:v=1:a=1[v][a]"
    ffmpeg -v error -y "${args[@]}" -filter_complex "$graph" -map '[v]' -map '[a]' \
        -c:v libvpx-vp9 -b:v 0 -crf 52 -g $R -row-mt 1 -deadline good -cpu-used 4 \
        -c:a libopus -b:a 24k -map_metadata -1 -fflags +bitexact "$OUT/$out"
}

make video-0.webm A:0:3 B:0:3 C:0:3
make video-1.webm A:0:3 D:0:3 B:0:3 C:0:3
make video-2.webm A:0:3 D:0:3 E:0:3 C:0:3
make video-3.webm A:1:2 D:0:3 E:0:3 C:0:3
ls -l "$OUT"
