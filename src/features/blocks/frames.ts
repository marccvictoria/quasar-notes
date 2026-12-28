/** What all running blocks share: the theme they get and how many may run at once. */

const colors = [
  'bg',
  'ink',
  'ink-2',
  'line',
  'fill',
  'fill-2',
  'raised',
  'accent',
  'accent-ink',
  'on-accent',
  'good',
  'bad',
];

/** The app's colors as CSS for a block's page. */
export function themeCss(): string {
  const root = getComputedStyle(document.documentElement);
  const values = colors.map(name => `--${name}: ${root.getPropertyValue(`--${name}`).trim()};`);
  return `:root { color-scheme: ${document.documentElement.dataset.theme ?? 'light'}; ${values.join(' ')} }`;
}

const themed = new Set<() => void>();
let observer: MutationObserver | null = null;
/** Calls back when the theme or the accent color changes. Returns a function that stops it. */
export function onTheme(listener: () => void) {
  themed.add(listener);
  if (!observer) {
    observer = new MutationObserver(() => {
      for (const tell of themed) tell();
    });
    observer.observe(document.documentElement, { attributeFilter: ['data-theme', 'data-family', 'style'] });
  }
  return () => {
    themed.delete(listener);
    if (themed.size) return;
    observer?.disconnect();
    observer = null;
  };
}

/** WebKit gives up on the oldest 3D scenes at about 16, and every frame takes memory. */
const MOST = 12;

export interface Running {
  /** Whether the user can see the block, or nearly. */
  near: () => boolean;
  unload: () => void;
}
/** Oldest first. */
const running = new Set<Running>();

/** Counts a block that starts. Past the limit, the oldest one out of sight makes room. */
export function addRunning(block: Running) {
  running.add(block);
  if (running.size > MOST) [...running].find(other => other !== block && !other.near())?.unload();
  return () => {
    running.delete(block);
  };
}
