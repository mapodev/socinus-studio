# Build environment for the Linux installers (AppImage + .deb), used by build-linux.sh.
# Official Rust image (Debian 12 "bookworm", glibc 2.36) for linux/arm64 and linux/amd64.
FROM rust:1-bookworm
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libasound2-dev \
      patchelf file xdg-utils perl nodejs npm \
    && rm -rf /var/lib/apt/lists/*
# Same CLI version as package-lock.json; the frontend (dist/) is built on the host.
ARG TAURI_CLI=2.13.0
RUN npm install -g "@tauri-apps/cli@${TAURI_CLI}"
# linuxdeploy (AppImage bundler) is itself an AppImage; containers have no FUSE.
ENV APPIMAGE_EXTRACT_AND_RUN=1 CARGO_INCREMENTAL=0
WORKDIR /src
