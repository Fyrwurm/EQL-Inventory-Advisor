<#
.SYNOPSIS
    Syncs public reference data (Plane of Sky, Epic Quests, Race Unlocks, Tradeskill Guides)
    from https://eqlegendstools.com into data/reference-data.json and data/reference-data.js.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$rootDir = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $rootDir 'data'
if (-not (Test-Path $dataDir)) {
    New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
}

$headers = @{ 'User-Agent' = 'EQ-Legends-Inventory-Advisor/1.0 (+https://eqlwiki.com)' }

function Normalize-ItemKey {
    param([string]$Name)
    if ([string]::IsNullOrWhiteSpace($Name)) { return '' }
    $s = [System.Net.WebUtility]::HtmlDecode($Name)
    $s = $s.Trim()
    # Replace backticks and smart quotes with standard apostrophe
    $s = $s -replace '[`’‘]', "'"
    # Strip trailing +N upgrade suffix
    $s = $s -replace '\s+\+\d+$', ''
    # Strip (Exaltation) suffix
    $s = $s -replace '\s*\(Exaltation\)\s*$', ''
    # Collapse whitespace and lowercase
    $s = ($s -replace '\s+', ' ').Trim().ToLowerInvariant()
    return $s
}

function Add-Entry {
    param(
        [hashtable]$Map,
        [string]$ItemName,
        [string]$Detail
    )
    $key = Normalize-ItemKey $ItemName
    if ([string]::IsNullOrWhiteSpace($key) -or $key.Length -lt 2) { return }
    if (-not $Map.ContainsKey($key)) {
        $Map[$key] = [System.Collections.Generic.List[string]]::new()
    }
    if (-not [string]::IsNullOrWhiteSpace($Detail) -and -not $Map[$key].Contains($Detail)) {
        $Map[$key].Add($Detail)
    }
}

Write-Host "Fetching Plane of Sky quests..."
$skyMap = @{}
$skyHtml = (Invoke-WebRequest -Uri 'https://eqlegendstools.com/plane-of-sky-quests/' -UseBasicParsing -Headers $headers -TimeoutSec 30).Content
$skyPattern = 'data-progress-key="([^"]+)"[^>]*>.*?<strong class="quest-progress-name">([^<]+)</strong>'
foreach ($m in [regex]::Matches($skyHtml, $skyPattern, [System.Text.RegularExpressions.RegexOptions]::Singleline)) {
    $parts = $m.Groups[1].Value -split '\|'
    $itemName = [System.Net.WebUtility]::HtmlDecode($m.Groups[2].Value).Trim()
    $cls = if ($parts.Count -ge 1) { (Get-Culture).TextInfo.ToTitleCase($parts[0]) } else { '' }
    $reward = if ($parts.Count -ge 3) { (Get-Culture).TextInfo.ToTitleCase($parts[2]) } else { '' }
    $detail = if ($cls -and $reward) { "$cls - $reward" } elseif ($cls) { $cls } else { 'Plane of Sky' }
    Add-Entry -Map $skyMap -ItemName $itemName -Detail $detail
}
Write-Host "  Sky items extracted: $($skyMap.Count)"

Write-Host "Fetching Epic quests..."
$epicMap = @{}
$epicHtml = (Invoke-WebRequest -Uri 'https://eqlegendstools.com/epic-quests/' -UseBasicParsing -Headers $headers -TimeoutSec 30).Content
$epicScripts = [regex]::Matches($epicHtml, '(?s)<script[^>]*>(.*?)</script>')
$epicScript = ($epicScripts | Where-Object { $_.Groups[1].Value.Length -gt 50000 } | Select-Object -First 1).Groups[1].Value

