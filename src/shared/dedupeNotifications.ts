import {
  normaliseEntryTitle,
  normaliseEntryUrl,
  type DedupeAuditRun,
  type DedupeEntrySummary
} from "./dedupe.js";

export function createDedupeNotificationFingerprints(entry: DedupeEntrySummary): string[] {
  const fingerprints: string[] = [];
  const normalisedUrl = normaliseEntryUrl(entry.url);
  const normalisedTitle = normaliseEntryTitle(entry.title);

  if (normalisedUrl) {
    fingerprints.push(`url:${normalisedUrl}`);
  }

  if (normalisedTitle) {
    fingerprints.push(`title:${normalisedTitle}`);
  }

  return fingerprints;
}

export function collectDedupeNotificationFingerprints(run: DedupeAuditRun): string[] {
  return [
    ...new Set(
      run.groups.flatMap((group) => [
        ...createDedupeNotificationFingerprints(group.keeper),
        ...group.duplicates.flatMap(createDedupeNotificationFingerprints)
      ])
    )
  ];
}

export function filterDedupeRunForNotification(
  run: DedupeAuditRun,
  seenFingerprints: Set<string>
): DedupeAuditRun {
  const groups = run.groups
    .map((group) => ({
      ...group,
      duplicates: group.duplicates.filter((entry) =>
        createDedupeNotificationFingerprints(entry).every(
          (fingerprint) => !seenFingerprints.has(fingerprint)
        )
      )
    }))
    .filter((group) => group.duplicates.length > 0);
  const markReadEntryIds = [
    ...new Set(groups.flatMap((group) => group.duplicates.map((entry) => entry.id)))
  ];

  return {
    ...run,
    markedReadCount: markReadEntryIds.length,
    markedReadEntryIds: markReadEntryIds,
    groups
  };
}
