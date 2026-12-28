// The module blocks import as 'quasar': plot, slider and print for quick figures.
// figure() runs its function again whenever one of its sliders moves.
export function figure(draw, place = document.body) {
  const root = document.createElement('div');
  const chart = document.createElement('div');
  const controls = document.createElement('div');
  const lines = document.createElement('dl');
  controls.style.cssText =
    'display:flex;flex-wrap:wrap;gap:8px 28px;align-items:center;font-size:.875rem;margin-top:8px';
  lines.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px 20px;margin:0';
  root.append(chart, controls);
  place.append(root);
  const sliders = new Map();

  const slider = (label, { min = 0, max = 100, step = 1, value = min } = {}) => {
    let s = sliders.get(label);
    if (!s) {
      const row = document.createElement('label');
      row.style.cssText = 'flex:1 1 240px;display:flex;align-items:center;gap:10px';
      const name = document.createElement('span');
      name.textContent = label;
      const input = Object.assign(document.createElement('input'), { type: 'range', min, max, step, value });
      input.style.flex = '1';
      const shown = document.createElement('output');
      input.oninput = run;
      row.append(name, input, shown);
      controls.append(row);
      s = { input, shown };
      sliders.set(label, s);
    }
    s.shown.textContent = s.input.value;
    return s.input.valueAsNumber;
  };

  const plot = (f, { from = 0, to = 1, bars = [], dots = [] } = {}) => {
    const W = 640,
      H = 260,
      L = 44,
      R = 10,
      T = 12,
      B = 26;
    const points = Array.from({ length: 121 }, (_, i) => {
      const x = from + ((to - from) * i) / 120;
      return [x, Number(f(x))];
    });
    const ys = [0, ...points.map(p => p[1]), ...bars.map(b => b.height), ...dots.map(d => d[1])].filter(
      Number.isFinite,
    );
    const low = Math.min(...ys),
      span = Math.max(...ys) - low || 1;
    const x = v => L + ((v - from) / (to - from)) * (W - L - R),
      y = v => H - B - ((v - low) / span) * (H - T - B);
    const label = v => String(+v.toFixed(2));
    const ticks = [0, 1, 2, 3];
    const path = points
      .map(([a, b], i) =>
        Number.isFinite(b)
          ? `${i && Number.isFinite(points[i - 1][1]) ? 'L' : 'M'}${x(a).toFixed(1)} ${y(b).toFixed(1)}`
          : '',
      )
      .join('');
    chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Plot from ${label(from)} to ${label(to)}" font-size="12" fill="var(--ink-2)">
      ${ticks
        .map(i => {
          const v = low + (span * i) / 3;
          return `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${label(v)}</text>`;
        })
        .join('')}
      ${ticks
        .map(i => {
          const v = from + ((to - from) * i) / 3;
          return `<text x="${x(v)}" y="${H - 6}" text-anchor="${i === 3 ? 'end' : 'middle'}">${label(v)}</text>`;
        })
        .join('')}
      ${bars.map(b => `<rect x="${x(b.x)}" width="${Math.max(0.5, x(b.x + b.width) - x(b.x) - (bars.length > 30 ? 0.5 : 1.5))}" y="${Math.min(y(0), y(b.height))}" height="${Math.abs(y(b.height) - y(0))}" fill="var(--accent)" fill-opacity=".35"/>`).join('')}
      <path d="${path}" fill="none" stroke="var(--ink)" stroke-width="2" stroke-linejoin="round"/>
      ${dots.map(d => `<circle cx="${x(d[0])}" cy="${y(d[1])}" r="5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>`).join('')}</svg>`;
  };

  const print = (name, ...values) => {
    const row = document.createElement('div'),
      dt = document.createElement('dt'),
      dd = document.createElement('dd');
    dt.textContent = name;
    dt.style.cssText = 'color:var(--ink-2);font-size:.75rem';
    dd.textContent = values.join(' ');
    dd.style.cssText = 'margin:0;font-weight:600;font-variant-numeric:tabular-nums';
    row.append(dt, dd);
    lines.append(row);
  };

  async function run() {
    lines.replaceChildren();
    await draw({ plot, slider, print });
    // Moving a slider back to a value that works also takes the error away.
    parent.postMessage({ quasar: true, type: 'fine' }, '*');
    if (lines.children.length) controls.append(lines);
  }
  return run();
}