if ($epicScript) {
    # Map class codes to readable names from CLASSES={BRD:["Bard",...]}
    $classNames = @{}
    foreach ($cm in [regex]::Matches($epicScript, '([A-Z]{3}):\["([^"]+)"')) {
        $classNames[$cm.Groups[1].Value] = $cm.Groups[2].Value
    }

    # Parse EPIC rewards: EPIC={BRD:["Singing Short Sword"],...}
    if ($epicScript -match 'EPIC=\{([^}]+)\}') {
        foreach ($em in [regex]::Matches($Matches[1], '([A-Z]{3}):\[([^\]]+)\]')) {
            $clsCode = $em.Groups[1].Value
            $clsLabel = if ($classNames.ContainsKey($clsCode)) { $classNames[$clsCode] } else { $clsCode }
            foreach ($im in [regex]::Matches($em.Groups[2].Value, '"([^"]+)"')) {
                Add-Entry -Map $epicMap -ItemName $im.Groups[1].Value -Detail "$clsLabel Epic Reward"
            }
        }
    }

    # Parse per-class DATA.XXX=[...] blocks for {ItemName} and {ItemName|Display}
    $dataMatches = [regex]::Matches($epicScript, 'DATA\.([A-Z]{3})=')
    for ($i = 0; $i -lt $dataMatches.Count; $i++) {
        $clsCode = $dataMatches[$i].Groups[1].Value
        $clsLabel = if ($classNames.ContainsKey($clsCode)) { $classNames[$clsCode] } else { $clsCode }
        $startIdx = $dataMatches[$i].Index
        $endIdx = if ($i + 1 -lt $dataMatches.Count) { $dataMatches[$i + 1].Index } else { [Math]::Min($epicScript.Length, $startIdx + 25000) }
        $chunk = $epicScript.Substring($startIdx, $endIdx - $startIdx)
        foreach ($im in [regex]::Matches($chunk, '\{([^{}|]+?)(?:\|([^{}]+?))?\}')) {
            $rawName = $im.Groups[1].Value.Trim()
            # Filter out JS object syntax or template tokens
            if ($rawName -match '[:;=>]' -or $rawName.Length -gt 80) { continue }
            Add-Entry -Map $epicMap -ItemName $rawName -Detail "$clsLabel Epic"
        }
    }

    # Also capture shared Ranger/Druid steps in function shared(e)
    if ($epicScript -match '(?s)function shared\(e\)\{(.*?)DATA\.') {
        foreach ($im in [regex]::Matches($Matches[1], '\{([^{}|]+?)(?:\|([^{}]+?))?\}')) {
            $rawName = $im.Groups[1].Value.Trim()
            if ($rawName -match '[:;=>]' -or $rawName.Length -gt 80) { continue }
            Add-Entry -Map $epicMap -ItemName $rawName -Detail 'Druid / Ranger Epic'
        }
    }
}
Write-Host "  Epic items extracted: $($epicMap.Count)"

