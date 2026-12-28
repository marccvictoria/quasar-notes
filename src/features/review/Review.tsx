import { motion } from 'motion/react';
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { type Answer, codeOf, type DueCard, type Flashcard, flashcards, type Reviews } from '../../ipc';
import { count, explain, wait } from '../../lib/words';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { MathText } from '../editor/Formula';
import type { Vault } from '../vault/model';
import { stem } from '../vault/model';
import type { VaultStore } from '../vault/useVault';
import { shuffle, topicName, topicOf, topicsOf } from './deck';
import type { ReviewStore } from './useReviews';

const answers: { id: Answer; name: string }[] = [
  { id: 'again', name: 'Again' },
  { id: 'hard', name: 'Hard' },
  { id: 'good', name: 'Good' },
  { id: 'easy', name: 'Easy' },
];

/** What is being gone through. No topic means all of them. */
interface Run {
  topic: string | null;
  /** Every card, as often as the user likes. */
  free: boolean;
}
type Keys = RefObject<((e: KeyboardEvent) => void) | null>;

interface Props {
  vault: Vault;
  reviews: ReviewStore;
  /** False if the user turned scheduling off. Nothing is due then. */
  schedule: boolean;
  /** Skips the choice and starts with today's cards. */
  today: boolean;
  sync: VaultStore['sync'];
  onClose: () => void;
  onSource: (note: string) => void;
  /** Called after the day's last card. */
  onFinish: (done: Reviews) => void;
}

/** Flashcards: what is due today, or a topic to practice. */
export function Review({ vault, reviews, schedule, today, sync, onClose, onSource, onFinish }: Props) {
  const [run, setRun] = useState<Run | null>(today && schedule ? { topic: null, free: false } : null);
  const [cards, setCards] = useState<Flashcard[] | null>(null);
  const [problem, setProblem] = useState('');
  const keys: Keys = useRef(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    // Edits from the last moment belong in the cards too.
    sync()
      .then(flashcards)
      .then(
        found => live && setCards(found),
        error => live && setProblem(`Your cards couldn’t be read. ${explain(error)}`),
      );
    return () => {
      live = false;
    };
  }, [sync]);

  // Whatever had the focus is gone with the old screen. Keys have to keep working.
  const go = (next: Run | null) => {
    body.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    // The next screen listens for its own.
    keys.current = null;
    setRun(next);
  };
  const back = () => go(null);
  const name = run && (run.topic === null ? (run.free ? 'All cards' : 'Today’s cards') : topicName(run.topic));
  const common = { vault, keys, onBack: back, onClose, onSource };
  return (
    <Dialog
      className={run ? 'review' : 'review start'}
      label={run?.free ? `Practice: ${name}` : run?.topic != null ? `Review: ${name}` : 'Review'}
      onClose={onClose}
      onKeyDown={e => keys.current?.(e)}
    >
      <div ref={body} className="review-body">
        {!run ? (
          <Start {...{ vault, reviews, schedule, cards, problem, onClose }} onStart={go} />
        ) : run.free ? (
          <Practice
            {...common}
            name={name ?? ''}
            cards={(cards ?? []).filter(card => run.topic === null || topicOf(card.note) === run.topic)}
          />
        ) : (
          <Due {...common} {...{ reviews, sync, onFinish }} topic={run.topic} />
        )}
      </div>
    </Dialog>
  );
}

const CloseButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" className="tool" aria-label={label} onClick={onClick}>
    <Icon name="close" />
  </button>
);

