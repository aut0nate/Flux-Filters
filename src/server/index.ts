import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  createDedupePreview,
  type DedupeAuditRun,
  type DedupePreview
} from "../shared/dedupe.js";
import { createSimilarPreview, type SimilarPreview } from "../shared/similar.js";
import type {
  MinifluxEntriesResponse,
  MinifluxEntry,
  MinifluxFeed,
  MinifluxUser
} from "../shared/miniflux.js";
import {
  assertValidTimeZone,
  formatZonedDate,
  formatZonedDateTime,
  getNextDailyRunDate,
  parseDailyScheduleTime,
  type DailyScheduleTime
} from "./scheduling.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const clientDist = path.resolve(process.cwd(), "dist/client");
const dedupeAuditPath =
  process.env.DEDUPE_AUDIT_PATH || path.resolve(process.cwd(), "data/dedupe-audit.jsonl");
const failedFeedsStatePath =
  process.env.FAILED_FEEDS_STATE_PATH ||
  path.resolve(process.cwd(), "data/failed-feeds-notification-state.json");
const minifluxRequestTimeoutMs =
  getPositiveIntegerEnv("MINIFLUX_REQUEST_TIMEOUT_SECONDS", 15, 1, 120) * 1000;

interface RawBodyRequest extends express.Request {
  rawBody?: Buffer;
}

app.use(
  express.json({
    limit: "1mb",
    verify: (request, _response, buffer) => {
      (request as RawBodyRequest).rawBody = Buffer.from(buffer);
    }
  })
);

interface SessionPayload {
  serverUrl: string;
  apiToken: string;
}

interface FeedRulesPayload {
  blocklistRules: string;
  keeplistRules: string;
}

interface DedupeApplyPayload {
  entryIds: number[];
}

interface DedupeJobConfig {
  enabled: boolean;
  intervalMinutes: number;
  windowDays: number;
  session: SessionPayload | null;
}

interface SimilarScanJobConfig {
  enabled: boolean;
  intervalMinutes: number;
  windowDays: number;
  categoryTitles: string[];
  session: SessionPayload | null;
}

interface NtfyConfig {
  baseUrl: string;
  topic: string;
  accessToken: string;
}

interface FailedFeedsJobConfig {
  enabled: boolean;
  schedule: DailyScheduleTime;
  timeZone: string;
  session: SessionPayload | null;
  ntfy: NtfyConfig | null;
}

interface DedupeWebhookConfig {
  enabled: boolean;
  secret: string;
  session: SessionPayload | null;
  windowDays: number;
}

interface FailedFeedNotificationState {
  signature: string;
  notifiedAt: string;
  notifiedDate?: string;
  failureCount?: number;
}

interface FailedFeedSummary {
  id: number;
  title: string;
  feedUrl: string;
  siteUrl: string;
  checkedAt: string | null;
  errorCount: number;
  errorMessage: string;
}

let cachedSimilarPreview: SimilarPreview | null = null;
let activeSimilarScan: Promise<SimilarPreview> | null = null;
let similarAutomaticScanEnabled = false;
let similarScanIntervalMinutes = 60;
let similarNextScanAt: string | null = null;

