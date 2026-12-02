# Photo Finish

**Race your friends. The chain calls the photo finish.**

A puzzle race for two to eight players on QoreChain, in quick puzzles (four modes) and games (word guess, block puzzle), built for **Build Before Q-Day**, category **Quantum Pass**. Testnet only (`qorechain-diana`).

Most multiplayer games trust a game server to start everyone together, keep the clock and say who won. Photo Finish has no game server for any of that. The chain is the room, the clock and the referee:

- **The start block picks the puzzles.** When the host starts, that transaction's hash picks the puzzles (or scrambles the board), so nobody, the host included, can prepare. Every screen counts down from the same block.
- **Finishes are sealed.** When you solve all five, one transaction carries `sha256(race, your address, your answers)`. Players still racing can't read your answers off the chain, and nobody can copy your finish, because your address is inside it.
- **Block order is the photo finish.** Places are the order of the finish transactions: block, then position in the block. Not anyone's clock.
- **Answers open after the race.** Each player shows their answers; every screen checks them against the sealed finish and each riddle's answer hash. A place counts once it checks.
- **Every move is hybrid-signed.** QoreX signs each transaction with secp256k1 plus ML-DSA-87, and the board marks it.

- Live: https://photo-finish-neon.vercel.app

![The board: a photo-finish strip. Time runs left to right from the start block; each finish is a mark at its block.](docs/board.png)
- Code: https://github.com/frankclaw66-create/photo-finish

## Four modes

| Mode | Five of these | Where they come from |
|---|---|---|
| Riddles | "What has hands but can't clap?" | A server-side bank of 40, picked by the start hash |
| Unscramble | `T B U Q I` → QUBIT | 40 words, letters shuffled by the start hash |
| Math sprint | `47 × 6 + 13` | Made from the start hash itself: no bank, nothing to leak |
| Emoji | 🧱⛓️ → BLOCKCHAIN | A bank of 30 emoji pairs |

## Games

| Game | The race | Fair how |
|---|---|---|
| Word guess | Crack three hidden words of 4, 5 or 6 letters (host picks). Every guess must be a real word; each letter says right spot, wrong spot or not in it. | The server marks guesses, so answers never reach the page; finishes are sealed and checked against salted answer hashes after the race. |
| Block puzzle | One sliding board, 3 × 3 or 4 × 4 (host picks), scrambled by the start transaction's hash. Same board for everyone. | Your finish seals your move list; afterwards every screen replays it and checks it solves the board. No server involved. |

The host picks the mode; it's written into the opening transaction (`pf1 open <race> <name> <mode>`), so every screen agrees.

## Play

1. Open the site in the QoreX app's browser, on testnet.
2. **Host a race** (one transaction) and share the invite link, or **join** with a code (one transaction).
3. Alone? The host can **Add two bots**: test players with server-held keys that join, race at a human pace and show their answers, each step a hybrid-signed transaction like anyone else's.
4. The host presses **Start**. Countdown, then five riddles. Each answer is checked in your browser; nothing is sent until you finish.
5. Solve all five and approve the finish in QoreX. The board updates on every screen as finishes land.
6. When everyone has finished (or after 8 minutes), press **Show my answers** to confirm your place.

## On chain

A race is a mailbox address derived from its code (`bech32("qor", sha256("photo-finish/race/<code>")[0:20])`); nobody holds its key. Every move is a 1 uqor `MsgSend` to it with a memo:

```
pf1 open <race> <name> <mode> [opt]   host opens (riddles, unscramble, math, emoji, words, slide) and joins; opt = word length or board size
pf1 join <race> <name>       a player joins, before the start
pf1 go   <race>              host starts; this tx hash picks the riddles
pf1 done <race> <commit>     sha256("pf1|race|address|answers")
pf1 show <race> <answers>    after the race ends
```

Every reader folds these in block order with the same rules (`src/lib/race.ts`). Moves out of turn (joining after the start, finishing after the limit, showing answers early) are ignored, and the board counts them.

## The server's two jobs

It never decides who won.

1. **Riddles.** The bank stays on the server (`RIDDLE_BANK`; a sample is in `server/bank.sample.json`) so nobody can study it. A race's riddles are released only once its start transaction is in a block, picked by that transaction's hash, with answer hashes salted per race so players can check themselves.
2. **Bots.** Two test wallets with keys held by the server (`BOT_MNEMONICS`). Their ML-DSA-87 keys were registered with proof of possession, and every bot move is hybrid-signed.

## QoreChain pieces

| What | How |
|---|---|
| Scaffold | `create-qorechain-dapp` (`fullstack-web` template) |
| Wallet | QoreX: connect, then `signAndBroadcast` for every player move (hybrid secp256k1 + ML-DSA-87) |
| Balances | `@qorechain/sdk` (`client.rest.getAllBalances`) in the lobby |
| Bot signing | `@qorechain/qoresign`: `signHybrid`, `MsgRegisterPQCKey` with proof of possession |
| Reading a race | Cosmos tx search by `transfer.recipient`, `PQCHybridSignature` extension check |

## Run it

```bash
npm install
npm run dev                      # http://localhost:5188 (API routes run inside Vite)
npx tsx scripts/setup-bots.ts    # once: bot keys in .keys/ (git-ignored), ML-DSA-87 keys registered
npx tsx e2e/race.ts [mode]       # a whole race on testnet with a stand-in wallet and the bots
```

## Testnet addresses

| Address | Role |
|---|---|
| `qor1drcsusps0828tmkmzle8z0nfu3jmd89g5gp0ur` | Lovelace-bot |
| `qor18m0ankllw2l280xrsack9f8r3vn9qzu8cdc5h8` | Turing-bot |

Each race's mailbox address follows from its code.

## Limits, honestly

- Riddle answers are checked in the browser against salted hashes, so a determined player could brute-force a one-word answer instead of solving it. It would rarely be faster than thinking.
- The countdown uses the start block's time and your device's clock; places never do.
- Over many races the bank's answers become public through shown answers. The bank is meant to grow.
- The board updates per finish, not per riddle: a per-riddle transaction would mean a wallet prompt mid-race.

## Credits

Scaffolded with `create-qorechain-dapp`. Built on `@qorechain/sdk`, `@qorechain/qoresign`, `@qorechain/pqc` (via QoreSign), the QoreX wallet, `cosmjs-types`, `@noble/hashes`, `@scure/base`, `@scure/bip39`, React and Vite. Interface from the Slit-scan design (paper and ink, one accent that means "in a block", the board as a photo-finish strip). Built with Claude Code (Opus 5.5); how AI was used: [AI_USAGE.md](AI_USAGE.md).

MIT licence.
