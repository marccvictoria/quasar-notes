import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import './gate';
import { localTime } from '../lib/time';
import type { About } from './generated/About';
import type { AddedFiles } from './generated/AddedFiles';
import type { Answer } from './generated/Answer';
import type { Attached } from './generated/Attached';
import type { AttachedFiles } from './generated/AttachedFiles';
import type { Attempt } from './generated/Attempt';
import type { Backups } from './generated/Backups';
import type { Block } from './generated/Block';
import type { Bookshelf } from './generated/Bookshelf';
import type { ClashChoice } from './generated/ClashChoice';
import type { CommandError } from './generated/CommandError';
import type { DueCard } from './generated/DueCard';
import type { ExportResult } from './generated/ExportResult';
import type { ExportSize } from './generated/ExportSize';
import type { Flashcard } from './generated/Flashcard';
import type { HistoryChoice } from './generated/HistoryChoice';
import type { Hit } from './generated/Hit';
import type { ImportFrom } from './generated/ImportFrom';
import type { ImportResult } from './generated/ImportResult';
import type { ImportView } from './generated/ImportView';
import type { Item } from './generated/Item';
import type { ItemLink } from './generated/ItemLink';
import type { Keep } from './generated/Keep';
import type { LastCheck } from './generated/LastCheck';
import type { LibraryItem } from './generated/LibraryItem';
import type { MoveResult } from './generated/MoveResult';
import type { NoteContent } from './generated/NoteContent';
import type { OpenResult } from './generated/OpenResult';
import type { Picture } from './generated/Picture';
import type { Place } from './generated/Place';
import type { Preferences } from './generated/Preferences';
import type { Progress } from './generated/Progress';
import type { Reading } from './generated/Reading';
import type { ReleaseNotes } from './generated/ReleaseNotes';
import type { Reviews } from './generated/Reviews';
import type { Session } from './generated/Session';
import type { SkyOptions } from './generated/SkyOptions';
import type { SoundFormat } from './generated/SoundFormat';
import type { Split } from './generated/Split';
import type { StageColors } from './generated/StageColors';
import type { Standing } from './generated/Standing';
import type { Start } from './generated/Start';
import type { TestAnswer } from './generated/TestAnswer';
import type { TransferProgress } from './generated/TransferProgress';
import type { TrashItem } from './generated/TrashItem';
import type { UpdateProgress } from './generated/UpdateProgress';
import type { VaultView } from './generated/VaultView';
import type { VideoDetails } from './generated/VideoDetails';

/** The only place the interface talks to native code. `cargo test` generates the types. */

export { listenToFrame } from './gate';
export type { GroupColor } from './generated/GroupColor';
export type { Left } from './generated/Left';
export type { Note } from './generated/Note';
export type { OnShelf } from './generated/OnShelf';
export type { Order } from './generated/Order';
export type { Pet } from './generated/Pet';
export type { PetPlace } from './generated/PetPlace';
export type { RecentVault } from './generated/RecentVault';
export type { SnapshotInfo } from './generated/SnapshotInfo';
export type { SoundFormat } from './generated/SoundFormat';
export type { Task } from './generated/Task';
export type { ThingKind } from './generated/ThingKind';
export type {
  About,
  AddedFiles,
  Answer,
  Attached,
  AttachedFiles,
  Attempt,
  Backups,
  Block,
  Bookshelf,
  ClashChoice,
  CommandError,
  DueCard,
  ExportResult,
  ExportSize,
  Flashcard,
  HistoryChoice,
  Hit,
  ImportFrom,
  ImportResult,
  ImportView,
  Item,
  ItemLink,
  Keep,
  LastCheck,
  LibraryItem,
  MoveResult,
  NoteContent,
  OpenResult,
  Picture,
  Place,
  Preferences,
  Progress,
  Reading,
  ReleaseNotes,
  Reviews,
  Session,
  SkyOptions,
  Split,
  StageColors,
  Standing,
  Start,
  TestAnswer,
  TransferProgress,
  TrashItem,
  UpdateProgress,
  VaultView,
  VideoDetails,
};