Write-Host "Building Race Unlock item list (from eqlegendstools.com/races/*)..."
$raceMap = @{}
# Curated directly from the 16 race unlock walkthrough pages on eqlegendstools.com/races/
$raceItems = @(
    @{ Item = 'Lion Meat Shipment'; Race = 'Barbarian' },
    @{ Item = 'Lion Delight'; Race = 'Barbarian' },
    @{ Item = 'Red Wine'; Race = 'Dark Elf' },
    @{ Item = 'Kiola Nut'; Race = 'Dwarf / Human (Freeport)' },
    @{ Item = 'Water Flask'; Race = 'Dwarf / Human (Freeport) / Iksar' },
    @{ Item = 'Tumpy Tonic'; Race = 'Dwarf / Human (Freeport)' },
    @{ Item = 'Dwarven Wire'; Race = 'Dwarf' },
    @{ Item = 'Kobold Molar'; Race = 'Erudite' },
    @{ Item = "Capt. Orlin's Spiced Ale"; Race = 'Erudite' },
    @{ Item = 'Phosphorous Powder'; Race = 'Froglok' },
    @{ Item = 'Minotaur Horn'; Race = 'Gnome' },
    @{ Item = 'Shiny Card'; Race = 'Gnome' },
    @{ Item = 'Bandages'; Race = 'Halfling' },
    @{ Item = 'Muffin'; Race = 'High Elf / Wood Elf / Ogre' },
    @{ Item = 'White Wine'; Race = 'High Elf / Wood Elf' },
    @{ Item = 'Bat Wing'; Race = 'High Elf' },
    @{ Item = 'Bottle of Milk'; Race = 'Human / Half Elf (Freeport)' },
    @{ Item = 'A Note'; Race = 'Human / Half Elf (Freeport)' },
    @{ Item = 'Brandy'; Race = 'Human / Half Elf (Qeynos)' },
    @{ Item = 'Honey Mead'; Race = 'Human / Half Elf (Qeynos)' },
    @{ Item = 'Metal Bits'; Race = 'Iksar' },
    @{ Item = 'Small Piece of Ore'; Race = 'Iksar' },
    @{ Item = 'Small Piece of High Quality Ore'; Race = 'Iksar' },
    @{ Item = 'Small Brick of High Quality Ore'; Race = 'Iksar' },
    @{ Item = 'Smithing Chisel'; Race = 'Iksar' },
    @{ Item = 'Fruit'; Race = 'Ogre' },
    @{ Item = 'Muffin Crate'; Race = 'Ogre' },
    @{ Item = 'Muffin Tin'; Race = 'Ogre' },
    @{ Item = 'Clump of Dough'; Race = 'Ogre' },
    @{ Item = 'Deathfist Slashed Belt'; Race = 'Troll' },
    @{ Item = 'Grub Locker'; Race = 'Troll' },
    @{ Item = 'Skunk Scent Gland'; Race = 'Kerran' },
    @{ Item = "Heretic's Toy"; Race = 'Kerran' },
    @{ Item = 'Fish Dinner'; Race = 'Kerran' },
    @{ Item = 'Fang Tooth'; Race = 'Kerran' }
)
foreach ($ri in $raceItems) {
    Add-Entry -Map $raceMap -ItemName $ri.Item -Detail $ri.Race
}

