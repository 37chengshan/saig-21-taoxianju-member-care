#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"
PORT="${PORT:-4191}"
HOST="${HOST:-127.0.0.1}"
PY_BIN="${PYTHON_BIN:-python3}"
if ! "$PY_BIN" -c "import fastapi, uvicorn" >/dev/null 2>&1; then
  for cand in python3.12 python3.11; do
    if command -v "$cand" >/dev/null 2>&1 && "$cand" -c "import fastapi, uvicorn" >/dev/null 2>&1; then
      PY_BIN="$cand"
      break
    fi
  done
fi
echo "Starting 陶仙居 · 老顾客复购与防骚扰运营助手 -> http://127.0.0.1:${PORT}/?tab=member"
exec env PYTHONDONTWRITEBYTECODE=1 PORT="$PORT" HOST="$HOST" "$PY_BIN" -m uvicorn server.app:app --host "$HOST" --port "$PORT"
