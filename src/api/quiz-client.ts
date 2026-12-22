import { APP_CONFIG } from '../config/app-config';
import {
  validateGradeApiResponse,
  validateHealthResponse,
  validateQuestionsApiResponse,
  type QuizGradeApiResponse,
  type QuizHealthResponse,
  type QuizQuestionsApiResponse,
} from '../domain/quiz/validators';
import type { QuizRubricPoint } from '../domain/types';

export interface QuizApiError {
  ok: false;
  status: number;
  code: string;
  message: string;
  retryable: boolean;
  offline: boolean;
}

export type QuizApiResult<T> = { ok: true; data: T } | QuizApiError;

export interface QuizQuestionsRequestTopic {
  topicKey: string;
  topic: string;
  skillTag: string;
  minutes: number;
  selfRating: number;
  explanation?: string;
  unclear?: string;
  count: number;
  previousTopicPercent?: number | null;
  history: Array<{ stem: string; angle: string; score: number }>;
  recentAngles: string[];
}

export interface QuizQuestionsRequestPayload {
  date: string;
  topics: QuizQuestionsRequestTopic[];
  dayTopics?: Array<{ topic: string; skillTag: string }>;
}

export interface QuizGradeRequestItem {
  topicKey: string;
  topic: string;
  skillTag: string;
  questionId: string;
  text: string;
  modelAnswer: string;
  rubric: QuizRubricPoint[];
  answer: string;
  dontKnow: boolean;
}

export interface QuizGradeRequestPayload {
  date: string;
  items: QuizGradeRequestItem[];
}