/** Choosing between today's cards and one topic. */
function Start({
  vault,
  reviews,
  schedule,
  cards,
  problem,
  onStart,
  onClose,
}: Pick<Props, 'vault' | 'reviews' | 'schedule' | 'onClose'> & {
  cards: Flashcard[] | null;
  problem: string;
  onStart: (run: Run) => void;
}) {
  const { due, waiting } = reviews;
  const topics = topicsOf(vault, cards ?? []);
  const dueTopics = new Set(due.map(card => topicOf(card.note))).size;
  const later =
    waiting > 0
      ? `${count(waiting, 'new card')} ${waiting === 1 ? 'is' : 'are'} waiting for another day`
      : 'Nothing left today';
  return (
    <>
      <div className="bar">
        <h2>Review</h2>
        <CloseButton label="Close review" onClick={onClose} />
      </div>
      <div className="start-body">
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
        {cards?.length === 0 && (
          <div className="no-cards">
            <strong>No flashcards yet</strong>
            <p>Type / in a note and choose Flashcard. Your cards show up here, sorted by folder.</p>
          </div>
        )}
        {cards && cards.length > 0 && (
          <>
            <div className="today">
              <div>
                <strong>{schedule ? 'Today’s cards' : 'All cards'}</strong>
                <span>
                  {!schedule
                    ? `${count(cards.length, 'card')}, shuffled`
                    : due.length
                      ? `${count(due.length, 'card')} due in ${count(dueTopics, 'topic')}`
                      : later}
                </span>
              </div>
              <button
                type="button"
                className="primary"
                disabled={schedule && !due.length}
                onClick={() => onStart({ topic: null, free: !schedule })}
              >
                Start
              </button>
            </div>
            <h3>By topic</h3>
            <ul>
              {topics.map(topic => {
                const all = cards.filter(card => topicOf(card.note) === topic).length;
                const now = due.filter(card => topicOf(card.note) === topic).length;
                const title = topicName(topic);
                return (
                  <li key={topic}>
                    <div>
                      <strong>{title}</strong>
                      <span>
                        {count(all, 'card')}
                        {schedule && `, ${now || 'none'} due`}
                      </span>
                    </div>
                    {schedule && now > 0 && (
                      <button
                        type="button"
                        className="secondary small"
                        aria-label={`Review ${count(now, 'due card')}: ${title}`}
                        onClick={() => onStart({ topic, free: false })}
                      >
                        Review {now} due
                      </button>
                    )}
                    <button
                      type="button"
                      className={schedule ? 'text-button' : 'secondary small'}
                      aria-label={`Practice: ${title}`}
                      onClick={() => onStart({ topic, free: true })}
                    >
                      Practice
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="note-below">
              {schedule
                ? 'Practice goes through every card for as long as you like. It doesn’t change when they’re due.'
                : 'Cards keep coming until you stop. You can turn scheduling back on in Settings, under Review.'}
            </p>
          </>
        )}
      </div>
    </>
  );
}

function Face({
  vault,
  card,
  shown,
  onSource,
}: {
  vault: Vault;
  card: Flashcard | DueCard;
  shown: boolean;
  onSource: (note: string) => void;
}) {
  return (
    <>
      <button type="button" className="source-link" onClick={() => onSource(card.note)}>
        {vault.note(card.note)?.title ?? stem(card.note)}
      </button>
      <h2>
        <MathText text={card.question} />
      </h2>
      {shown && (
        <motion.div className="answer" role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          <MathText text={card.answer} />
        </motion.div>
      )}
    </>
  );
}

interface Session extends Pick<Props, 'vault' | 'onClose' | 'onSource'> {
  keys: Keys;
  onBack: () => void;
}
/** A button with the focus handles Space by itself. */
const onButton = (e: KeyboardEvent) => e.target instanceof Element && e.target.closest('button') !== null;

/** Cards that are due, one at a time. */
function Due({
  vault,
  reviews,
  topic,
  keys,
  sync,
  onBack,
  onClose,
  onSource,
  onFinish,
}: Session & Pick<Props, 'reviews' | 'sync' | 'onFinish'> & { topic: string | null }) {
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<{ text: string; canSkip: boolean } | null>(null);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [done, setDone] = useState(0);
  const [saving, setSaving] = useState(false);
  const face = useRef<HTMLDivElement>(null);

  const due = reviews.due.filter(card => topic === null || topicOf(card.note) === topic);
  const left = due.filter(card => !skipped.has(card.key));
  // Stays the same while its answer is open, even if the list changes underneath.
  const held = useRef<DueCard | undefined>(undefined);
  const card = shown ? held.current : left[0];
  held.current = card;

  // The button with the focus goes away with each card. Keys have to keep working.
  const toDialog = () => face.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  const next = () => {
    setShown(false);
    setProblem(null);
    toDialog();
  };
  const show = () => {
    setShown(true);
    toDialog();
  };
  const rate = async (answer: Answer) => {
    if (!card || saving) return;
    setSaving(true);
    try {
      const after = await reviews.rate(card, answer);
      next();
      setDone(n => n + 1);
      if (!after.due.length) onFinish(after);
    } catch (error) {
      if (codeOf(error) === 'not_found') {
        next();
        setProblem({ text: 'That card changed a moment ago, so your answer wasn’t saved.', canSkip: false });
        void sync();
      } else {
        const why =
          codeOf(error) === 'unsafe_edit'
            ? 'Quasar can’t add an ID to this card’s block. Give it a line like “id: my-card” yourself.'
            : explain(error);
        setProblem({ text: `Your answer wasn’t saved. ${why}`, canSkip: true });
      }
    } finally {
      setSaving(false);
    }
  };
  keys.current = e => {
    if (!card || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.key === ' ' && !shown && !onButton(e)) {
      e.preventDefault();
      show();
    }
    const answer = /^[1-4]$/.test(e.key) ? answers[Number(e.key) - 1] : undefined;
    if (shown && answer) void rate(answer.id);
  };

  const remaining = `${left.length.toLocaleString('en')} left`;
  return (
    <>
      <div className="bar">
        <button type="button" className="text-button" onClick={onBack}>
          Topics
        </button>
        {card && <span>{topic === null ? remaining : `${topicName(topic)}, ${remaining}`}</span>}
        <div className="progress" aria-hidden="true">
          <i style={{ transform: `scaleX(${left.length ? done / (done + left.length) : 1})` }} />
        </div>
        <CloseButton label="Close review" onClick={onClose} />
      </div>
      <div className="face" data-empty={!card} ref={face}>
        {card ? (
          <Face {...{ vault, card, shown, onSource }} />
        ) : (
          reviews.ready && (
            <>
              <h2>{topic === null ? 'No cards left today' : `Nothing left in ${topicName(topic)} today`}</h2>
              <p>
                {due.length
                  ? `You skipped ${count(due.length, 'card')}. You can still review ${due.length === 1 ? 'it' : 'them'} today.`
                  : topic !== null
                    ? `You reviewed ${count(done, 'card')}. ${count(reviews.due.length, 'card')} due in other topics.`
                    : reviews.reviewed
                      ? `You reviewed ${count(reviews.reviewed, 'card')}.`
                      : 'Flashcards from your notes show up here on the day they’re due.'}
                {topic === null &&
                  reviews.waiting > 0 &&
                  ` ${count(reviews.waiting, 'new card')} ${reviews.waiting === 1 ? 'is' : 'are'} waiting for another day.`}
              </p>
              <button type="button" className="primary" onClick={topic === null ? onClose : onBack}>
                {topic === null ? 'Done' : 'Back to topics'}
              </button>
            </>
          )
        )}
      </div>
      {problem && (
        <p className="review-problem" role="alert">
          <span>{problem.text}</span>
          {card && problem.canSkip && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setSkipped(old => new Set(old).add(card.key));
                next();
              }}
            >
              Skip this card
            </button>
          )}
        </p>
      )}
      {card && (
        <footer>
          {shown ? (
            answers.map(({ id, name }, i) => (
              <button key={id} type="button" className="rate" onClick={() => void rate(id)}>
                <strong>{name}</strong>
                <span>{wait(card.days[i] ?? 0)}</span>
                <kbd>{i + 1}</kbd>
              </button>
            ))
          ) : (
            <button type="button" className="primary wide" onClick={show}>
              Show answer <kbd>Space</kbd>
            </button>
          )}
        </footer>
      )}
    </>
  );
}

/** Every card again and again, in a new order each round. Nothing is rated or saved. */
function Practice({
  vault,
  name,
  cards,
  keys,
  onBack,
  onClose,
  onSource,
}: Session & { name: string; cards: Flashcard[] }) {
  const [order, setOrder] = useState(() => shuffle(cards));
  const [at, setAt] = useState(0);
  const [shown, setShown] = useState(false);
  const card = order[at];

  const next = () => {
    // Another round, from the cards this one had.
    if (at + 1 >= order.length) setOrder(old => [...old, ...shuffle([...new Set(old)], old.at(-1))]);
    setAt(at + 1);
    setShown(false);
  };
  const back = () => {
    if (!at) return;
    setAt(at - 1);
    setShown(false);
  };
  const forward = () => (shown ? next() : setShown(true));
  keys.current = e => {
    if (!card || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowRight') next();
    if (e.key === 'ArrowLeft') back();
    if (e.key === ' ' && !e.repeat && !onButton(e)) {
      e.preventDefault();
      forward();
    }
  };
  if (!card) return null;
  return (
    <>
      <div className="bar">
        <button type="button" className="text-button" onClick={onBack}>
          Topics
        </button>
        <span className="grow">{name}, practice</span>
        <CloseButton label="Close practice" onClick={onClose} />
      </div>
      <div className="face">
        <Face {...{ vault, card, shown, onSource }} />
      </div>
      <footer>
        <button type="button" className="secondary step" disabled={!at} onClick={back}>
          Back <kbd>←</kbd>
        </button>
        <button type="button" className="primary wide" onClick={forward}>
          {shown ? 'Next card' : 'Show answer'} <kbd>Space</kbd>
        </button>
      </footer>
    </>
  );
}