export const start = () => invoke<Start>('start');
export const savePreferences = (preferences: Preferences) => invoke<void>('save_preferences', { preferences });
export const pickFolder = () => invoke<string | null>('pick_folder');
export const createVault = (parent: string, name: string) => invoke<string>('create_vault', { parent, name });
export const openVault = (path: string, history: HistoryChoice) => invoke<OpenResult>('open_vault', { path, history });
/** Takes a vault off the list of recent ones. Its folder stays as it is. */
export const forgetVault = (path: string) => invoke<void>('forget_vault', { path });
/** Opens a web page in the user's browser. */
export const openLink = (url: string) => invoke<void>('open_link', { url });
export const closeWindow = () => invoke<void>('close_window');
export const keepOpen = () => invoke<void>('keep_open');

export const about = () => invoke<About>('about');
/** Goes online, to Quasar's page on GitHub. */
export const checkForUpdate = () => invoke<LastCheck>('check_for_update');
/** Gets the newest version. Fails with `stopped` after `stopUpdate`. */
export const downloadUpdate = () => invoke<void>('download_update');
export const stopUpdate = () => invoke<void>('stop_update');
/** Installs what was downloaded and starts Quasar again. Save everything first. */
export const installUpdate = () => invoke<void>('install_update');
export const onUpdateProgress = (callback: (progress: UpdateProgress) => void) =>
  subscribe('update-progress', callback);

export const vault = () => invoke<VaultView>('vault');
export const saveSession = (session: Session) => invoke<void>('save_session', { session });
export const readNote = (path: string) => invoke<NoteContent>('read_note', { path });
/** Returns the hash of the new version. */
export const saveNote = (path: string, text: string, base: string) => invoke<string>('save_note', { path, text, base });
/** Returns the path of the user's version if both were kept. */
export const settleConflict = (path: string, text: string, keep: Keep) =>
  invoke<string | null>('settle_conflict', { path, text, keep });
export const putBack = (path: string, text: string) => invoke<string>('put_back', { path, text });
export const followLink = (from: string, target: string, wiki: boolean) =>
  invoke<string | null>('follow_link', { from, target, wiki });
export const nameForLink = (from: string, to: string) => invoke<string | null>('name_for_link', { from, to });
export const search = (text: string) => invoke<Hit[]>('search', { text });
export const createNote = (folder: string, title: string, isTest = false) =>
  invoke<string>('create_note', { folder, title, isTest });
export const retitleNote = (path: string, title: string) => invoke<MoveResult>('retitle_note', { path, title });
export const moveNote = (path: string, folder: string) => invoke<MoveResult>('move_note', { path, folder });
export const renameNote = (from: string, to: string) => invoke<MoveResult>('rename_note', { from, to });
export const setStage = (path: string, stage: string | null) => invoke<void>('set_stage', { path, stage });
export const createFolder = (parent: string, name: string) => invoke<string>('create_folder', { parent, name });
export const renameFolder = (from: string, to: string) => invoke<MoveResult>('rename_folder', { from, to });
export const setOrder = (folder: string, names: string[]) => invoke<void>('set_order', { folder, names });
export const trash = (item: Item) => invoke<TrashItem>('trash', { item });
export const trashed = () => invoke<TrashItem[]>('trashed');
export const restore = (id: string) => invoke<Item>('restore', { id });
export const emptyTrash = () => invoke<void>('empty_trash');
export const reveal = (path: string) => invoke<void>('reveal', { path });

/** `newCards` is the daily limit, or null for none. */
export const reviews = (newCards: number | null) => invoke<Reviews>('reviews', { time: localTime(), newCards });
/** Every flashcard, to practice without a schedule. */
export const flashcards = () => invoke<Flashcard[]>('flashcards');
/** Saves how well the user knew a card. Returns what is left to review. */
export const reviewCard = (note: string, key: string, answer: Answer, newCards: number | null) =>
  invoke<Reviews>('review_card', { note, key, answer, time: localTime(), newCards });
