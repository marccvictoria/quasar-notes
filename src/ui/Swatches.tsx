export interface Swatch {
  name: string;
  hex: string;
}

/** A few colors to pick from, and one of the user's own. */
export function Swatches({
  label,
  colors,
  value,
  onChange,
}: {
  label: string;
  colors: Swatch[];
  value: string;
  onChange: (hex: string) => void;
}) {
  const custom = !colors.some(color => color.hex === value);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset can't be laid out in a row in every web view.
    <div className="swatches" role="group" aria-label={label}>
      {colors.map(color => (
        <button
          key={color.hex}
          type="button"
          aria-label={color.name}
          title={color.name}
          aria-pressed={color.hex === value}
          style={{ background: color.hex }}
          onClick={() => onChange(color.hex)}
        />
      ))}
      <label
        className="custom"
        title="Your own color"
        data-on={custom}
        style={custom ? { background: value } : undefined}
      >
        <input
          type="color"
          aria-label={`${label}: your own color`}
          value={value}
          onChange={e => onChange(e.target.value)}
        />
      </label>
    </div>
  );
}
