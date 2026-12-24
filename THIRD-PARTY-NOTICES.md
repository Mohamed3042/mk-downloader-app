# Third-party parts

MK Downloader is free software under GPL-3.0-or-later (see [LICENSE](LICENSE)). It is built from, or works with, the parts below. Each keeps its own licence. This file and the folder `licenses/` go into every installer; in an installed copy the texts are under `resources/tools/licenses/`. Whoever passes an installer on must pass them on too and keep the links to the source alive.

## Inside the app's own window and code

| Part | Version | Licence | Source |
|---|---|---|---|
| React, React DOM, scheduler | 19.3.0 / 0.28.0 | MIT | <https://github.com/facebook/react> |
| Lucide icons | 1.47.0 | ISC (some icons from Feather, MIT) | <https://github.com/lucide-icons/lucide> |
| tldts, tldts-core | 7.6.6 | MIT, copyright (c) 2017 Thomas Parisot, 2018 Rémi Berson | <https://github.com/remusao/tldts> |
| Public Suffix List (data inside tldts) | | MPL-2.0 | <https://publicsuffix.org/list/> |
| Font Manrope | 5.3.0 (Fontsource) | SIL Open Font License 1.1, copyright 2019 The Manrope Project Authors | <https://github.com/sharanda/manrope> |
| Font Source Sans 3 | 5.3.0 (Fontsource) | SIL Open Font License 1.1, copyright 2010-2024 Adobe, with Reserved Font Name "Source" (a trademark of Adobe) | <https://github.com/adobe-fonts/source-sans> |
| Font IBM Plex Sans Arabic | 5.3.0 (Fontsource) | SIL Open Font License 1.1, copyright 2019 IBM Corp. | <https://github.com/IBM/plex> |

The full texts are in `licenses/`. The PDF install guide also holds letters of the font DejaVu Sans Mono (Bitstream Vera licence, free to embed), <https://dejavu-fonts.github.io>.

## Around it

| Part | Version | Licence | Source |
|---|---|---|---|
| Electron, with Chromium and Node.js | 44.4.3 | MIT; Chromium's own list is in every installed copy (`LICENSES.chromium.html`) | <https://github.com/electron/electron/tree/v44.4.3> |

## Programs that run beside it

They are started as separate programs, never linked into the app. `tools-lock.json` names the exact file of each and its checksum.

| Program | Version | Licence | Matching source |
|---|---|---|---|
| yt-dlp | 2026.12.06 | Source: Unlicense. The ready-made programs hold GPLv3+ parts, so they count as GPL-3.0-or-later | <https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp.tar.gz>, parts and their licences: `licenses/yt-dlp-THIRD_PARTY_LICENSES.txt` |
| Deno | 2.9.7 | MIT | <https://github.com/denoland/deno/tree/v2.9.7> |
| FFmpeg and ffprobe, Windows | 6.1.1 "essentials" by gyan.dev | GPL-3.0-or-later | <https://github.com/FFmpeg/FFmpeg/commit/e38092ef93>, <https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz> |
| FFmpeg and ffprobe, Mac with Intel chip | 6.1.1 by evermeet.cx ("tessus") | GPL-3.0-or-later | <https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz> |
| FFmpeg and ffprobe, Mac with Apple chip | 6.0 | **not redistributable**, see below | <https://ffmpeg.org/releases/ffmpeg-6.0.tar.xz> |

All FFmpeg files come from <https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1>.

**Mac with Apple chip.** That FFmpeg was built with `--enable-nonfree`, and the program says itself: "not legally redistributable". You may fetch it and use it on your own Mac. You may not give an app or an installer with it inside to anybody else. Before a Mac installer is published, `tools-lock.json` must name another build, one whose `ffmpeg -L` shows the GPL.

### Libraries inside FFmpeg for Windows

Built with `--enable-gpl --enable-version3`. Versions as its maker states them.