/** Returns the result before this one, if there is one. */
export const finishTest = (note: string, answers: TestAnswer[]) =>
  invoke<Attempt | null>('finish_test', { note, answers, time: localTime() });

/** Null if the user never changed it. */
export const dashboard = () => invoke<Block[] | null>('dashboard');
export const saveDashboard = (blocks: Block[]) => invoke<void>('save_dashboard', { blocks });
/** Pairs of linked notes, each pair once. */
export const connections = () => invoke<[string, string][]>('connections');

/** Whether a block with exactly this code may run by itself. */
export const blockStanding = (code: string) => invoke<Standing>('block_standing', { code });
/** Gets a block's page ready. `asked` says that the user pressed Run. Returns the run's name. */
export const runBlock = (code: string, page: string, asked: boolean) =>
  invoke<string>('run_block', { code, page, asked });
/** Says that a block's frame is gone. */
export const endBlock = (run: string) => invoke<void>('end_block', { run });
/** Where a run's page is. It can be loaded once. The address differs between systems. */
export const blockUrl = (run: string) => `${convertFileSrc('', 'quasar-sandbox')}run/${run}`;
/** What a block saved, as JSON. */
export const blockState = (id: string) => invoke<string | null>('block_state', { id });
export const saveBlockState = (id: string, data: string) => invoke<void>('save_block_state', { id, data });

/** The most a picture or a Library file can have. `library.rs` checks it as well. */
export const LARGEST_FILE = 512 * 1024 * 1024;
/** Finds the picture that a note shows. Null if the vault doesn't have it. */
export const findPicture = (from: string, target: string, wiki: boolean) =>
  invoke<Picture | null>('find_picture', { from, target, wiki });
export const picture = (path: string) => invoke<ArrayBuffer>('picture', { path });
/** Copies something that was pasted or dropped on a note into the vault. */
export const attach = (note: string, name: string, file: ArrayBuffer) =>
  // As bytes, because JSON would make a photo many times larger. Headers can't hold every letter.
  invoke<Attached>('attach', file, {
    headers: { 'quasar-note': encodeURIComponent(note), 'quasar-name': encodeURIComponent(name) },
  });
/** Shows the system's file picker and copies what the user picks for a note into the vault. */
export const attachFiles = (note: string) => invoke<AttachedFiles>('attach_files', { note });

/** Everything in the Library, newest first. */
export const library = () => invoke<LibraryItem[]>('library');
type Details = Omit<LibraryItem, 'id' | 'file' | 'missing' | 'added'>;
export const addToLibrary = (details: Details) => invoke<LibraryItem>('add_to_library', { details });
/** Shows the system's file picker and copies what the user picks into the vault. */
export const addLibraryFiles = (topic: string | null) => invoke<AddedFiles>('add_library_files', { topic });
export const updateLibraryItem = (id: string, details: Details) => invoke<void>('update_library_item', { id, details });
/** Returns the item's name in the trash. `restore` takes it. */
export const removeFromLibrary = (id: string) => invoke<string>('remove_from_library', { id });
export const libraryFile = (id: string) => invoke<ArrayBuffer>('library_file', { id });
/** The picture on an item's card, as a JPEG. Empty if there is none yet. */
export const libraryCover = (id: string) => invoke<ArrayBuffer>('library_cover', { id });
export const saveLibraryCover = (id: string, jpeg: Uint8Array) =>
  invoke<void>('save_library_cover', { id, jpeg: [...jpeg] });
/** How the bookshelf is arranged. Null if the user never changed it. */
export const bookshelf = () => invoke<Bookshelf | null>('bookshelf');
export const saveBookshelf = (shelf: Bookshelf) => invoke<void>('save_bookshelf', { shelf });
/** Where the user stopped in each PDF whose length is known. */
export const reading = () => invoke<Reading[]>('reading');
export const saveReading = (reading: Reading) => invoke<void>('save_reading', { reading });
/** Where a link in a note leads in the Library, if it does. */
export const followLibraryLink = (from: string, target: string, wiki: boolean) =>
  invoke<Place | null>('follow_library_link', { from, target, wiki });
