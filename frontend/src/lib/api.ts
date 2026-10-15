import type {
  CheckResponse,
  DailyChallengePayload,
  PuzzlePayload,
  PuzzleSolutionPayload,
} from "./types";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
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

export function fetchTodayPuzzle(date?: string): Promise<DailyChallengePayload> {
  const suffix = date ? `?date=${encodeURIComponent(date)}` : "";
  return request<DailyChallengePayload>(`/api/puzzle/today${suffix}`);
}

export function fetchPuzzleByCode(code: string): Promise<PuzzlePayload> {
  return request<PuzzlePayload>("/api/puzzle/by-code", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export function fetchPuzzleSolution(code: string): Promise<PuzzleSolutionPayload> {
  return request<PuzzleSolutionPayload>(`/api/puzzle/solution/${encodeURIComponent(code)}`);
}

export function createManualPuzzle(params: {
  rows: number;
  cols: number;
  givenSquares: number[];
  givenShaded: number[];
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
