# Flux Filters

## Introduction

Flux Filters is a personal web app for managing Miniflux feed-level block and allow rules in a simpler way.

It is for Miniflux users who want an easier way to manage regex filters without editing long blocks of raw rule text directly in the Miniflux interface. The app reads the current rule text from Miniflux, lets you inspect and edit it in a clearer interface, and writes the updated plain-text rules back in the same format Miniflux already expects.

![Screenshot or Preview](./images/Flux-Filters-Home.png)

## Features

- View feeds and see which ones already have rules
- Review starred Miniflux entries as filter candidates
- Review recent duplicate entries across feeds before marking newer unread matches as read
- Optionally run duplicate cleanup automatically and review the last 7 days of actions
- Create draft block rules from starred entry titles, authors, tags, or URLs
- Create block and allow rules using regex
- Use literal text mode for generated rules, or regex mode for exact Miniflux patterns
- Preserve rule order, which matters because Miniflux stops on the first match
- Keep saved rule text compatible with Miniflux without a custom conversion layer
- Update Miniflux feed rules without needing a separate database or custom format

## Stack

- Node.js 20+
- React 18
- TypeScript
- Vite
- Express
- Vitest
- Docker

## Requirements

Before running this project, install:

- Node.js 20 or newer
- npm
- Docker and Docker Compose, if you want to run the app with Docker

## Configuration (.env)

1. Create a `.env` file:

   ```bash
   cp .env.example .env
   ```

2. Update `.env` with the required values:

   - `PORT`
   - `MINIFLUX_ALLOWED_HOSTS`
   - Optional dedupe automation values, if you want Flux Filters to mark duplicates as read without the browser being open

Example `.env`:

```bash
PORT=3000
MINIFLUX_ALLOWED_HOSTS=miniflux.example.com
DEDUPE_AUTOMATION_ENABLED=false
DEDUPE_INTERVAL_MINUTES=30
DEDUPE_WINDOW_DAYS=7
DEDUPE_AUDIT_PATH=/data/dedupe-audit.jsonl
DEDUPE_WEBHOOK_ENABLED=false
SIMILAR_ARTICLES_SCAN_ENABLED=true
SIMILAR_SCAN_INTERVAL_MINUTES=60
SIMILAR_SCAN_WINDOW_DAYS=7
SIMILAR_SCAN_CATEGORIES=AI,Apple,Microsoft,Tech - Informative,Tech News
MINIFLUX_BASE_URL=
MINIFLUX_API_TOKEN=
MINIFLUX_WEBHOOK_SECRET=
FAILED_FEEDS_NOTIFICATION_ENABLED=false
FAILED_FEEDS_NOTIFICATION_TIME=07:00
FAILED_FEEDS_TIME_ZONE=Europe/London
FAILED_FEEDS_STATE_PATH=/data/failed-feeds-notification-state.json
NTFY_BASE_URL=
NTFY_TOPIC=miniflux
NTFY_ACCESS_TOKEN=
```

Environment notes:

