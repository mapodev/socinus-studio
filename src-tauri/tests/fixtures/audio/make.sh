#!/bin/sh
# Generates the synthetic audiobook fixtures of this folder (plan 1.0.0 AB1): tones and silence
# with chapter marks, tags and covers, ≤ 200 KB each (scripts/check-repo.mjs refuses audio files
# anywhere else and larger ones here). No recorded speech, no real audiobook.
#
# Usage: sh src-tauri/tests/fixtures/audio/make.sh   (needs ffmpeg with libmp3lame, libopus and,
# for the HE-AAC file, macOS AudioToolbox; python3 and zip)
set -eu
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }
BX="-fflags +bitexact -flags:a +bitexact"
tone() { echo "sine=frequency=$1:sample_rate=$2:duration=$3"; }

cat > "$T/meta3.txt" <<'META'
;FFMETADATA1
title=Testbuch Kapitelspur
album=Testbuch Kapitelspur
artist=Testautor
album_artist=Testautor
genre=Hörbuch
date=2026

[CHAPTER]
TIMEBASE=1/1000
START=0
END=3000
title=Ansage

[CHAPTER]
TIMEBASE=1/1000
START=3000
END=7000
title=Kapitel 1: Über die Kirche

[CHAPTER]
TIMEBASE=1/1000
START=7000
END=10000
title=Kapitel 2 – Schluss
META
ff -f lavfi -i "color=c=0x2e5e4e:s=96x96" -frames:v 1 "$T/cover.jpg"

# MP4: chapter track + chpl, cover, tags, moov in front
ff -f lavfi -i "$(tone 440 16000 10)" -i "$T/meta3.txt" -i "$T/cover.jpg" -map 0:a -map 2:v -map_metadata 1 -map_chapters 1 \
  -c:a aac -b:a 24k -ac 1 -c:v copy -disposition:v attached_pic -movflags +faststart $BX -f ipod chapters.m4b
# the same without the chapter track reference (tref → free): only Nero chpl is left
python3 - chapters.m4b chpl-only.m4b <<'PY'
import sys
b = bytearray(open(sys.argv[1], 'rb').read())
i = b.find(b'tref')
assert i > 0
b[i:i + 4] = b'free'
open(sys.argv[2], 'wb').write(bytes(b))
PY
# a chapter track that ends before the audio (marks to 6 s of 10 s): the player seeks only its
# audio track (an MP4 reader asked for a time moves every track and refuses past the shorter one)
cat > "$T/meta-short.txt" <<'META'
;FFMETADATA1
title=Testbuch kurze Kapitelspur
album=Testbuch kurze Kapitelspur
artist=Testautor
album_artist=Testautor

[CHAPTER]
TIMEBASE=1/1000
START=0
END=3000
title=Ansage

[CHAPTER]
TIMEBASE=1/1000
START=3000
END=6000
title=Kapitel 1
META
ff -f lavfi -i "$(tone 470 16000 10)" -i "$T/meta-short.txt" -i "$T/cover.jpg" -map 0:a -map 2:v -map_metadata 1 -map_chapters 1 \
  -c:a aac -b:a 24k -ac 1 -c:v copy -disposition:v attached_pic -movflags +faststart $BX -f ipod short-chapter-track.m4b
# a part set (tracks 1/3 to 3/3, moov at the end) and the complete file of the same length
for n in 1 2 3; do
  ff -f lavfi -i "$(tone $((300 + n * 100)) 16000 4)" -metadata album="Testbuch Teile" -metadata artist="Testautor" \
    -metadata title="Testbuch Teile – Teil $n" -metadata track="$n/3" -c:a aac -b:a 24k -ac 1 $BX -f ipod "teil-$n.m4a"
done
ff -f lavfi -i "$(tone 500 16000 12)" -metadata album="Testbuch Teile" -metadata album_artist="Testautor" -metadata artist="Testautor" \
  -metadata title="Testbuch Teile" -c:a aac -b:a 24k -ac 1 -movflags +faststart $BX -f ipod teile-komplett.m4b
