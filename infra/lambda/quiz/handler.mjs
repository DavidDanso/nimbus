import {
  constantTimeHexEqual,
  extractBearerToken,
  sha256Hex,
} from './auth.mjs';
import { callGeminiJson, GeminiApiError } from './gemini.mjs';
import { getUtcDayKey } from './limits.mjs';
import {
  buildGradingPrompt,
  buildQuestionGenerationPrompt,
  buildQuestionRepairPrompt,
  GENERATION_RESPONSE_SCHEMA,
  GRADING_RESPONSE_SCHEMA,
  PROMPT_VERSION,
  REPAIR_RESPONSE_SCHEMA,
  selectAnglesForTopic,
} from './prompts.mjs';
import {
  findDuplicateQuestionEntries,
  normalizeTopicKey,
} from './similarity.mjs';
import { findOutOfScopeQuestionLeaks } from './scope-guard.mjs';

const MAX_BODY_BYTES = 24 * 1024;
const MAX_QUESTIONS_TOTAL = 8;
const MAX_QUESTION_CHARS = 400;
const MAX_MODEL_ANSWER_CHARS = 900;
const MAX_ANSWER_INPUT_CHARS = 1500;
const SIMILARITY_THRESHOLD = 0.6;
const MAX_REPAIR_ROUNDS = 2;

// Reject ASCII control characters except \t (0x09), \n (0x0A), \r (0x0D)
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: { ...BASE_HEADERS },
    body: JSON.stringify(payload),
  };
}

function errorResponse(statusCode, code, message, retryable) {
  return jsonResponse(statusCode, {
    error: { code, message, retryable },
  });
}

