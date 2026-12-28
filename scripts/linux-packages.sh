#!/bin/bash
# Builds the Linux packages inside Ubuntu 22.04, the oldest system with the web view Quasar
# needs. A package only starts on systems at least as new as the one it was built on, so one
# built on a newer computer would fail for many people.
#
# Needs bwrap, and user namespaces with a range in /etc/subuid. Not root, not Docker. The
# system stays in ~/.cache/quasar-build, so the next build is faster. Result: dist-packages/
set -euo pipefail
cd "$(dirname "$0")/.."
project=$PWD
work=${XDG_CACHE_HOME:-$HOME/.cache}/quasar-build
base=ubuntu-base-22.04.5-base-amd64.tar.gz
sum=242cd8898b33ea806ef5f13b1076ed7c76f9f989d18384452f7166692438ff1a
node=$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")
rust=$(rustc --print sysroot)
# What the web view needs to play the Library's recordings and YouTube, and to record. Without
# this list, the AppImage carries every plugin there is: DVD menus, TV cards, synthesizers.
media=(
  # Finding out what a file is, and taking it apart
  coreelements app gio playback typefindfunctions pbtypes encoding transcode autodetect
  isomp4 matroska ogg wavparse id3demux apetag icydemux audioparsers videoparsersbad opusparse rawparse
  # Formats
  libav vorbis opus flac mpg123 lame faad voaacenc wavenc speex theora vpx aom openh264 alaw mulaw subparse subenc
  # Decoding in the graphics card
  va v4l2codecs nvcodec codecalpha
  # Sound and picture on their way to the speakers and the window
  pulseaudio volume level adder audiomixer audioconvert audioresample audiorate audiofx audiobuffersplit
  removesilence interleave webrtcdsp videoconvert videoscale videorate videofilter videocrop videobox
  deinterlace alpha compositor debugutilsbad
)

as_root() { unshare --map-root-user --map-auto "$@"; }
inside() {
  as_root --mount --pid --fork --kill-child bwrap --bind "$work/build" / \
    --dev-bind /dev /dev --proc /proc --tmpfs /tmp --tmpfs /run --ro-bind /etc/resolv.conf /etc/resolv.conf \
    --ro-bind "$node" /opt/node --ro-bind "$rust" /opt/rust --ro-bind "$work/src.tar" /src.tar \
    --clearenv --setenv HOME /root --setenv LANG C.UTF-8 --setenv DEBIAN_FRONTEND noninteractive \
    --setenv PATH /opt/node/bin:/opt/rust/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    --setenv APPIMAGE_EXTRACT_AND_RUN 1 -- bash -euc "$1"
}

mkdir -p "$work"
if [ ! -e "$work/build/.ready" ]; then
  echo 'Preparing Ubuntu 22.04. This is only needed once.'
  curl -sSf -o "$work/$base" "https://cdimage.ubuntu.com/ubuntu-base/releases/22.04/release/$base"
  echo "$sum  $work/$base" | sha256sum -c --quiet
  mkdir -p "$work/build"
  as_root tar -xpf "$work/$base" -C "$work/build" --exclude='./dev/*'
fi
# Only what git would keep, so nothing private or half built gets into a package.
git ls-files -co --exclude-standard -z -- . ':!prototypes' | tar --null --ignore-failed-read -T - -cf "$work/src.tar"
[ -e "$work/build/.ready" ] || inside '
  apt="apt-get -qq -o APT::Sandbox::User=root"
  $apt update
  $apt install -y --no-install-recommends build-essential pkg-config file patchelf xdg-utils wget ca-certificates \
    cmake clang libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev libxdo-dev \
    gstreamer1.0-plugins-{base,good,bad} gstreamer1.0-libav >/dev/null
  touch /.ready'
inside '
  mkdir -p /quasar && cd /quasar
  find . -mindepth 1 -maxdepth 1 ! -name target ! -name node_modules -exec rm -rf {} +
  tar -xf /src.tar
  if ! cmp -s package-lock.json node_modules/.built-from; then
    npm ci --no-audit --no-fund
    cp package-lock.json node_modules/.built-from
  fi
  rm -rf /media-plugins && mkdir /media-plugins
  for name in '"${media[*]}"'; do cp "/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgst$name.so" /media-plugins/; done
  # The bundler copies the plugins from here.
  export GSTREAMER_PLUGINS_DIR=/media-plugins
  npm run tauri build'

mkdir -p "$project/dist-packages"
cp "$work"/build/quasar/target/release/bundle/{deb/*.deb,appimage/*.AppImage} "$project/dist-packages/"
ls -lh "$project/dist-packages"