export interface QuizClientDeps {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  isOnline?: () => boolean;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/**
 * Returns the configured Quiz API base URL from build-time env `VITE_QUIZ_API_URL`,
 * trimmed with no trailing slash.
 */
export function getQuizApiBaseUrl(override?: string): string {
  const raw =
    override !== undefined
      ? override
      : (import.meta.env.VITE_QUIZ_API_URL as string | undefined) ?? '';
  return raw.trim().replace(/\/+$/, '');
}

export function isQuizApiConfigured(override?: string): boolean {
  const url = getQuizApiBaseUrl(override);
  return url.startsWith('https://') || url.startsWith('http://localhost');
}

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

function parseApiErrorBody(raw: unknown): { code?: string; message?: string; retryable?: boolean } {
  if (typeof raw !== 'object' || raw === null) return {};
  const err = (raw as { error?: unknown }).error;
  if (typeof err !== 'object' || err === null) return {};
  const rec = err as Record<string, unknown>;
  return {
    code: typeof rec.code === 'string' ? rec.code : undefined,
    message: typeof rec.message === 'string' ? rec.message : undefined,
    retryable: typeof rec.retryable === 'boolean' ? rec.retryable : undefined,
  };
}

function friendlyErrorForStatus(status: number, parsedMessage?: string): {
  code: string;
  message: string;
  retryable: boolean;
} {
  if (status === 401) {
    return {
      code: 'UNAUTHORIZED',
      message: parsedMessage || 'AI quiz token was rejected. Reconnect in Settings.',
      retryable: false,
    };
  }
  if (status === 413) {
    return {
      code: 'PAYLOAD_TOO_LARGE',
      message: parsedMessage || 'Request exceeded the size limit. Shorten answers slightly and retry.',
      retryable: false,
    };
  }
  if (status === 429) {
    return {
      code: 'DAILY_LIMIT',
      message: parsedMessage || 'Daily AI quiz limit reached. Try again tomorrow.',
      retryable: false,
    };
  }
  if (status === 400) {
    return {
      code: 'INVALID_REQUEST',
      message: parsedMessage || 'Quiz request could not be processed.',
      retryable: false,
    };
  }
  if (status === 504) {
    return {
      code: 'TIMEOUT',
      message: parsedMessage || 'The AI check timed out. Try again in a moment.',
      retryable: true,
    };
  }
  if (status >= 500) {
    return {
      code: 'UPSTREAM_ERROR',
      message: parsedMessage || 'The AI quiz service had a temporary hiccup. Retry in a moment.',
      retryable: true,
    };
  }
  return {
    code: 'HTTP_ERROR',
    message: parsedMessage || `Request failed (${status}).`,
    retryable: status >= 500,
  };
}

async function requestQuizJson(params: {
  path: string;
  method: 'GET' | 'POST';
  token: string;
  body?: unknown;
  deps?: QuizClientDeps;
}): Promise<{ ok: true; json: unknown } | QuizApiError> {
  const deps = params.deps ?? {};
  const baseUrl = getQuizApiBaseUrl(deps.baseUrl);
  const isOnline = deps.isOnline ?? defaultIsOnline;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = deps.timeoutMs ?? APP_CONFIG.aiQuiz.requestTimeoutMs;
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;

  if (!isQuizApiConfigured(baseUrl)) {
    return {
      ok: false,
      status: 0,
      code: 'NOT_CONFIGURED',
      message: 'AI quiz endpoint is not configured in this build.',
      retryable: false,
      offline: false,
    };
  }

  if (!isOnline()) {
    return {
      ok: false,
      status: 0,
      code: 'OFFLINE',
      message: 'You are offline. The AI check will retry when you reconnect.',
      retryable: true,
      offline: true,
    };
  }

  const trimmedToken = params.token.trim();
  if (!trimmedToken) {
    return {
      ok: false,
      status: 401,
      code: 'NO_TOKEN',
      message: 'AI quiz is not connected. Add your token in Settings.',
      retryable: false,
      offline: false,
    };
  }

  const url = `${baseUrl}${params.path}`;
  const maxAttempts = 2; // initial attempt + 1 retry with jitter on network error or 502

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${trimmedToken}`,
      };
      let serializedBody: string | undefined;
      if (params.method === 'POST') {
        headers['Content-Type'] = 'application/json';
        serializedBody = JSON.stringify(params.body ?? {});
      }

      const response = await fetchImpl(url, {
        method: params.method,
        headers,
        body: serializedBody,
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        credentials: 'omit',
        signal: controller.signal,
      });

      globalThis.clearTimeout(timer);

      let parsedBody: unknown = null;
      try {
        parsedBody = await response.json();
      } catch {
        parsedBody = null;
      }

      if (response.ok) {
        return { ok: true, json: parsedBody };
      }

      const apiErr = parseApiErrorBody(parsedBody);
      const mapped = friendlyErrorForStatus(response.status, apiErr.message);

      // Retry once with jitter on 502
      if (response.status === 502 && attempt < maxAttempts) {
        const jitterMs = 350 + Math.floor(random() * 650);
        await sleep(jitterMs);
        continue;
      }

      return {
        ok: false,
        status: response.status,
        code: apiErr.code ?? mapped.code,
        message: apiErr.message ?? mapped.message,
        retryable: apiErr.retryable ?? mapped.retryable,
        offline: false,
      };
    } catch (err) {
      globalThis.clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';

      if (!isOnline()) {
        return {
          ok: false,
          status: 0,
          code: 'OFFLINE',
          message: 'Connection dropped. The AI check will retry when you are back online.',
          retryable: true,
          offline: true,
        };
      }

      if (attempt < maxAttempts && !isAbort) {
        const jitterMs = 350 + Math.floor(random() * 650);
        await sleep(jitterMs);
        continue;
      }

      return {
        ok: false,
        status: isAbort ? 504 : 0,
        code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: isAbort
          ? 'The AI check request timed out. Tap retry to try again.'
          : 'Could not reach the AI quiz service. Check your connection and retry.',
        retryable: true,
        offline: false,
      };
    }
  }

  return {
    ok: false,
    status: 502,
    code: 'UPSTREAM_ERROR',
    message: 'The AI quiz service could not complete the request.',
    retryable: true,
    offline: false,
  };
}

export async function fetchQuizHealth(
  token: string,
  deps?: QuizClientDeps
): Promise<QuizApiResult<QuizHealthResponse>> {
  const res = await requestQuizJson({
    path: '/v1/health',
    method: 'GET',
    token,
    deps,
  });
  if (!res.ok) return res;

  const validated = validateHealthResponse(res.json);
  if (!validated.ok) {
    return {
      ok: false,
      status: 502,
      code: 'INVALID_RESPONSE',
      message: validated.error,
      retryable: true,
      offline: false,
    };
  }
  return { ok: true, data: validated.data };
}

export async function generateQuizQuestions(
  token: string,
  payload: QuizQuestionsRequestPayload,
  deps?: QuizClientDeps
): Promise<QuizApiResult<QuizQuestionsApiResponse>> {
  const res = await requestQuizJson({
    path: '/v1/quiz/questions',
    method: 'POST',
    token,
    body: payload,
    deps,
  });
  if (!res.ok) return res;

  const expectedTopicMeta = new Map(
    payload.topics.map((t) => [
      t.topicKey,
      { topic: t.topic, skillTag: t.skillTag, count: t.count },
    ])
  );
  const validated = validateQuestionsApiResponse(res.json, expectedTopicMeta);
  if (!validated.ok) {
    return {
      ok: false,
      status: 502,
      code: 'INVALID_RESPONSE',
      message: validated.error,
      retryable: true,
      offline: false,
    };
  }
  return { ok: true, data: validated.data };
}

export async function gradeQuizAnswers(
  token: string,
  payload: QuizGradeRequestPayload,
  deps?: QuizClientDeps
): Promise<QuizApiResult<QuizGradeApiResponse>> {
  const res = await requestQuizJson({
    path: '/v1/quiz/grade',
    method: 'POST',
    token,
    body: payload,
    deps,
  });
  if (!res.ok) return res;

  const expectedIds = new Set(payload.items.map((item) => item.questionId));
  const topicKeyByQuestionId = new Map(
    payload.items.map((item) => [item.questionId, item.topicKey])
  );
  const validated = validateGradeApiResponse(res.json, expectedIds, topicKeyByQuestionId);
  if (!validated.ok) {
    return {
      ok: false,
      status: 502,
      code: 'INVALID_RESPONSE',
      message: validated.error,
      retryable: true,
      offline: false,
    };
  }
  return { ok: true, data: validated.data };
}
