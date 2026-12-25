export const lessons = [
  {
    title: 'How to set up the space',
    body: 'Before opening a visit, check the patient ID and name together. Review the task instructions and safety tab. Clear the floor and prepare the equipment in your clinic protocol. If using the camera, get consent and check framing before recording.',
    question: 'Two patients have similar names. What should you check first?',
    answers: ['The most recent score', 'The name and patient ID against the clinic record'],
    correct: 1,
    why: 'A score or a name alone cannot identify the correct record.',
  },
  {
    title: 'Scoring each task from 0–4',
    body: 'Use the approved scoring criteria for the individual task. Review the observed performance before confirming the score. Zero is a recorded score. An unassessed task stays blank. Fourteen confirmed scores give a total out of 56.',
    question: 'How should you record a task you did not assess?',
    answers: ['Leave it unscored', 'Enter zero to finish the visit'],
    correct: 0,
    why: 'Zero counts as a completed observation and changes the report.',
  },
  {
    title: 'Keeping the patient safe',
    body: 'Follow your clinic’s supervision and stopping procedures. A clinician must be able to assist throughout the assessment. Stop if the patient feels unsafe. If framing or camera operation interferes with supervision, put the camera aside.',
    question: 'The camera loses tracking during a task. What takes priority?',
    answers: ['Getting another recording', 'Maintaining safe supervision'],
    correct: 1,
    why: 'Tracking is optional. It cannot supervise the patient or verify safety.',
  },
  {
    title: 'When to repeat an assessment',
    body: 'Use the treating clinician’s plan to decide when reassessment is appropriate. Resume an unfinished visit to complete the same session. Start a new visit for a later reassessment so the previous report remains available for comparison. Note changes in conditions.',
    question: 'How do you keep the previous result when reassessing at a later visit?',
    answers: ['Start a new visit', 'Edit the original scores'],
    correct: 0,
    why: 'Separate visits preserve the history used by the progress view.',
  },
];

export type Preferences = { completed: number[]; read: string[]; drafts: boolean; reports: boolean };
export function preferences(raw: string | null): Preferences {
  let value;
  try { value = JSON.parse(raw ?? '{}'); } catch { value = {}; }
  return {
    completed: Array.isArray(value?.completed)
      ? lessons.map((_, i) => i).filter(i => value.completed.includes(i)) : [],
    read: Array.isArray(value?.read)
      ? value.read.filter((key: unknown) => typeof key === 'string').slice(0, 50) : [],
    drafts: value?.drafts !== false,
    reports: value?.reports !== false,
  };
}

type Visit = { id: string; status: 'in-progress' | 'complete'; assessmentDate: string; completedCount: number };
export function activity<T extends Visit>(visits: T[], prefs: Preferences, patient: boolean) {
  return visits.filter(v => v.status === 'complete' ? prefs.reports : !patient && prefs.drafts)
    .sort((a, b) => b.assessmentDate.localeCompare(a.assessmentDate))
    .slice(0, 50)
    .map(visit => {
      const key = JSON.stringify([visit.id, visit.status, visit.completedCount, visit.assessmentDate]);
      return { visit, key, unread: !prefs.read.includes(key) };
    });
}
