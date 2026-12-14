#!/bin/zsh -l
# Double-click this file to start LiveVoice. It opens the page in your browser.
# Close the window (or press Ctrl+C) to stop LiveVoice.
cd "$(dirname "$0")" || exit 1
[ -f ~/.zshrc ] && source ~/.zshrc 2>/dev/null
PORT=${PORT:-3000}
pause() { read -k 1 "?Press any key to close..."; }

# LiveVoice needs Node.js 20 or newer. If it is missing or too old, open the download page and explain.
need_node() {
  echo ""
  echo "LiveVoice needs Node.js, a free program, version 20 or newer. $1"
  echo ""
  echo "Your web browser is opening the Node.js page now:"
  echo "  1. Press the green button marked LTS."
  echo "  2. Open the file it downloads and click Continue until it finishes."
  echo "  3. Come back and double-click this file again."
  echo ""
  [ -z "$LIVEVOICE_NO_BROWSER" ] && open "https://nodejs.org"
  pause; exit 1
}
if ! command -v node >/dev/null 2>&1; then
  need_node "It is not installed on this computer yet."
elif ! node -e 'process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)' >/dev/null 2>&1; then
  need_node "The one on this computer is too old."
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