- `PORT` - controls which port the Express server uses. The default is `3000`.
- `MINIFLUX_ALLOWED_HOSTS` - limits which Miniflux hostnames the proxy will talk to.
- `DEDUPE_AUTOMATION_ENABLED` - set to `true` to run recent duplicate cleanup automatically, marking newer unread matches as read.
- `DEDUPE_INTERVAL_MINUTES` - how often the automatic dedupe job runs. `30` is recommended.
- `DEDUPE_WINDOW_DAYS` - how far back read and unread entries are compared. The intended value is `7`.
- `DEDUPE_AUDIT_PATH` - where Flux Filters stores the JSONL audit log of marked-read duplicate groups.
- `DEDUPE_WEBHOOK_ENABLED` - set to `true` to let signed Miniflux `new_entries` webhooks trigger dedupe as soon as new articles are fetched.
- `SIMILAR_ARTICLES_SCAN_ENABLED` - enables the read-only background similar-article scan. It defaults to `true` when server-side Miniflux credentials are available.
- `SIMILAR_SCAN_INTERVAL_MINUTES` - how often the server refreshes the similar-article cache. The default is `60`.
- `SIMILAR_SCAN_WINDOW_DAYS` - how far back the similar-title scan checks stored articles. The default is `7`.
- `SIMILAR_SCAN_CATEGORIES` - comma-separated Miniflux category names included in similar-article scans. Matching is allowed between different feeds in the same category. The default is `AI,Apple,Microsoft,Tech - Informative,Tech News`.
- `MINIFLUX_BASE_URL` - Miniflux server URL used by the automatic dedupe and similar-article jobs.
- `MINIFLUX_API_TOKEN` - Miniflux API token used by the automatic dedupe and similar-article jobs. Keep this only in `.env` on the server.
- `MINIFLUX_WEBHOOK_SECRET` - Miniflux webhook signing secret. Keep this only in `.env` on the server and set the same secret in Miniflux.
- `FAILED_FEEDS_NOTIFICATION_ENABLED` - set to `true` to send ntfy alerts when Miniflux reports failed feeds.
- `FAILED_FEEDS_NOTIFICATION_TIME` - local time for the daily failed-feed digest. The default is `07:00`.
- `FAILED_FEEDS_TIME_ZONE` - IANA time zone used for the daily failed-feed digest. The default is `Europe/London`.
- `FAILED_FEEDS_STATE_PATH` - where Flux Filters stores the last notified failed-feed state to avoid repeated alerts.
- `NTFY_BASE_URL` - ntfy server URL used for failed-feed notifications.
- `NTFY_TOPIC` - ntfy topic used for failed-feed notifications.
- `NTFY_ACCESS_TOKEN` - ntfy bearer token used for publishing notifications. Keep this only in `.env` on the server.

### Similar Article Matching

Similar Articles uses a deterministic event matcher within the categories configured by
`SIMILAR_SCAN_CATEGORIES`. It recognises equivalent headline language such as removed, yanked, and
pulled, requires a shared distinctive subject, and connects corroborating matches into one group.
The oldest article becomes the reference; newer unread articles remain unchanged until manually
confirmed. This workflow does not call an AI service.

### Exact Dedupe Matching

Flux Filters only marks an article read when it has the same normalised URL or the same normalised
title as an older article. URL normalisation removes tracking parameters and fragments; title
normalisation ignores case, spacing, quote variants, and a short source suffix. It does not use
similar-title scoring or an LLM, and dedupe actions do not send ntfy notifications.

### Miniflux Webhook Dedupe

To run dedupe as soon as Miniflux fetches new articles, enable `DEDUPE_WEBHOOK_ENABLED=true`, set
`MINIFLUX_WEBHOOK_SECRET` in the server `.env`, then configure Miniflux to send signed `new_entries`
webhooks to:

```text
https://<your-flux-filters-host>/api/miniflux/webhook/dedupe
```

Keep `DEDUPE_AUTOMATION_ENABLED=true` as a fallback timer so duplicate cleanup still runs if a
webhook delivery is missed.

Background and manual dedupe both use exact normalised URL and title matching only.

## Test Locally

1. Install dependencies:

   ```bash
   npm install
   ```

2. Prepare the application:

   ```bash
   cp .env.example .env
   ```

3. Start the project:

   ```bash
   npm run dev
   ```

