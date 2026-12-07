#!/bin/sh
# Linux-Bau im Container; Ergebnis nach dist-release/. Aufruf: sh scripts/linux/build-in-docker.sh <version> [amd64|arm64]
set -eu
version="$1"
arch="${2:-amd64}"
docker build --platform "linux/$arch" -t sozzini-studio-linux:"$arch" scripts/linux
docker run --rm --platform "linux/$arch" \
  -v "$PWD":/src -v sozzini-cargo-"$arch":/root/.cargo/registry -v sozzini-target-"$arch":/src/src-tauri/target \
  -w /src sozzini-studio-linux:"$arch" \
  sh -c "npm ci && npx tauri build --bundles appimage,deb && \
         cp src-tauri/target/release/bundle/appimage/*.AppImage dist-release/Sozzini-Studio-$version-Linux-$arch.AppImage && \
         cp src-tauri/target/release/bundle/deb/*.deb dist-release/Sozzini-Studio-$version-Linux-$arch.deb"
