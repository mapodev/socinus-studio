# Developer ID signing and Apple notarisation for build-macos.sh (sourced after common.sh, which
# defines `die`). See docs/BUILD-INSTALLERS.md "macOS: signing, notarisation, Gatekeeper".
#
# Credentials come only from the environment, under the names Tauri's bundler reads itself:
#   APPLE_SIGNING_IDENTITY  "Developer ID Application: <name> (<team id>)" in the login keychain
#   APPLE_API_KEY           key id of an App Store Connect API key
#   APPLE_API_ISSUER        issuer id of that key
#   APPLE_API_KEY_PATH      path of its AuthKey_<key id>.p8

# Prints `adhoc` (no identity or "-": ad-hoc signed, not notarised) or `notarize` (identity and all
# three APPLE_API_* set, key file readable). Dies when signing is requested without complete
# notarisation credentials, so a release never comes out signed but not notarised.
apple_signing_mode() {
  case ${APPLE_SIGNING_IDENTITY:--} in
    -) echo adhoc; return 0 ;;
  esac
  missing=
  [ -n "${APPLE_API_KEY:-}" ] || missing="$missing APPLE_API_KEY"
  [ -n "${APPLE_API_ISSUER:-}" ] || missing="$missing APPLE_API_ISSUER"
  [ -n "${APPLE_API_KEY_PATH:-}" ] || missing="$missing APPLE_API_KEY_PATH"
  [ -z "$missing" ] || die "APPLE_SIGNING_IDENTITY is set, notarisation needs:$missing (unset APPLE_SIGNING_IDENTITY for an ad-hoc build)"
  [ -r "$APPLE_API_KEY_PATH" ] || die "APPLE_API_KEY_PATH is not a readable file: $APPLE_API_KEY_PATH"
  echo notarize
}

# Submits $1 to Apple's notary service with the API key, waits for the result and staples the
# ticket to it. Dies unless the status is "Accepted" (printing the notary log first).
notarize_and_staple() {
  result=$(xcrun notarytool submit "$1" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
    --issuer "$APPLE_API_ISSUER" --wait --output-format json) || true
  answer=$(printf '%s' "$result" | node -e 'let o = {}; try { o = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch {} process.stdout.write(`${o.status ?? ""}|${o.id ?? ""}`);')
  status=${answer%%|*}
  id=${answer#*|}
  if [ "$status" != Accepted ]; then
    [ -z "$id" ] || xcrun notarytool log "$id" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
      --issuer "$APPLE_API_ISSUER" >&2 || true
    die "notarisation of $1 failed (status '${status:-none}'): $result"
  fi
  xcrun stapler staple "$1" || die "stapling the notarisation ticket to $1 failed"
}
