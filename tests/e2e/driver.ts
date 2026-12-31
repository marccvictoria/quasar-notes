import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

// A small WebDriver client for the real app window. tauri-driver speaks plain HTTP,
// so a few requests do the job of a large dependency.

/** There the window is Edge’s, and the app’s own addresses look different. */
export const WINDOWS = process.platform === 'win32';
/** Where new vaults go, as the welcome screen writes it. */
export const NOTES = WINDOWS ? '~\\documents\\Notes' : '~/documents/Notes';
// Files can run side by side if each run gets a port of its own. The one after it is used too.
const PORT = Number(process.env.QUASAR_E2E_PORT ?? 4444);
const SERVER = `http://127.0.0.1:${PORT}`;
// Not the folder `tauri dev` builds into, or the two would overwrite each other's app.
const APP = resolve(process.env.QUASAR_E2E_APP ?? `target/e2e/debug/quasar${WINDOWS ? '.exe' : ''}`);
/** The key the WebDriver standard uses to mark an element in JSON. */
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';

/** How the WebDriver standard writes keys that aren't characters. */
const KEYS: Record<string, string> = {
  Enter: '\uE007',
  Shift: '\uE008',
  Ctrl: '\uE009',
  Alt: '\uE00A',
  Escape: '\uE00C',
  Backspace: '\uE003',
  Left: '\uE012',
  Up: '\uE013',
  Right: '\uE014',
  Down: '\uE015',
  Delete: '\uE017',
  End: '\uE010',
  F2: '\uE032',
  Tab: '\uE004',
};

export interface Point {
  x: number;
  y: number;
}

export const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

async function call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const response = await fetch(SERVER + path, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    ...(WINDOWS ? { signal: AbortSignal.timeout(45_000) } : {}),
  }).catch(async error => {
    if (!WINDOWS) throw error;
    const page = await askPage(ABOUT);
    throw new Error(`${path}: ${error}. The page says: ${page}\n${windowsState()}`);
  });
  const { value } = (await response.json()) as { value: T & { error?: string; message?: string } };
  if (!response.ok) throw new Error(`${path}: ${value.error}: ${value.message}`);
  return value;
}

/**
 * For scripts in the page: where something is, once it stands still on the screen. Until then it has
 * no width. On a slow computer a click can otherwise land where a button was a moment ago.
 */
const STILL = `const still = async el => {
  const from = el.getBoundingClientRect();
  // Time alone says little: a busy computer may not draw anything for a while.
  for (let frame = 0; frame < 4; frame++) await new Promise(done => requestAnimationFrame(done));
  await new Promise(done => setTimeout(done, 30));
  const to = el.getBoundingClientRect();
  const [x, y] = [to.x + to.width / 2, to.y + to.height / 2];
  // Pets walk slowly enough to be clicked.
  const moved = Math.max(...['x', 'y', 'width', 'height'].map(side => Math.abs(to[side] - from[side])));
  return moved < 3 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? to : new DOMRect();
};`;

const ended = (program: ChildProcess) =>
  new Promise<void>(done => {
    if (program.exitCode !== null || program.signalCode !== null) done();
    else program.once('exit', () => done());
  });

/** Tells an app that is stuck from one whose window opened without the port the tests need. */
function windowsState() {
  const script = `
    Get-Process quasar -ErrorAction SilentlyContinue | Format-List Id, StartTime, Responding, MainWindowHandle, MainWindowTitle
    Get-NetTCPConnection -LocalPort ${PORT + 1} -ErrorAction SilentlyContinue | Format-Table State, OwningProcess -AutoSize
    Get-CimInstance Win32_Process -Filter "Name='quasar.exe' OR Name='msedgewebview2.exe'" |
      ForEach-Object { "$($_.ProcessId) from $($_.ParentProcessId) at $($_.CreationDate.ToString('HH:mm:ss.fff')) $($_.CommandLine)" }`;
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 60_000 });
  } catch (error) {
    return `could not look: ${error}`;
  }
}

const ABOUT = `(async () => JSON.stringify({
  state: document.readyState, now: Math.round(performance.now()), root: document.getElementById('root')?.innerHTML.slice(0, 200),
  tauri: typeof window.__TAURI_INTERNALS__, frames: [...document.querySelectorAll('iframe')].map(f => f.id + ' ' + f.src.slice(0, 60)),
  sheets: [...document.querySelectorAll('link')].map(l => l.href + ' ' + !!l.sheet),
  got: performance.getEntriesByType('resource').map(e => [e.name.slice(-50), Math.round(e.startTime), Math.round(e.responseStart), Math.round(e.responseEnd), e.responseStatus]),
  again: await Promise.all([...document.querySelectorAll('script[src], link[href]')].map(e => Promise.race([
    fetch(e.src || e.href, { cache: 'no-store' }).then(async r => r.status + ' ' + (await r.text()).length, String), new Promise(d => setTimeout(d, 4000, 'nothing'))]))),
}))()`;

