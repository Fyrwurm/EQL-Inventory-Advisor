<#
.SYNOPSIS
    Zero-dependency local static HTTP server for EQ Legends Inventory Advisor.
    Serving on http://localhost:8765 enables Chrome/Edge one-click File System Access linking.
#>
param(
    [int]$Port = 8765,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$prefix = "http://localhost:$Port/"

$mimeTypes = @{
    '.html' = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.ico'  = 'image/x-icon'
    '.txt'  = 'text/plain; charset=utf-8'
}

$listener = [System.Net.HttpListener]::new()
$listener.Prefixes.Add($prefix)
$listener.Start()

Write-Host "EQ Legends Inventory Advisor running at $prefix"
Write-Host "Press Ctrl+C to stop."

if (-not $NoBrowser) {
    Start-Process $prefix
}

try {
    while ($listener.IsListening) {
        $ctx = $listener.GetContext()
        $reqPath = $ctx.Request.Url.AbsolutePath.TrimStart('/')
        if ([string]::IsNullOrEmpty($reqPath)) { $reqPath = 'index.html' }

        # Local API: report capabilities (used by app.js to enable p99.funcamp.net & Lucy fallbacks)
        if ($reqPath -eq 'local-api/capabilities') {
            $json = '{"p99Fallback":true,"lucyFallback":true}'
            $buf = [System.Text.Encoding]::UTF8.GetBytes($json)
            $ctx.Response.ContentType = 'application/json; charset=utf-8'
            $ctx.Response.Headers.Add('Cache-Control', 'no-cache')
            $ctx.Response.ContentLength64 = $buf.Length
            $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
            $ctx.Response.Close()
            continue
        }

        # Local API: fetch a public item page from https://www.p99.funcamp.net/<page>
        if ($reqPath -eq 'local-api/p99') {
            $pageParam = $ctx.Request.QueryString['page']
            $ctx.Response.ContentType = 'application/json; charset=utf-8'
            $ctx.Response.Headers.Add('Cache-Control', 'no-cache')
            if ([string]::IsNullOrWhiteSpace($pageParam) -or $pageParam -match '[\r\n]' -or $pageParam.Contains('..')) {
                $ctx.Response.StatusCode = 400
                $buf = [System.Text.Encoding]::UTF8.GetBytes('{"found":false,"error":"Invalid page"}')
                $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
                $ctx.Response.Close()
                continue
            }
            $slug = ($pageParam.Trim() -replace ' ', '_')
            $encodedSlug = [System.Uri]::EscapeDataString($slug) -replace '%2F', '/'
            $targetUrl = "https://www.p99.funcamp.net/$encodedSlug"
            try {
                $r = Invoke-WebRequest -Uri $targetUrl -UseBasicParsing -TimeoutSec 15 -Headers @{ 'User-Agent' = 'EQ-Legends-Inventory-Advisor/1.0' }
                $bodyObj = @{ found = $true; url = $targetUrl; html = $r.Content }
            } catch {
                $bodyObj = @{ found = $false; url = $targetUrl; html = '' }
            }
            $json = $bodyObj | ConvertTo-Json -Compress
            $buf = [System.Text.Encoding]::UTF8.GetBytes($json)
            $ctx.Response.ContentLength64 = $buf.Length
            $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
            $ctx.Response.Close()
            continue
        }

        # Local API: fetch item flags from https://lucy.allakhazam.com/item.html?id=<EQ_ITEM_ID>
        if ($reqPath -eq 'local-api/lucy') {
            $idParam = $ctx.Request.QueryString['id']
            $ctx.Response.ContentType = 'application/json; charset=utf-8'
            $ctx.Response.Headers.Add('Cache-Control', 'no-cache')
            if ([string]::IsNullOrWhiteSpace($idParam) -or $idParam -notmatch '^\d{1,8}$') {
                $ctx.Response.StatusCode = 400
                $buf = [System.Text.Encoding]::UTF8.GetBytes('{"found":false,"error":"Invalid item ID"}')
                $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
                $ctx.Response.Close()
                continue
            }
            $targetUrl = "https://lucy.allakhazam.com/item.html?id=$idParam"
            try {
                $r = Invoke-WebRequest -Uri $targetUrl -UseBasicParsing -TimeoutSec 15 -Headers @{ 'User-Agent' = 'EQ-Legends-Inventory-Advisor/1.0' }
                $html = $r.Content
                $hasQuestFlag = [bool]($html -cmatch '\bQUEST ITEM\b')
                $hasTradeskillFlag = [bool]($html -match 'This item can be used in tradeskills')
                $hasFoodDrink = [bool]($html -match 'This is a (?:meal|snack|banquet|feast|drink|whistle wetter|refreshing drink|miraculous)')
                $hasContainer = [bool]($html -match 'Capacity:\s*\d+')
                $dmgVal = if ($html -match '\bDMG:\s*(\d+)') { [int]$Matches[1] } else { 0 }
                $delayVal = if ($html -match 'Atk\s*Delay:\s*(\d+)') { [int]$Matches[1] } else { 0 }
                $hasSlot = [bool]($html -match 'Slot:\s*[A-Z]')
                $azUrl = ''
                $azQuests = @()
                if ($html -match 'everquest\.allakhazam\.com/db/item\.html\?item=(\d+)') {
                    $azUrl = "https://everquest.allakhazam.com/db/item.html?item=$($Matches[1])"
                    try {
                        $azResp = Invoke-WebRequest -Uri $azUrl -UseBasicParsing -TimeoutSec 15 -Headers @{ 'User-Agent' = 'EQ-Legends-Inventory-Advisor/1.0' }
                        $azHtml = $azResp.Content
                        if ($azHtml -match 'This item is used in quests') {
                            $hasQuestFlag = $true
                            $qList = [System.Collections.Generic.List[string]]::new()
                            foreach ($qm in [regex]::Matches($azHtml, '/db/quest(?:\.html\?quest=|/)(\d+)[^>]*>([^<]+)<')) {
                                $qName = [System.Net.WebUtility]::HtmlDecode($qm.Groups[2].Value).Trim()
                                if ($qName -and $qName -ne 'Quest Name' -and -not $qList.Contains($qName)) {
                                    $qList.Add($qName)
                                }
                            }
                            $azQuests = @($qList | Select-Object -First 8)
                        }
                        if ($azHtml -match 'This item can be used in tradeskills') {
                            $hasTradeskillFlag = $true
                        }
                    } catch {
                        # Ignore Allakhazam follow-up failures
                    }
                }
                $bodyObj = @{
                    found          = $true
                    url            = $targetUrl
                    allakhazamUrl  = $azUrl
                    questFlag      = $hasQuestFlag
                    allakhazamQuests = $azQuests
                    tradeskillFlag = $hasTradeskillFlag
                    foodDrinkFlag  = $hasFoodDrink
                    containerFlag  = $hasContainer
                    weaponDmg      = $dmgVal
                    weaponDelay    = $delayVal
                    hasEquipSlot   = $hasSlot
                }
            } catch {
                $bodyObj = @{ found = $false; url = $targetUrl }
            }
            $json = $bodyObj | ConvertTo-Json -Compress
            $buf = [System.Text.Encoding]::UTF8.GetBytes($json)
            $ctx.Response.ContentLength64 = $buf.Length
            $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
            $ctx.Response.Close()
            continue
        }

        # Prevent directory traversal
        $safeRel = $reqPath -replace '/', [IO.Path]::DirectorySeparatorChar
        $fullPath = [IO.Path]::GetFullPath((Join-Path $root $safeRel))
        if (-not $fullPath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $fullPath -PathType Leaf)) {
            $ctx.Response.StatusCode = 404
            $buf = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
            $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
            $ctx.Response.Close()
            continue
        }

        $ext = [IO.Path]::GetExtension($fullPath).ToLowerInvariant()
        $ctx.Response.ContentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { 'application/octet-stream' }
        $ctx.Response.Headers.Add('Cache-Control', 'no-cache')
        $bytes = [System.IO.File]::ReadAllBytes($fullPath)
        $ctx.Response.ContentLength64 = $bytes.Length
        $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        $ctx.Response.Close()
    }
} finally {
    $listener.Stop()
    $listener.Close()
}
