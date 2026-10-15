export const DAILY_PROGRESS_PREFIX = "evolvle_daily_progress_v1_";
export const DAILY_HISTORY_KEY = "evolvle_daily_history_v1";
export const RULES_SEEN_KEY = "evolvle_rules_seen_v1";

export function dailyProgressKey(date: string): string {
  return `${DAILY_PROGRESS_PREFIX}${date}`;
}

export function readJson<T>(key: string): T | null {
  const raw = localStorage.getItem(key);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeJson(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}
