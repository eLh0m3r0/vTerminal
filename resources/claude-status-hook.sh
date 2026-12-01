#!/bin/sh
# vTerminal status line hook for Claude Code (opt-in: Settings > Agents > Usage).
#
# Claude Code runs its statusLine command with a JSON document on stdin. This script
#   1. keeps ONLY the "rate_limits" object (limit percentages and reset times) plus a capture
#      time in claude-limits/<session id>.json next to itself (mode 0600, written atomically;
#      one file per Claude Code session, because every session reports the limits as it last
#      saw them and an idle session must not overwrite a busy one), and
#   2. then runs the command that was configured before vTerminal (stored in the sidecar file
#      claude-prev-command, never interpolated into this script) with the same stdin, passing its
#      stdout and exit status through. Without such a command it prints nothing.
# It never fails the status line and prints nothing of its own. No conversation content, paths or
# costs are stored, and nothing is sent anywhere.

d=${0%/*}
[ "$d" = "$0" ] && d=.
umask 077

# Leftover temp files of this hook (killed mid-run) older than a day; only its own name patterns.
if [ -d "$d" ]; then
  find "$d" -maxdepth 1 -type f \( -name '.in.*' -o -name '.limits.*' \) -mtime +0 \
    -exec rm -f {} + >/dev/null 2>&1
fi

in=$(mktemp "$d/.in.XXXXXX" 2>/dev/null) || in=
if [ -n "$in" ]; then
  # Read stdin exactly once into a private temp file.
  cat >"$in" 2>/dev/null
  size=$(wc -c <"$in" 2>/dev/null | tr -d ' ')
  # Inputs over 1 MB are not a status line document: skip extracting.
  if [ -n "$size" ] && [ "$size" -gt 0 ] 2>/dev/null && [ "$size" -le 1048576 ]; then
    (
      tmp="$d/.limits.$$"
      /usr/bin/plutil -extract rate_limits json -o "$tmp.rl" "$in" >/dev/null 2>&1 || exit 0
      [ -s "$tmp.rl" ] || exit 0
      now=$(date +%s 2>/dev/null) || exit 0
      {
        printf '{"captured_at":%s,"rate_limits":' "$now"
        cat "$tmp.rl"
        printf '}\n'
      } >"$tmp" 2>/dev/null || exit 0
      # Session id: only [A-Za-z0-9._-], at most 80 characters, never empty or starting with a dot.
      # A missing or non-string id is a plutil error; older plutil versions print that message on
      # stdout, so only a successful extraction counts.
      raw=$(/usr/bin/plutil -extract session_id raw -o - "$in" 2>/dev/null) || raw=
      raw=$(printf '%s\n' "$raw" | head -n 1)
      id=$(printf '%s' "$raw" | LC_ALL=C tr -c 'A-Za-z0-9._-' '_' | LC_ALL=C cut -c1-80)
      case "$id" in
        '') id=unknown ;;
        .*) id="_${id#.}" ;;
      esac
      out="$d/claude-limits"
      [ -d "$out" ] || mkdir -m 700 "$out" >/dev/null 2>&1
      [ -d "$out" ] && [ ! -L "$out" ] || exit 0
      mv -f "$tmp" "$out/$id.json" >/dev/null 2>&1
    ) >/dev/null 2>&1
    rm -f "$d/.limits.$$" "$d/.limits.$$.rl" >/dev/null 2>&1
  fi
fi

prev="$d/claude-prev-command"
if [ -s "$prev" ]; then
  cmd=$(cat "$prev" 2>/dev/null)
  if [ -n "$cmd" ]; then
    if [ -n "$in" ]; then
      /bin/sh -c "$cmd" <"$in"
      rc=$?
      rm -f "$in" >/dev/null 2>&1
      exit "$rc"
    fi
    exec /bin/sh -c "$cmd"
  fi
fi
[ -n "$in" ] && rm -f "$in" >/dev/null 2>&1
exit 0
