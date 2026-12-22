#!/bin/sh
# Writes a self-signed certificate for docker-compose.secure.yml: certs/server.crt and certs/server.key.
# Browsers warn about it, so use it for a trial only. For real work put your organisation's certificate there.
set -e
cd "$(dirname "$0")/.."
host="${1:-localhost}"
if [ -e certs/server.key ]; then
  echo "certs/server.key exists already; nothing was changed."
  exit 0
fi
mkdir -p certs
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=$host" \
  -addext "subjectAltName=DNS:$host,DNS:localhost,IP:127.0.0.1" -keyout certs/server.key -out certs/server.crt
echo "Wrote certs/server.crt and certs/server.key for $host (valid 365 days)."
