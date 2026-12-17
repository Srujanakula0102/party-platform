#!/bin/sh
set -eu

if [ "$#" -gt 0 ]; then
    exec dotnet server.dll "$@"
fi

if [ "${RENDER:-}" = true ]; then
    dotnet server.dll migrate
    if [ -n "${PARTY_PLATFORM_DEMO_IMPORT_FILE:-}" ]; then
        dotnet server.dll import-demo-snapshot
    fi
fi

exec dotnet server.dll