function getHeader(headers = {}, name) {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function isRecord(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validateQuestionItem(q) {
  if (!isRecord(q)) return { ok: false, error: 'Question item must be an object.' };
  if (
    typeof q.id !== 'string' ||
    !q.id.trim() ||
    typeof q.angle !== 'string' ||
    !q.angle.trim() ||
    typeof q.type !== 'string' ||
    !q.type.trim() ||
    typeof q.text !== 'string' ||
    typeof q.modelAnswer !== 'string' ||
    typeof q.commonMistake !== 'string' ||
    !Array.isArray(q.rubric) ||
    q.rubric.length < 3 ||
    q.rubric.length > 5
  ) {
    return { ok: false, error: 'Question missing required fields or rubric count not 3..5.' };
  }
  const text = q.text.trim();
  const modelAnswer = q.modelAnswer.trim();
  if (!text || text.length > MAX_QUESTION_CHARS) {
    return { ok: false, error: `Question text length must be 1..${MAX_QUESTION_CHARS}.` };
  }
  if (!modelAnswer || modelAnswer.length > MAX_MODEL_ANSWER_CHARS) {
    return { ok: false, error: `Model answer length must be 1..${MAX_MODEL_ANSWER_CHARS}.` };
  }
  const rubric = [];
  for (const r of q.rubric) {
    if (
      !isRecord(r) ||
      typeof r.point !== 'string' ||
      !r.point.trim() ||
      typeof r.weight !== 'number' ||
      !Number.isFinite(r.weight) ||
      r.weight <= 0
    ) {
      return { ok: false, error: 'Invalid rubric entry.' };
    }
    rubric.push({ point: r.point.trim(), weight: r.weight });
  }
  return {
    ok: true,
    data: {
      id: q.id.trim(),
      angle: q.angle.trim(),
      type: q.type.trim(),
      text,
      modelAnswer,
      rubric,
      commonMistake: q.commonMistake.trim(),
    },
  };
}

function validateGeneratedTopicsOutput(parsed, expectedTopics) {
  if (!isRecord(parsed) || !Array.isArray(parsed.topics)) {
    return { ok: false, error: 'Generated output missing topics array.' };
  }
  const expectedByKey = new Map(expectedTopics.map((t) => [t.topicKey, t]));
  const seenKeys = new Set();
  const seenIds = new Set();
  const normalizedTopics = [];

  for (const item of parsed.topics) {
    if (!isRecord(item) || typeof item.topicKey !== 'string' || !Array.isArray(item.questions)) {
      return { ok: false, error: 'Malformed topic block in model output.' };
    }
    const key = normalizeTopicKey(item.topicKey);
    const expected = expectedByKey.get(key);
    if (!expected || seenKeys.has(key)) {
      return { ok: false, error: `Unexpected or duplicate topicKey "${item.topicKey}".` };
    }
    if (item.questions.length !== expected.count) {
      return {
        ok: false,
        error: `Topic "${key}" returned ${item.questions.length} questions, expected ${expected.count}.`,
      };
    }

    const questions = [];
    for (const qRaw of item.questions) {
      const check = validateQuestionItem(qRaw);
      if (!check.ok) return check;
      if (seenIds.has(check.data.id)) {
        return { ok: false, error: `Duplicate question id "${check.data.id}".` };
      }
      seenIds.add(check.data.id);
      questions.push(check.data);
    }
    seenKeys.add(key);
    normalizedTopics.push({ topicKey: key, questions });
  }

  if (seenKeys.size !== expectedByKey.size) {
    return { ok: false, error: 'Model output did not include all requested topics.' };
  }

  return { ok: true, data: { topics: normalizedTopics } };
}

function validateQuestionsRequest(body) {
  if (!isRecord(body)) return { ok: false, error: 'Request body must be a JSON object.' };
  if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
    return { ok: false, error: 'Invalid or missing date (YYYY-MM-DD).' };
  }
  if (!Array.isArray(body.topics) || body.topics.length === 0 || body.topics.length > MAX_QUESTIONS_TOTAL) {
    return { ok: false, error: `topics must be a non-empty array of at most ${MAX_QUESTIONS_TOTAL} topics.` };
  }

  let totalCount = 0;
  const topics = [];
  const seenKeys = new Set();

  for (const raw of body.topics) {
    if (!isRecord(raw)) return { ok: false, error: 'Invalid topic entry.' };
    const topic = typeof raw.topic === 'string' ? raw.topic.trim() : '';
    const skillTag = typeof raw.skillTag === 'string' ? raw.skillTag.trim() : '';
    const topicKey = normalizeTopicKey(raw.topicKey || topic);
    const count = raw.count;
    const minutes = raw.minutes;
    const selfRating = raw.selfRating;

    if (!topicKey || !topic || !skillTag || seenKeys.has(topicKey)) {
      return { ok: false, error: 'Invalid or duplicate topic in request.' };
    }
    if (!Number.isInteger(count) || count < 1 || count > 5) {
      return { ok: false, error: 'Topic question count must be an integer from 1 to 5.' };
    }
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
      return { ok: false, error: 'Topic minutes must be between 1 and 1440.' };
    }
    if (!Number.isInteger(selfRating) || selfRating < 1 || selfRating > 5) {
      return { ok: false, error: 'Topic selfRating must be an integer from 1 to 5.' };
    }

    const history = Array.isArray(raw.history)
      ? raw.history.slice(0, 40).map((h) => ({
          stem: String(h?.stem ?? '').trim().slice(0, 160),
          angle: typeof h?.angle === 'string' ? h.angle.trim().slice(0, 40) : undefined,
          score: typeof h?.score === 'number' ? h.score : undefined,
        }))
      : [];
    const recentAngles = Array.isArray(raw.recentAngles)
      ? raw.recentAngles.slice(0, 12).map((a) => String(a).trim())
      : [];

    seenKeys.add(topicKey);
    totalCount += count;
    topics.push({
      topicKey,
      topic: topic.slice(0, 80),
      skillTag: skillTag.slice(0, 60),
      minutes: Math.round(minutes),
      selfRating,
      explanation: typeof raw.explanation === 'string' ? raw.explanation.trim().slice(0, 400) : '',
      unclear: typeof raw.unclear === 'string' ? raw.unclear.trim().slice(0, 300) : '',
      count,
      previousTopicPercent:
        typeof raw.previousTopicPercent === 'number' && Number.isFinite(raw.previousTopicPercent)
          ? raw.previousTopicPercent
          : null,
      history,
      recentAngles,
    });
  }

  if (totalCount > MAX_QUESTIONS_TOTAL) {
    return {
      ok: false,
      error: `Total requested question count (${totalCount}) exceeds maximum of ${MAX_QUESTIONS_TOTAL}.`,
    };
  }

  const dayTopics = Array.isArray(body.dayTopics)
    ? body.dayTopics
        .slice(0, 12)
        .filter((d) => isRecord(d) && typeof d.topic === 'string' && d.topic.trim())
        .map((d) => ({
          topic: String(d.topic).trim().slice(0, 80),
          skillTag: typeof d.skillTag === 'string' ? d.skillTag.trim().slice(0, 60) : 'Cloud',
        }))
    : topics.map((t) => ({ topic: t.topic, skillTag: t.skillTag }));

  return { ok: true, data: { date: body.date, topics, dayTopics, totalCount } };
}

