# Level 3 conventions

Specs for the level 3 conventions `@hanabi/hgroup` implements so far, by their ids in
[H-GROUP-LEVELS.md](../H-GROUP-LEVELS.md), in the same shape as [level-1.md](./level-1.md). The site's
content is CC BY-SA 4.0. The tests are in `packages/hgroup/src/ones.test.ts` (`play-order-1s`).

## `play-order-1s`

- **Source:** [level 3](https://hanabi.github.io/level-3#playing-multiple-1s).
- **Preconditions:** a player holds two or more cards touched by a number 1 clue that they know are
  playable. Good Touch already makes every clued 1 playable.
- **Interpretation:** the 1's play in this order. First a 1 clue's focus on the chop it newly touched
  (newest clue first): the Chop-Focus Exception. Then Fresh 1's, which are cards drawn after the deal, newest first.
  Then 1's from the starting hand, oldest first. A 1 clue's focus is the newly touched 1 that plays
  first: the chop if the clue touched it, else the newest Fresh 1, else the oldest starting-hand 1. A 1
  clue that touches no new card is focused the same way among the cards it touches.
  Below level 3, a 1 clue is focused like any other clue (chop, else leftmost new card), and clued
  cards play leftmost first.
- **Rules out:** nothing. It only orders plays and picks the focus.
- **Ranking:** the 1 that plays first keeps the full play score (100). Each later 1 scores one less per
  1 ahead of it, and its reason says how many play first. Only 1's the viewer knows are playable
  count. Any other card known to be playable keeps the full score, so it ranks ahead of a later 1.
- **Judgment calls:**
  - "Starting hand" is the hand as dealt (the opening table), so in a test scenario every card in the
    dealt hands counts as a starting-hand card.
  - Only cards a number 1 clue touched are ordered. A card known to be a 1 some other way, such as a
    red card that can only be r1, plays leftmost first like any play clue.
  - When two 1 clues each have a Chop Focus still in hand, the newer clue's focus plays first. The
    site doesn't cover this.
  - A prompt that connects through clued 1's still takes the leftmost one, as at level 1. The site
    doesn't say whether play order applies to prompts.
