#!/bin/sh
# Opens the Mobile Dev Mac app, installing it first when it is missing.
#   mobile-dev.sh [open args]  opens the app; extra arguments go to open(1).
# After opening, it checks for a newer stable release in the background and
# downloads it. The next run installs it when the app is not open, so a running
# session is never quit. MOBILE_DEV_APP overrides the install location.
set -u

repo=callstackincubator/mobile-dev
app=${MOBILE_DEV_APP:-/Applications/Mobile Dev.app}
cache="$HOME/Library/Caches/com.callstack.mobile-dev/launcher"
staged="$cache/staged/Mobile Dev.app"
lock="$cache/lock"
log="$HOME/Library/Logs/mobile-dev-launcher.log"

version() {
  plutil -extract CFBundleShortVersionString raw "$1/Contents/Info.plist" 2>/dev/null
}

# Prints the latest stable release's version when its Mac app is uploaded,
# the way the app's update check reads it.
latest() {
  release=$(curl -fsSL --max-time 15 -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/$repo/releases/latest") || return 1
  tag=$(printf '%s' "$release" | plutil -extract tag_name raw -o - - 2>/dev/null |
    sed -n 's/^v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$/\1/p')
  [ -n "$tag" ] || return 1
  printf '%s' "$release" | grep -Eq "\"name\": *\"mobile-dev-$tag-mac-app-darwin-arm64.zip\"" || return 1
  echo "$tag"
}

# Succeeds when stable version $1 is newer than version $2. A stable release
# replaces a prerelease of the same version, as in the app's update check.
newer() {
  core=${2%%-*}
  if [ "$1" = "$core" ]; then
    [ "$core" != "$2" ]
    return
  fi
  [ "$(printf '%s\n%s\n' "$core" "$1" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)" = "$1" ]
}

# Downloads version $1's app into the staging folder.
fetch() {
  tmp=$(mktemp -d) || return 1
  zip="mobile-dev-$1-mac-app-darwin-arm64.zip"
  if curl -fsSL -o "$tmp/$zip" "https://github.com/$repo/releases/download/v$1/$zip" &&
    ditto -x -k "$tmp/$zip" "$tmp/x" && [ -d "$tmp/x/Mobile Dev.app" ]; then
    xattr -dr com.apple.quarantine "$tmp/x/Mobile Dev.app" 2>/dev/null
    rm -rf "$cache/staged" && mkdir -p "$cache/staged" && mv "$tmp/x/Mobile Dev.app" "$staged"
    status=$?
  else
    echo "Could not download Mobile Dev $1" >&2
    status=1
  fi
  rm -rf "$tmp"
  return $status
}

running() {
  [ -n "$(lsappinfo find bundleid=com.callstack.mobile-dev 2>/dev/null)" ]
}

# Takes the lock, replacing one whose process is gone. The caller writes its pid.
take_lock() {
  if ! mkdir "$lock" 2>/dev/null; then
    owner=$(cat "$lock/pid" 2>/dev/null)
    if [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; then
      return 1
    fi
    rm -rf "$lock"
    mkdir "$lock" 2>/dev/null || return 1
  fi
}

# Moves the staged app into place, keeping the old one until the new one is there.
install_staged() {
  from=$(version "$app")
  to=$(version "$staged")
  if [ -n "$from" ] && ! newer "$to" "$from"; then
    rm -rf "$cache/staged"
    return 0
  fi
  old="$cache/previous.app"
  rm -rf "$old"
  mkdir -p "$(dirname "$app")" || return 1
  if [ -d "$app" ] && ! mv "$app" "$old"; then
    echo "Could not replace $app" >&2
    return 1
  fi
  if mv "$staged" "$app"; then
    rm -rf "$old" "$cache/staged"
    [ -n "$from" ] && echo "Updated Mobile Dev $from to $to"
    return 0
  fi
  [ -d "$old" ] && mv "$old" "$app"
  echo "Could not install Mobile Dev $to" >&2
  return 1
}

mkdir -p "$cache" "$(dirname "$log")"

if [ ! -d "$app" ] && [ ! -d "$staged" ]; then
  version=$(latest)
  if [ -z "$version" ]; then
    echo "Could not find the latest Mobile Dev release on GitHub" >&2
    exit 1
  fi
  echo "Installing Mobile Dev $version..."
  fetch "$version" || exit 1
fi

if [ -d "$staged" ] && ! running && take_lock; then
  echo $$ >"$lock/pid"
  trap 'rm -rf "$lock"' EXIT
  trap 'exit 1' INT TERM HUP
  install_staged
  rm -rf "$lock"
  trap - EXIT INT TERM HUP
fi

if [ ! -d "$app" ]; then
  echo "Mobile Dev is not installed at $app" >&2
  exit 1
fi
open -a "$app" "$@" || exit 1

(
  take_lock || exit 0
  sh -c 'echo $PPID' >"$lock/pid"
  trap 'rm -rf "$lock"' EXIT
  trap 'exit 1' INT TERM HUP
  version=$(latest)
  have=$(version "$staged")
  [ -n "$have" ] || have=$(version "$app")
  if [ -n "$version" ] && newer "$version" "${have:-0.0.0}"; then
    fetch "$version"
  fi
) >>"$log" 2>&1 &
