# EQL Inventory Cleaner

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
| **Sell** | Found on `eqlwiki.com` with none of the above tags |
| **Unknown** | Not found on `eqlwiki.com` or `eqlegendstools.com` (includes quick links to EQLWiki Search, Allakhazam, and Google) |

> **Advisory only:** Nothing is automatically protected from `Sell`. Equipped items, bags, and `(Exaltation)` augs are clearly shown with their `Location` so you decide what to keep or vendor.

## Privacy (Per-Person)

Each player's inventory file is read **strictly read-only** in their own browser and saved only in their browser's `localStorage` / `IndexedDB`. Nothing is uploaded to any server.

## Running Locally

1. Double-click **`start-local.bat`** (starts a local server at `http://localhost:8765` and opens your browser).
2. Click **Link Inventory File** (Chrome/Edge) and select `C:\Games\EverQuest Legends\Logun_rivervale-Inventory.txt`.
3. Whenever you run `/outputfile inventory` in-game, click **Refresh Linked File** for an instant re-evaluation.
   * Alternatively, use **Import .txt File** or drag & drop any `*-Inventory.txt` file directly onto the page.

## Sharing with Friends (Free GitHub Pages Hosting)

1. Create a GitHub repository and push the contents of `C:\Docker\GitHub\EQL-inventory-cleaner`.
2. In your repo, go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. The included `.github/workflows/deploy-pages.yml` will automatically refresh `data/reference-data.json` every Monday and publish the site to `https://<your-username>.github.io/<repo-name>/`.
4. Send the URL to your friends (`Frump`, `Harammer`, etc.) — each person links or drops their own `*_rivervale-Inventory.txt` file.

## Refreshing the Local Reference Snapshot

Double-click **`sync-reference-data.bat`** anytime to re-pull the latest Plane of Sky, Epic, Race, and Tradeskill data from `eqlegendstools.com`.
