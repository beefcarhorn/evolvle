import type { CheckResponse, DailyLeaderboardRow, DailyProgress, Friend, MeResponse, PuzzlePayload, Stats } from "./types";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";

const TOKEN_KEY = "evolmino_token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (!token) {
    localStorage.removeItem(TOKEN_KEY);
    return;
  }
  localStorage.setItem(TOKEN_KEY, token);
}

export function apiBaseUrl(): string {
  return API_BASE;
}

async function request<T>(path: string, init?: RequestInit, auth = false): Promise<T> {
  const headers: Record<string, string> = {};

  if (init?.headers instanceof Headers) {
    init.headers.forEach((value, key) => {
      headers[key] = value;
    });
  } else if (Array.isArray(init?.headers)) {
    for (const [key, value] of init.headers) {
      headers[key] = value;
    }
  } else if (init?.headers) {
    Object.assign(headers, init.headers as Record<string, string>);
  }

  if (init?.body !== undefined && !("Content-Type" in headers)) {
    headers["Content-Type"] = "application/json";
  }

  if (auth) {
    const token = getToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });

  const contentType = response.headers.get("content-type") ?? "";
  const data = contentType.includes("application/json")
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    const message = typeof data === "object" && data && "error" in data
      ? String((data as { error: unknown }).error)
      : `Request failed (${response.status})`;
    throw new Error(message);
  }

  return data as T;
}

export function fetchTodayPuzzle(date?: string): Promise<PuzzlePayload> {
  const suffix = date ? `?date=${encodeURIComponent(date)}` : "";
  return request<PuzzlePayload>(`/api/puzzle/today${suffix}`);
}

export function fetchPuzzleByCode(code: string): Promise<PuzzlePayload> {
  return request<PuzzlePayload>(`/api/puzzle/by-code/${encodeURIComponent(code)}`);
}

export function generatePuzzle(params: {
  size?: number;
  rows?: number;
  cols?: number;
  minArrows: number;
}): Promise<PuzzlePayload> {
  return request<PuzzlePayload>("/api/puzzle/generate", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function createManualPuzzle(params: {
  rows: number;
  cols: number;
  givenSquares: number[];
  givenShaded: number[];
  solutionCells: number[];
  arrowPaths: number[][];
}): Promise<PuzzlePayload> {
  return request<PuzzlePayload>("/api/puzzle/create-manual", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function checkPuzzle(puzzleId: string, filledCells: number[]): Promise<CheckResponse> {
  return request<CheckResponse>("/api/puzzle/check", {
    method: "POST",
    body: JSON.stringify({ puzzleId, filledCells }),
  });
}

export async function register(email: string, password: string): Promise<{ message: string; needsVerification: boolean; email: string }> {
  const res = await request<{ message: string; needsVerification: boolean; email: string }>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return res;
}

export async function login(email: string, password: string): Promise<{ message?: string }> {
  const res = await request<{ token: string; message?: string }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  setToken(res.token);
  return { message: res.message };
}

export function startEmailAuth(email: string): Promise<{
  ok: boolean;
  email: string;
  mode: "new" | "password" | "oauth_only" | "oauth_or_password";
  providers: Array<"google">;
  message: string;
}> {
  return request("/api/auth/email/start", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function createPasswordForEmail(email: string, password: string): Promise<{ message?: string }> {
  const res = await request<{ token: string; message?: string }>("/api/auth/email/create-password", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  setToken(res.token);
  return { message: res.message };
}

export async function loginWithOAuth(provider: "google", email: string): Promise<{ message?: string }> {
  const res = await request<{ token: string; message?: string }>("/api/auth/oauth/login", {
    method: "POST",
    body: JSON.stringify({ provider, email }),
  });
  setToken(res.token);
  return { message: res.message };
}

export function oauthStartUrl(provider: "google", email?: string): string {
  const params = new URLSearchParams();
  if (email && email.trim()) {
    params.set("email", email.trim().toLowerCase());
  }
  const suffix = params.toString();
  return `${API_BASE}/api/auth/oauth/${provider}/start${suffix ? `?${suffix}` : ""}`;
}

export async function verifyEmail(email: string, code: string): Promise<{ message: string }> {
  const res = await request<{ token: string; message: string }>("/api/auth/verify-email", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  });
  setToken(res.token);
  return { message: res.message };
}

export async function resendVerification(email: string): Promise<{ message: string }> {
  const res = await request<{ message: string }>("/api/auth/resend-verification", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  return res;
}

export async function logout(): Promise<void> {
  await request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }, true);
  setToken(null);
}

export function fetchMe(): Promise<MeResponse> {
  return request<MeResponse>("/api/me", undefined, true);
}

export async function submitSolved(params: {
  puzzleId: string;
  date?: string | null;
  filledCells: number[];
  solveSeconds: number;
}): Promise<Stats> {
  const res = await request<{ stats: Stats }>(
    "/api/puzzle/submit",
    {
      method: "POST",
      body: JSON.stringify({
        puzzleId: params.puzzleId,
        date: params.date,
        filledCells: params.filledCells,
        solveSeconds: params.solveSeconds,
      }),
    },
    true
  );
  return res.stats;
}

export function startPuzzle(puzzleId: string): Promise<{ ok: boolean; puzzleId: string; startedAt: string }> {
  return request<{ ok: boolean; puzzleId: string; startedAt: string }>(
    "/api/puzzle/start",
    {
      method: "POST",
      body: JSON.stringify({ puzzleId }),
    },
    true
  );
}

export function fetchPuzzleStartStatus(puzzleId: string): Promise<{ started: boolean; startedAt?: string; serverNow?: string }> {
  return request<{ started: boolean; startedAt?: string; serverNow?: string }>(
    `/api/puzzle/start-status?puzzleId=${encodeURIComponent(puzzleId)}`,
    undefined,
    true
  );
}

export function fetchDailyProgress(date: string): Promise<DailyProgress> {
  return request<DailyProgress>(`/api/puzzle/daily-progress?date=${encodeURIComponent(date)}`, undefined, true);
}

export function addFriend(email: string): Promise<{ ok: boolean; friend: Friend }> {
  return request<{ ok: boolean; friend: Friend }>("/api/friends/add", {
    method: "POST",
    body: JSON.stringify({ email }),
  }, true);
}

export async function fetchFriends(): Promise<Friend[]> {
  const res = await request<{ friends: Friend[] }>("/api/friends/list", undefined, true);
  return res.friends;
}

export async function fetchDailyLeaderboard(date: string): Promise<DailyLeaderboardRow[]> {
  const res = await request<{ date: string; leaderboard: DailyLeaderboardRow[] }>(
    `/api/friends/daily?date=${encodeURIComponent(date)}`,
    undefined,
    true
  );
  return res.leaderboard;
}
