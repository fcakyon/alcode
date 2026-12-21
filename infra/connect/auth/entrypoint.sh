#!/bin/sh
set -eu
: "${PB_ENCRYPTION_KEY:?}" "${PB_ADMIN_EMAIL:?}" "${PB_ADMIN_PASSWORD:?}" "${CONNECT_INTERNAL_KEY:?}" "${SES_SMTP_USERNAME:?}" "${SES_SMTP_PASSWORD:?}"
mkdir -p /data
chown connect /data
set -- --dir=/data --encryptionEnv=PB_ENCRYPTION_KEY
su-exec connect connect-auth superuser upsert "$PB_ADMIN_EMAIL" "$PB_ADMIN_PASSWORD" "$@"
unset PB_ADMIN_EMAIL PB_ADMIN_PASSWORD
exec su-exec connect connect-auth serve --http=0.0.0.0:8090 "$@"