Write-Host "Fetching Alanna's Race Unlock Guide from eqlwiki.com..."
try {
    $alannaResp = Invoke-RestMethod -Uri "https://eqlwiki.com/api.php?action=parse&page=User:Alanna/Alanna%27s_Race_Unlock_Guide&prop=wikitext&format=json" -Headers $headers -TimeoutSec 30
    $alannaWt = $alannaResp.parse.wikitext.'*'
    if ($alannaWt) {
        # Split into top-level == Section == blocks
        $sectionMatches = [regex]::Matches($alannaWt, '(?m)^==\s*([^=]+?)\s*==\s*$')
        $candidateByTitle = @{} # title -> HashSet of race names
        for ($i = 0; $i -lt $sectionMatches.Count; $i++) {
            $raceTitle = $sectionMatches[$i].Groups[1].Value.Trim()
            if ($raceTitle -eq 'Introduction') { continue }
            $start = $sectionMatches[$i].Index + $sectionMatches[$i].Length
            $end = if ($i + 1 -lt $sectionMatches.Count) { $sectionMatches[$i + 1].Index } else { $alannaWt.Length }
            $secBody = $alannaWt.Substring($start, $end - $start)
            foreach ($lm in [regex]::Matches($secBody, '\[\[([^\]|#]+)(?:\|[^\]]+)?\]\]')) {
                $pageTitle = $lm.Groups[1].Value.Trim()
                if ($pageTitle -match '^(Category|File|Image|User|Template|Special):') { continue }
                if (-not $candidateByTitle.ContainsKey($pageTitle)) {
                    $candidateByTitle[$pageTitle] = [System.Collections.Generic.HashSet[string]]::new()
                }
                [void]$candidateByTitle[$pageTitle].Add($raceTitle)
            }
        }

        # Batch-verify which linked pages are actual Items (Category:Items) on eqlwiki.com
        $allTitles = @($candidateByTitle.Keys)
        $batchSize = 40
        $alannaItemCount = 0
        for ($i = 0; $i -lt $allTitles.Count; $i += $batchSize) {
            $batch = $allTitles[$i..([Math]::Min($i + $batchSize - 1, $allTitles.Count - 1))]
            $titlesParam = [System.Uri]::EscapeDataString(($batch -join '|'))
            $qUrl = "https://eqlwiki.com/api.php?action=query&prop=categories&cllimit=500&redirects=1&titles=$titlesParam&format=json"
            $qResp = Invoke-RestMethod -Uri $qUrl -Headers $headers -TimeoutSec 30

            # Build normalized + redirect maps
            $normMap = @{}
            foreach ($n in $qResp.query.normalized) { $normMap[$n.from] = $n.to }
            $redirMap = @{}
            foreach ($rd in $qResp.query.redirects) { $redirMap[$rd.from] = $rd.to }

            $itemPages = @{}
            foreach ($pProp in $qResp.query.pages.PSObject.Properties) {
                $pg = $pProp.Value
                $cats = @($pg.categories | ForEach-Object { $_.title })
                if ($cats -contains 'Category:Items') {
                    $itemPages[$pg.title] = $true
                }
            }

            foreach ($origTitle in $batch) {
                $resolved = if ($normMap.ContainsKey($origTitle)) { $normMap[$origTitle] } else { $origTitle }
                $hops = 0
                while ($redirMap.ContainsKey($resolved) -and $hops -lt 5) {
                    $resolved = $redirMap[$resolved]
                    $hops++
                }
                if ($itemPages.ContainsKey($resolved)) {
                    $alannaItemCount++
                    foreach ($rn in $candidateByTitle[$origTitle]) {
                        Add-Entry -Map $raceMap -ItemName $resolved -Detail "$rn (Alanna's Guide)"
                    }
                }
            }
        }
        Write-Host "  Alanna's Guide verified item links: $alannaItemCount"
    }
} catch {
    Write-Warning "Failed to fetch Alanna's Race Unlock Guide: $($_.Exception.Message)"
}
Write-Host "  Total Race Unlock items: $($raceMap.Count)"

Write-Host "Fetching Tradeskill guides..."
$tsMap = @{}
$tsIndex = (Invoke-WebRequest -Uri 'https://eqlegendstools.com/tradeskills/' -UseBasicParsing -Headers $headers -TimeoutSec 30).Content
$tsLinks = [regex]::Matches($tsIndex, 'href=["''](/tradeskills/[^"'']+/)["'']') | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique

