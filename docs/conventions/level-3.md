# Level 3 conventions

Specs for the level 3 conventions `@hanabi/hgroup` implements so far, by their ids in
[H-GROUP-LEVELS.md](../H-GROUP-LEVELS.md), in the same shape as [level-1.md](./level-1.md). The site's
content is CC BY-SA 4.0. The tests are in `packages/hgroup/src/ones.test.ts` (`play-order-1s`) and
`packages/hgroup/src/fix.test.ts` (`fix-clue`, `fix-clue-multiple`, `misplay-cost`) and
`packages/hgroup/src/stop.test.ts` (`fix-clue-no-info`) and `packages/hgroup/src/sarcastic.test.ts`
(`sarcastic-discard`) and `packages/hgroup/src/lock.test.ts` (`information-lock`, `efficiency`).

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

## `fix-clue`

- **Source:** [level 3](https://hanabi.github.io/level-3#the-fix-clue).
- **Preconditions:** the clue touches a card that was already clued, and the table thought it might
  still play (some identity it could be isn't trash). Once the clue's touch is applied, every identity
  left for that card is trash: unplayable, or a copy of another card the table has identified. If
  what the table thought contradicts the clue, the card's clues decide what it can be.
- **Interpretation:** the clue is a Fix Clue. Its focus is the fixed card, which is read as one of those
  trash identities, and it is no longer held to Good Touch (it is in `Table.badTouched`). The holder
  discards it as known trash.
- **Rules out:** every play and save reading of the clue. A clue can't be a Play Clue and a Fix Clue at
  once.
- **Ranking:** a fix of a card its holder thinks is playable is mandated (see `misplay-cost`), scoring 40,
  unless a save is urgent: then it is only permitted, so the save comes first (Save Principle).
  A fix of a card they would only play later is permitted, scoring 20. Each other card it newly
  touches adds 10, or takes away 10 if it is trash, and spending the last clue token costs 5 as for
  any clue. A fix the holder already knows about (they know the card is trash) violates
  `minimum-clue-value`. A fix the holder couldn't recognize, or of a card the viewer sees isn't trash
  (after a misread, the table can be wrong), violates `fix-clue`.
- **Judgment calls:**
  - If a clue fixes several cards, the leftmost one is the focus. The others are still filled in by the
    clue's touch.
  - "The table thought it could play" means some identity it could be can still be played. Two clued
    cards noted as the same card (two 1's both noted g1) would each make the other look like trash, so
    a duplicate doesn't count against it. The holder "already knows" a card is trash only if it can
    never play or another hand holds it clued.
  - "As soon as possible" is read as "permitted as soon as the viewer sees it", and mandated only
    when the misplay is about to happen.

## `fix-clue-multiple`

- **Source:** [level 3](https://hanabi.github.io/level-3#the-fix-clue-that-touches-multiple-cards).
- **Interpretation:** a Fix Clue that also touches new cards says nothing about them beyond Good Touch.
  They aren't promised playable, so in the site's example Bob's newly touched blue card is any blue
  card except the b1.
- **Rules out:** a play clue on the new card, even though a new card would normally be the focus.
- **Reading:** the reading lists `fix-clue-multiple` beside `fix-clue` when the clue touched new cards.

## `misplay-cost`

- **Source:** [level 3](https://hanabi.github.io/level-3#misplay-cost-principle).
- **Rule:** spending one clue to stop one misplay is worth it. Spending two usually isn't, unless the
  strike would lose the game.
- **Ranking:** a single Fix Clue on a card its holder thinks is playable is mandated. Nothing plans
  two-clue fixes, so the second half of the principle needs no code yet.

## `fix-clue-no-info`

- **Source:** [level 3](https://hanabi.github.io/level-3#the-fix-clue-that-gives-no-additional-information).
- **Preconditions:** the clue touches no new card, and it tells the table nothing new about the
  holder's clued cards (each one's note already fits it). One of the cards it touches is about to
  play: the table knows it is playable. Negative information on unclued cards is ignored, since
  freshly drawn cards always get some.
- **Interpretation:** a Stop Clue: the card that was about to play is bad. That is the leftmost such card,
  or for 1's the first in play order (`play-order-1s`). It fixes only that one card. The focus is
  read as each trash card its clues allow, and like a Fix Clue it leaves Good Touch at once
  (`Table.badTouched`).
- **Rules out:** any play reading of the clue, and what earlier clues focused on the stopped card said
  it was (their pending interpretations are ruled out on the Stop Clue's turn). This applies to
  `fix-clue` too.
- **Ranking:** as `fix-clue`, one point lower, since a clue that fills the card in is clearer. A clue the
  viewer would give that reads as a Stop Clue on a card that isn't trash violates `fix-clue-no-info`.
- **Judgment calls:**
  - A Fix or Stop Clue also brings back the interpretations of other clues that the fixed card's wrong
    note ruled out (its old identities), since that note was never true. Whatever else rules them out
    does so again. This applies to `fix-clue` too.
  - The fixed card leaves Good Touch as soon as the clue is read, so nothing narrows it back to a
    good card. If every Fix Clue reading is later ruled out, it stays out of Good Touch.
  - Tempo Clues (level 6) aren't read, so at level 3 a clue that re-touches a card about to play is
    always a Stop Clue, as the site says for level 3 players.

## `sarcastic-discard`

- **Source:** [level 3](https://hanabi.github.io/level-3#the-sarcastic-discard-sd).
- **Preconditions (giving one):** the viewer knows exactly what one of their clued cards is, if they set
  aside Good Touch about the clued cards they see. It can still play, and they see a clued copy of it in
  another hand. This is the site's "fully realizes": Bob knows the only playable 3 is the r3, and he
  sees Alice's clued r3.
- **Ranking:** discarding that card is mandated (score 30), ahead of playing it, so the other holder
  learns what theirs is. Urgent saves score higher.
- **Reading:** when a player discards a clued card that the table didn't know was trash and that can
  still play, another player holds a clued copy. If exactly one clued card in another hand could be it,
  the table pins that card to it.
- **Rules out:** for that card, every other identity.
- **Judgment calls:**
  - If several clued cards could be it, the site only promises that one of them is, without saying
    which. Notes can't hold "one of these two", so nothing is pinned. The discarded copy still counts as
    discarded, so the card becomes critical.
  - Nothing is pinned if the discard was the card's last copy (only a mistake can do that).
  - Any discard of such a clued card at level 3 is read this way, mistakes included, except a forced
    discard from a hand with no chop, or of a card already out of Good Touch (a fixed card).
  - The viewer gives one even when their card is fully known (the table then sees it as trash), since
    the other holder may not know theirs. An owed prompt or finesse (mandated, 100) still comes first.
  - The discarder's private knowledge is checked without Good Touch against the clued cards they see
    (`privateKnowledge` with `goodTouchSeen` false). Otherwise that Good Touch would hide the duplicate
    from them.

## `information-lock`

- **Source:** [level 3](https://hanabi.github.io/level-3#information-lock-principle).
- **Rule:** once a clue gives a card an identity, or a set of identities (a superposition), later clues
  and actions can narrow it but never add to it. When a play clue isn't immediately playable, the cards
  in between are locked in too. Only a direct conflict breaks the lock.
- **How the engine has it:** no new code. As each event is read, common knowledge narrows, and
  private knowledge narrows that with what the viewer sees. In-between cards are locked by the clue's
  connections (prompts and finesses pin the cards they need). A direct conflict, where a note
  contradicts a clue's touch, falls back to what the clues allow (`applyReading`), and a strike resets
  the cards it concerns (`after-a-strike`).
- **Tests:** the site's four examples (full identity, superposition, in-between cards, breaking the
  lock).
- **Judgment call (known gap):** when any reading is ruled out, common knowledge is rebuilt from what
  the clues alone say (`Knowledge.clued`), as level 2 already does, so a finesse that never came
  leaves no note behind. The rebuild covers every card, not only the ones the ruled-out reading
  concerned. A Good Touch elimination that no longer holds can then come back on an unrelated card
  (an identity whose other copy was discarded meanwhile, say), which strictly breaks Information Lock.
  Rebuilding only the cards a ruled-out reading touched is a possible follow-up.

## `efficiency`

- **Source:** [level 3](https://hanabi.github.io/level-3#efficiency).
- **Rule:** prefer clues that get more cards: a 2-for-1 beats a 1-for-1. Every touched card that will play
  one day counts, even if it isn't playable yet.
- **How the engine has it:** clue value already adds up every card a clue gets (see `clueValue` and
  [How moves are ranked](./level-1.md#how-moves-are-ranked)), so a clue that gets more cards scores
  higher, including a touched card that only plays later. Future
  required efficiency (cards left to clue over clues left) isn't computed, so the AI doesn't yet switch
  from 1-for-1 clues to discarding when efficiency gets tight.

## `tempo`

- **Source:** [level 3](https://hanabi.github.io/level-3#tempo).
- **Rule:** balance Efficiency against how fast cards get played: tempo matters more near the end of the
  game (pace, on hanab.live).
- **How the engine has it:** not modelled beyond what ranking already does. Cards played sooner score
  higher (a card known playable now is worth more than one that plays later), but nothing weighs pace.
  Changing the ranking for Efficiency or Tempo is left for a follow-up measured with self-play.
