# AnyAgent Auth Provider Configuration

This directory contains authentication configuration files and client secrets for OAuth providers (Google, GitHub, Microsoft) supported by AnyAgent Desktop.

## Directory Structure

- `google_client_secret.json`: Official Google Console Client Secret JSON (not read by the app; the secret belongs on the AnyAgent Web server).
- `auth_providers.json`: Multi-provider runtime configuration.
- `auth_providers.template.json`: Public template file for repository contributors.
- `.gitignore`: Ensures secret credentials remain uncommitted.

## Google sign-in (CI-183 / CI-244)

- The desktop app holds only Google's public `clientId` (`providers.google.clientId`, or env `GOOGLE_OAUTH_CLIENT_ID`). It never holds or sends a Google client secret: a `clientSecret` under `providers.google` is not used.
- Every Google token swap (sign-in and renewal) goes to `<token server>/api/desktop-oauth/{token,refresh}` (AnyAgent Web, `web/server/src/desktopOAuth.mjs`), which adds the secret from its own env `ANYAGENT_DESKTOP_GOOGLE_CLIENT_SECRET`. The server's `ANYAGENT_DESKTOP_GOOGLE_CLIENT_ID` must be the same `clientId`.
- Token server: env `ANYAGENT_OAUTH_TOKEN_SERVER` (local web server for development) > `providers.google.tokenServerUrl` > `https://urbay.ai/anyagent`.

## How to Add New Auth Credentials

1. **GitHub OAuth**: Fill in `clientId` and `clientSecret` under `providers.github` in `auth_providers.json` and set `"enabled": true`.
2. **Microsoft OAuth**: Fill in `clientId` and `clientSecret` under `providers.microsoft` in `auth_providers.json` and set `"enabled": true`.