| Library | Version | Source |
|---|---|---|
| AMF | 1.4.32 | <https://github.com/GPUOpen-LibrariesAndSDKs/AMF> |
| aom | 3.8.0-180-g0eeb62d344 | <https://aomedia.googlesource.com/aom> |
| AviSynthPlus | 3.7.3-38-geb3c4330 | <https://github.com/AviSynth/AviSynthPlus> |
| ffnvcodec | n12.1.14.0-1-g75f032b | <https://github.com/FFmpeg/nv-codec-headers> |
| freetype | 2.13.2 | <https://gitlab.freedesktop.org/freetype/freetype> |
| fribidi | 1.0.13-2-g5b9a242 | <https://github.com/fribidi/fribidi> |
| gsm | 1.0.22 | <https://www.quut.com/gsm/> |
| harfbuzz | 8.3.0-41-gd455066ad | <https://github.com/harfbuzz/harfbuzz> |
| lame | 3.100 | <https://lame.sourceforge.io> |
| libass | 0.17.0-63-gc047dd2 | <https://github.com/libass/libass> |
| libgme | 0.6.3 | <https://github.com/libgme/game-music-emu> |
| libopencore-amrnb, libopencore-amrwb | 0.1.6 | <https://sourceforge.net/projects/opencore-amr/> |
| libssh | 0.10.4 | <https://www.libssh.org> |
| libtheora | 1.1.1 | <https://www.theora.org> |
| libwebp | 1.3.2-109-ge78e924f | <https://chromium.googlesource.com/webm/libwebp> |
| oneVPL | 2.9 | <https://github.com/intel/libvpl> |
| openmpt | 0.6.12-54-g7ec8c1440 | <https://lib.openmpt.org> |
| opus | 1.4-9-gc8549975 | <https://opus-codec.org> |
| rubberband | 1.8.1 | <https://breakfastquay.com/rubberband/> |
| SDL | 2.28.0-345-g0f8f4f676 | <https://github.com/libsdl-org/SDL> |
| speex | 1.2.1-20-g3693431 | <https://www.speex.org> |
| srt | 1.5.3-21-g02acd18 | <https://github.com/Haivision/srt> |
| vidstab | 1.1.1-4-g05829db | <https://github.com/georgmartius/vid.stab> |
| vmaf | 3.0.0-28-gcf67786b | <https://github.com/Netflix/vmaf> |
| vo-amrwbenc | 0.1.3 | <https://sourceforge.net/projects/opencore-amr/> |
| vorbis | 1.3.7-10-g84c02369 | <https://xiph.org/vorbis/> |
| vpx | 1.13.1-601-g655da33b8 | <https://chromium.googlesource.com/webm/libvpx> |
| x264 | 0.164.3172 | <https://code.videolan.org/videolan/x264> |
| x265 | 3.5-153-gce8642f22 | <https://bitbucket.org/multicoreware/x265_git> |
| xvid | 1.3.7 | <https://labs.xvid.com/source/> |
| zeromq | 4.3.5 | <https://github.com/zeromq/libzmq> |
| zimg | 3.0.5-150-g7143181 | <https://github.com/sekrit-twc/zimg> |