# untagged, no chapters
ff -f lavfi -i "$(tone 600 16000 5)" -map_metadata -1 -c:a aac -b:a 24k -ac 1 $BX -f mp4 plain.m4a
# DRM: the sample entry of plain.m4a renamed to drms (FairPlay)
python3 - plain.m4a drm-drms.m4b <<'PY'
import sys
b = bytearray(open(sys.argv[1], 'rb').read())
i = b.find(b'stsd')
j = b.find(b'mp4a', i)
assert i > 0 and j > 0
b[j:j + 4] = b'drms'
open(sys.argv[2], 'wb').write(bytes(b))
PY
# Audible: an AAX brand, and the .aa magic
python3 - plain.m4a aax-brand.m4b <<'PY'
import sys
b = bytearray(open(sys.argv[1], 'rb').read())
assert b[4:8] == b'ftyp'
b[8:12] = b'aax '
open(sys.argv[2], 'wb').write(bytes(b))
PY
python3 -c "import struct,sys; open('audible.aa','wb').write(struct.pack('>II', 4096, 0x57907536) + bytes(56))"
# ALAC and HE-AAC (AudioToolbox)
ff -f lavfi -i "$(tone 700 8000 3)" -c:a alac -ac 1 -sample_fmt s16p $BX -f mp4 alac.m4a
ff -f lavfi -i "$(tone 700 44100 5)" -c:a aac_at -profile:a 4 -b:a 32k -ac 1 $BX -f mp4 he-aac.m4a
# truncated download: chapters.m4b cut at 70 %
python3 - chapters.m4b truncated.m4b <<'PY'
import sys
b = open(sys.argv[1], 'rb').read()
open(sys.argv[2], 'wb').write(b[:len(b) * 7 // 10])
PY

# MP3: ID3v2.4 CHAP/CTOC + APIC + TRCK; VBR with Xing; CBR without Xing/Info; a tagged set
ff -f lavfi -i "$(tone 440 16000 10)" -i "$T/meta3.txt" -i "$T/cover.jpg" -map 0:a -map 2:v -map_metadata 1 -map_chapters 1 \
  -metadata track="1/1" -c:a libmp3lame -b:a 32k -ac 1 -c:v copy -disposition:v attached_pic -id3v2_version 4 $BX chapters.mp3
ff -f lavfi -i "$(tone 523 22050 8)" -metadata album="Testbuch VBR" -metadata artist="Testautor" -c:a libmp3lame -q:a 7 -ac 1 $BX vbr.mp3
ff -f lavfi -i "$(tone 587 16000 12)" -metadata album="Testbuch ohne Xing" -metadata artist="Testautor" -c:a libmp3lame -b:a 24k -ac 1 -write_xing 0 $BX no-xing.mp3
for n in 1 2 3; do
  ff -f lavfi -i "$(tone $((300 + n * 50)) 16000 3)" -metadata album="Testbuch MP3-Satz" -metadata album_artist="Testautor" \
    -metadata artist="Testautor" -metadata title="Teil $n" -metadata track="$n/3" -c:a libmp3lame -b:a 24k -ac 1 $BX "satz-$n.mp3"
done
for n in 1 2; do
  ff -f lavfi -i "$(tone $((800 + n * 50)) 16000 2)" -map_metadata -1 -c:a libmp3lame -b:a 24k -ac 1 -id3v2_version 0 -write_xing 0 $BX "ohne-tags-$n.mp3"
done

# Vorbis comments with CHAPTERnnn (Ogg Vorbis, Ogg Opus, FLAC with a PICTURE block)
CH="-metadata CHAPTER001=00:00:00.000 -metadata CHAPTER001NAME=Anfang -metadata CHAPTER002=00:00:02.500 -metadata CHAPTER002NAME=Mitte -metadata CHAPTER003=00:00:05.000 -metadata CHAPTER003NAME=Ende"
ff -f lavfi -i "$(tone 440 16000 7)" -map_metadata -1 -metadata album="Testbuch Vorbis" -metadata artist="Testautor" $CH -c:a vorbis -strict -2 -ac 2 -q:a 0 $BX chapters.ogg
ff -f lavfi -i "$(tone 440 16000 7)" -map_metadata -1 -metadata album="Testbuch Opus" -metadata artist="Testautor" $CH -c:a libopus -b:a 16k -ac 1 $BX chapters.opus
ff -f lavfi -i "$(tone 440 8000 7)" -i "$T/cover.jpg" -map 0:a -map 1:v -map_metadata -1 -metadata album="Testbuch FLAC" -metadata artist="Testautor" $CH \
  -c:a flac -ac 1 -sample_fmt s16 -c:v copy -disposition:v attached_pic $BX chapters.flac
# WAV, WebM Opus, Matroska with chapters
ff -f lavfi -i "$(tone 440 8000 2)" -map_metadata -1 -c:a pcm_s16le -ac 1 $BX pcm.wav
ff -f lavfi -i "$(tone 440 16000 3)" -map_metadata -1 -c:a libopus -b:a 16k -ac 1 $BX opus.webm
ff -f lavfi -i "$(tone 440 16000 10)" -i "$T/meta3.txt" -map 0:a -map_metadata 1 -map_chapters 1 -c:a libopus -b:a 16k -ac 1 $BX chapters.mka

# not audio
printf 'Dies ist kein Hörbuch.\n' > fake.mp3

# archives: a book, an archive in an archive, a zip bomb, a password-protected one
mkdir -p "$T/z/Testbuch MP3-Satz"
cp satz-1.mp3 satz-2.mp3 satz-3.mp3 "$T/z/Testbuch MP3-Satz/"
printf 'Lies mich\n' > "$T/z/Testbuch MP3-Satz/info.txt"
(cd "$T/z" && zip -q -X -r "$T/book.zip" "Testbuch MP3-Satz")
cp "$T/book.zip" book.zip
(cd "$T" && zip -q -X nested.zip book.zip) && cp "$T/nested.zip" nested.zip
python3 -c "open('$T/a.mp3','wb').write(bytes(8 << 20))"
(cd "$T" && zip -q -X -9 bomb.zip a.mp3) && cp "$T/bomb.zip" bomb.zip
(cd "$T/z" && zip -q -X -P geheim -r "$T/encrypted.zip" "Testbuch MP3-Satz") && cp "$T/encrypted.zip" encrypted.zip

ls -l | awk 'NR > 1 && $5 > 204800 { print "too large: " $9; bad = 1 } END { exit bad }'
echo "fixtures written"
