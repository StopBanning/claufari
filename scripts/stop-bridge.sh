#!/bin/bash
# Stops the running bridge named in <settings folder>/hub.pid. That file outlives a crash or a
# restart of the Mac, when its pid may belong to another program by now: only a process that is
# running Claufari's server/hub.js is stopped.
#
#   scripts/stop-bridge.sh "<settings folder>"
SETTINGS="$1"
[ -f "$SETTINGS/hub.pid" ] || exit 0
PID="$(tr -dc '0-9' < "$SETTINGS/hub.pid")"
[ -n "$PID" ] || exit 0
case "$(ps -p "$PID" -o command= 2>/dev/null)" in
  *server/hub.js*) kill "$PID" 2>/dev/null || true ;;
esac
exit 0
