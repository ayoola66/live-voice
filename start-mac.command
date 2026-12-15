#!/bin/zsh -f
# Double-click this file to start StreamSay. It opens the page in your browser.
# Close the window (or press Ctrl+C) to stop StreamSay.
cd -- "${0:A:h}" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
pause() { [[ -t 0 ]] && read -k 1 "?Press any key to close..."; }

supported_node() {
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' >/dev/null 2>&1
}
# Finder has a minimal PATH. Try a standard nvm installation when Node is missing or too old.
if ! supported_node; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ -s "$NVM_DIR/nvm.sh" ]]; then
    source "$NVM_DIR/nvm.sh" --no-use
    nvm use --silent default >/dev/null 2>&1
  fi
fi

# StreamSay needs Node.js 20 or newer. If it is missing or too old, open the download page and explain.
need_node() {
  echo ""
  echo "StreamSay needs Node.js, a free program, version 20 or newer. $1"
  echo ""
  echo "Your web browser is opening the Node.js page now:"
  echo "  1. Press the green button marked LTS."
  echo "  2. Open the file it downloads and click Continue until it finishes."
  echo "  3. Come back and double-click this file again."
  echo ""
  [ -z "$STREAMSAY_NO_BROWSER" ] && open "https://nodejs.org"
  pause; exit 1
}
if ! command -v node >/dev/null 2>&1; then
  need_node "It is not installed on this computer yet."
elif ! supported_node; then
  need_node "The one on this computer is too old."
fi
if ! node lib/check-install.js; then
  echo "Installing what StreamSay needs (about a minute)..."
  npm ci || { echo "The install failed. Check your internet connection and try again."; pause; exit 1; }
fi
export STREAMSAY_DESKTOP_LAUNCH=1
exec node server.js
