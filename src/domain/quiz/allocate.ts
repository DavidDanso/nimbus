import { APP_CONFIG } from '../../config/app-config';
import { normalizeTopicKey } from '../scoring-v2';
import type { LearningEntry, UnderstandingRating } from '../types';

/**
 * Pure question allocation module for AI Quiz (v3).
 * Merges same-topicKey entries, scales 3–5 questions by minutes, and caps at 8 per day
 * across ALL logged topics (up to 8 topics: min 2/topic for <=4 topics, min 1/topic for 5–8 topics).
 */

export interface AllocatedQuizTopic {
  topicKey: string;
  topic: string;
  skillTag: string;
  minutes: number;
  selfRating: UnderstandingRating;
  explanation: string;
  unclear: string;
  hasPriorityLink: boolean;
  desiredCount: number;
  count: number;
}

export interface UnquizzedTopicSummary {
  topicKey: string;
  topic: string;
  skillTag: string;
  minutes: number;
  selfRating: UnderstandingRating;
}

export interface AllocationResult {
  quizzed: AllocatedQuizTopic[];
  unquizzed: UnquizzedTopicSummary[];
  unquizzedTopicKeys: string[];
  totalQuestions: number;
}

export interface AllocateQuestionsOptions {
  openQuestionTopicKeys?: ReadonlySet<string> | readonly string[];
  focusTopicKeys?: ReadonlySet<string> | readonly string[];
}

function toKeySet(input?: ReadonlySet<string> | readonly string[]): Set<string> {
  if (!input) return new Set();
  const out = new Set<string>();
  for (const item of input) {
    out.add(normalizeTopicKey(item));
  }
  return out;
}

export function desiredQuestionsForMinutes(minutes: number): number {
  const cfg = APP_CONFIG.aiQuiz.questionCountByMinutes;
  if (minutes < 45) return cfg.under45;
  if (minutes < 90) return cfg.under90;
  return cfg.atLeast90;
}

interface MergedTopicInternal {
  topicKey: string;
  topic: string;
  skillTag: string;
  minutes: number;
  selfRating: UnderstandingRating;
  explanationParts: string[];
  unclearParts: string[];
  hasPriorityLink: boolean;
  firstIndex: number;
}

/**
 * Deterministic fingerprint of today's logged learning entries used to detect
 * whether the user actually edited topics/notes when pressing Back from the AI check.
 */
export function computeTopicsFingerprint(entries: readonly LearningEntry[]): string {
  const parts = entries
    .filter((e) => e.minutes > 0 && e.topic.trim().length > 0)
    .map((e) =>
      [
        normalizeTopicKey(e.topicKey || e.topic),
        e.skillTag.trim().toLowerCase(),
        Math.round(e.minutes),
        e.rating,
        (e.explanation ?? '').trim().toLowerCase(),
        (e.unclearText ?? '').trim().toLowerCase(),
      ].join('|')
    )
    .sort();
  return parts.join('||');
}

