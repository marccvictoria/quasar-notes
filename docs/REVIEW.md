# Reviews and practice tests

## Cards

- Every complete `quasar-card` in the vault is reviewed. `quasar-question` blocks are for practice tests and never come up in a review.
- The index says which cards exist, `user.db` says when they are due. `Workspace::reviews` combines the two, so deleting the index can't change a schedule.
- A card without an ID is due right away. Its ID is written at the first review, through `Workspace::identify_card`.
- A day brings in at most 20 cards that were never reviewed (`newCards` in the preferences, changed in Settings). A card counts on the day of its first review. Cards reviewed before are never held back.
- Order: cards from earlier days, longest waiting first; then new cards in the order of the notes; then cards answered "Again" today.

## Choosing what to review

A topic is a folder at the top of the vault, with everything inside it (`deck.ts`). Notes outside all folders are one topic, "Not in a folder". The Review button opens the chooser: today's cards together, or one topic. "Start review" on the dashboard goes straight to today's cards.

**Practice** goes through every card of a topic, due or not, shuffled, until the user stops. It saves nothing: no schedule, no streak, no IDs in notes. `Workspace::flashcards` lists the cards.

Scheduling can be turned off in Settings (`schedule` in the preferences). Then Practice is all there is, and nothing is shown as due. Schedules stay in `user.db` as they were and continue when it is turned on again.

## Scheduling

`review.rs` uses FSRS-6 with its published parameters from the `fsrs` crate, aiming for a 90% chance of remembering.

- "Again" brings the card back today, at the end of the line. The others wait at least 1, 2 and 3 days, always in that order.
- Due dates are noon on the user's calendar. A card is due for that whole day. Elapsed time is counted in calendar days from `local_day`, so time zones and clock changes don't matter.
- The interface sends the time, the date and the next midnight with each request, because only the webview knows the time zone. `Clock` refuses values that don't fit together.
- The streak counts days with a review, ending today or yesterday.

Why not FSRS-7, which the crate also has: it needs a second stability per card, and its published parameters send a first "Easy" 54 days away. `review_log` has what is needed to switch later.

Not there yet: undoing an answer, fitting the parameters to the user.

## Practice tests

A note with `type: practice-test` in its frontmatter. "New practice test" in a folder's menu creates one with an empty question.

- The first answer to each question counts. Once all are answered, the result goes to `test_attempts` and `test_answers`, and questions without an ID get one.
- Answers live in `usePractice`, outside the editor, because writing IDs rebuilds the editor. Changing a question clears its answer.
- Unfinished questions are left out of the score. An unfinished test isn't saved.

## Celebrations

`Celebration.tsx` draws on a canvas: a quasar after the day's last card, meteors after a test. Any key or click skips to the end, and with reduced motion only a still is shown. Settings can turn both off.
