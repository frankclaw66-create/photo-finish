# How AI was used

Photo Finish was built by one person working with **Claude (Claude Code, Opus 5.5)** as a pair programmer, on 2 December 2026, during Build Before Q-Day.

## What the builder did

- Picked the bounty (Quantum Pass) and pushed the idea from a solo riddle run to a real multiplayer race: one start for everyone, a live board, and winners decided fairly.
- Asked for it to be different from a usual multiplayer game, which led to the chain as room, clock and referee.
- Asked for more than one game, which became four modes.
- Brought in the Slit-scan redesign (a design canvas) and chose to port all of it except the command palette.
- Chose the GitHub and Vercel accounts, approved every deploy, and tested with QoreX.

## What Claude did

- **Checked the field first.** Read the fest's project list and dropped ideas that were already taken many times over (readiness checkers, signed certificates, first-transaction counters).
- **Design of the rules.** The race as a mailbox address, the `pf1` memos, the start transaction's hash picking the puzzles, finishes as commitments that include the player's address, answers shown only after the race, and places from block order (`src/lib/race.ts`).
- **Code.** Scaffolded with `create-qorechain-dapp`, then wrote the React app, the QoreX integration, the server's puzzle and bot jobs, hybrid signing for the bots with QoreSign, and the four modes.
- **Port of the redesign.** Rebuilt every screen on the canvas's design system: the time-strip board with the sweep and replay by block, the transaction steps, the start confirmation, the moves drawer and the landing replay.
- **Testing.** A Playwright race (`e2e/race.ts`) with a stand-in wallet that signs hybrid transactions for real: it hosts, adds the bots, starts, solves, finishes and checks every answer, on testnet, in every mode and against the live site. It caught real bugs: a bot timer that never fired, and a host who wasn't recognised after hosting from the landing page.
- **The video.** A recorder that films a real race on the live site with captions and narration, cutting only the waits for blocks.

## Where the AI was checked

- Places, times and "answers check" are computed from the chain by every reader, not written by hand.
- Every mode passed a full race on testnet before it shipped, and the redesign went live only after a full race passed on it.
- The demo video labels its test wallet as standing in for the QoreX app.
