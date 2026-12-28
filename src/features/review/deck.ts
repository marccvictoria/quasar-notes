import { arrange, type Vault } from '../vault/model';

/** The folder at the top of the vault that a note is in. Empty for notes outside all folders. */
export const topicOf = (path: string) => (path.includes('/') ? path.slice(0, path.indexOf('/')) : '');
export const topicName = (topic: string) => topic || 'Not in a folder';

/** The topics that have cards, in the order of the sidebar. */
export function topicsOf(vault: Vault, cards: { note: string }[]): string[] {
  const topics = [...new Set(cards.map(card => topicOf(card.note)))];
  const order = [...vault.foldersIn(''), ''];
  return arrange(
    topics,
    order,
    topic => topic,
    topic => topic,
  );
}

/** A new order, never starting with the card that came last. */
export function shuffle<T>(cards: T[], last?: T): T[] {
  const list = cards
    .map(card => ({ card, at: Math.random() }))
    .sort((a, b) => a.at - b.at)
    .map(({ card }) => card);
  const first = list[0];
  return first !== undefined && first === last && list.length > 1 ? [...list.slice(1), first] : list;
}
