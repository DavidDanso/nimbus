import { describe, expect, it } from 'vitest';
import { allocateQuestions, desiredQuestionsForMinutes } from '../allocate';
import type { LearningEntry, UnderstandingRating } from '../../types';

function makeEntry(
  id: string,
  topic: string,
  minutes: number,
  rating: UnderstandingRating = 3,
  extra: Partial<LearningEntry> = {}
): LearningEntry {
  return {
    id,
    skillTag: 'AWS',
    topic,
    topicKey: topic.toLowerCase(),
    minutes,
    rating,
    ...extra,
  };
}

describe('domain/quiz/allocate — question scaling, merging, priority & daily cap', () => {
  it('scales questions per topic by minutes: <45=3, 45..89=4, >=90=5', () => {
    expect(desiredQuestionsForMinutes(20)).toBe(3);
    expect(desiredQuestionsForMinutes(44)).toBe(3);
    expect(desiredQuestionsForMinutes(45)).toBe(4);
    expect(desiredQuestionsForMinutes(89)).toBe(4);
    expect(desiredQuestionsForMinutes(90)).toBe(5);
    expect(desiredQuestionsForMinutes(200)).toBe(5);
  });

  it('allocates 5 questions for 1 topic with 200 minutes', () => {
    const res = allocateQuestions([makeEntry('e1', 'VPC Routing', 200, 4)]);
    expect(res.quizzed).toHaveLength(1);
    expect(res.quizzed[0].count).toBe(5);
    expect(res.totalQuestions).toBe(5);
    expect(res.unquizzed).toHaveLength(0);
  });

  it('caps two topics of 100m and 60m at 8 total questions (5 and 3)', () => {
    const res = allocateQuestions([
      makeEntry('e1', 'IAM Roles', 100, 3),
      makeEntry('e2', 'S3 Policies', 60, 3),
    ]);
    expect(res.quizzed.map((t) => [t.topic, t.count])).toEqual([
      ['IAM Roles', 5],
      ['S3 Policies', 3],
    ]);
    expect(res.totalQuestions).toBe(8);
  });

  it('allocates 3, 3, 2 for three equal topics of 50m, 50m, 50m', () => {
    const res = allocateQuestions([
      makeEntry('e1', 'Topic A', 50, 3),
      makeEntry('e2', 'Topic B', 50, 3),
      makeEntry('e3', 'Topic C', 50, 3),
    ]);
    expect(res.quizzed.map((t) => t.count)).toEqual([3, 3, 2]);
    expect(res.totalQuestions).toBe(8);
  });

  it('covers all 5 logged topics within the 8-question daily cap (2, 2, 2, 1, 1) without dropping the 5th', () => {
    const res = allocateQuestions([
      makeEntry('e1', 'T1', 60, 4),
      makeEntry('e2', 'T2', 60, 2),
      makeEntry('e3', 'T3', 60, 5),
      makeEntry('e4', 'T4', 60, 3, { focusTopicId: 'ft-1' }),
      makeEntry('e5', 'T5', 90, 4),
    ]);
    expect(res.quizzed).toHaveLength(5);
    expect(res.quizzed.map((t) => t.count)).toEqual([2, 2, 2, 1, 1]);
    expect(res.totalQuestions).toBe(8);
    // Priority: T4 (focus link), T2 (rating 2), T5 (rating 4, 90m), T1 (rating 4, 60m), T3 (rating 5)
    expect(res.quizzed.map((t) => t.topic)).toEqual(['T4', 'T2', 'T5', 'T1', 'T3']);
    expect(res.unquizzed).toHaveLength(0);
    expect(res.unquizzedTopicKeys).toEqual([]);
  });

  it('covers up to 8 logged topics (1 question each) and captures explanation text', () => {
    const entries = Array.from({ length: 8 }, (_, i) =>
      makeEntry(`e${i + 1}`, `Topic ${i + 1}`, 30, 4, {
        explanation: `Learned core concept ${i + 1} in practice`,
      })
    );
    const res = allocateQuestions(entries);
    expect(res.quizzed).toHaveLength(8);
    expect(res.quizzed.every((t) => t.count === 1)).toBe(true);
    expect(res.quizzed[0].explanation).toContain('Learned core concept');
    expect(res.totalQuestions).toBe(8);
    expect(res.unquizzed).toHaveLength(0);
  });

  it('merges duplicate topicKey entries by summing minutes and taking lowest self rating', () => {
    const res = allocateQuestions([
      makeEntry('e1', 'Bastion Host', 30, 4),
      makeEntry('e2', 'bastion host!', 65, 2, { unclearText: 'SSM Session Manager fallback' }),
    ]);
    expect(res.quizzed).toHaveLength(1);
    expect(res.quizzed[0].minutes).toBe(95);
    expect(res.quizzed[0].selfRating).toBe(2);
    expect(res.quizzed[0].count).toBe(5);
    expect(res.quizzed[0].unclear).toContain('SSM Session Manager');
  });
});