function validateGradeRequest(body) {
  if (!isRecord(body)) return { ok: false, error: 'Request body must be a JSON object.' };
  if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
    return { ok: false, error: 'Invalid or missing date (YYYY-MM-DD).' };
  }
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > MAX_QUESTIONS_TOTAL) {
    return { ok: false, error: `items must be a non-empty array of at most ${MAX_QUESTIONS_TOTAL} items.` };
  }

  const seenIds = new Set();
  const items = [];

  for (const raw of body.items) {
    if (!isRecord(raw)) return { ok: false, error: 'Malformed grade item.' };
    const questionId = typeof raw.questionId === 'string' ? raw.questionId.trim() : '';
    const topic = typeof raw.topic === 'string' ? raw.topic.trim() : '';
    const topicKey = normalizeTopicKey(raw.topicKey || topic);
    const skillTag = typeof raw.skillTag === 'string' ? raw.skillTag.trim() : '';
    const text = typeof raw.text === 'string' ? raw.text.trim() : '';
    const modelAnswer = typeof raw.modelAnswer === 'string' ? raw.modelAnswer.trim() : '';
    const answer = typeof raw.answer === 'string' ? raw.answer : '';
    const dontKnow = Boolean(raw.dontKnow);

    if (!questionId || seenIds.has(questionId) || !topicKey || !topic || !text || !modelAnswer) {
      return { ok: false, error: 'Grade item missing required fields or duplicate questionId.' };
    }
    if (answer.length > MAX_ANSWER_INPUT_CHARS) {
      return {
        ok: false,
        error: `Answer for "${questionId}" exceeds ${MAX_ANSWER_INPUT_CHARS} character limit.`,
      };
    }
    if (!Array.isArray(raw.rubric) || raw.rubric.length < 1 || raw.rubric.length > 5) {
      return { ok: false, error: `Invalid rubric for "${questionId}".` };
    }
    const rubric = raw.rubric.map((r) => ({
      point: String(r?.point ?? '').trim(),
      weight: typeof r?.weight === 'number' && Number.isFinite(r.weight) && r.weight > 0 ? r.weight : 1,
    }));

    seenIds.add(questionId);
    items.push({
      questionId,
      topicKey,
      topic: topic.slice(0, 80),
      skillTag: (skillTag || 'General').slice(0, 60),
      text: text.slice(0, MAX_QUESTION_CHARS),
      modelAnswer: modelAnswer.slice(0, MAX_MODEL_ANSWER_CHARS),
      rubric,
      answer: answer.trim(),
      dontKnow,
    });
  }

  return { ok: true, data: { date: body.date, items } };
}

