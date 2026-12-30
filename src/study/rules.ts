import { z } from 'zod';
import { addDays, churchDateTime } from '../common/time';
import { optText, optUrl, reqText } from '../common/validation';

/** What a self-paced class is made of, when each part opens, and how quizzes are marked. No database here. */

export const questionSchema = z
  .object({
    id: z.string().regex(/^[\w-]{1,40}$/),
    text: reqText(500),
    options: z.array(reqText(300)).min(2, 'Give at least two answers').max(6),
    answer: z.number().int().min(0),
    explanation: optText(1000),
  })
  .refine((q) => q.answer < q.options.length, { path: ['answer'], message: 'Choose the right answer' });
export type Question = z.infer<typeof questionSchema>;

export const outlineSchema = z.object({
  /** The version the editor loaded, so two people cannot overwrite each other. */
  outlineAt: z.coerce.date(),
  weeks: z
    .array(
      z.object({
        id: z.string().max(40).optional(),
        title: reqText(160),
        summary: optText(1000),
        items: z
          .array(
            z.object({
              id: z.string().max(40).optional(),
              kind: z.enum(['LESSON', 'QUIZ']),
              title: reqText(160),
              passage: optText(200),
              body: optText(30_000),
              videoUrl: optUrl(),
              fileUrl: optUrl(),
              questions: z.array(questionSchema).max(50).default([]),
            }),
          )
          .max(40),
      }),
    )
    .max(60),
});

export interface Outline {
  release: 'WEEKLY' | 'ANYTIME';
  startsOn: Date | null;
  weeks: { id: string; items: { id: string }[] }[];
}

/** When a week opens, or null when dates do not hold it back. `index` starts at 0. */
export function weekOpensAt(c: Pick<Outline, 'release' | 'startsOn'>, index: number): Date | null {
  if (!c.startsOn) return null;
  const first = c.startsOn.toISOString().slice(0, 10);
  return churchDateTime(addDays(first, c.release === 'WEEKLY' ? index * 7 : 0), '00:00');
}

/** How many weeks have opened by date. */
export const openWeeks = (c: Outline, now: Date) => c.weeks.filter((_, i) => { const at = weekOpensAt(c, i); return !at || at <= now; }).length;

/**
 * The state of every lesson and quiz for one student. They are done in order: the next one opens when all
 * before it are done and its week has opened. Anything already done stays open to look at again.
 */
export function studentView(c: Outline, done: ReadonlySet<string>, now: Date) {
  let clear = true;
  let nextId: string | null = null;
  let total = 0;
  let finished = 0;
  const weeks = c.weeks.map((w, i) => {
    const opensAt = weekOpensAt(c, i);
    const started = !opensAt || opensAt <= now;
    const items = w.items.map((item) => {
      const isDone = done.has(item.id);
      const open = isDone || (started && clear);
      if (open && !isDone) nextId ??= item.id;
      if (!isDone) clear = false;
      total++;
      if (isDone) finished++;
      return { id: item.id, done: isDone, open };
    });
    return { id: w.id, opensAt, started, items };
  });
  return { weeks, nextId, total, finished, percent: total ? Math.floor((finished / total) * 100) : 0, complete: total > 0 && finished === total };
}

export function grade(questions: Question[], answers: number[], passPercent: number) {
  const right = questions.map((q, i) => answers[i] === q.answer);
  const correct = right.filter(Boolean).length;
  const score = questions.length ? Math.round((correct / questions.length) * 100) : 0;
  // Compared unrounded, so 69.6% does not pass a 70% quiz.
  return { right, correct, score, passed: questions.length > 0 && correct * 100 >= passPercent * questions.length };
}

/** Why a class cannot be opened to students yet, or null. */
export function notReady(weeks: { title: string; items: { kind: string; title: string; questions: unknown }[] }[]): string | null {
  if (!weeks.some((w) => w.items.length)) return 'Add at least one lesson before opening the class';
  const quiz = weeks.flatMap((w) => w.items).find((i) => i.kind === 'QUIZ' && !(i.questions as unknown[]).length);
  return quiz ? `Add questions to the quiz “${quiz.title}” first` : null;
}
