import test from 'node:test';
import assert from 'node:assert/strict';
import { lessons, preferences, activity } from '../artifacts/ai-balance-assist/lib/activity.ts';

const draft = { id: 'a', assessmentDate: '2026-01-01', status: 'in-progress', completedCount: 1 };
const report = { ...draft, id: 'b', assessmentDate: '2026-01-02', status: 'complete', completedCount: 14 };
const defaults = preferences(null);

test('lesson answers and saved progress', () => {
  assert.equal(lessons.length, 4);
  for (const lesson of lessons) {
    assert.ok(lesson.answers[lesson.correct]);
    assert.ok(lesson.why && lesson.question && lesson.body);
  }
  assert.deepEqual(preferences('{'), defaults);
  assert.deepEqual(preferences('{"completed":[0,0,2,9]}').completed, [0,2]);
});

test('patient and staff notification filters', () => {
  const visits = [draft, report];
  assert.deepEqual(activity(visits, defaults, true).map(n => n.visit), [report]);
  assert.deepEqual(activity(visits, defaults, false).map(n => n.visit), [report, draft]);
  assert.deepEqual(activity(visits, { ...defaults, reports: false }, true), []);
  assert.deepEqual(activity(visits, { ...defaults, drafts: false }, false).map(n => n.visit), [report]);
  assert.equal(visits[0], draft);
});

test('only the matching visit version is marked read', () => {
  const [item] = activity([draft], defaults, false);
  const saved = preferences(JSON.stringify({ read: [item.key] }));
  assert.equal(activity([draft], saved, false)[0].unread, false);
  for (const change of [{ completedCount: 2 }, { assessmentDate: '2026-01-03' }, { id: 'other' }, report]) {
    assert.ok(activity([{ ...draft, ...change }], saved, false)[0].unread);
  }
  assert.equal(activity(Array.from({ length: 60 }, (_, id) => ({ ...draft, id: String(id) })), defaults, false).length, 50);
});
