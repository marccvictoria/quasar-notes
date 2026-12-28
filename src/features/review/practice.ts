import type { JSONContent } from '@tiptap/core';
import { createContext, useCallback, useMemo, useState } from 'react';
import * as ipc from '../../ipc';
import { explain } from '../../lib/words';
import { cardId, isComplete, type Question, readQuestion } from '../editor/cards';
import type { Draft } from '../editor/drafts';
import type { VaultStore } from '../vault/useVault';

/** What the blocks of a note need to know about reviews and tests. */
export interface Practice {
  /** The option picked for a question, if any. */
  picked: (question: Question) => number | null;
  pick: (question: Question, option: number) => void;
  isDue: (source: string, question: string, answer: string) => boolean;
}
export const PracticeContext = createContext<Practice>({ picked: () => null, pick: () => {}, isDue: () => false });

/** Changing a question makes it a new one, so it has to be answered again. */
const keyOf = ({ question, options, answer }: Question) => JSON.stringify([question, options, answer]);

interface Asked {
  question: Question;
  id: string | null;
}
function questionsIn(node: JSONContent): Asked[] {
  if (node.type !== 'question') return (node.content ?? []).flatMap(questionsIn);
  const source: string = node.attrs?.source ?? '';
  const question = readQuestion(source);
  return question && isComplete(question) ? [{ question, id: cardId(source) }] : [];
}

export interface Score {
  correct: number;
  total: number;
  /** The result before this one, once it is known. */
  before: ipc.Attempt | null;
  again: () => void;
}

/**
 * Answers given in an open note. They live outside the editor, which is rebuilt when the
 * file changes. A practice test keeps the first answer to each question and is saved once
 * every question has one.
 */
export function usePractice({
  store,
  draft,
  isTest,
  due,
  onFinishTest,
}: {
  store: VaultStore;
  draft: Draft;
  isTest: boolean;
  due: ipc.DueCard[];
  onFinishTest: () => void;
}): { practice: Practice; score: Score | null } {
  const { say, sync } = store;
  const [picks, setPicks] = useState<Record<string, number>>({});
  const [before, setBefore] = useState<ipc.Attempt | null>(null);

  const finish = useCallback(
    async (asked: Asked[], given: Record<string, number>) => {
      onFinishTest();
      const answers = asked.map(({ question, id }) => {
        const picked = given[keyOf(question)] ?? 0;
        return { question: question.question.trim(), id, picked, correct: picked === question.answer };
      });
      try {
        await draft.save();
        setBefore(await ipc.finishTest(draft.path, answers));
        // Questions without an ID have one in the file now.
        if (asked.some(({ id }) => !id)) void sync();
      } catch (error) {
        say(`Your score wasn’t saved. ${explain(error)}`);
      }
    },
    [draft, onFinishTest, say, sync],
  );

  const practice = useMemo<Practice>(() => {
    const mine = due.filter(card => card.note === draft.path);
    return {
      picked: question => picks[keyOf(question)] ?? null,
      pick: (question, option) => {
        const key = keyOf(question);
        if (isTest && key in picks) return;
        const given = { ...picks, [key]: option };
        setPicks(given);
        if (!isTest) return;
        const asked = questionsIn(draft.doc());
        if (asked.every(a => keyOf(a.question) in given)) void finish(asked, given);
      },
      isDue: (source, question, answer) => {
        const id = cardId(source);
        return mine.some(
          card =>
            (card.id !== null && card.id === id) ||
            (card.question === question.trim() && card.answer === answer.trim()),
        );
      },
    };
  }, [draft, due, finish, isTest, picks]);

  // Looks at the note only when there is something to count.
  const asked = isTest && Object.keys(picks).length ? questionsIn(draft.doc()) : [];
  const finished = asked.length > 0 && asked.every(a => keyOf(a.question) in picks);
  const score = finished
    ? {
        correct: asked.filter(a => picks[keyOf(a.question)] === a.question.answer).length,
        total: asked.length,
        before,
        again: () => {
          setPicks({});
          setBefore(null);
        },
      }
    : null;
  return { practice, score };
}
