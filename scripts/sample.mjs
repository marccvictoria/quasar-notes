// Fills a vault with sample notes, Library items and review history, and takes them out again.
//   npm run sample -- add <vault>
//   npm run sample -- remove <vault> [--all]
// Every ID it writes starts with "sample-", so removing never touches the user's own rows.

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

// node:sqlite still prints a warning that it may change. It isn't useful here.
process.removeAllListeners('warning');
const { DatabaseSync } = await import('node:sqlite');

/** The database layout this script knows. */
const SCHEMA = 5;
const notes = join(import.meta.dirname, 'sample');

class Problem extends Error {}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** The same numbers every time, so every run gives the same history. */
function dice(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** A local time some days from today. */
function at(days, hour, minute = 0) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(hour, minute, 0, 0);
  return date;
}

const dayOf = date =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');

// Files

function pdf(pages) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap(({ title, lines, bars }, i) => {
      const drawing = Array.from({ length: bars }, (_, k) => {
        const width = 400 / bars;
        const x = (k + 0.5) / bars;
        return `${60 + k * width} 120 ${width - 2} ${20 + 240 * x * x} re f`;
      });
      const body = [
        `BT /F1 26 Tf 60 710 Td (${title}) Tj ET`,
        ...lines.map((line, k) => `BT /F1 14 Tf 60 ${665 - k * 26} Td (${line}) Tj ET`),
        '0.85 0.55 0.25 rg',
        ...drawing,
      ].join('\n');
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
        `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
      ];
    }),
  ];
  let out = '%PDF-1.4\n';
  const starts = objects.map((body, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return start;
  });
  const table = out.length;
  const rows = starts.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}`;
  return Buffer.from(
    `${out}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF`,
    'latin1',
  );
}

function png(width, height, pixel) {
  const crc = bytes => {
    let c = ~0;
    for (const b of bytes) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rows.set(pixel(x, y), y * (1 + width * 3) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function sky() {
  const [width, height] = [960, 600];
  const roll = dice(7);
  const stars = Array.from({ length: 220 }, () => [roll() * width, roll() * height, 0.5 + roll() * 1.3]);
  // One bright object with a wide glow, among small stars.
  stars.push([620, 250, 14]);
  const light = new Float32Array(width * height);
  for (const [sx, sy, size] of stars) {
    const reach = Math.ceil(size * 12);
    for (let y = Math.max(0, Math.floor(sy - reach)); y < Math.min(height, sy + reach); y++)
      for (let x = Math.max(0, Math.floor(sx - reach)); x < Math.min(width, sx + reach); x++)
        light[y * width + x] += Math.exp(-Math.hypot(x - sx, y - sy) / size);
  }
  return png(width, height, (x, y) => {
    const glow = Math.min(1, light[y * width + x]);
    return [14, 15, 30].map((dark, i) => Math.round(dark + (y / height) * 14 + glow * ([241, 226, 196][i] - 14)));
  });
}

/** A few soft notes: a recording without anyone's voice in it. */
function tune() {
  const rate = 16000;
  const melody = [262, 330, 392, 523, 392, 440, 349, 330, 294, 262];
  const length = 0.6;
  const data = Buffer.alloc(Math.round(melody.length * length * rate) * 2);
  for (let i = 0; i < data.length / 2; i++) {
    const t = i / rate;
    const into = t % length;
    const tone = melody[Math.min(melody.length - 1, Math.floor(t / length))];
    const volume = Math.min(1, into * 60) * Math.exp(-into * 5) * 11000;
    data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * tone * t) * volume), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  const peaks = Array.from({ length: 60 }, (_, i) => {
    const into = ((i / 60) * melody.length * length) % length;
    return Math.max(0.08, Number(Math.exp(-into * 5).toFixed(2)));
  });
  return { bytes: Buffer.concat([head, data]), seconds: melody.length * length, peaks };
}

const daily = [
  'Read about [[Redshift]]. The formula is simple, the distances are not.\n\n- [x] Review cards\n- [x] Read one section\n- [ ] Write to the study group\n',
  'Got stuck on [[Riemann sums]] until I moved the slider myself. Midpoints are the trick.\n\n- [x] Review cards\n- [ ] Try [[Midterm practice]] again\n',
  'Three out of four in [[Midterm practice]]. I mixed up the last one, see [[Limits]].\n\n- [x] Review cards\n- [x] [[Chain rule]] by hand\n',
];

/** Path in the vault, contents, and when it was last changed. */
function files(recording) {
  const roll = dice(3);
  const list = readdirSync(notes, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name))
    .sort()
    .map(file => ({
      path: relative(notes, file),
      bytes: readFileSync(file),
      changed: at(-Math.floor(roll() * 40), 9 + Math.floor(roll() * 10)),
    }));
  daily.forEach((text, i) => {
    list.push({
      path: `Daily/${dayOf(at(-i, 12))}.md`,
      bytes: Buffer.from(`---\nstage: daily\n---\n${text}`),
      changed: at(-i, 8),
    });
  });
  const pages = [
    {
      title: 'Areas under curves',
      lines: [
        'Cut the area into rectangles and add them up.',
        'Thinner rectangles give a better estimate.',
        'With eight, the area under x squared is already close.',
      ],
      bars: 8,
    },
    {
      title: 'The same area, thinner slices',
      lines: ['With forty rectangles the steps are hard to see.', 'The limit is the integral.'],
      bars: 40,
    },
  ];
  list.push(
    { path: 'Library/Sample handout.pdf', bytes: pdf(pages), changed: at(-20, 10) },
    { path: 'Library/Sample sky.png', bytes: sky(), changed: at(-9, 21) },
    { path: 'Library/Sample recording.wav', bytes: recording.bytes, changed: at(-4, 17) },
  );
  return list;
}

// History

/** Reviews over the last months. Only close to what FSRS would say: the next real review corrects it. */
function history(ids) {
  const roll = dice(11);
  const cards = new Map();
  const log = [];
  // The last few stay new, as if just written.
  const waiting = ids.slice(0, -4);
  const bySoonest = () => [...cards.values()].sort((a, b) => a.due - b.due);
  for (let day = -110; day < 0; day++) {
    // Some days off, except in the last two weeks, so there's a streak.
    if (day < -14 && roll() < 0.3) continue;
    // Short days and long ones. A long day also takes cards that aren't due yet.
    const today = bySoonest().slice(0, 1 + Math.floor(roll() ** 2 * 11));
    if (waiting.length > 0 && roll() < 0.35) {
      const card = { id: waiting.shift(), stability: 0, difficulty: 5, due: day, last: day, reps: 0, lapses: 0 };
      cards.set(card.id, card);
      today.push(card);
    }
    today.forEach((card, i) => {
      const chance = roll();
      const rating = chance < 0.1 ? 1 : chance < 0.25 ? 2 : chance < 0.88 ? 3 : 4;
      // An early review adds less.
      const waited = Math.min(1, (day - card.last) / Math.max(1, card.stability));
      const grows = rating === 1 ? 0.3 : 1 + [0.3, 1.1, 1.8][rating - 2] * waited;
      if (card.reps > 0 && rating === 1) card.lapses++;
      card.stability = card.reps === 0 ? [0.4, 1.2, 2.5, 6][rating - 1] : Math.max(0.5, card.stability * grows);
      card.difficulty = Math.min(9, Math.max(2, card.difficulty + [1, 0.4, -0.1, -0.6][rating - 1]));
      card.reps++;
      card.last = day;
      card.time = at(day, 19, i).getTime();
      card.due = day + Math.max(1, Math.round(card.stability));
      log.push({ id: card.id, time: card.time, day: dayOf(at(day, 19)), rating });
    });
  }
  // Something to review today: the cards that waited longest.
  const longest = [...cards.values()].sort((a, b) => a.last - b.last).slice(0, 7);
  longest.forEach((card, i) => {
    card.due = Math.min(card.due, Math.max(card.last + 1, -(i % 3)));
    card.stability = Math.max(1, card.due - card.last);
  });
  return { cards: [...cards.values()], log };
}

function fill(db, written, recording) {
  // Restoring an older copy of the history can bring samples back after they were removed.
  clear(db);
  const text = written.filter(file => file.path.endsWith('.md')).map(file => file.bytes.toString());
  const ids = text.flatMap(note => [...note.matchAll(/```quasar-card\nid: (sample-\S+)/g)].map(found => found[1]));
  const { cards, log } = history(ids);
  const card = db.prepare(
    'INSERT INTO cards (id, stability, difficulty, due_at, last_review_at, reps, lapses) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const c of cards) card.run(c.id, c.stability, c.difficulty, at(c.due, 12).getTime(), c.time, c.reps, c.lapses);
  const review = db.prepare('INSERT INTO review_log (card_id, reviewed_at, local_day, rating) VALUES (?, ?, ?, ?)');
  for (const r of log) review.run(r.id, r.time, r.day, r.rating);

  const test = 'Calculus/Midterm practice.md';
  if (written.some(file => file.path === test)) {
    const right = [0, 2, 1, 1];
    const attempts = [
      [-16, [0, 0, 1, 0]],
      [-8, [0, 2, 2, 1]],
      [-2, [0, 2, 1, 0]],
    ];
    for (const [day, picked] of attempts) {
      const correct = picked.filter((pick, i) => pick === right[i]).length;
      const { lastInsertRowid } = db
        .prepare('INSERT INTO test_attempts (note_path, finished_at, correct, total) VALUES (?, ?, ?, ?)')
        .run(test, at(day, 18).getTime(), correct, picked.length);
      const answer = db.prepare('INSERT INTO test_answers (attempt, question_id, picked, correct) VALUES (?, ?, ?, ?)');
      picked.forEach((pick, i) => {
        answer.run(lastInsertRowid, `sample-q${i + 1}`, pick, pick === right[i] ? 1 : 0);
      });
    }
  }

  const items = [
    {
      id: 'sample-video',
      kind: 'video',
      title: 'The essence of calculus',
      by: '3Blue1Brown',
      topic: 'Calculus',
      note: 'Watch before the chapter on integrals.',
      url: 'https://www.youtube.com/watch?v=WUvTyaaNkzM',
      pinned: 1,
      day: -24,
    },
    {
      id: 'sample-book',
      kind: 'book',
      title: 'Calculus',
      by: 'Michael Spivak',
      topic: 'Calculus',
      note: 'The exercises are the point.',
      tint: 'blue',
      day: -30,
    },
    {
      id: 'sample-article',
      kind: 'article',
      title: '3C 273: A Star-Like Object with Large Red-Shift',
      by: 'Maarten Schmidt, Nature, 1963',
      topic: 'Astronomy',
      note: 'One page, and it changed the field.',
      url: 'https://doi.org/10.1038/1971040a0',
      tint: 'violet',
      day: -11,
    },
    {
      id: 'sample-pdf',
      kind: 'pdf',
      title: 'Areas under curves',
      topic: 'Calculus',
      file: 'Library/Sample handout.pdf',
      day: -20,
    },
    {
      id: 'sample-image',
      kind: 'image',
      title: 'A quasar among stars',
      topic: 'Astronomy',
      note: 'A quasar can outshine all the stars in its galaxy put together.',
      file: 'Library/Sample sky.png',
      day: -9,
    },
    {
      id: 'sample-recording',
      kind: 'recording',
      title: 'Ten notes',
      file: 'Library/Sample recording.wav',
      seconds: recording.seconds,
      peaks: JSON.stringify(recording.peaks),
      tint: 'green',
      day: -4,
    },
  ];
  const add = db.prepare(
    `INSERT INTO library_items
       (id, kind, title, by_line, topic, note, url, file_path, file_hash, seconds, peaks, tint, pinned, added_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const item of items) {
    const file = written.find(one => one.path === item.file);
    if (item.file && !file) continue;
    add.run(
      item.id,
      item.kind,
      item.title,
      item.by ?? '',
      item.topic ?? null,
      item.note ?? '',
      item.url ?? null,
      item.file ?? null,
      file ? sha256(file.bytes) : null,
      item.seconds ?? null,
      item.peaks ?? null,
      item.tint ?? 'none',
      item.pinned ?? 0,
      at(item.day, 15).getTime(),
    );
  }
  return { cards: cards.length, reviews: log.length, items: items.length };
}

function clear(db) {
  // Attempts have no ID of their own to mark, so they're found by their questions. Their answers
  // go with them.
  db.exec(`
    DELETE FROM test_attempts
      WHERE id IN (SELECT attempt FROM test_answers WHERE question_id GLOB 'sample-*');
    DELETE FROM review_log WHERE card_id GLOB 'sample-*';
    DELETE FROM cards WHERE id GLOB 'sample-*';
    DELETE FROM library_items WHERE id GLOB 'sample-*';
    DELETE FROM reading WHERE item_id GLOB 'sample-*';
  `);
}

// The vault

function open(given) {
  if (!given) throw new Problem('Which vault? For example: npm run sample -- add ~/Documents/Notes');
  const folder = resolve(given);
  if (!existsSync(join(folder, '.quasar/vault.json')))
    throw new Problem(
      `${folder} isn't a Quasar vault yet. Open the folder in Quasar once, close Quasar, then try again.`,
    );
  const vault = realpathSync(folder);
  const { id } = JSON.parse(readFileSync(join(vault, '.quasar/vault.json'), 'utf8'));
  if (!/^[\w-]+$/.test(id)) throw new Problem("The vault's ID in .quasar/vault.json isn't readable.");
  const data =
    process.env.QUASAR_DATA ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'app.quasar.notes');
  const database = join(data, 'vaults', id, 'user.db');
  if (!existsSync(database))
    throw new Problem(
      'This vault has no database on this computer. Open it in Quasar once, close Quasar, then try again.',
    );
  if (isOpen(realpathSync(database))) throw new Problem('Quasar has this vault open. Close it, then try again.');
  return { vault, database, list: join(vault, '.quasar/sample.json'), copy: join(vault, '.quasar/before-sample.db') };
}

/** Whether a program has the file open. Changing the database under Quasar could lose what it's saving. */
function isOpen(file) {
  if (!existsSync('/proc/self/fd')) throw new Problem('This script only runs on Linux.');
  for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`))
        if (readlinkSync(`/proc/${pid}/fd/${fd}`).startsWith(file)) return true;
    } catch {
      // The program ended, or belongs to someone else.
    }
  }
  return false;
}

/** Runs the work on the database as one step: all of it happens, or nothing does. */
function change(database, work) {
  const db = new DatabaseSync(database, { enableForeignKeyConstraints: true });
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version !== SCHEMA)
      throw new Problem(
        `This script knows database version ${SCHEMA}, and the vault has ${version}. Update the script.`,
      );
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

function add({ vault, database, list, copy }) {
  if (existsSync(list)) throw new Problem('The samples are already in this vault. Remove them first.');
  const recording = tune();
  const all = files(recording);
  const skipped = all.filter(file => existsSync(join(vault, file.path)));
  const fresh = all.filter(file => !skipped.includes(file));
  const folders = [...new Set(fresh.map(file => dirname(file.path)))].filter(name => !existsSync(join(vault, name)));

  // Also checks the version, before anything is written.
  change(database, () => {});
  rmSync(copy, { force: true });
  const db = new DatabaseSync(database);
  db.prepare('VACUUM INTO ?').run(copy);
  db.close();

  // The list comes first, so "remove" can clean up even if this stops halfway.
  const entries = fresh.map(file => ({ path: file.path, hash: sha256(file.bytes) }));
  writeFileSync(list, `${JSON.stringify({ folders, files: entries }, null, 2)}\n`);
  for (const file of fresh) {
    const path = join(vault, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes, { flag: 'wx' });
    utimesSync(path, file.changed, file.changed);
  }
  const count = change(database, db => fill(db, fresh, recording));

  console.log(
    `Added ${fresh.length} files, ${count.items} Library items and ${count.reviews} reviews of ${count.cards} cards.`,
  );
  if (skipped.length > 0)
    console.log(`Left alone, because you already have them:\n${skipped.map(file => `  ${file.path}`).join('\n')}`);
  console.log('Open Quasar to look around. "npm run sample -- remove <vault>" takes it all out again.');
}

function remove({ vault, database, list, copy }, everything) {
  if (!existsSync(list)) throw new Problem('There are no samples in this vault.');
  const { folders, files: entries } = JSON.parse(readFileSync(list, 'utf8'));
  change(database, clear);

  const [kept, gone] = [[], []];
  let removed = 0;
  for (const entry of entries) {
    const path = resolve(vault, entry.path);
    if (!path.startsWith(`${vault}/`)) continue;
    if (!existsSync(path)) gone.push(entry);
    else if (everything || sha256(readFileSync(path)) === entry.hash) {
      rmSync(path);
      removed++;
    } else kept.push(entry);
  }
  for (const name of folders) {
    const folder = resolve(vault, name);
    if (folder.startsWith(`${vault}/`) && existsSync(folder) && statSync(folder).isDirectory())
      if (readdirSync(folder).length === 0) rmdirSync(folder);
  }

  console.log(`Removed ${removed} files, the sample Library items and the sample reviews.`);
  const names = some => some.map(entry => `  ${entry.path}`).join('\n');
  if (gone.length > 0) console.log(`No longer where they were, so moved, renamed or deleted by you:\n${names(gone)}`);
  if (kept.length > 0) {
    writeFileSync(list, `${JSON.stringify({ folders, files: kept }, null, 2)}\n`);
    console.log(`Kept, because you changed them. Add --all to remove these too:\n${names(kept)}`);
  } else rmSync(list);
  rmSync(copy, { force: true });
}

const [action, ...rest] = process.argv.slice(2);
const everything = rest.includes('--all');
const given = rest.find(word => !word.startsWith('--'));
try {
  if (action === 'add') add(open(given));
  else if (action === 'remove') remove(open(given), everything);
  else throw new Problem('Use: npm run sample -- add <vault>, or npm run sample -- remove <vault> [--all]');
} catch (error) {
  if (!(error instanceof Problem)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
