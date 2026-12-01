import type { PrWatchActivity, PrWatchMode, PrWatchStatus } from "../../../shared/protocol";
import { t } from "./i18n";

export function prWatchStatus(status: PrWatchStatus): string {
  switch (status) {
    case "active": return t("Aktiv");
    case "paused": return t("På pause");
    case "settled": return t("Avsluttet");
    case "error": return t("Feil");
  }
}

export function prWatchMode(mode: PrWatchMode): string {
  return mode === "auto-wake" ? t("Auto-vekk") : t("Varsle");
}

export function prWatchMessage(activity: PrWatchActivity): string {
  const changes = activity.changes.map(change => {
    switch (change) {
      case "ci-failed": return t("CI-sjekker feilet");
      case "checks-passed": return t("Sjekker bestått");
      case "required-checks-passed": return t("Påkrevde sjekker bestått");
      case "review-feedback": return t("Nye tilbakemeldinger");
      case "conflict": return t("Flettekonflikt oppdaget");
      case "merged": return t("Flettet");
      case "closed": return t("Lukket");
    }
  });
  return `${activity.repo} #${activity.number} · ${changes.join(" · ")}`;
}
