# Knightlight

Your personal chess training room. Review your games, practise your weaknesses, and play a human-like opponent that adapts as you improve—with spoken coaching and visual explanations, all running locally on your computer.

**[Download Knightlight](https://github.com/HyperCactus/knightlight/releases/latest)** · Windows, macOS, and Linux · No account or subscription

![Knightlight Overview with a playable position from the Opera Game, daily goal and accuracy by game phase](docs/screenshots/overview.png)

## Install

Download the file for your computer from the [latest release](https://github.com/HyperCactus/knightlight/releases/latest):

| Your computer | Download | Install |
| --- | --- | --- |
| **Windows 10/11** | `*_x64-setup.exe` | Run the installer, then open **Knightlight** from Start. |
| **Mac · Apple Silicon** (M1 or newer) | `*_aarch64.dmg` | Open the disk image and drag **Knightlight** into **Applications**. |
| **Mac · Intel** | `*_x64.dmg` | Open the disk image and drag **Knightlight** into **Applications**. |
| **Ubuntu / Zorin / Debian** | `*_amd64.deb` | Open in your software installer, choose **Install**, then launch **Knightlight** from the app menu. |

macOS 14+ and 64-bit Windows/Linux are supported; DEB builds target Ubuntu 24.04+, Zorin 18+, and Debian 13+. No Rust, Python, or model setup is needed. Windows may download Microsoft's WebView2 runtime during installation. The app works offline afterward.

Mac users who see **“Knightlight.app” is damaged** on version 0.2.14 or earlier should replace the app with the latest DMG. macOS may still ask for approval because Knightlight uses an ad hoc signature and has no Apple notarization. See the [first-launch guide](docs/DESKTOP.md#first-launch) for help with Mac and Windows prompts.

## Features

- **[Bring in your Chess.com games](docs/USER-GUIDE.md#chesscom-sync).** Enter your public username once to import recent games and automatically check for new ones. You can also import PGN files offline.
- **Start with a real decision.** Compare your opening, middlegame and endgame accuracy as White or Black. Try a position from a recent game before seeing what you played.
- **Training tailored to you.** Practise positions from your own games and a bank of 100,000 offline puzzles. Try a five-position **Puzzle test** with the themes hidden, or return to missed positions across sessions.
- **Opening practice.** Learn 12 lines from either side. Start where your game took a different turn, replay the ideas behind each move, then test yourself from memory.
- **Endgames.** Mate with a queen or rook, promote a pawn, or find the only draw. Turn on the move map to compare winning moves and stalemate traps.
- **An opponent that grows with you.** Play White, Black or a random side. Let the bot adapt or pick a rating from 400 to 2,400.
- **A coach you can see and hear.** Watch the reply that refutes a guess, replay a combination you found, and check what you remember. Local narration follows the board.
- **Game review that teaches.** [Find a game](docs/USER-GUIDE.md#pick-up-where-you-left-off) by player, date or result. Jump to your blunders, replay turning points with **Second chance**, or try **What if?** against the adaptive bot.
- **Progress that sticks.** Daily goals, XP, spaced review, and a history-weighted practice rating. Import/export PGNs; bot games save automatically.
- **Make it comfortable.** Dark mode, board themes, optional threat overlays, adjustable narration, sound controls, and reduced motion.

<details>
<summary>More screenshots</summary>

### Compare your endgame moves

![Endgame move map showing one checkmate, two stalemate traps and several longer wins](docs/screenshots/endgames.png)

### Learn an opening

![The Italian Game in opening practice, showing how the white bishop puts pressure on the f7 pawn](docs/screenshots/openings.png)

### Review your games

![Game review showing the Opera Game, move assessment, and evaluation chart](docs/screenshots/review.png)

### Try another move

![What if mode comparing two defences and showing how a pawn covers the square attacked by the queen](docs/screenshots/explore.png)

### Play and learn

![Play and coach mode with a live board and opponent controls](docs/screenshots/play.png)

### Practise a tactic

![Knightlight’s training room, with a chess puzzle and contextual coach](docs/screenshots/training.png)

</details>

Screenshots use a separate example library featuring Paul Morphy’s Opera Game.

## More information

Games, settings, and learning progress stay in a separate local profile and survive app upgrades. Automatic updates are available on Windows, macOS, and Linux AppImage; DEB installations update through a newer package. [Installation and data details →](docs/DESKTOP.md)

An optional browser edition is also available. See the [web guide](docs/WEB.md). For controls and the learning algorithms, read the [user guide](docs/USER-GUIDE.md) and [teaching notes](docs/TEACHING.md).

**Contribute:** bug reports, ideas, and pull requests are welcome. Start with [contributing](CONTRIBUTING.md) and the [development guide](docs/DEVELOPMENT.md).

**Licence:** Knightlight’s original source is [Apache 2.0](LICENSE). Bundled engines, models, artwork, and other dependencies retain their own licences, including GPL/AGPL terms for compiled distributions. See [NOTICE](NOTICE) and [component credits](docs/DESKTOP-NOTICES.md).