function validateModelGrades(parsed, expectedIds) {
  if (!isRecord(parsed) || !Array.isArray(parsed.grades) || typeof parsed.overallNote !== 'string') {
    return { ok: false, error: 'Grading output missing required fields.' };
  }
  const seen = new Set();
  const grades = [];
  for (const g of parsed.grades) {
    if (!isRecord(g) || typeof g.questionId !== 'string') {
      return { ok: false, error: 'Malformed grade entry.' };
    }
    const qid = g.questionId.trim();
    if (!expectedIds.has(qid) || seen.has(qid)) {
      return { ok: false, error: `Unexpected or duplicate questionId "${qid}" in grading output.` };
    }
    if (!Number.isInteger(g.score) || g.score < 0 || g.score > 3) {
      return { ok: false, error: `Invalid score for "${qid}".` };
    }
    if (
      !Array.isArray(g.keyPointsHit) ||
      !Array.isArray(g.keyPointsMissed) ||
      typeof g.feedback !== 'string' ||
      typeof g.improveHint !== 'string'
    ) {
      return { ok: false, error: `Missing grade detail fields for "${qid}".` };
    }
    seen.add(qid);
    grades.push({
      questionId: qid,
      score: g.score,
      keyPointsHit: g.keyPointsHit.map((s) => String(s).trim()).filter(Boolean),
      keyPointsMissed: g.keyPointsMissed.map((s) => String(s).trim()).filter(Boolean),
      misconception:
        typeof g.misconception === 'string' && g.misconception.trim()
          ? g.misconception.trim()
          : null,
      feedback: g.feedback.trim().slice(0, 400),
      improveHint: g.improveHint.trim().slice(0, 260),
      disputeLikely: Boolean(g.disputeLikely),
    });
  }
  if (seen.size !== expectedIds.size) {
    return { ok: false, error: `Expected ${expectedIds.size} grades, got ${seen.size}.` };
  }

  const topicSummaries = {};
  if (Array.isArray(parsed.topicSummaries)) {
    for (const item of parsed.topicSummaries) {
      if (isRecord(item) && typeof item.topicKey === 'string' && typeof item.summary === 'string') {
        topicSummaries[normalizeTopicKey(item.topicKey)] = item.summary.trim().slice(0, 350);
      }
    }
  }

  return {
    ok: true,
    data: {
      grades,
      topicSummaries,
      overallNote: parsed.overallNote.trim().slice(0, 500),
    },
  };
}