export function allocateQuestions(
  entries: readonly LearningEntry[],
  options?: AllocateQuestionsOptions
): AllocationResult {
  const cfg = APP_CONFIG.aiQuiz;
  const openKeys = toKeySet(options?.openQuestionTopicKeys);
  const focusKeys = toKeySet(options?.focusTopicKeys);

  const mergedMap = new Map<string, MergedTopicInternal>();

  entries.forEach((entry, idx) => {
    const minutes = Math.max(0, Math.round(entry.minutes));
    const trimmedTopic = entry.topic.trim();
    if (minutes <= 0 || !trimmedTopic) return;

    const topicKey = normalizeTopicKey(entry.topicKey || trimmedTopic);
    if (!topicKey) return;

    const hasPriority =
      Boolean(entry.openQuestionId) ||
      Boolean(entry.focusTopicId) ||
      openKeys.has(topicKey) ||
      focusKeys.has(topicKey);

    const existing = mergedMap.get(topicKey);
    if (existing) {
      existing.minutes += minutes;
      if (entry.rating < existing.selfRating) {
        existing.selfRating = entry.rating;
      }
      if (hasPriority) {
        existing.hasPriorityLink = true;
      }
      if (entry.explanation?.trim()) {
        existing.explanationParts.push(entry.explanation.trim());
      }
      if (entry.unclearText?.trim()) {
        existing.unclearParts.push(entry.unclearText.trim());
      }
    } else {
      mergedMap.set(topicKey, {
        topicKey,
        topic: trimmedTopic,
        skillTag: entry.skillTag,
        minutes,
        selfRating: entry.rating,
        explanationParts: entry.explanation?.trim() ? [entry.explanation.trim()] : [],
        unclearParts: entry.unclearText?.trim() ? [entry.unclearText.trim()] : [],
        hasPriorityLink: hasPriority,
        firstIndex: idx,
      });
    }
  });

  const mergedList = Array.from(mergedMap.values());
  if (mergedList.length === 0) {
    return {
      quizzed: [],
      unquizzed: [],
      unquizzedTopicKeys: [],
      totalQuestions: 0,
    };
  }

  // Priority order:
  // 1. Linked to open questions or focus topics
  // 2. Lowest self rating (1 before 2 before 3 before 4 before 5)
  // 3. Most minutes
  // 4. Original log order (deterministic tie-breaker)
  const prioritized = [...mergedList].sort((a, b) => {
    if (a.hasPriorityLink !== b.hasPriorityLink) {
      return a.hasPriorityLink ? -1 : 1;
    }
    if (a.selfRating !== b.selfRating) {
      return a.selfRating - b.selfRating;
    }
    if (a.minutes !== b.minutes) {
      return b.minutes - a.minutes;
    }
    return a.firstIndex - b.firstIndex;
  });

  const rawTotalDesired = prioritized.reduce(
    (sum, item) => sum + desiredQuestionsForMinutes(item.minutes),
    0
  );

  // If total desired fits within cap AND topics <= maxTopicsQuizzed, keep desired counts untouched.
  const selectedRaw =
    prioritized.length > cfg.maxTopicsQuizzed
      ? prioritized.slice(0, cfg.maxTopicsQuizzed)
      : prioritized;

  const droppedRaw =
    prioritized.length > cfg.maxTopicsQuizzed
      ? prioritized.slice(cfg.maxTopicsQuizzed)
      : [];

  const allocated: AllocatedQuizTopic[] = selectedRaw.map((item) => {
    const desired = desiredQuestionsForMinutes(item.minutes);
    return {
      topicKey: item.topicKey,
      topic: item.topic,
      skillTag: item.skillTag,
      minutes: item.minutes,
      selfRating: item.selfRating,
      explanation: item.explanationParts.join('; '),
      unclear: item.unclearParts.join('; '),
      hasPriorityLink: item.hasPriorityLink,
      desiredCount: desired,
      count: desired,
    };
  });

  let total = allocated.reduce((sum, item) => sum + item.count, 0);

  // When 5–8 topics are logged, drop the per-topic floor to 1 so EVERY logged topic is quizzed
  // within the 8-question daily cap; for <=4 topics, keep the minimum of 2 per topic.
  const minPerTopic =
    allocated.length > Math.floor(cfg.maxQuestionsPerDay / cfg.minQuestionsPerQuizzedTopic)
      ? cfg.minQuestionsPerQuizzedTopicWhenMany
      : cfg.minQuestionsPerQuizzedTopic;

  // Trim from lowest-priority topics first (round-robin pass from end to start).
  if (rawTotalDesired > cfg.maxQuestionsPerDay || total > cfg.maxQuestionsPerDay) {
    let madeProgress = true;
    while (total > cfg.maxQuestionsPerDay && madeProgress) {
      madeProgress = false;
      for (let i = allocated.length - 1; i >= 0 && total > cfg.maxQuestionsPerDay; i -= 1) {
        if (allocated[i].count > minPerTopic) {
          allocated[i].count -= 1;
          total -= 1;
          madeProgress = true;
        }
      }
    }
  }

  const unquizzed: UnquizzedTopicSummary[] = droppedRaw.map((item) => ({
    topicKey: item.topicKey,
    topic: item.topic,
    skillTag: item.skillTag,
    minutes: item.minutes,
    selfRating: item.selfRating,
  }));

  return {
    quizzed: allocated,
    unquizzed,
    unquizzedTopicKeys: unquizzed.map((u) => u.topicKey),
    totalQuestions: total,
  };
}
