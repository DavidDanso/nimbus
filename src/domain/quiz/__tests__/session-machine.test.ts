import { describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../../../config/app-config';
import {
  createInitialQuizMachineState,
  quizSessionReducer,
} from '../session-machine';
import type { QuizQuestion } from '../../types';

const SAMPLE_QUESTIONS: QuizQuestion[] = [
  {
    id: 'q1',
    topicKey: 'vpc',
    topic: 'VPC',
    skillTag: 'AWS',
    angle: 'failure_scenario',
    type: 'scenario',
    text: 'Question 1',
    modelAnswer: 'Model 1',
    rubric: [
      { point: 'A', weight: 1 },
      { point: 'B', weight: 1 },
      { point: 'C', weight: 1 },
    ],
    commonMistake: 'M1',
  },
  {
    id: 'q2',
    topicKey: 'vpc',
    topic: 'VPC',
    skillTag: 'AWS',
    angle: 'security_implication',
    type: 'scenario',
    text: 'Question 2',
    modelAnswer: 'Model 2',
    rubric: [
      { point: 'A', weight: 1 },
      { point: 'B', weight: 1 },
      { point: 'C', weight: 1 },
    ],
    commonMistake: 'M2',
  },
  {
    id: 'q3',
    topicKey: 'vpc',
    topic: 'VPC',
    skillTag: 'AWS',
    angle: 'troubleshooting',
    type: 'scenario',
    text: 'Question 3',
    modelAnswer: 'Model 3',
    rubric: [
      { point: 'A', weight: 1 },
      { point: 'B', weight: 1 },
      { point: 'C', weight: 1 },
    ],
    commonMistake: 'M3',
  },
];

describe('domain/quiz/session-machine — reducer transitions & invariants', () => {
  it('transitions cleanly through idle -> generating -> ready -> answering -> submitting -> grading -> done', () => {
    let state = createInitialQuizMachineState();
    expect(state.status).toBe('idle');

    state = quizSessionReducer(state, { type: 'START_GENERATE', sessionId: 's1' });
    expect(state.status).toBe('generating');
    expect(state.generationAttempts).toBe(1);

    state = quizSessionReducer(state, {
      type: 'GENERATE_SUCCESS',
      questions: SAMPLE_QUESTIONS,
      model: 'gemini-3.6-flash',
      promptVersion: 'v1.0.0',
    });
    expect(state.status).toBe('ready');
    expect(state.questions).toHaveLength(3);

    // Edit answer, navigate forward & back
    state = quizSessionReducer(state, {
      type: 'SET_ANSWER',
      questionId: 'q1',
      answer: 'My first answer',
      nowIso: '2026-12-10T18:00:00Z',
    });
    expect(state.status).toBe('answering');
    state = quizSessionReducer(state, { type: 'GO_NEXT' });
    expect(state.currentIndex).toBe(1);
    state = quizSessionReducer(state, {
      type: 'TOGGLE_DONT_KNOW',
      questionId: 'q2',
      nowIso: '2026-12-10T18:01:00Z',
    });
    expect(state.answers.q2.dontKnow).toBe(true);
    state = quizSessionReducer(state, { type: 'GO_PREV' });
    expect(state.currentIndex).toBe(0);

    // Prevent regeneration once questions exist
    const blockedRegen = quizSessionReducer(state, { type: 'START_GENERATE', sessionId: 's1' });
    expect(blockedRegen.generationAttempts).toBe(1);
    expect(blockedRegen.status).toBe('answering');

    // Submit & grade
    state = quizSessionReducer(state, { type: 'START_SUBMIT', nowIso: '2026-12-10T18:05:00Z' });
    expect(state.status).toBe('submitting');

    // Editing after submit is ignored
    const afterEdit = quizSessionReducer(state, {
      type: 'SET_ANSWER',
      questionId: 'q1',
      answer: 'Cheating edit',
      nowIso: '2026-12-10T18:06:00Z',
    });
    expect(afterEdit.answers.q1.answer).toBe('My first answer');

    state = quizSessionReducer(state, { type: 'START_GRADING' });
    expect(state.status).toBe('grading');

    state = quizSessionReducer(state, {
      type: 'GRADE_SUCCESS',
      grades: SAMPLE_QUESTIONS.map((q) => ({
        questionId: q.id,
        topicKey: q.topicKey,
        score: 2,
        keyPointsHit: ['A', 'B'],
        keyPointsMissed: ['C'],
        misconception: null,
        feedback: 'Good.',
        improveHint: 'Mention C.',
      })),
      topicSummaries: { vpc: 'Solid.' },
      overallNote: 'Good session.',
      model: 'gemini-3.6-flash',
      promptVersion: 'v1.0.0',
      gradedAt: '2026-12-10T18:07:00Z',
    });
    expect(state.status).toBe('done');

    // Max 2 disputes per day
    state = quizSessionReducer(state, { type: 'DISPUTE_QUESTION', questionId: 'q1', nowIso: '2026-12-10T18:08:00Z' });
    state = quizSessionReducer(state, { type: 'DISPUTE_QUESTION', questionId: 'q2', nowIso: '2026-12-10T18:08:01Z' });
    state = quizSessionReducer(state, { type: 'DISPUTE_QUESTION', questionId: 'q3', nowIso: '2026-12-10T18:08:02Z' });
    expect(state.disputes).toHaveLength(2);
  });

  it('enforces max daily generation attempts and transitions to unavailable', () => {
    const maxAttempts = APP_CONFIG.aiQuiz.maxGenerationAttemptsPerDay;
    let state = createInitialQuizMachineState();
    for (let i = 1; i <= maxAttempts; i += 1) {
      state = quizSessionReducer(state, { type: 'START_GENERATE', sessionId: 's1' });
      state = quizSessionReducer(state, {
        type: 'GENERATE_FAILURE',
        error: 'Upstream 502',
        retryable: true,
      });
    }
    expect(state.generationAttempts).toBe(maxAttempts);
    expect(state.status).toBe('unavailable');
    expect(state.errorRetryable).toBe(false);
  });
});
