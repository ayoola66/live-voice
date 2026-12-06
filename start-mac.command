#!/bin/zsh -l
# Double-click this file to start LiveVoice. It opens the page in your browser.
# Close the window (or press Ctrl+C) to stop LiveVoice.
cd "$(dirname "$0")" || exit 1
[ -f ~/.zshrc ] && source ~/.zshrc 2>/dev/null
PORT=${PORT:-3000}
pause() { read -k 1 "?Press any key to close..."; }

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get it from https://nodejs.org (version 20 or newer), then double-click this file again."
  pause; exit 1
fi
if lsof -ti:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
  echo "LiveVoice is already running. Opening it."
  [ -z "$LIVEVOICE_NO_BROWSER" ] && open "http://localhost:$PORT"
  exit 0
fi
if [ ! -d node_modules ]; then
  echo "First run: installing what LiveVoice needs (about a minute)..."
  npm install || { echo "The install failed. Check your internet connection and try again."; pause; exit 1; }
fi
[ -z "$LIVEVOICE_NO_BROWSER" ] && (sleep 2; open "http://localhost:$PORT") &
PORT=$PORT npm start