foreach ($tl in $tsLinks) {
    $skillName = ($tl -replace '^/tradeskills/|/$', '')
    $skillTitle = (Get-Culture).TextInfo.ToTitleCase($skillName)
    $pageHtml = (Invoke-WebRequest -Uri "https://eqlegendstools.com$tl" -UseBasicParsing -Headers $headers -TimeoutSec 30).Content
    if ($pageHtml -match '(?s)<main[^>]*>(.*?)</main>') {
        $mainHtml = $Matches[1]
        # Extract ingredient <li> items (exclude nav/breadcrumb/vendor table items)
        foreach ($lm in [regex]::Matches($mainHtml, '(?s)<li[^>]*>(.*?)</li>')) {
            $raw = [System.Net.WebUtility]::HtmlDecode(($lm.Groups[1].Value -replace '<[^>]+>', '')).Trim()
            if ([string]::IsNullOrWhiteSpace($raw) -or $raw.Length -gt 120) { continue }
            # Skip instructional sentences (containing verbs/periods)
            if ($raw -match '\.\s|\bCombine\b|\bUse\b|\bBuy\b|\bPurchase\b|\bRequires\b|\bTrivial\b|\bSkill\b|\bMake\b|\bSave\b|\bKeep\b|\bFarm\b|\bVendor\b') { continue }

            # Strip parenthetical notes like (returned), (optional), (sold by ...)
            $clean = ($raw -replace '\([^)]*\)', '').Trim()
            # Split alternatives like "Bear Meat, Lion Meat, Mammoth Meat, or Wolf Meat"
            $candidates = @()
            if ($clean -match ',\s*or\s+|\s+or\s+') {
                $candidates = ($clean -replace ',\s*or\s+', ',' -replace '\s+or\s+', ',') -split ','
            } else {
                $candidates = @($clean)
            }
            foreach ($cand in $candidates) {
                $c = $cand.Trim()
                # Strip leading quantity e.g. "1 ", "2 ", "1x ", "2x "
                $c = ($c -replace '^\d+x?\s+', '').Trim()
                # Strip trailing punctuation
                $c = ($c -replace '[:;,\.]+$', '').Trim()
                if ($c.Length -ge 3 -and $c.Length -le 60 -and $c -notmatch '^\d+$') {
                    Add-Entry -Map $tsMap -ItemName $c -Detail "$skillTitle Guide"
                    # Also add singular form if it ends in 's' (e.g. "Clumps of Dough" -> "Clump of Dough", "Bat Wings" -> "Bat Wing")
                    if ($c -match '^(.+?)s(\s+of\s+.+)$') {
                        Add-Entry -Map $tsMap -ItemName "$($Matches[1])$($Matches[2])" -Detail "$skillTitle Guide"
                    } elseif ($c -match 's$' -and $c -notmatch 'ss$|us$|is$|ies$|Pants|Boots|Gloves|Bracers|Spices|Sauces|Noodles|Vegetables|Bandages|Bits|Chips') {
                        Add-Entry -Map $tsMap -ItemName ($c.Substring(0, $c.Length - 1)) -Detail "$skillTitle Guide"
                    }
                }
            }
        }
    }
}
Write-Host "  Tradeskill guide items extracted: $($tsMap.Count)"

# Convert hashtables with Lists to plain sorted hashtables for clean JSON serialization
function ConvertTo-PlainMap {
    param([hashtable]$Map)
    $out = [ordered]@{}
    foreach ($k in ($Map.Keys | Sort-Object)) {
        $out[$k] = @($Map[$k])
    }
    return $out
}

$payload = [ordered]@{
    generatedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    sources     = @(
        'https://eqlegendstools.com/plane-of-sky-quests/',
        'https://eqlegendstools.com/epic-quests/',
        'https://eqlegendstools.com/races/',
        'https://eqlwiki.com/User:Alanna/Alanna%27s_Race_Unlock_Guide',
        'https://eqlegendstools.com/tradeskills/'
    )
    counts      = [ordered]@{
        sky        = $skyMap.Count
        epic       = $epicMap.Count
        race       = $raceMap.Count
        tradeskill = $tsMap.Count
    }
    sky         = ConvertTo-PlainMap $skyMap
    epic        = ConvertTo-PlainMap $epicMap
    race        = ConvertTo-PlainMap $raceMap
    tradeskill  = ConvertTo-PlainMap $tsMap
}

$json = $payload | ConvertTo-Json -Depth 5 -Compress
$jsonPath = Join-Path $dataDir 'reference-data.json'
$jsPath = Join-Path $dataDir 'reference-data.js'

[System.IO.File]::WriteAllText($jsonPath, $json, [System.Text.UTF8Encoding]::new($false))
[System.IO.File]::WriteAllText($jsPath, "window.EQL_REFERENCE_DATA = $json;`n", [System.Text.UTF8Encoding]::new($false))

Write-Host "Wrote $jsonPath ($([Math]::Round($json.Length / 1024, 1)) KB)"
Write-Host "Wrote $jsPath"