const READY = `document.readyState === 'complete' && !!document.getElementById('root')?.innerText`;

/** Asks the page itself, without the driver. Tells a frozen page from a driver that lost it. */
async function askPage(script: string): Promise<string> {
  const pages = await fetch(`http://127.0.0.1:${PORT + 1}/json`).then(
    r => r.json() as Promise<{ type: string; url: string; webSocketDebuggerUrl: string }[]>,
    () => [],
  );
  const page = pages.find(page => page.type === 'page' && page.url.startsWith('http://tauri.localhost'));
  if (!page) return 'no page';
  return new Promise(done => {
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    const end = (answer: string) => {
      clearTimeout(timer);
      socket.close();
      done(answer);
    };
    const timer = setTimeout(() => end('no answer'), 12_000);
    socket.onerror = () => end('no connection');
    socket.onopen = () =>
      socket.send(
        JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: script, awaitPromise: true } }),
      );
    socket.onmessage = ({ data }) => {
      const { id, result } = JSON.parse(String(data)) as { id?: number; result?: { result?: { value?: unknown } } };
      if (id === 1) end(String(result?.result?.value));
    };
  });
}

/** The Edge the last test used. */
let lastEdge = '';
/** Each Edge that starts has an address of its own. */
const edge = () =>
  fetch(`http://127.0.0.1:${PORT + 1}/json/version`).then(
    async r => ((await r.json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl,
    () => '',
  );

/** Waits until Edge shows the app's page. The Edge of the last window may still answer while it ends. */
async function windowOpen() {
  for (let tries = 0; ; tries++) {
    const now = await edge();
    const pages = await fetch(`http://127.0.0.1:${PORT + 1}/json`).then(
      r => r.json() as Promise<{ type: string; url: string }[]>,
      () => [],
    );
    // Edge's driver stops frames that are just opening, and may forget to let them go on. Tauri's
    // own frame is one of them, and without it the app waits for good.
    const shown = (await askPage(READY)) === 'true';
    if (shown && now && now !== lastEdge && now === (await edge())) {
      lastEdge = now;
      return;
    }
    if (tries > 150)
      throw new Error(
        `the window did not open: ${await askPage(ABOUT)} ${now} after ${lastEdge} ${JSON.stringify(pages)}\n${windowsState()}`,
      );
    await sleep(200);
  }
}

async function startDriver(env: NodeJS.ProcessEnv): Promise<ChildProcess> {
  const driver = WINDOWS
    ? spawn('msedgedriver', [`--port=${PORT}`], { stdio: 'ignore', env })
    : spawn('tauri-driver', ['--port', String(PORT), '--native-port', String(PORT + 1)], { stdio: 'ignore', env });
  let failure: Error | null = null;
  driver.once('error', error => {
    failure = error;
  });
  for (let tries = 0; ; tries++) {
    if (failure) throw failure;
    const answers = await fetch(`${SERVER}/status`).then(
      r => r.ok,
      () => false,
    );
    if (answers) return driver;
    if (tries > 50) throw new Error('the driver did not start');
    await sleep(100);
  }
}

/**
 * Start `tauri-driver` and open the app. Needs `cargo install tauri-driver` and WebKitWebDriver,
 * or msedgedriver on Windows.
 * `given` is the folder for the app’s settings, history and cache. Without one, a temporary folder is used, never the user’s.
 */
export async function openApp(given?: string) {
  const home = given ?? mkdtempSync(join(tmpdir(), 'quasar-e2e-'));
  const env = {
    ...process.env,
    QUASAR_E2E_HOME: home,
    // cargo installs tauri-driver here, which is often missing from the PATH.
    PATH: [process.env.PATH, join(homedir(), '.cargo/bin')].join(delimiter),
  };
  // Edge's driver can't start the app as administrator, so there it joins an app that runs.
  const own = WINDOWS
    ? spawn(APP, [], { stdio: 'inherit', env: { ...env, QUASAR_E2E_DEBUG_PORT: String(PORT + 1) } })
    : null;
  let driver = await startDriver(env);
  if (WINDOWS) await windowOpen();
  const connect = () =>
    call<{ sessionId: string }>('POST', '/session', {
      capabilities: {
        alwaysMatch: WINDOWS
          ? { browserName: 'webview2', 'ms:edgeOptions': { debuggerAddress: `127.0.0.1:${PORT + 1}` } }
          : { browserName: 'wry', 'tauri:options': { application: APP } },
      },
    });
  const { sessionId } = await connect().catch(async error => {
    if (!WINDOWS) throw error;
    // The page was there a moment ago, and Edge's driver now and then can't reach it.
    console.warn(`Edge's driver starts again: ${error}`);
    const gone = ended(driver);
    driver.kill();
    await gone;
    driver = await startDriver(env);
    return connect();
  });
  const at = `/session/${sessionId}`;
  await call('POST', `${at}/timeouts`, { script: 30_000 });

  return {
    /** Runs an async function body in the current frame and returns its result. It can use `still`. */
    run: <T>(body: string, ...args: unknown[]) =>
      call<T>('POST', `${at}/execute/async`, {
        script: `const done = arguments[arguments.length - 1], args = [...arguments].slice(0, -1);
          ${STILL}
          (async () => { ${body} })().then(done, e => done('threw ' + e));`,
        args,
      }),
    async enterFrame(selector: string) {
      const element = await call<Record<string, string>>('POST', `${at}/element`, {
        using: 'css selector',
        value: selector,
      });
      await call('POST', `${at}/frame`, { id: { [ELEMENT]: element[ELEMENT] } });
    },
    /** Real mouse input. Points are in page pixels. `button` 0 is left, 1 middle, 2 right. */
    /** `held` runs before the button is let go. */
    async mouse(path: Point[], button = 0, held?: () => Promise<unknown>) {
      const [from, ...rest] = path;
      if (!from) return;
      const move = (p: Point, duration: number) => ({
        type: 'pointerMove',
        duration,
        x: Math.round(p.x),
        y: Math.round(p.y),
      });
      const act = (...actions: unknown[]) =>
        call('POST', `${at}/actions`, {
          actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }],
        });
      const drag = [
        move(from, 0),
        { type: 'pointerDown', button },
        ...rest.flatMap(p => [move(p, 60), { type: 'pause', duration: 40 }]),
      ];
      const up = { type: 'pointerUp', button };
      if (!held) return void (await act(...drag, up));
      await act(...drag);
      try {
        await held();
      } finally {
        await act(up);
      }
    },
    /** Real key presses. Modifiers are held while the last key is pressed. */
    async keys(...keys: string[]) {
      // Without Shift, the driver sometimes types a capital as a small letter.
      const held = keys.length === 1 && /^[A-Z]$/.test(keys[0] ?? '') ? ['Shift', ...keys] : keys;
      const codes = held.map(key => KEYS[key] ?? key);
      await call('POST', `${at}/actions`, {
        actions: [
          {
            type: 'key',
            id: 'keyboard',
            actions: [
              ...codes.map(value => ({ type: 'keyDown', value })),
              ...codes.toReversed().map(value => ({ type: 'keyUp', value })),
            ],
          },
        ],
      });
    },
    /** Holds a key down while something else happens, such as a click. */
    async holding(key: string, act: () => Promise<unknown>) {
      const press = (type: 'keyDown' | 'keyUp') =>
        call('POST', `${at}/actions`, {
          actions: [{ type: 'key', id: 'keyboard', actions: [{ type, value: KEYS[key] ?? key }] }],
        });
      await press('keyDown');
      try {
        await act();
      } finally {
        await press('keyUp');
      }
    },
    leaveFrame: () => call('POST', `${at}/frame`, { id: null }),
    screenshot: () => call<string>('GET', `${at}/screenshot`),
    async close() {
      try {
        await call('DELETE', at);
      } finally {
        // The next app uses the same ports, so both have to be gone.
        const ends = [driver, ...(own ? [own] : [])].map(ended);
        driver.kill();
        if (own?.pid && own.exitCode === null) {
          // With everything it started. It may have closed by itself a moment ago.
          try {
            execFileSync('taskkill', ['/F', '/T', '/PID', String(own.pid)], { stdio: 'ignore' });
          } catch {}
        }
        await Promise.race([Promise.all(ends), sleep(10_000)]);
        // Windows keeps files locked for a moment after a program ends.
        if (!given) rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
  };
}

export type App = Awaited<ReturnType<typeof openApp>>;