const DEFAULT_SIMILAR_SCAN_CATEGORIES = [
  "AI",
  "Apple",
  "Microsoft",
  "Tech - Informative",
  "Tech News"
];

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function getAllowedHosts(): string[] {
  return (process.env.MINIFLUX_ALLOWED_HOSTS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function normaliseServerUrl(input: string): string {
  const value = input.trim();
  const url = new URL(value);

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Only http and https server addresses are supported.");
  }

  const allowedHosts = getAllowedHosts();
  if (allowedHosts.length > 0) {
    const matchesAllowedHost = allowedHosts.some(
      (host) => host === url.host || host === url.hostname
    );

    if (!matchesAllowedHost) {
      throw new Error("This server address is not allowed by the proxy configuration.");
    }
  }

  const pathname = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
  return `${url.origin}${pathname}`;
}

function joinUpstreamUrl(baseUrl: string, endpoint: string): string {
  const url = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  return new URL(endpoint.replace(/^\//, ""), url).toString();
}

function joinNtfyTopicUrl(config: NtfyConfig): string {
  const baseUrl = config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`;
  return new URL(encodeURIComponent(config.topic), baseUrl).toString();
}

function getSessionFromHeaders(request: express.Request): SessionPayload {
  const serverUrl = request.header("x-miniflux-base-url") || "";
  const apiToken = request.header("x-miniflux-token") || "";

  if (!serverUrl || !apiToken) {
    throw new Error("Missing Miniflux server address or API token.");
  }

  return {
    serverUrl: normaliseServerUrl(serverUrl),
    apiToken
  };
}

async function minifluxRequest<T>(
  session: SessionPayload,
  endpoint: string,
  init?: RequestInit
): Promise<T> {
  const signal = init?.signal ?? AbortSignal.timeout(minifluxRequestTimeoutMs);

  const response = await fetch(joinUpstreamUrl(session.serverUrl, endpoint), {
    ...init,
    signal,
    headers: {
      Accept: "application/json",
      "X-Auth-Token": session.apiToken,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers || {})
    }
  });

  if (!response.ok) {
    let message = "Miniflux request failed.";

    try {
      const data = (await response.json()) as { error_message?: string };
      if (data?.error_message) {
        message = data.error_message;
      }
    } catch {
      message = response.statusText || message;
    }

    const error = new Error(message);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

async function fetchRecentEntriesForDedupe(
  session: SessionPayload,
  windowDays: number
): Promise<MinifluxEntriesResponse> {
  const limit = 100;
  const entries: MinifluxEntriesResponse["entries"] = [];
  const publishedAfter = Math.floor((Date.now() - windowDays * 24 * 60 * 60 * 1000) / 1000);

  for (let offset = 0; ; offset += limit) {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
      order: "published_at",
      direction: "desc",
      published_after: String(publishedAfter)
    });
    const response = await minifluxRequest<MinifluxEntriesResponse>(
      session,
      `/v1/entries?${params.toString()}`
    );

    entries.push(...response.entries);

    if (entries.length >= response.total || response.entries.length === 0) {
      break;
    }
  }

  return {
    total: entries.length,
    entries
  };
}

function getDedupeWindowDays(input: unknown): number {
  const requestedWindowDays = Number(input ?? 7);

  if (!Number.isInteger(requestedWindowDays)) {
    return 7;
  }

  return Math.min(Math.max(requestedWindowDays, 1), 30);
}

function getEntryIds(input: unknown): number[] {
  if (!Array.isArray(input)) {
    throw new Error("Entry ids must be provided as a list.");
  }

  const entryIds = input.map(Number);

  if (entryIds.some((entryId) => !Number.isInteger(entryId) || entryId <= 0)) {
    throw new Error("Entry ids must be positive numbers.");
  }

  return [...new Set(entryIds)].slice(0, 500);
}

function getPositiveIntegerEnv(name: string, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(process.env[name] ?? fallback);

  if (!Number.isInteger(parsed)) {
    return fallback;
  }

  return Math.min(Math.max(parsed, minimum), maximum);
}

function getDailyScheduleTimeEnv(name: string, fallback: string): DailyScheduleTime {
  const rawValue = process.env[name]?.trim() || fallback;
  const schedule = parseDailyScheduleTime(rawValue);

  if (!schedule) {
    throw new Error(`${name} must use 24-hour HH:MM format, for example 07:00.`);
  }

  return schedule;
}

function getTimeZoneEnv(name: string, fallback: string): string {
  return assertValidTimeZone(process.env[name]?.trim() || fallback);
}

function getDedupeJobConfig(): DedupeJobConfig {
  const enabled = process.env.DEDUPE_AUTOMATION_ENABLED === "true";
  const serverUrl = process.env.MINIFLUX_BASE_URL || "";
  const apiToken = process.env.MINIFLUX_API_TOKEN || "";
  const session =
    serverUrl && apiToken
      ? {
          serverUrl: normaliseServerUrl(serverUrl),
          apiToken
        }
      : null;

  return {
    enabled,
    intervalMinutes: getPositiveIntegerEnv("DEDUPE_INTERVAL_MINUTES", 30, 5, 1440),
    windowDays: getPositiveIntegerEnv("DEDUPE_WINDOW_DAYS", 7, 1, 30),
    session
  };
}

function getSimilarScanJobConfig(): SimilarScanJobConfig {
  return {
    enabled: process.env.SIMILAR_ARTICLES_SCAN_ENABLED !== "false",
    intervalMinutes: getPositiveIntegerEnv("SIMILAR_SCAN_INTERVAL_MINUTES", 60, 5, 1440),
    windowDays: getPositiveIntegerEnv("SIMILAR_SCAN_WINDOW_DAYS", 7, 1, 30),
    categoryTitles: getSimilarScanCategories(),
    session: getServerMinifluxSession()
  };
}

function getSimilarScanCategories(): string[] {
  const configuredCategories = process.env.SIMILAR_SCAN_CATEGORIES
    ?.split(",")
    .map((category) => category.trim())
    .filter(Boolean);

  return configuredCategories?.length
    ? [...new Set(configuredCategories)]
    : DEFAULT_SIMILAR_SCAN_CATEGORIES;
}

function getServerMinifluxSession(): SessionPayload | null {
  const serverUrl = process.env.MINIFLUX_BASE_URL || "";
  const apiToken = process.env.MINIFLUX_API_TOKEN || "";

  if (!serverUrl || !apiToken) {
    return null;
  }

  return {
    serverUrl: normaliseServerUrl(serverUrl),
    apiToken
  };
}

function getNtfyConfig(): NtfyConfig | null {
  const baseUrl = process.env.NTFY_BASE_URL?.trim() || "";
  const topic = process.env.NTFY_TOPIC?.trim() || "";
  const accessToken = process.env.NTFY_ACCESS_TOKEN?.trim() || "";

  if (!baseUrl || !topic || !accessToken) {
    return null;
  }

  const url = new URL(baseUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Only http and https ntfy addresses are supported.");
  }

  return {
    baseUrl: `${url.origin}${url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname}`,
    topic,
    accessToken
  };
}

function getFailedFeedsJobConfig(): FailedFeedsJobConfig {
  return {
    enabled: process.env.FAILED_FEEDS_NOTIFICATION_ENABLED === "true",
    schedule: getDailyScheduleTimeEnv("FAILED_FEEDS_NOTIFICATION_TIME", "07:00"),
    timeZone: getTimeZoneEnv("FAILED_FEEDS_TIME_ZONE", "Europe/London"),
    session: getServerMinifluxSession(),
    ntfy: getNtfyConfig()
  };
}

function getDedupeWebhookConfig(): DedupeWebhookConfig {
  return {
    enabled: process.env.DEDUPE_WEBHOOK_ENABLED === "true",
    secret: process.env.MINIFLUX_WEBHOOK_SECRET?.trim() || "",
    session: getServerMinifluxSession(),
    windowDays: getPositiveIntegerEnv("DEDUPE_WINDOW_DAYS", 7, 1, 30)
  };
}

function createAuditRun(mode: DedupeAuditRun["mode"], preview: DedupePreview): DedupeAuditRun {
  return {
    id: globalThis.crypto.randomUUID(),
    mode,
    createdAt: new Date().toISOString(),
    windowDays: preview.windowDays,
    totalUnreadEntries: preview.totalUnreadEntries,
    totalCheckedEntries: preview.totalCheckedEntries,
    markedReadCount: preview.markReadEntryIds.length,
    markedReadEntryIds: preview.markReadEntryIds,
    groups: preview.groups
  };
}

async function appendDedupeAuditRun(run: DedupeAuditRun): Promise<void> {
  await fs.mkdir(path.dirname(dedupeAuditPath), { recursive: true });
  await fs.appendFile(dedupeAuditPath, `${JSON.stringify(run)}${os.EOL}`, "utf8");
}

async function readDedupeAuditRuns(days = 7): Promise<DedupeAuditRun[]> {
  let rawAuditLog: string;

  try {
    rawAuditLog = await fs.readFile(dedupeAuditPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }

    throw error;
  }

  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;

  return rawAuditLog
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as DedupeAuditRun];
      } catch {
        return [];
      }
    })
    .filter((run) => Date.parse(run.createdAt) >= cutoff)
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}

async function markEntriesStatus(
  session: SessionPayload,
  entryIds: number[],
  status: "read" | "unread"
): Promise<void> {
  await minifluxRequest<void>(session, "/v1/entries", {
    method: "PUT",
    body: JSON.stringify({
      entry_ids: entryIds,
      status
    })
  });
}

function createServerDedupePreview(entries: MinifluxEntry[], windowDays: number): DedupePreview {
  return createDedupePreview(entries, { windowDays });
}

async function runDedupeJob(
  session: SessionPayload,
  windowDays: number,
  mode: DedupeAuditRun["mode"]
): Promise<DedupeAuditRun | null> {
  const entries = await fetchRecentEntriesForDedupe(session, windowDays);
  const preview = createServerDedupePreview(entries.entries, windowDays);

  if (preview.markReadEntryIds.length === 0) {
    return null;
  }

  await markEntriesStatus(session, preview.markReadEntryIds, "read");
  const run = createAuditRun(mode, preview);
  await appendDedupeAuditRun(run);
  return run;
}

let automaticDedupeRunning = false;
let automaticDedupePending = false;

function triggerAutomaticDedupeJob(
  session: SessionPayload,
  windowDays: number,
  trigger: string
): "started" | "queued" {
  if (automaticDedupeRunning) {
    automaticDedupePending = true;
    return "queued";
  }

  automaticDedupeRunning = true;

  void (async () => {
    let nextTrigger = trigger;

    try {
      do {
        automaticDedupePending = false;

        try {
          const run = await runDedupeJob(session, windowDays, "automatic");

          if (run) {
            console.log(
              `Dedupe automation marked ${run.markedReadCount} duplicate entries as read after ${nextTrigger}.`
            );
          } else {
            console.log(`Dedupe automation found no duplicates after ${nextTrigger}.`);
          }
        } catch (error) {
          console.error(error instanceof Error ? error.message : "Dedupe automation failed.");
        }

        nextTrigger = "queued trigger";
      } while (automaticDedupePending);
    } finally {
      automaticDedupeRunning = false;
    }
  })();

  return "started";
}

async function publishNtfyNotification(
  config: NtfyConfig,
  notification: { title: string; body: string; priority?: string; tags?: string }
): Promise<void> {
  const response = await fetch(joinNtfyTopicUrl(config), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      Title: notification.title,
      Priority: notification.priority || "default",
      Tags: notification.tags || "rss"
    },
    body: notification.body
  });

  if (!response.ok) {
    throw new Error(`ntfy publish failed with status ${response.status}.`);
  }
}

function isFailedFeed(feed: MinifluxFeed): boolean {
  return (feed.parsing_error_count ?? 0) > 0 || Boolean(feed.parsing_error_message?.trim());
}

function summariseFailedFeed(feed: MinifluxFeed): FailedFeedSummary {
  return {
    id: feed.id,
    title: feed.title,
    feedUrl: feed.feed_url,
    siteUrl: feed.site_url,
    checkedAt: feed.checked_at ?? null,
    errorCount: feed.parsing_error_count ?? 0,
    errorMessage: feed.parsing_error_message?.trim() || "Miniflux did not provide an error message."
  };
}

function createFailedFeedsSignature(feeds: FailedFeedSummary[]): string {
  return feeds
    .map((feed) => [feed.id, feed.errorCount, feed.errorMessage].join(":"))
    .sort((left, right) => left.localeCompare(right, "en-GB", { sensitivity: "base" }))
    .join("|");
}

async function readFailedFeedsNotificationState(): Promise<FailedFeedNotificationState | null> {
  try {
    return JSON.parse(await fs.readFile(failedFeedsStatePath, "utf8")) as FailedFeedNotificationState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }

    throw error;
  }
}

async function writeFailedFeedsNotificationState(
  signature: string,
  notifiedDate: string,
  failureCount: number
): Promise<void> {
  await fs.mkdir(path.dirname(failedFeedsStatePath), { recursive: true });
  await fs.writeFile(
    failedFeedsStatePath,
    JSON.stringify(
      {
        signature,
        notifiedAt: new Date().toISOString(),
        notifiedDate,
        failureCount
      },
      null,
      2
    ),
    "utf8"
  );
}

async function fetchFailedFeeds(session: SessionPayload): Promise<FailedFeedSummary[]> {
  const feeds = await minifluxRequest<MinifluxFeed[]>(session, "/v1/feeds");
  const failedFeeds = await mapWithConcurrency(feeds.filter(isFailedFeed), 10, async (feed) => {
    try {
      return summariseFailedFeed(await minifluxRequest<MinifluxFeed>(session, `/v1/feeds/${feed.id}`));
    } catch {
      return summariseFailedFeed(feed);
    }
  });

  return failedFeeds
    .filter((feed) => feed.errorCount > 0 || feed.errorMessage !== "Miniflux did not provide an error message.")
    .sort((left, right) => left.title.localeCompare(right.title, "en-GB", { sensitivity: "base" }));
}

function formatFailedFeedsMessage(feeds: FailedFeedSummary[]): string {
  const visibleFeeds = feeds.slice(0, 8);
  const lines = visibleFeeds.flatMap((feed) => [
    `${feed.title} (#${feed.id})`,
    `Error: ${feed.errorMessage}`,
    `Feed: ${feed.feedUrl}`,
    feed.checkedAt ? `Checked: ${feed.checkedAt}` : "Checked: unknown",
    ""
  ]);

  if (feeds.length > visibleFeeds.length) {
    lines.push(`...and ${feeds.length - visibleFeeds.length} more failed feeds.`);
  }

  return lines.join("\n").trim();
}

async function publishFailedFeedsNotification(config: NtfyConfig, feeds: FailedFeedSummary[]): Promise<void> {
  const title =
    feeds.length === 1 ? "Miniflux feed failing" : `${feeds.length} Miniflux feeds failing`;
  await publishNtfyNotification(config, {
    title,
    priority: feeds.length >= 5 ? "high" : "default",
    tags: "warning,rss",
    body: formatFailedFeedsMessage(feeds)
  });
}

async function runFailedFeedsNotificationJob(
  session: SessionPayload,
  ntfy: NtfyConfig,
  timeZone: string
): Promise<FailedFeedSummary[]> {
  const failedFeeds = await fetchFailedFeeds(session);
  const signature = createFailedFeedsSignature(failedFeeds);
  const state = await readFailedFeedsNotificationState();
  const notifiedDate = formatZonedDate(new Date(), timeZone);

  if (state?.notifiedDate === notifiedDate) {
    return [];
  }

  if (failedFeeds.length === 0) {
    await writeFailedFeedsNotificationState(signature, notifiedDate, 0);
    return [];
  }

  await publishFailedFeedsNotification(ntfy, failedFeeds);
  await writeFailedFeedsNotificationState(signature, notifiedDate, failedFeeds.length);
  return failedFeeds;
}

function normaliseWebhookSignature(value: string): string | null {
  const signature = value.trim().toLowerCase().replace(/^sha256=/, "");

  if (!/^[a-f0-9]{64}$/.test(signature)) {
    return null;
  }

  return signature;
}

function verifyMinifluxWebhookSignature(rawBody: Buffer, signature: string, secret: string): boolean {
  const providedSignature = normaliseWebhookSignature(signature);

  if (!providedSignature) {
    return false;
  }

  const expectedSignature = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const providedBuffer = Buffer.from(providedSignature, "hex");
  const expectedBuffer = Buffer.from(expectedSignature, "hex");

  return (
    providedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(providedBuffer, expectedBuffer)
  );
}

function getWebhookEventType(request: express.Request): string {
  const headerEventType = request.header("x-miniflux-event-type")?.trim();

  if (headerEventType) {
    return headerEventType;
  }

  const payload = request.body as { event_type?: unknown; event?: unknown; type?: unknown };
  const bodyEventType = payload.event_type ?? payload.event ?? payload.type;

  return typeof bodyEventType === "string" ? bodyEventType.trim() : "";
}

function getWebhookEntryCount(request: express.Request): number {
  const payload = request.body as { entries?: unknown };
  return Array.isArray(payload.entries) ? payload.entries.length : 0;
}

function filterPreviewForEntryIds(preview: DedupePreview, entryIds: number[]): DedupePreview {
  const allowedEntryIds = new Set(preview.markReadEntryIds);
  const requestedEntryIds = new Set(entryIds.filter((entryId) => allowedEntryIds.has(entryId)));
  const groups = preview.groups
    .map((group) => ({
      ...group,
      duplicates: group.duplicates.filter((entry) => requestedEntryIds.has(entry.id))
    }))
    .filter((group) => group.duplicates.length > 0);
  const markReadEntryIds = [...new Set(groups.flatMap((group) => group.duplicates.map((entry) => entry.id)))];

  return {
    ...preview,
    groups,
    markReadEntryIds
  };
}

function filterSimilarPreviewForEntryIds(
  preview: SimilarPreview,
  entryIds: number[]
): SimilarPreview {
  const allowedEntryIds = new Set(preview.selectableEntryIds);
  const requestedEntryIds = new Set(entryIds.filter((entryId) => allowedEntryIds.has(entryId)));
  const groups = preview.groups
    .map((group) => ({
      ...group,
      candidates: group.candidates.filter((candidate) => requestedEntryIds.has(candidate.entry.id))
    }))
    .filter((group) => group.candidates.length > 0);

  return {
    ...preview,
    groups,
    selectableEntryIds: [...requestedEntryIds]
  };
}

function addSimilarScanStatus(
  preview: SimilarPreview,
  scanSource: "background" | "manual"
): SimilarPreview {
  return {
    ...preview,
    scanSource,
    automaticScanEnabled: similarAutomaticScanEnabled,
    scanIntervalMinutes: similarScanIntervalMinutes,
    nextScanAt: similarNextScanAt
  };
}

async function runSimilarScan(
  session: SessionPayload,
  windowDays: number,
  scanSource: "background" | "manual",
  categoryTitles = getSimilarScanCategories()
): Promise<SimilarPreview> {
  if (activeSimilarScan) {
    return activeSimilarScan;
  }

  activeSimilarScan = (async () => {
    const entries = await fetchRecentEntriesForDedupe(session, windowDays);
    const preview = addSimilarScanStatus(
      createSimilarPreview(entries.entries, { windowDays, categoryTitles }),
      scanSource
    );
    cachedSimilarPreview = preview;
    return preview;
  })();

  try {
    return await activeSimilarScan;
  } finally {
    activeSimilarScan = null;
  }
}

function markSimilarPreviewEntriesRead(
  preview: SimilarPreview,
  entryIds: number[]
): SimilarPreview {
  const markedEntryIds = new Set(entryIds);

  return {
    ...preview,
    groups: preview.groups.map((group) => ({
      ...group,
      candidates: group.candidates.map((candidate) =>
        markedEntryIds.has(candidate.entry.id)
          ? {
              ...candidate,
              entry: {
                ...candidate.entry,
                status: "read"
              }
            }
          : candidate
      )
    })),
    selectableEntryIds: preview.selectableEntryIds.filter((entryId) => !markedEntryIds.has(entryId))
  };
}

function startSimilarArticlesScheduler() {
  let config: SimilarScanJobConfig;

  try {
    config = getSimilarScanJobConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unable to configure similar article scanning.");
    return;
  }

  similarScanIntervalMinutes = config.intervalMinutes;
  similarAutomaticScanEnabled = config.enabled && Boolean(config.session);

  if (!config.enabled) {
    console.log("Similar article background scanning is disabled.");
    return;
  }

  if (!config.session) {
    console.error(
      "Similar article background scanning needs MINIFLUX_BASE_URL and MINIFLUX_API_TOKEN. Manual scans remain available."
    );
    return;
  }

  const intervalMs = config.intervalMinutes * 60 * 1000;
  const scheduleNextScan = () => {
    similarNextScanAt = new Date(Date.now() + intervalMs).toISOString();
  };
  const triggerScan = () => {
    if (!config.session) {
      return;
    }

    scheduleNextScan();
    void runSimilarScan(config.session, config.windowDays, "background", config.categoryTitles)
      .then((preview) => {
        console.log(
          `Similar article scan checked ${preview.totalCheckedEntries} entries and found ${preview.groups.length} groups.`
        );
      })
      .catch((error) => {
        console.error(error instanceof Error ? error.message : "Similar article background scan failed.");
      });
  };

  triggerScan();
  setInterval(triggerScan, intervalMs);
  console.log(
    `Similar article background scanning enabled every ${config.intervalMinutes} minutes with a ${config.windowDays}-day window.`
  );
}

function startDedupeScheduler() {
  let config: DedupeJobConfig;

  try {
    config = getDedupeJobConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unable to configure dedupe automation.");
    return;
  }

  if (!config.enabled) {
    return;
  }

  if (!config.session) {
    console.error("Dedupe automation is enabled but MINIFLUX_BASE_URL or MINIFLUX_API_TOKEN is missing.");
    return;
  }

  const intervalMs = config.intervalMinutes * 60 * 1000;

  setInterval(() => {
    if (config.session) {
      triggerAutomaticDedupeJob(
        config.session,
        config.windowDays,
        "fallback timer"
      );
    }
  }, intervalMs);
  console.log(
    `Dedupe automation enabled: exact URL/title matching, webhook-ready, fallback every ${config.intervalMinutes} minutes, ${config.windowDays}-day window.`
  );
}

function startFailedFeedsNotificationScheduler() {
  let config: FailedFeedsJobConfig;

  try {
    config = getFailedFeedsJobConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unable to configure failed-feed notifications.");
    return;
  }

  if (!config.enabled) {
    return;
  }

  if (!config.session) {
    console.error(
      "Failed-feed notifications are enabled but MINIFLUX_BASE_URL or MINIFLUX_API_TOKEN is missing."
    );
    return;
  }

  if (!config.ntfy) {
    console.error("Failed-feed notifications are enabled but ntfy configuration is incomplete.");
    return;
  }

  let running = false;

  async function runScheduledJob() {
    if (running || !config.session || !config.ntfy) {
      return;
    }

    running = true;

    try {
      const notifiedFeeds = await runFailedFeedsNotificationJob(
        config.session,
        config.ntfy,
        config.timeZone
      );

      if (notifiedFeeds.length > 0) {
        console.log(`Failed-feed notifications sent for ${notifiedFeeds.length} feeds.`);
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Failed-feed notifications failed.");
    } finally {
      running = false;
    }
  }

  function scheduleNextRun() {
    const now = new Date();
    const nextRun = getNextDailyRunDate(now, config.schedule, config.timeZone);
    const delayMs = Math.max(nextRun.getTime() - now.getTime(), 1_000);

    setTimeout(() => {
      void (async () => {
        await runScheduledJob();
        scheduleNextRun();
      })();
    }, delayMs);

    console.log(
      `Failed-feed notifications enabled: daily at ${config.schedule.label} ${config.timeZone}. Next run: ${formatZonedDateTime(
        nextRun,
        config.timeZone
      )}.`
    );
  }

  scheduleNextRun();
}

function sendError(response: express.Response, error: unknown) {
  const status =
    typeof error === "object" && error && "status" in error && typeof error.status === "number"
      ? error.status
      : 400;

  const message = error instanceof Error ? error.message : "Unexpected error.";
  response.status(status).json({ error: message });
}

app.post("/api/miniflux/webhook/dedupe", (request, response) => {
  try {
    const config = getDedupeWebhookConfig();

    if (!config.enabled) {
      response.status(404).json({ error: "Dedupe webhook is not enabled." });
      return;
    }

    if (!config.secret) {
      response.status(503).json({ error: "Dedupe webhook secret is not configured." });
      return;
    }

    if (!config.session) {
      response.status(503).json({
        error: "Dedupe webhook is enabled but MINIFLUX_BASE_URL or MINIFLUX_API_TOKEN is missing."
      });
      return;
    }

    const rawBody = (request as RawBodyRequest).rawBody;
    const signature = request.header("x-miniflux-signature") || "";

    if (!rawBody || !verifyMinifluxWebhookSignature(rawBody, signature, config.secret)) {
      response.status(401).json({ error: "Invalid Miniflux webhook signature." });
      return;
    }

    const eventType = getWebhookEventType(request);

    if (eventType !== "new_entries") {
      response.status(202).json({ status: "ignored", eventType });
      return;
    }

    const entryCount = getWebhookEntryCount(request);
    const triggerStatus = triggerAutomaticDedupeJob(
      config.session,
      config.windowDays,
      `Miniflux webhook (${entryCount} new entries)`
    );

    response.status(202).json({
      status: triggerStatus,
      eventType,
      entries: entryCount
    });
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok" });
});

app.post("/api/auth/test", async (request, response) => {
  try {
    const payload = request.body as SessionPayload;
    const session = {
      serverUrl: normaliseServerUrl(payload.serverUrl),
      apiToken: payload.apiToken?.trim()
    };

    if (!session.apiToken) {
      throw new Error("Please enter an API token.");
    }

    const [user, version] = await Promise.all([
      minifluxRequest<MinifluxUser>(session, "/v1/me"),
      minifluxRequest<{ version: string }>(session, "/v1/version")
    ]);

    response.json({
      user,
      version,
      serverUrl: session.serverUrl
    });
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/feeds", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const includeDetails = request.query.details === "full";
    const feeds = await minifluxRequest<MinifluxFeed[]>(session, "/v1/feeds");
    const feedsForResponse = includeDetails
      ? await mapWithConcurrency(feeds, 10, async (feed) => {
          try {
            return await minifluxRequest<MinifluxFeed>(session, `/v1/feeds/${feed.id}`);
          } catch {
            // Fall back to the lighter list payload so one bad feed does not blank the whole dashboard.
            return feed;
          }
        })
      : feeds;

    response.json(
      feedsForResponse.sort((left, right) =>
        left.title.localeCompare(right.title, "en-GB", { sensitivity: "base" })
      )
    );
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/feeds/:feedId", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const feedId = Number(request.params.feedId);

    if (!Number.isInteger(feedId)) {
      throw new Error("Invalid feed id.");
    }

    const feed = await minifluxRequest<MinifluxFeed>(session, `/v1/feeds/${feedId}`);
    response.json(feed);
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/feeds/refresh", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    await minifluxRequest<void>(session, "/v1/feeds/refresh", { method: "PUT" });
    response.status(204).send();
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/feeds/:feedId/refresh", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const feedId = Number(request.params.feedId);

    if (!Number.isInteger(feedId)) {
      throw new Error("Invalid feed id.");
    }

    await minifluxRequest<void>(session, `/v1/feeds/${feedId}/refresh`, { method: "PUT" });
    response.status(204).send();
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/entries/starred", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const requestedLimit = Number(request.query.limit ?? 50);
    const limit = Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), 100)
      : 50;
    const params = new URLSearchParams({
      starred: "true",
      limit: String(limit),
      order: "published_at",
      direction: "desc"
    });

    const entries = await minifluxRequest<MinifluxEntriesResponse>(
      session,
      `/v1/entries?${params.toString()}`
    );

    response.json(entries);
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/entries/:entryId/bookmark", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const entryId = Number(request.params.entryId);

    if (!Number.isInteger(entryId)) {
      throw new Error("Invalid entry id.");
    }

    await minifluxRequest<void>(session, `/v1/entries/${entryId}/bookmark`, {
      method: "PUT"
    });

    response.status(204).send();
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/dedupe/preview", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const windowDays = getDedupeWindowDays(request.query.windowDays);
    const entries = await fetchRecentEntriesForDedupe(session, windowDays);
    const preview: DedupePreview = createServerDedupePreview(entries.entries, windowDays);

    response.json(preview);
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/dedupe/audit", async (request, response) => {
  try {
    getSessionFromHeaders(request);
    const days = getDedupeWindowDays(request.query.days);
    const runs = await readDedupeAuditRuns(days);

    response.json({ days, runs });
  } catch (error) {
    sendError(response, error);
  }
});

app.get("/api/similar/preview", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const windowDays = getDedupeWindowDays(request.query.windowDays);
    const refresh = request.query.refresh === "true";

    if (refresh) {
      response.json(await runSimilarScan(session, windowDays, "manual"));
      return;
    }

    if (activeSimilarScan) {
      response.json(await activeSimilarScan);
      return;
    }

    if (cachedSimilarPreview && cachedSimilarPreview.windowDays === windowDays) {
      response.json(
        addSimilarScanStatus(
          cachedSimilarPreview,
          cachedSimilarPreview.scanSource ?? "background"
        )
      );
      return;
    }

    response.json(await runSimilarScan(session, windowDays, "manual"));
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/similar/apply", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const payload = request.body as DedupeApplyPayload;
    const entryIds = getEntryIds(payload.entryIds);
    const entries = await fetchRecentEntriesForDedupe(session, 7);
    const freshPreview = addSimilarScanStatus(
      createSimilarPreview(entries.entries, {
        windowDays: 7,
        categoryTitles: getSimilarScanCategories()
      }),
      "manual"
    );
    const preview = filterSimilarPreviewForEntryIds(
      freshPreview,
      entryIds
    );

    if (preview.selectableEntryIds.length === 0) {
      cachedSimilarPreview = freshPreview;
      response.json({ markedReadCount: 0, entryIds: [], preview: freshPreview });
      return;
    }

    await markEntriesStatus(session, preview.selectableEntryIds, "read");
    cachedSimilarPreview = markSimilarPreviewEntriesRead(
      freshPreview,
      preview.selectableEntryIds
    );
    response.json({
      markedReadCount: preview.selectableEntryIds.length,
      entryIds: preview.selectableEntryIds,
      preview: cachedSimilarPreview
    });
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/dedupe/apply", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const payload = request.body as DedupeApplyPayload;
    const entryIds = getEntryIds(payload.entryIds);
    const entries = await fetchRecentEntriesForDedupe(session, 7);
    const preview = filterPreviewForEntryIds(createServerDedupePreview(entries.entries, 7), entryIds);

    if (preview.markReadEntryIds.length === 0) {
      response.json({ markedReadCount: 0, entryIds: [] });
      return;
    }

    await markEntriesStatus(session, preview.markReadEntryIds, "read");
    const run = createAuditRun("manual", preview);
    await appendDedupeAuditRun(run);

    response.json({
      markedReadCount: preview.markReadEntryIds.length,
      entryIds: preview.markReadEntryIds,
      run
    });
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/dedupe/mark-unread", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const payload = request.body as DedupeApplyPayload;
    const entryIds = getEntryIds(payload.entryIds);

    if (entryIds.length === 0) {
      response.json({ markedUnreadCount: 0, entryIds: [] });
      return;
    }

    await markEntriesStatus(session, entryIds, "unread");

    response.json({
      markedUnreadCount: entryIds.length,
      entryIds
    });
  } catch (error) {
    sendError(response, error);
  }
});

app.put("/api/feeds/:feedId/rules", async (request, response) => {
  try {
    const session = getSessionFromHeaders(request);
    const feedId = Number(request.params.feedId);
    const payload = request.body as FeedRulesPayload;

    if (!Number.isInteger(feedId)) {
      throw new Error("Invalid feed id.");
    }

    await minifluxRequest<void>(session, `/v1/feeds/${feedId}`, {
      method: "PUT",
      body: JSON.stringify({
        block_filter_entry_rules: payload.blocklistRules,
        keep_filter_entry_rules: payload.keeplistRules
      })
    });

    const updatedFeed = await minifluxRequest<MinifluxFeed>(session, `/v1/feeds/${feedId}`);
    response.json(updatedFeed);
  } catch (error) {
    sendError(response, error);
  }
});

app.use(express.static(clientDist));

app.use((request, response, next) => {
  if (request.path.startsWith("/api/")) {
    next();
    return;
  }

  response.sendFile(path.join(clientDist, "index.html"));
});

app.listen(port, () => {
  console.log(`Flux Filters listening on port ${port}`);
  startDedupeScheduler();
  startSimilarArticlesScheduler();
  startFailedFeedsNotificationScheduler();
});
