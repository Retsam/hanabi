# Level 1 conventions

Specs for the level 1 conventions `@hanabi/hgroup` implements so far, by their ids in
[H-GROUP-LEVELS.md](../H-GROUP-LEVELS.md). Each one names its source on
[hanabi.github.io](https://hanabi.github.io/) (summarised here; the site's content is CC BY-SA 4.0), what
it needs, how it reads a clue, what it rules out, and the calls we made where the site leaves room.
The tests are in `packages/hgroup/src/knowledge.test.ts`, `connections.test.ts` (prompts and
finesses) and `moves.test.ts` (move ranking), mostly built from the site's own examples.

## How a clue is read

`readClue` reads one clue from the table as it was just before the clue. Every reading has a focus and a
list of interpretations: what the focus is under each one, whether it is a play or a save, and any
connecting cards that have to play first (prompts, finesses and cards that play anyway). `focusCards` collects the focus cards
of the interpretations not yet ruled out, and the focus's common knowledge becomes that set. When
there are none the clue is off-convention: it means nothing at the table's level and only its
rules-level information is kept.

A reading is common knowledge, so it uses only what every player knows: the cards the table has
identified, not the cards some players can see. Every seat reads the same game the same way. Each
player then keeps the interpretations that fit the cards they see (`privateKnowledge`), which is how a
prompted or finessed player learns what they hold.

### Pending interpretations

An interpretation stays pending until a later move rules it out, and `readGame` marks the turn that
did (`ruledOutOn`). After every move, common knowledge narrows to what each clue's remaining
interpretations allow. An interpretation is ruled out when:

- its focus can no longer be the card it says (it was played elsewhere, say, so Good Touch rules it
  out);
- no card can still be its connecting card: a prompted player's candidates have all turned out to be
  other cards;
- its connecting card was played from a card it wasn't promised on: another player held it;
- its finessed player took their turn without blind-playing the card while it was playable (finesses
  are urgent);
- it needs a card a save touched to be trash (see `save-principle`), and that card played.

When a move rules an interpretation out, nothing it narrowed stays narrowed: common knowledge is
rebuilt from what the clues alone say (touches, Good Touch and cards revealed since), then narrowed
by the interpretations still pending. A failed finesse's blind-play positions go back to being any
card. If every interpretation is ruled out, a teammate broke a convention: the clued cards keep what
the clues alone say.

## `chop`

- **Source:** [beginner/chop](https://hanabi.github.io/beginner/chop),
  [level 1](https://hanabi.github.io/level-1#the-chop).
- **Definition:** a seat's oldest (rightmost) unclued card. A hand with every card clued has no chop.
  Finessed cards count as clued (`finessed-cards-count-as-clued`).
- **Judgment call:** "discard known trash before chop" is about which card to discard, so it belongs to
  move ranking (step 4), not to the chop itself. The site says the same: trash does not become the chop.

## `clue-focus`

- **Source:** [level 1](https://hanabi.github.io/level-1#clue-focus).
- **Rule:** if the clue touched no new card, the focus is the leftmost re-touched card. Otherwise, if it
  newly touched the chop, the focus is the chop. Otherwise it is the leftmost newly touched card.
- "New" means unclued before this clue. Finessed cards count as clued
  (`finessed-cards-count-as-clued`).

## `play-clue` and `delayed-play-clue`

- **Source:** [beginner/play-clues](https://hanabi.github.io/beginner/play-clues),
  [beginner/delayed-play-clues](https://hanabi.github.io/beginner/delayed-play-clues),
  [level 1](https://hanabi.github.io/level-1#the-definition-of-playable).
- **Reading:** a play clue says the focus is the next card its suit needs once every clued card the
  table has identified has played, or any card past that if connecting cards supply every card in
  between, in rank order (see below and `prompt`). The focus is whichever of those the clue could touch.
- **Rules out:** everything else the clue could touch.
- **Tempo clues:** a clue that touches nothing new is a play clue on its focus (the leftmost re-touched
  card), as in the site's tempo clue example.
- **Delayed through cards that will play anyway:** a clued card the table hasn't identified, but whose
  every possibility will play (Cathy's clued 1's in the site's example), can connect like a prompt. The
  site doesn't call that a prompt, since the card was going to play anyway, so the reading lists it as
  `delayed-play-clue`. Only players who can see those 1's can tell which suits they cover, so the table
  reads Bob's 2 as any 2 those 1's could lead to.
- **No limit on cards that play anyway:** the site sets no limit on how many such cards a delayed play
  clue can wait on, so a clue can connect through any number of them, alongside its one prompt or
  finesse. Each card is checked against the suit as it will be once the cards before it have played:
  a clued 3 that could only be the b3 or a playable card plays anyway once the b2 before it has.

## `save-clue`

- **Source:** [level 1](https://hanabi.github.io/level-1#save-clues).
- **Precondition:** only a clue whose focus is the newly touched chop can be a save. A focus off chop
  is always a play clue.
- A chop focus can be both: a color clue on chop is a play clue on the playable card or a save on the
  critical one, as in the site's critical save example (blue on chop is "b2 or b4").

## `5-save`

- **Source:** [beginner/5-save](https://hanabi.github.io/beginner/5-save),
  [level 1](https://hanabi.github.io/level-1#the-5-save).
- **Reading:** a 5 clue focused on chop is a save, not a play clue, on any 5 that is not trash. A 5 clue
  focused off chop is a play clue on the 5 (from level 2, a 5 Stall in the Early Game: see
  [level-2.md](./level-2.md#5-stall)).

## `2-save`

- **Source:** [beginner/2-save](https://hanabi.github.io/beginner/2-save),
  [level 1](https://hanabi.github.io/level-1#the-2-save).
- **Reading:** a 2 clue focused on chop is a save on any 2 that is not trash ("It can be any 2 in the
  game").
- **Judgment call:** the Visible Rule (no 2 Save on a 2 visible in another hand) limits the clue giver,
  and every player who sees that other copy uses it to narrow the 2. See
  [the Visible Rule](#2-save-the-visible-rule) below.

## `critical-save`

- **Source:** [beginner/critical-save](https://hanabi.github.io/beginner/critical-save).
- **Reading:** any clue focused on chop, other than a 5 or 2 clue, may save a critical card: one still
  needed whose other copies are all discarded. 5's are excluded, since a 5 is only saved with a 5 clue
  (a color clue on a 5 is a play clue).

## `good-touch`

- **Source:** [beginner/good-touch-principle](https://hanabi.github.io/beginner/good-touch-principle),
  [beginner/save-principle](https://hanabi.github.io/beginner/save-principle).
- **Reading:** every other newly touched card will play one day. It is no card that is trash (already
  played, unreachable, or already clued elsewhere), and not the focus's card if every reading of the
  clue agrees what that is.
- **Judgment call:** the focus's reading comes before Good Touch. If the only card another touched card
  could be that isn't trash is the focus's card, that card is bad touched, not a reason to read the
  focus as something else.
- **Afterwards:** a clued card is never a card that has since been played, and no two clued cards are
  the same card. This is how the site's purple example pins down a purple 5. The exception is a clue
  that may be a save (see `save-principle`).
- **Rules out:** for a clue that is off-convention, nothing: Good Touch only applies to a clue that means
  something.
- **Judgment call:** knowledge is never narrowed to nothing. If a later fact contradicts an earlier
  reading (a teammate broke a convention), the card keeps what it had, or falls back to its clues.

## `prompt`

- **Source:** [level 1](https://hanabi.github.io/level-1#the-prompt),
  [beginner/prompt](https://hanabi.github.io/beginner/prompt).
- **Reading:** a play clue on a card one past what its suit needs can be a prompt: a player other than
  the clue giver (the receiver included, a self-prompt) has clued cards that could be the missing card.
  The interpretation lists those cards leftmost first. The leftmost is the one to play.
- **Afterwards:** if the leftmost turns out to be another card, the next one is promised, and so on (the
  site's fourth example). The prompt is ruled out once none of them can be the card.
- **Judgment call:** knowledge only pins a prompted card down when it is the only candidate. With several,
  each keeps its possibilities. Move ranking makes playing the leftmost one mandated anyway (the site's
  second and fourth examples): the prompt promises the card, and its giver answers for the cards before it.
- **Giving one:** the needed card need not be the leftmost candidate. The giver may prompt through
  candidates they see are other cards, as long as each plays now and its holder, having played it, still
  owes the prompt (the site's fourth example). A holder who would then lose track (an earlier card that
  completes another reading they can't rule out, say) makes the clue a misread.
- **Judgment call:** a prompted player who passes their turn does not rule the prompt out. The site only
  calls finesses urgent.
- **Limit:** one prompt or finesse per clue, on top of any cards that play anyway. A clue that needs two
  prompts is a Double Prompt (`multi-prompt`, level 2, see [level-2.md](./level-2.md)); double
  finesses and a prompt plus a finesse are level 2 as well and not implemented yet. A prompt chained
  after other connections lists only the clued cards the earlier ones haven't already prompted.

## `finesse`

- **Source:** [level 1](https://hanabi.github.io/level-1#the-finesse),
  [beginner/finesse](https://hanabi.github.io/beginner/finesse).
- **Reading:** a play clue on a card one past what its suit needs can be a finesse: a player who plays
  after the clue giver and before the receiver blind-plays the missing card from their finesse position.
  The missing card must be playable now.
- **Rules out:** the finesse, if that player's next turn is not the blind-play (finesses are urgent).
- **Limit:** self-finesses (on the receiver) and reverse finesses (on a player after the receiver) are
  level 2, so they are not read at level 1. See [level-2.md](./level-2.md#reverse-finesse) and [`self-finesse`](./level-2.md#self-finesse).
- **Judgment call:** a clue given at the maximum clue tokens, after the game's first move, is never
  read as a finesse (or, from level 2, any chain with one), at every level. The giver couldn't
  discard, so the clue may only be the least bad one they had: in self-play, 2-player 8-clue stalls
  read as Self-Finesses were the biggest source of strikes from such clues. Prompts are still read,
  since a prompt at 8 clues is usually real (dropping them too made level 1 self-play strike more).
  The first move is exempt: nobody has had a chance to discard, and the site's finesse examples start
  there. The site only covers clues given at 8 clues as a stalling situation at level 9.

## `finesse-position`

- **Source:** [level 1](https://hanabi.github.io/level-1#finesse-position).
- **Definition:** a player's leftmost unclued card (`finessePosition`). A card already finessed by an
  earlier clue counts as clued here (see below), so while it waits to blind-play, the player's finesse
  position is the next unclued card to its right.

## `finessed-cards-count-as-clued`

- **Source:** [level 1](https://hanabi.github.io/level-1#finessed-cards).
- **Rule:** a card every remaining interpretation finesses is in `Knowledge.finessed`. Until it plays it
  counts as clued: it is never the new card when working out a clue's focus, and it is not the
  player's finesse position.
- **Judgment call:** while a finesse is still one of several readings, its card is not yet finessed.

## `prompts-before-finesses`

- **Source:** [level 1](https://hanabi.github.io/level-1#prompts--finesses).
- **Rule:** a player with a clued card that could be the missing card is prompted, never finessed, so
  their finesse position is not read as a finesse.
- **Other players' clued cards:** nobody is finessed for a card that is already clued in another hand:
  under Good Touch the clued copy plays instead, as a delayed play or a prompt. The table can't always
  tell (Alice's clued 1 could be the g1 or the b1), so it keeps both readings, and a player who sees
  (or knows) a clued copy outside the giver's hand, clued no later than the clue, rules the finesse
  out. So Bob, seeing Alice's clued g1, doesn't blind-play for a g2 clue to Cathy.
- **Ranking:** a clue whose finesse blind-plays a copy of a card the giver sees clued elsewhere (one
  the receiver can't see, in their own hand, say) violates `good-touch`: the finesse makes it trash.

## `trash`

- **Source:** [level 1](https://hanabi.github.io/level-1#the-definition-of-trash).
- **Definition:** a card that can never play (on its stack already, or a lower card of its suit has every
  copy discarded), or a card another clued card already is.

## Private knowledge

`privateKnowledge` narrows common knowledge with what the viewer sees: visible cards are known, copies
the viewer can see are counted out, and under Good Touch the viewer's clued cards are not any clued card
they can see in another hand. Each pending clue then keeps only the interpretations that fit, so Bob,
seeing Cathy's red 4, knows his clued red card is the prompted red 3.

## How moves are ranked

`rankMoves(view, level)` reads the game once, then judges every legal move from what the viewer knows
(their private knowledge). Each move gets a category (`mandated`, `permitted` or `violates`), a score
that orders moves within a category, and reasons naming the conventions behind it. Moves rank by
category, then score, then a fixed order: plays, discards, then clues by seat and clue.

- **Plays:** a card the viewer knows is playable is permitted. It is mandated when a prompt or finesse
  still possible from the viewer's side is waiting on it. Any other play violates the conventions,
  since it may strike.
- **Discards:** known trash is permitted, and scores above the chop. Discarding the chop is permitted,
  except in the Early Game (below). Discarding a clued or finessed card, or an unclued card off chop,
  violates the conventions. (Chop moves are level 4.)
- **Clues:** the viewer reads the clue as the table would (`advance` on a clue event), then works out
  what the receiver would keep. A clue is permitted when the real identity of its focus is among the
  interpretations the receiver keeps and every connection is real: the prompted card is the leftmost
  candidate, and the finesse position holds the card. Otherwise it is misread and violates the
  conventions. A permitted clue can still fail one of the principles below.
- **Judgment call:** a finesse is only permitted if the finessed player can tell they must blind-play:
  every reading they can't rule out from what they see (the viewer's cards counting as anything the
  viewer thinks they could be) needs their finesse position. The site doesn't spell this out, but a
  finesse the blind-player can't see fails. A clue that is also true without the blind-play, like a
  save that could be a finesse, is fine either way.
- **Judgment call:** a play clue whose focus waits on a card the table thinks a clued card already
  is counts as misread if the viewer knows that card isn't it. After a save that copied the giver's
  own clued card, Good Touch can make the table read the saved card as something it isn't, and a
  delayed play clue built on that guess never becomes playable.
- **Scores:** a clue scores for each new card it gets, for a focus that is playable now and for each
  connecting card. Among violations, the score puts the least harmful first: a clue that gets nothing,
  then one that means nothing at the table's level, then discards and clues that lose or mislead about
  cards, and a play that may strike last.
- **Judgment call:** the receiver sees every card the viewer sees except their own hand. The viewer
  can't see their own hand either, so those cards count as anything the viewer thinks they could be.
  This is cautious: a clue that only works because the receiver sees one of the viewer's cards is
  called misread.
- **Judgment call:** a play clue whose new card may be a copy of one of the viewer's own clued cards
  violates Good Touch, so it's a last resort. The viewer can't tell, and Good Touch would make the
  receiver read their card as something else. The site calls this a mistake in its
  [Sarcastic Discard](https://hanabi.github.io/level-3#the-sarcastic-discard-sd) example, but the
  recovery moves (Sarcastic Discards, Fix Clues) are level 3. A save of such a card still goes ahead,
  at a lower score, since the Save Principle comes first.

## `save-principle`

- **Source:** [beginner/save-principle](https://hanabi.github.io/beginner/save-principle).
- **Rule:** the team never lets a 5, a unique 2 (no other copy visible), a critical card or a unique
  playable card be discarded. It overrides every other rule, Good Touch included.
- **Ranking:** a clue that saves such a card from the next player's chop is mandated when they have
  nothing better to do: no clued card the table knows is playable, no known trash, and no prompt or
  finesse they know they owe (level 1's chop is the card they would discard "if they had nothing else
  to do"). A save that
  breaks Good Touch is still permitted (or mandated), but scores lower for each trash card it touches.
  The site's example has both blue and 3 breaking Good Touch to save the last blue 3, and blue scores
  higher because one of the blue 4's it touches is useful.
- **Reading:** because a save can break Good Touch, the focus of a clue that may be a save could be a
  copy of a card that was already clued in its giver's hand, which the giver couldn't see. Until the
  save reading is ruled out, neither card rules the other's identity out. The giver of a 2 Save on a y2
  keeps y2 as a possibility for their own clued 2. Cards the giver could see are still ruled out: they
  would have made the saved card not unique. So is a card in the giver's hand clued after the save,
  since its cluer could see the saved card.
- **Judgment call (tentative Good Touch):** the site says that when a save breaks Good Touch, "the clue
  receiver will write wrong notes on some of their cards", and has nothing on undoing them before the
  Fix Clue (level 3). We let a later clue undo them. Good Touch on a card a save touched beside its
  focus is tentative (`Table.tentative`). Reading a later clue, the table also tries each tentative
  card it has identified with only its clues' possibilities, and keeps the extra readings that gives
  (marked `badTouch`). A player uses them only if they can see the card was trash, or if no other
  reading fits what they see. So when Alice's 2 Save also touches Bob's trash r2, the table reads it as
  the b2. When Alice then clues Cathy's b2, Bob sees a b2 that can't be clued under Good Touch unless
  his card is not the b2. Alice can see his card, so the save touched trash: Bob blind-plays the b1
  from his finesse position and knows his 2 is trash. Cathy sees the r2 and keeps both the b1 and the
  b2. Once every reading left needs the card to be trash, the whole table agrees (`Table.badTouched`):
  Good Touch no longer applies to it and it goes back to what its clues allow. A reading that needs a
  card to be trash is ruled out if that card plays. Only a card the table has identified counts, since
  Good Touch changes what a later clue can mean by making that card gotten. From a played game
  (`connections.test.ts`).
- **Play Clues Over Save Clues:** [beginner/other-general-strategy](https://hanabi.github.io/beginner/other-general-strategy)
  says "There's no need to save a card now if you can preoccupy the player with playing a card!" So
  when the next player's chop needs saving, a clue that leaves them a card to play now (a play clue
  to them, or a finesse or prompt on them through someone else's card) is mandated too, and scores
  above the save. A delayed play clue doesn't count: it gives them nothing to play yet.
- **Judgment call:** a reading that needs the viewer to play is ignored when deciding what the next
  player knows or owes. The viewer isn't playing this turn, so it is ruled out before the next player
  moves. A play clue on Bob's r3 that might be a finesse on Alice for an r4 is an r3 by Bob's turn, so
  he has a known play.
- **Judgment call:** only the next player's chop is urgent. A card on a later player's chop can be
  saved by someone else before that player discards.

## `minimum-clue-value`

- **Source:** [beginner/minimum-clue-value-principle](https://hanabi.github.io/beginner/minimum-clue-value-principle).
- **Rule:** every clue must get at least one previously unclued card played or saved. A clue that only
  re-touches cards (a Tempo Clue) or only touches trash violates it.
- **Ranking:** such a clue is still the least harmful violation, so it ranks first among them when a
  player can't discard (clue tokens are full) and has nothing else to do, unless it leaves someone a
  wrong note (see below).
- **Judgment call (forced clues):** when every clue violates something, the least harmful one should
  win, so a violating clue is also scored by what the giver can see it doing to the other players
  (`clueHarm`): getting a card misplayed (a card someone newly thinks is playable, or one a prompt or
  finesse asks for, that won't play) scores at most -30, leaving someone a note that rules out what
  their card really is scores at most -20, and a misread that does neither scores no worse than -10.
  Self-play found the giver at 8 clues picking a misread that got a card misplayed over one that only
  left it noted wrong.

## `early-game`

- **Source:** [level 1](https://hanabi.github.io/level-1#the-early-game).
- **Rule:** before anyone has discarded, every available play and save clue is given before a player
  discards their chop.
- **Ranking:** discarding the chop violates it while any clue is permitted (other than a level 2 5 Stall). Discarding known trash
  does not end the Early Game, so it is not affected.
- **Judgment call:** the Early Game ends at the first discard of any card, read from the log. A test
  scenario that starts with cards in the discard pile is already past it.

## `2-save`: the Visible Rule

- **Source:** [level 1](https://hanabi.github.io/level-1#the-visible-rule).
- **Reading:** the giver won't 2 Save a 2 whose other copy they can see in a hand other than the
  receiver's, unless that copy is on its holder's chop too (Double Chop 2's). So a player who sees
  such a copy, as it was when the clue was given, rules out a 2 Save on that 2. The table can't see
  every hand, so common knowledge keeps it; each player narrows it privately.
- **Judgment call:** the receiver used to read a 2 Save on any 2 regardless; Retsam ruled
  (2026-10-26) that the receiver may use the Visible Rule, after a game where Alice saw both b2s and
  an off-chop r2, so her 2-saved card was a playable y2, g2 or p2.
- **Ranking:** a 2 Save on a 2 whose other copy is visible in another hand violates the conventions:
  the receiver sees that copy, so they would misread the clue.

## `after-a-strike`

The site describes it on its level 2 page but says it applies at all levels, so it is read from level
1 on. Spec: [level-2.md](./level-2.md#after-a-strike).