/** Links to an item, note by note. */
export const libraryLinks = (id: string) => invoke<ItemLink[]>('library_links', { id });
/** Gives a highlighted passage another color, in the links to it. */
export const colorPassage = (id: string, page: number, quote: string, color: string) =>
  invoke<void>('color_passage', { id, page, quote, color });
/** Shows the system's file picker for an item that lost its file. Returns null if nothing was picked. */
export const findLibraryFile = (id: string) => invoke<LibraryItem | null>('find_library_file', { id });
/** Starts a file for a recording. Right after this, the page may ask for the microphone once. */
export const startRecording = (name: string, format: SoundFormat) => invoke<void>('start_recording', { name, format });
export const continueRecording = (sound: Uint8Array) => invoke<void>('continue_recording', { sound: [...sound] });
export const finishRecording = (details: Details) => invoke<LibraryItem>('finish_recording', { details });
export const discardRecording = () => invoke<void>('discard_recording');
/** Asks YouTube for a video's title and author. */
export const videoDetails = (video: string) => invoke<VideoDetails>('video_details', { video });
/** Gets a video's picture from YouTube and keeps it for the item's card. */
export const videoCover = (id: string, video: string) => invoke<void>('video_cover', { id, video });
/** Returns the address of a page that plays the video from a moment, in seconds. */
export const playVideo = (video: string, start: number) => invoke<string>('play_video', { video, start });
export const stopVideo = () => invoke<void>('stop_video');

/** Shows the system's picker and looks through what the user picks. Returns null if they pick nothing. */
export const chooseImport = (from: ImportFrom) => invoke<ImportView | null>('choose_import', { from });
/** Paths in what was picked whose place in a folder is taken by something different. */
export const importClashes = (folder: string) => invoke<string[]>('import_clashes', { folder });
/** Imports what was picked. Without a folder, it gets a new one. */
export const importNotes = (folder: string | null, clash: ClashChoice, library: boolean) =>
  invoke<ImportResult>('import_notes', { folder, clash, library });
/** Makes the import or export that is running fail with `stopped`. */
export const stopTransfer = () => invoke<void>('stop_transfer');
/** Drops what was picked. */
export const forgetImport = () => invoke<void>('forget_import');
export const undoImport = () => invoke<void>('undo_import');
export const exportSize = () => invoke<ExportSize>('export_size');
/** Asks where to save, then writes the zip. Returns null if the user picks nothing. */
export const exportVault = (files: boolean, history: boolean) =>
  invoke<ExportResult | null>('export_vault', { files, history, day: localTime().day });
/** Shows the last export in the file manager. */
export const showExport = () => invoke<void>('show_export');
export const backups = () => invoke<Backups>('backups');
/** Goes back to a backup. Returns the name of a new one that holds everything up to now. */
export const restoreBackup = (snapshot: string) => invoke<string>('restore_backup', { snapshot });

/** Calls back when the user closes the window. Answer with `closeWindow` or `keepOpen`. */
export const onClosing = (callback: () => void) => subscribe<null>('closing', callback);
/** Calls back when notes or folders changed outside Quasar. Returns a function that stops it. */
export const onVaultChanged = (callback: () => void) => subscribe<null>('vault-changed', callback);
export const onProgress = (callback: (progress: Progress) => void) => subscribe('vault-progress', callback);

/** Files done, or bytes for an export. The total is 0 while Quasar looks through what was picked. */
export const onTransferProgress = (callback: (progress: TransferProgress) => void) =>
  subscribe('transfer-progress', callback);

function subscribe<T>(event: string, callback: (payload: T) => void) {
  let live = true;
  const stop = listen<T>(event, e => live && callback(e.payload));
  return () => {
    live = false;
    stop.then(
      off => off(),
      () => {},
    );
  };
}

export const codeOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error ? String((error as CommandError).code) : 'internal';

/** Set if something failed because the disk has too little room. */
export const roomOf = (error: unknown): CommandError['room'] =>
  typeof error === 'object' && error !== null && 'room' in error ? (error as CommandError).room : null;