export function createQuizHandler({
  secretProvider,
  usageStore,
  allowedOrigins = [],
  geminiModel = 'gemini-3-flash-preview',
  geminiFallbackModel = 'gemini-3.5-flash-lite',
  dailyGenerateLimit = 8,
  dailyGradeLimit = 10,
  fetchFn = fetch,
  geminiApiBase,
  nowFn = () => new Date(),
  logFn = (entry) => console.log(JSON.stringify(entry)),
}) {
  const allowedOriginSet = new Set(
    allowedOrigins.map((o) => String(o).trim().replace(/\/+$/, '')).filter(Boolean)
  );
  const limits = {
    generateLimit: dailyGenerateLimit,
    gradeLimit: dailyGradeLimit,
  };

  return async function handler(event) {
    const startMs = Date.now();
    const requestId = event?.requestContext?.requestId ?? 'local';
    const method = String(event?.requestContext?.http?.method ?? 'GET').toUpperCase();
    const rawPath = String(event?.rawPath ?? event?.requestContext?.http?.path ?? '/').replace(/\/+$/, '') || '/';
    const headers = event?.headers ?? {};

    const emitLog = (status, extra = {}) => {
      // STRICT REDACTION: log ONLY route, status, latency, counts, model, and requestId.
      // Never log prompts, answers, tokens, API keys, or raw headers/bodies.
      logFn({
        route: `${method} ${rawPath}`,
        status,
        latencyMs: Date.now() - startMs,
        requestId,
        ...extra,
      });
    };

    try {
      // Reject disallowed Origin headers if present
      const originHeader = getHeader(headers, 'origin');
      if (originHeader && allowedOriginSet.size > 0) {
        const normalizedOrigin = String(originHeader).trim().replace(/\/+$/, '');
        if (!allowedOriginSet.has(normalizedOrigin)) {
          emitLog(403, { reason: 'disallowed_origin' });
          return errorResponse(403, 'FORBIDDEN_ORIGIN', 'Origin is not allowed.', false);
        }
      }

      // Authenticate Bearer token using constant-time SHA-256 comparison
      const bearerToken = extractBearerToken(headers);
      if (!bearerToken) {
        emitLog(401, { reason: 'missing_or_malformed_token' });
        return errorResponse(401, 'UNAUTHORIZED', 'Missing or invalid authorization token.', false);
      }

      const secrets = await secretProvider.getSecrets();
      const incomingHash = sha256Hex(bearerToken);
      if (!constantTimeHexEqual(incomingHash, secrets.tokenHash)) {
        emitLog(401, { reason: 'invalid_token' });
        return errorResponse(401, 'UNAUTHORIZED', 'Invalid authorization token.', false);
      }

      const dayKey = getUtcDayKey(nowFn());

      // Route 1: GET /v1/health
      if (method === 'GET' && rawPath === '/v1/health') {
        const usage = await usageStore.getUsage(dayKey, limits);
        emitLog(200, { model: geminiModel });
        return jsonResponse(200, {
          ok: true,
          model: geminiModel,
          fallbackModel: geminiFallbackModel,
          promptVersion: PROMPT_VERSION,
          usage,
        });
      }

      if (method !== 'POST' || (rawPath !== '/v1/quiz/questions' && rawPath !== '/v1/quiz/grade')) {
        emitLog(404);
        return errorResponse(404, 'NOT_FOUND', 'Route not found.', false);
      }

      // Parse & validate body size + control characters
      const rawBody = event?.isBase64Encoded
        ? Buffer.from(String(event?.body ?? ''), 'base64').toString('utf8')
        : String(event?.body ?? '');

      if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
        emitLog(413);
        return errorResponse(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 24 KB limit.', false);
      }
      if (CONTROL_CHAR_RE.test(rawBody)) {
        emitLog(400, { reason: 'control_chars' });
        return errorResponse(400, 'INVALID_REQUEST', 'Request contains disallowed control characters.', false);
      }

      let parsedBody;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        emitLog(400, { reason: 'invalid_json' });
        return errorResponse(400, 'INVALID_REQUEST', 'Request body must be valid JSON.', false);
      }

      // Route 2: POST /v1/quiz/questions
      if (rawPath === '/v1/quiz/questions') {
        const validated = validateQuestionsRequest(parsedBody);
        if (!validated.ok) {
          emitLog(400, { reason: 'schema_invalid' });
          return errorResponse(400, 'INVALID_REQUEST', validated.error, false);
        }

        const quota = await usageStore.consume(dayKey, 'generate', limits);
        if (!quota.allowed) {
          emitLog(429, { counts: { requested: validated.data.totalCount } });
          return errorResponse(429, 'DAILY_LIMIT_REACHED', 'Daily quiz generation limit reached.', false);
        }

        const topicsWithAngles = validated.data.topics.map((t) => ({
          ...t,
          assignedAngles: selectAnglesForTopic(t.count, t.recentAngles),
        }));

        const prompt = buildQuestionGenerationPrompt({
          date: validated.data.date,
          topicsWithAngles,
          dayTopics: validated.data.dayTopics,
        });

        const initial = await callGeminiJson({
          apiKey: secrets.geminiApiKey,
          model: geminiModel,
          fallbackModel: geminiFallbackModel,
          prompt,
          responseJsonSchema: GENERATION_RESPONSE_SCHEMA,
          temperature: 0.7,
          maxOutputTokens: 6000,
          fetchFn,
          apiBase: geminiApiBase,
          validateParsed: (p) => validateGeneratedTopicsOutput(p, topicsWithAngles),
        });

        let finalTopics = initial.data.topics;
        let usedModel = initial.model;

        // Enforce uniqueness + strict closed-scope leak guard in code (up to 2 repair rounds)
        const priorStemsByTopic = new Map(
          topicsWithAngles.map((t) => [t.topicKey, t.history.map((h) => h.stem).filter(Boolean)])
        );
        const topicMetaByKey = new Map(topicsWithAngles.map((t) => [t.topicKey, t]));
        const dayScopeTexts = [
          ...validated.data.dayTopics.flatMap((d) => [d.topic, d.skillTag]),
          ...topicsWithAngles.flatMap((t) => [t.topic, t.skillTag, t.explanation, t.unclear]),
        ];
        let repairRounds = 0;

        for (let round = 0; round < MAX_REPAIR_ROUNDS; round += 1) {
          const dups = findDuplicateQuestionEntries(finalTopics, priorStemsByTopic, SIMILARITY_THRESHOLD);
          const leaks = findOutOfScopeQuestionLeaks(finalTopics, dayScopeTexts);

          if (dups.length === 0 && leaks.length === 0) break;
          repairRounds += 1;

          // Merge duplicate and out-of-scope flags per question ID
          const flaggedById = new Map();
          for (const d of dups) {
            flaggedById.set(d.question.id, {
              topicKey: d.topicKey,
              question: d.question,
              duplicateReason: true,
              leakedTerms: [],
            });
          }
          for (const l of leaks) {
            const existing = flaggedById.get(l.question.id);
            if (existing) {
              existing.leakedTerms = l.leakedTerms;
            } else {
              flaggedById.set(l.question.id, {
                topicKey: l.topicKey,
                question: l.question,
                duplicateReason: false,
                leakedTerms: l.leakedTerms,
              });
            }
          }

          const replacementsReq = Array.from(flaggedById.values()).map((entry) => {
            const meta = topicMetaByKey.get(entry.topicKey);
            const existingTexts =
              finalTopics
                .find((ft) => ft.topicKey === entry.topicKey)
                ?.questions.map((q) => q.text) ?? [];
            return {
              id: entry.question.id,
              topicKey: entry.topicKey,
              topic: meta?.topic ?? entry.topicKey,
              skillTag: meta?.skillTag ?? 'Cloud',
              explanation: meta?.explanation ?? '',
              unclear: meta?.unclear ?? '',
              angle: entry.question.angle,
              rejectedText: entry.question.text,
              duplicateReason: entry.duplicateReason,
              leakedTerms: entry.leakedTerms,
              forbiddenStems: [...(priorStemsByTopic.get(entry.topicKey) ?? []), ...existingTexts].slice(0, 45),
            };
          });

          const repairPrompt = buildQuestionRepairPrompt({
            date: validated.data.date,
            replacements: replacementsReq,
            dayTopics: validated.data.dayTopics,
          });

          try {
            const repaired = await callGeminiJson({
              apiKey: secrets.geminiApiKey,
              model: usedModel,
              fallbackModel: geminiFallbackModel,
              prompt: repairPrompt,
              responseJsonSchema: REPAIR_RESPONSE_SCHEMA,
              temperature: 0.7,
              maxOutputTokens: 4000,
              fetchFn,
              apiBase: geminiApiBase,
              validateParsed: (p) => {
                if (!isRecord(p) || !Array.isArray(p.replacements)) {
                  return { ok: false, error: 'Repair output missing replacements array.' };
                }
                const out = [];
                for (const item of p.replacements) {
                  const check = validateQuestionItem(item);
                  if (!check.ok) return check;
                  out.push({ ...check.data, topicKey: normalizeTopicKey(item.topicKey) });
                }
                return { ok: true, data: out };
              },
            });

            usedModel = repaired.model;
            const replacementMap = new Map(repaired.data.map((r) => [r.id, r]));
            finalTopics = finalTopics.map((ft) => ({
              topicKey: ft.topicKey,
              questions: ft.questions.map((q) => {
                const rep = replacementMap.get(q.id);
                if (!rep) return q;
                return {
                  id: q.id,
                  angle: rep.angle,
                  type: rep.type,
                  text: rep.text,
                  modelAnswer: rep.modelAnswer,
                  rubric: rep.rubric,
                  commonMistake: rep.commonMistake,
                };
              }),
            }));
          } catch {
            // If repair call fails, keep best available questions and let client secondary filter guard it
            break;
          }
        }

        emitLog(200, {
          model: usedModel,
          counts: {
            topics: finalTopics.length,
            questions: validated.data.totalCount,
            repairRounds,
          },
        });

        return jsonResponse(200, {
          model: usedModel,
          promptVersion: PROMPT_VERSION,
          topics: finalTopics,
          usage: quota.usage,
        });
      }

      // Route 3: POST /v1/quiz/grade
      const validated = validateGradeRequest(parsedBody);
      if (!validated.ok) {
        emitLog(400, { reason: 'schema_invalid' });
        return errorResponse(400, 'INVALID_REQUEST', validated.error, false);
      }

      const localZeroItems = [];
      const modelGradeItems = [];
      for (const item of validated.data.items) {
        if (item.dontKnow || item.answer.trim().length === 0) {
          localZeroItems.push(item);
        } else {
          modelGradeItems.push(item);
        }
      }

      // Build deterministic local grades for empty / "I don't know" answers without calling Gemini
      const localGrades = localZeroItems.map((item) => ({
        questionId: item.questionId,
        score: 0,
        keyPointsHit: [],
        keyPointsMissed: item.rubric.map((r) => r.point),
        misconception: null,
        feedback: item.dontKnow
          ? 'Marked as "I don\'t know" and scored 0 automatically. Review the model answer and rubric points below.'
          : 'No answer was entered, so this question scored 0 automatically. Review the model answer below.',
        improveHint: item.rubric[0]?.point
          ? `Start by reviewing: ${item.rubric[0].point}.`
          : `Revisit core scenarios for ${item.topic}.`,
        disputeLikely: false,
        scoredLocally: true,
      }));

      // If EVERY answer is empty / "I don't know", skip calling Gemini completely!
      if (modelGradeItems.length === 0) {
        const usage = await usageStore.getUsage(dayKey, limits);
        const topicSummaries = {};
        const seenTopicNames = new Set();
        for (const item of localZeroItems) {
          seenTopicNames.add(item.topic);
          if (!topicSummaries[item.topicKey]) {
            topicSummaries[item.topicKey] = `All ${localZeroItems.filter((x) => x.topicKey === item.topicKey).length} questions on ${item.topic} were skipped or blank. Review the model answers before tomorrow's session.`;
          }
        }
        const totalQ = validated.data.items.length;
        const firstTopic = Array.from(seenTopicNames)[0] ?? 'today\'s topics';
        emitLog(200, {
          model: 'local-zero',
          counts: { total: totalQ, gradedByModel: 0, scoredLocally: localGrades.length },
        });
        return jsonResponse(200, {
          model: geminiModel,
          promptVersion: PROMPT_VERSION,
          grades: localGrades,
          topicSummaries,
          overallNote: `0 of ${totalQ} questions were answered today (0% AI check). Review the model answers for ${firstTopic} and pin it as tomorrow's focus topic.`,
          usage,
        });
      }

      const quota = await usageStore.consume(dayKey, 'grade', limits);
      if (!quota.allowed) {
        emitLog(429, { counts: { total: validated.data.items.length } });
        return errorResponse(429, 'DAILY_LIMIT_REACHED', 'Daily quiz grading limit reached.', false);
      }

      const gradePrompt = buildGradingPrompt({
        date: validated.data.date,
        items: modelGradeItems,
      });
      const expectedModelIds = new Set(modelGradeItems.map((i) => i.questionId));

      const graded = await callGeminiJson({
        apiKey: secrets.geminiApiKey,
        model: geminiModel,
        fallbackModel: geminiFallbackModel,
        prompt: gradePrompt,
        responseJsonSchema: GRADING_RESPONSE_SCHEMA,
        temperature: 0.1,
        maxOutputTokens: 4000,
        fetchFn,
        apiBase: geminiApiBase,
        validateParsed: (p) => validateModelGrades(p, expectedModelIds),
      });

      // Merge model grades + local zero grades in the original request order
      const byId = new Map();
      for (const g of localGrades) byId.set(g.questionId, g);
      for (const g of graded.data.grades) byId.set(g.questionId, g);
      const orderedGrades = validated.data.items.map((item) => byId.get(item.questionId));

      const topicSummaries = { ...graded.data.topicSummaries };
      for (const item of localZeroItems) {
        if (!topicSummaries[item.topicKey]) {
          topicSummaries[item.topicKey] = `Review the missed rubric points for ${item.topic} and retry from memory tomorrow.`;
        }
      }

      emitLog(200, {
        model: graded.model,
        counts: {
          total: orderedGrades.length,
          gradedByModel: modelGradeItems.length,
          scoredLocally: localGrades.length,
        },
      });

      return jsonResponse(200, {
        model: graded.model,
        promptVersion: PROMPT_VERSION,
        grades: orderedGrades,
        topicSummaries,
        overallNote: graded.data.overallNote,
        usage: quota.usage,
      });
    } catch (err) {
      if (err instanceof GeminiApiError) {
        emitLog(err.statusCode, { errorCode: err.code });
        return errorResponse(err.statusCode, err.code, err.message, err.retryable);
      }
      emitLog(502, { errorCode: 'INTERNAL_PROXY_ERROR' });
      return errorResponse(502, 'INTERNAL_PROXY_ERROR', 'Quiz service encountered an unexpected error.', true);
    }
  };
}
