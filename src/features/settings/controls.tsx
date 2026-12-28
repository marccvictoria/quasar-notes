/** On or off, with room to explain what it does. */
export function Switch({
  label,
  detail,
  on,
  onChange,
}: {
  label: string;
  detail?: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span>
        {label}
        {detail && <small>{detail}</small>}
      </span>
      <i />
    </button>
  );
}

/** A few options side by side. Arrow keys move between them, as with radio buttons. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { id: T; name: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option, i) => (
        // biome-ignore lint/a11y/useSemanticElements: radio inputs can't be styled as one control.
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={value === option.id}
          tabIndex={value === option.id ? 0 : -1}
          onClick={() => onChange(option.id)}
          onKeyDown={e => {
            const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!by) return;
            e.preventDefault();
            const at = (i + by + options.length) % options.length;
            const next = options[at];
            if (next) onChange(next.id);
            const button = e.currentTarget.parentElement?.children[at];
            if (button instanceof HTMLElement) button.focus();
          }}
        >
          {option.name}
        </button>
      ))}
    </div>
  );
}
