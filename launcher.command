#!/bin/bash
# Double-click this in Finder to start RevivalSide.
# Terminal opens, the server starts, and the game launches through CrossOver.
# Quitting the game shuts the server down (set CS_EXIT_WITH_CLIENT=0 in .env to
# keep it warm instead).

cd "$(dirname "$0")" || exit 1

# Name the Terminal window/tab so it is obvious what it belongs to.
printf '\033]0;RevivalSide\007'

echo "=============================================="
echo "  RevivalSide"
echo "  $(pwd)"
echo "=============================================="
echo

# Forwards options, so `./launcher.command --metal-hud` works from a terminal too.
./start.sh "$@"
status=$?

echo
if [ "$status" -eq 0 ]; then
  echo "RevivalSide stopped."
else
  echo "RevivalSide exited with status $status."
  echo "Log: logs/latest.log"
fi
echo "You can close this window."

# Without this the window closes instantly on error and the message is unreadable.
if [ "$status" -ne 0 ]; then
  echo
  read -r -p "Press Return to close..." _
fi