Also named by its maker, without a version: bzip2 (<https://sourceware.org/bzip2/>), fontconfig (<https://www.fontconfig.org>), GMP (<https://gmplib.org>), GnuTLS (<https://www.gnutls.org>), libiconv (<https://www.gnu.org/software/libiconv/>), libxml2 (<https://gitlab.gnome.org/GNOME/libxml2>), OpenJPEG (<https://github.com/uclouvain/openjpeg>), xz (<https://tukaani.org/xz/>), zlib (<https://zlib.net>).

### Libraries inside FFmpeg for Mac with Intel chip

Built with `--enable-gpl --enable-version3`. Its maker keeps one list, which names the newest versions; the file from the time of 6.1.1 can hold older ones of the same libraries.

| Library | Version in that list | Source |
|---|---|---|
| aom | 20220112-402e264b94 3gpp-2021-10-15-268 | <https://aomedia.googlesource.com/aom> |
| ass | 0.17.3 | <https://github.com/libass/libass> |
| bluray | 1.3.4 | <https://www.videolan.org/developers/libbluray.html> |
| bzip2 | 1.0.8 | <https://sourceware.org/bzip2/> |
| dav1d | 20250709-7161642 1.5.1-17 | <https://code.videolan.org/videolan/dav1d> |
| expat | 2.6.3 | <https://github.com/libexpat/libexpat> |
| faac | 1.30 | <https://sourceforge.net/projects/faac/> |
| faad2 | 2.8.8 | <https://sourceforge.net/projects/faac/> |
| flac | 1.3.3 | <https://xiph.org/flac/> |
| fontconfig | 2.14.2 | <https://www.fontconfig.org> |
| freetype | 2.13.3 | <https://www.freetype.org> |
| fribidi | 1.0.15 | <https://github.com/fribidi/fribidi> |
| gsm | 1.0.22 | <https://www.quut.com/gsm/> |
| harfbuzz | 9.0.0 | <https://github.com/harfbuzz/harfbuzz> |
| iconv | 1.17 | <https://www.gnu.org/software/libiconv/> |
| lame | 3.100 | <http://lame.sourceforge.net> |
| modplug | 0.8.8.5 | <http://modplug-xmms.sourceforge.net> |
| mysofa | 20220516-9c419b6 1.2.1-18 | <https://github.com/hoene/libmysofa> |
| ogg | 1.3.5 | <https://www.xiph.org/downloads/> |
| openal-soft | 1.20.0 | <https://openal-soft.org> |
| opencore-amr | 0.1.5 | <https://sourceforge.net/projects/opencore-amr/> |
| openh264 | 20250327-0c9a557a 2.6.0-5 | <https://www.openh264.org> |
| openjpeg | 20250213-c64e5a94 2.5.3-34 | <https://github.com/uclouvain/openjpeg> |
| opus | 1.5.2 | <https://www.opus-codec.org> |
| orc | 0.4.32 | <https://gstreamer.freedesktop.org/src/orc/> |
| rubberband | 3.3.0 | <https://breakfastquay.com/rubberband/> |
| shine | 3.1.1 | <https://github.com/toots/shine> |
| snappy | 20250729-6f99459 1.2.2-4 | <https://github.com/google/snappy> |
| soxr | 0.1.3 | <https://sourceforge.net/projects/soxr/files/> |
| speex | 1.2.0 | <https://www.speex.org> |
| theora | 1.1.1 | <https://www.theora.org> |
| twolame | 0.4.0 | <http://twolame.org> |
| uuid | 1.6.2 | <http://www.ossp.org/pkg/lib/uuid/> |
| vid.stab | 20250714-d9933c1 1.1.1-18 | <https://github.com/georgmartius/vid.stab> |
| vmaf | 20250813-2b2cf9c1 3.0.0-113 | <https://github.com/Netflix/vmaf> |
| vo-aacenc | 0.1.3 | <https://sourceforge.net/projects/opencore-amr/> |
| vo-amrwbenc | 0.1.3 | <https://sourceforge.net/projects/opencore-amr/> |
| vorbis | 1.3.7 | <https://xiph.org/vorbis/> |
| vpx | 20211108-888bafc78 1.11.0-30 | <https://github.com/webmproject/libvpx> |
| webp | 20211105-8ea81561 1.2.1-31 | <https://github.com/webmproject/libwebp> |
| x264 | 20250608-b35605ac 0.165.3222 | <https://www.videolan.org/developers/x264.html> |
| x265 | 20250729-8f11c33ac 4.1+190-8f11c33ac | <https://bitbucket.org/multicoreware/x265_git/wiki/Home> |
| xavs | 20110821-r55 | <http://xavs.sourceforge.net/> |
| xvidcore | 1.3.7 | <https://labs.xvid.com/source/> |
| z.lib (zimg) | 3.0.5 | <https://github.com/sekrit-twc/zimg> |
| zeromq | 4.3.5 | <https://zeromq.org> |
| zlib | 1.2.13 | <https://zlib.net> |
| zvbi | 0.2.35 | <http://zapping.sourceforge.net/ZVBI/> |

## Only for building and testing

TypeScript (Apache-2.0), Vite, esbuild, tsx, electron-builder, fflate, sharp and `@types` packages (MIT, Apache-2.0), Playwright (Apache-2.0). They are not part of an installer; `package-lock.json` has the exact list. ffmpeg-static (GPL-3.0-or-later, <https://github.com/eugeneware/ffmpeg-static>) is only the package that says where the FFmpeg files are; its licence and read-me go into the installer beside them. The test pages load hls.js (Apache-2.0), dash.js (BSD-3-Clause) and Shaka Player (Apache-2.0) from the npm registry while they run.