4. Open [http://localhost:5173](http://localhost:5173).

## Test Locally Using Docker

Docker is useful for checking the production container before server deployment. The local Compose file builds the image from this repository, reads `.env`, publishes the app on `127.0.0.1:3000`.

1. Start the local Docker stack:

    ```bash
    docker compose up --build
    ```

    The app will be available at `http://127.0.0.1:3001`.

2. Stop the stack:

    ```bash
    docker compose down
    ```

>[!Note]
The local Compose file is `docker-compose.yml`. The production source Compose file is `docker-compose.prod.yaml`.

Notes:

- The local `docker-compose.yaml` file publishes port `3000` to `localhost`.
- The `flux-filters-data` volume stores the dedupe audit log when duplicate cleanup is applied.
- The container runs with a read-only root filesystem and `no-new-privileges`.
- No first-run database or migration step is required.

## Server Deployment

You can run this on your own server by pulling the latest Docker image from `ghcr.io/aut0nate/flux-filters:${IMAGE_TAG:-latest}`.

Use the structure that fits your own environment and preferred deployment methods.
For public-facing access, put the service behind HTTPS using a reverse proxy such as Nginx Proxy Manager, Caddy, Traefik, or any other preferred method.

For most Docker-based deployments:

1. Create a directory in your chosen location on your server, for example `/opt/stacks/flux-filters`.
2. Change into this directory.
3. Ensure the `docker-compose.prod.yaml` file is saved in this directory.
4. Create a `.env` file:

   ```bash
   PORT=3000
   MINIFLUX_ALLOWED_HOSTS=<your-miniflux-host>
   IMAGE_TAG=latest
   DEDUPE_AUTOMATION_ENABLED=true
   DEDUPE_INTERVAL_MINUTES=30
   DEDUPE_WINDOW_DAYS=7
   DEDUPE_AUDIT_PATH=/data/dedupe-audit.jsonl
   DEDUPE_WEBHOOK_ENABLED=true
   SIMILAR_ARTICLES_SCAN_ENABLED=true
   SIMILAR_SCAN_INTERVAL_MINUTES=60
   SIMILAR_SCAN_WINDOW_DAYS=7
   SIMILAR_SCAN_CATEGORIES=AI,Apple,Microsoft,Tech - Informative,Tech News
   MINIFLUX_BASE_URL=https://<your-miniflux-host>
   MINIFLUX_API_TOKEN=<server-side-miniflux-token>
   MINIFLUX_WEBHOOK_SECRET=<miniflux-webhook-secret>
   FAILED_FEEDS_NOTIFICATION_ENABLED=true
   FAILED_FEEDS_NOTIFICATION_TIME=07:00
   FAILED_FEEDS_TIME_ZONE=Europe/London
   FAILED_FEEDS_STATE_PATH=/data/failed-feeds-notification-state.json
   NTFY_BASE_URL=https://<your-ntfy-host>
   NTFY_TOPIC=miniflux
   NTFY_ACCESS_TOKEN=<server-side-ntfy-token>
   ```

5. Create the external Docker network or use an existing one. If you use an existing network, update the `docker-compose.prod.yaml` file accordingly.

   ```bash
   docker network create edge-net
   ```

6. Start the public image:

   ```bash
   docker compose -f docker-compose.prod.yaml up -d
   ```

7. Verify the public URL after deployment.

Example production files:

- `docker-compose.prod.yaml`
- `.env`

After deployment, verify:

- The public homepage loads.
- The app can reach the expected Miniflux host.
- Existing rules can still be fetched and saved.
- The Filters page shows the last 7 days of articles Flux Filters marked read.
- Miniflux `new_entries` webhooks trigger duplicate cleanup after new articles are fetched.
- Failed-feed notifications publish to the configured ntfy topic once per day at the configured local time.

## AI-Assisted Development

Flux Filters was built with **OpenAI Codex using GPT-5.4**. This repository includes an [`AGENTS.md`](./AGENTS.md) file, which provides structured instructions and context for AI coding agents. It defines expectations, constraints, and project-specific guidance to help keep contributions consistent and reliable.


## Contributions

Contributions, ideas, and suggestions are welcome.

If you have improvements, feature ideas, or bug fixes, feel free to open an issue or submit a pull request. All contributions are appreciated and help improve the project.

## License

This project is licensed under the MIT License. See [LICENSE](./LICENSE) for details.
