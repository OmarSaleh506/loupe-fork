#!/bin/sh
# Generates a self-signed certificate on every container start, then hands over to the stock entrypoint.
set -e
dir=/var/lib/postgresql-ssl
mkdir -p "$dir"
openssl req -new -x509 -days 3650 -nodes -newkey rsa:2048 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" -keyout "$dir/server.key" -out "$dir/server.crt" 2>/dev/null
chown postgres:postgres "$dir/server.key" "$dir/server.crt"
chmod 600 "$dir/server.key"
exec docker-entrypoint.sh "$@"
