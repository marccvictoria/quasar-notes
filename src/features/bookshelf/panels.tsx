import { motion, useReducedMotion } from 'motion/react';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import type { Bookshelf, ThingKind } from '../../ipc';
import { Icon } from '../../ui/Icon';
import { spring } from '../../ui/motion';
import { Switch } from '../settings/controls';
import type { Tray } from './Bookcase';
import { Drawing } from './Drawing';
import { coats, type Kind, kindName, kinds, petSheet } from './pets';
import { thingKinds, thingSheet, things } from './things';

/** Floats beside the shelves without covering the page, so things can be dragged out of it. */
function Panel({
  title,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const still = useReducedMotion();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <motion.section
      className="shelf-panel floating"
      data-busy={busy || undefined}
      aria-label={title}
      initial={still ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={spring}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" className="tool small" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {children}
    </motion.section>
  );
}

export function DecoratePanel({
  dark,
  busy,
  tray,
  wasDragged,
  onAdd,
  onClose,
}: {
  dark: boolean;
  /** Something is being dragged, so the panel steps back. */
  busy: boolean;
  tray: RefObject<Tray | null>;
  wasDragged: RefObject<boolean>;
  onAdd: (kind: ThingKind) => void;
  onClose: () => void;
}) {
  return (
    <Panel title="Decorate" busy={busy} onClose={onClose}>
      <p>Drag something onto a shelf, or click to put it on top.</p>
      <div className="trinkets">
        {thingKinds.map(kind => (
          <button
            key={kind}
            type="button"
            title={things[kind].name}
            aria-label={`Add ${things[kind].name}`}
            onPointerDown={e => tray.current?.(e, kind)}
            onClick={e => {
              if (!wasDragged.current || e.detail === 0) onAdd(kind);
              wasDragged.current = false;
            }}
          >
            <Drawing sheet={thingSheet(kind, dark)} />
          </button>
        ))}
      </div>
    </Panel>
  );
}

const MOST_PETS = 6;
const NAMES = ['Mochi', 'Biscuit', 'Pip', 'Miso', 'Poppy', 'Waffle', 'Bean', 'Noodle', 'Hazel', 'Tofu', 'Olive'];

const Portrait = ({ kind, coat }: { kind: Kind; coat: number }) => (
  <Drawing className="portrait" sheet={petSheet({ kind, coat }, { pose: 'sit', t: 0, eyes: 'open' })} />
);

export function PetsPanel({
  pets,
  roam,
  change,
  onClose,
}: Pick<Bookshelf, 'pets' | 'roam'> & {
  change: (part: Partial<Bookshelf> | ((old: Bookshelf) => Partial<Bookshelf>)) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<Kind>('cat');
  const add = (coat: number) =>
    change(({ pets }) => {
      const name = NAMES.find(n => !pets.some(pet => pet.name === n)) ?? '';
      return pets.length < MOST_PETS ? { pets: [...pets, { id: crypto.randomUUID(), kind, coat, name }] } : {};
    });
  return (
    <Panel title="Pets" onClose={onClose}>
      {pets.length > 0 && (
        <ul className="pet-list">
          {pets.map(pet => (
            <li key={pet.id}>
              <Portrait kind={pet.kind} coat={pet.coat} />
              <input
                aria-label={`Name of the ${kindName[pet.kind].toLowerCase()}`}
                maxLength={16}
                value={pet.name}
                placeholder="Name"
                onChange={e => {
                  const name = e.target.value;
                  change(({ pets }) => ({ pets: pets.map(p => (p.id === pet.id ? { ...p, name } : p)) }));
                }}
              />
              <button
                type="button"
                className="tool small"
                aria-label={`Remove ${pet.name || kindName[pet.kind]}`}
                title="Remove"
                onClick={() => change(({ pets }) => ({ pets: pets.filter(p => p.id !== pet.id) }))}
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {pets.length < MOST_PETS ? (
        <>
          <h3>Add a pet</h3>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset can't be laid out like this everywhere. */}
          <div className="segmented" role="group" aria-label="Kind">
            {kinds.map(k => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
                {kindName[k]}
              </button>
            ))}
          </div>
          <div className="coats">
            {coats[kind].map((name, i) => (
              <button
                key={name}
                type="button"
                aria-label={`Add a ${name.toLowerCase()} ${kindName[kind].toLowerCase()}`}
                onClick={() => add(i)}
              >
                <Portrait kind={kind} coat={i} />
                <span>{name}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <p>Six pets fit on the shelves. Remove one to add another.</p>
      )}
      <Switch
        label="Let them roam"
        detail="When off, they sit where they are."
        on={roam}
        onChange={on =>
          // Where they stop next time is where they stay.
          change(({ pets }) => ({ roam: on, ...(on ? { pets: pets.map(({ at, ...pet }) => pet) } : {}) }))
        }
      />
    </Panel>
  );
}
