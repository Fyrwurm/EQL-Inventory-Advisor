# EQ Legends Inventory Advisor

A zero-server static web app for evaluating EverQuest Legends `/outputfile inventory` dumps (`*_rivervale-Inventory.txt`) across all classes.

## What It Tags

Every non-empty item is evaluated (with `+N` upgrade suffixes stripped so `+N` items are evaluated as their base item) and receives **all matching tags**:

| Tag | Source |
|---|---|
| **Epic** | `eqlegendstools.com/epic-quests/` (bundled snapshot) |
| **Sky** | `eqlegendstools.com/plane-of-sky-quests/` (bundled snapshot) |
| **Race** | `eqlegendstools.com/races/` (16 race unlock guides, bundled snapshot) |
| **Tradeskill** | `eqlegendstools.com/tradeskills/` (all 9 skill guides) + `eqlwiki.com` `Tradeskill recipes` & ingredient categories |
| **Quest** | `eqlwiki.com` `Related quests` section (live MediaWiki API, cached in IndexedDB) |
| **Effect** | `eqlwiki.com` `focus_effect`, Worn effects, Clicky effects, and effect categories |
| **Reagents** | `eqlwiki.com` & `p99.funcamp.net` spell reagent notes (e.g., `"Used as a reagent for ..."`, `"Reagent for ..."`) |
| **Spell** | `Spell: ...` and `Song: ...` scrolls (automatically strips prefix for `eqlwiki.com` lookups) |
| **Key** | `KeyRing` items, `Keys` wiki category, or item names containing `Key` / `Keyring` |
| **Container** | Equipped/bank bag containers, `Containers` wiki category, or `Capacity:` stat block |
| **Food/Drink** | Meals, snacks, banquets, drinks, and alcohol detected from wiki stat blocks & categories |
| **Void Fragment** | Items matching `Void Fragment` |
| **Mote** | Items matching `Mote` / `Motes` |
| **Weapon** | Items with `DMG` & `Atk Delay` (computes `Ratio = DMG / Delay`; tagged as Weapon instead of Equipment) |
| **Possible BIS** | Weapons with `Ratio > 0.8` |
| **Equipment** | Non-weapon equippable gear (`Slot:` stat block or Equipment category) |
| **Sell** | Verified item with none of the above tags |
| **Unknown** | Not found on `eqlwiki.com`, `eqlegendstools.com`, or (in local mode) `p99.funcamp.net` — includes quick links to EQLWiki Search, P99 Wiki, Allakhazam, and Google |

> **P99 Wiki fallback (`p99.funcamp.net`):** When running locally via `start-local.bat`, any item not found on `eqlwiki.com` automatically falls back to `https://www.p99.funcamp.net/` for Quests, Tradeskills, and Effects. On GitHub Pages (static-only, where CORS blocks direct fetches to `p99.funcamp.net`), direct one-click P99 Wiki links are provided on every item and Unknown row.

> **Advisory only:** Nothing is automatically protected from `Sell`. Equipped items, bags, and `(Exaltation)` augs are clearly shown with their `Location` so you decide what to keep or vendor.

## Privacy (Per-Person)

Each player's inventory file is read **strictly read-only** in their own browser and saved only in their browser's `localStorage` / `IndexedDB`. Nothing is uploaded to any server.

## Running Locally

1. Double-click **`start-local.bat`** (starts a local server at `http://localhost:8765` and opens your browser).
2. Click **Link Inventory File** (Chrome/Edge) and select your `<Character>_<server>-Inventory.txt` file from your EverQuest Legends folder.
3. Whenever you run `/outputfile inventory` in-game, click **Refresh Linked File** for an instant re-evaluation.
   * Alternatively, use **Import .txt File** or drag & drop any `*-Inventory.txt` file directly onto the page.

## Sharing with Friends (Free GitHub Pages Hosting)

1. Create a GitHub repository and push the contents of this folder.
2. In your repo, go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. The included `.github/workflows/deploy-pages.yml` will automatically refresh `data/reference-data.json` every Monday and publish the site to `https://<your-username>.github.io/<repo-name>/`.
4. Send the URL to your friends — each person links or drops their own `<Character>_<server>-Inventory.txt` file.

## Refreshing the Local Reference Snapshot

Double-click **`sync-reference-data.bat`** anytime to re-pull the latest Plane of Sky, Epic, Race, and Tradeskill data from `eqlegendstools.com`.
