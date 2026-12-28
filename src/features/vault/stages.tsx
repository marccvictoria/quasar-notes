import { type CSSProperties, createContext, use } from 'react';
import type { Note, Preferences, StageColors } from '../../ipc';
import { Icon } from '../../ui/Icon';
import type { Swatch } from '../../ui/Swatches';
import { isStage } from './model';

export const stageSwatches: Swatch[] = [
  { name: 'Coral', hex: '#e5604d' },
  { name: 'Ochre', hex: '#b98900' },
  { name: 'Green', hex: '#2e9e5b' },
  { name: 'Blue', hex: '#3f8cf5' },
  { name: 'Violet', hex: '#8f6bf0' },
  { name: 'Pink', hex: '#dd4f94' },
];
export const stageDetails: { id: keyof StageColors; detail: string }[] = [
  { id: 'fleeting', detail: 'A quick thought, before you forget it' },
  { id: 'literature', detail: 'What you took from something you read or watched' },
  { id: 'permanent', detail: 'A finished idea in your own words' },
  { id: 'daily', detail: 'What happened on a day' },
];

/** The colors of the stages. Nothing while the user has them turned off. */
export const StageContext = createContext<StageColors | null>(null);
export const stageColorsOf = ({ showStages, stageColors }: Preferences) => (showStages ? stageColors : null);

function useStageColor(note: Note | undefined) {
  const colors = use(StageContext);
  const stage = stageDetails.find(({ id }) => isStage(note?.stage, id));
  return colors && stage && !note?.isTest ? colors[stage.id] : undefined;
}

const tint = (color: string) => ({ '--tint': color }) as CSSProperties;

/** A note's icon, in the color of its stage. */
export function NoteIcon({ note }: { note: Note | undefined }) {
  const color = useStageColor(note);
  const icon = <Icon name={note?.isTest ? 'test' : 'note'} />;
  return color ? (
    <i className="tint" style={tint(color)}>
      {icon}
    </i>
  ) : (
    icon
  );
}

/** The same color as a dot, beside words that name the stage. */
export function StageDot({ note }: { note: Note }) {
  const color = useStageColor(note);
  return color ? <i className="fleck" style={{ background: color }} /> : null;
}
