# Cross-build environment for the Windows x64 installer (NSIS), used by build-windows.sh.
# Runs natively on the host architecture (arm64 on Apple silicon) and cross-compiles to x86_64.
#   msvc: cargo-xwin (clang-cl + lld-link + Microsoft CRT/SDK headers fetched by xwin)
#   gnu:  mingw-w64 (gcc, windres) – fallback when a C dependency cannot be built for msvc here
FROM rust:1-bookworm
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      clang lld llvm nsis mingw-w64 perl make nodejs npm \
    && rm -rf /var/lib/apt/lists/*
RUN rustup target add x86_64-pc-windows-msvc x86_64-pc-windows-gnu \
 && cargo install --locked cargo-xwin \
 && rm -rf /usr/local/cargo/registry
ARG TAURI_CLI=2.13.0
RUN npm install -g "@tauri-apps/cli@${TAURI_CLI}"
# tauri-cli on a Linux host asks pkg-config for the ayatana-appindicator library (tray-icon feature)
# even when the target is Windows, and panics without an answer. Nothing links against it, so a
# stub .pc file answers instead of the GTK development packages (build-windows.sh also sets
# TAURI_LINUX_AYATANA_APPINDICATOR=1).
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /usr/local/lib/pkgconfig \
 && printf 'libdir=/usr/lib\nName: ayatana-appindicator3-0.1\nDescription: stub for tauri-cli\nVersion: 0.5.92\nLibs: -L${libdir}\n' \
      > /usr/local/lib/pkgconfig/ayatana-appindicator3-0.1.pc
# Debian 12 ships NSIS 3.08; Tauri's installer script includes Win/RestartManager.nsh (NSIS ≥ 3.09).
# Add that one header from the NSIS sources (zlib licence), pinned by checksum.
ADD --checksum=sha256:67149978412da9b283e2e1abe48a360093df9caf6363373e2cabe463978b7c0e \
    https://raw.githubusercontent.com/kichik/nsis/v311/Include/Win/RestartManager.nsh \
    /usr/share/nsis/Include/Win/RestartManager.nsh
ENV CARGO_INCREMENTAL=0
WORKDIR /src
