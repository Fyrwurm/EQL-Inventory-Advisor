# Deploying the Free Cloudflare Worker Proxy (2 Minutes)

This Cloudflare Worker gives your GitHub Pages site (`https://fyrwurm.github.io/EQL-Inventory-Advisor/`) automatic **P99 Wiki** + **Lucy** + **Allakhazam** cross-referencing for you and your friends on Cloudflare's free tier (100,000 requests/day, \$0/month).

It is locked down to only accept requests from `https://fyrwurm.github.io` and only fetch public item pages from `p99.funcamp.net`, `lucy.allakhazam.com`, and `everquest.allakhazam.com`.

## Option 1: Deploy in the Cloudflare Dashboard (No CLI Needed)

1. Sign in (or create a free account) at https://dash.cloudflare.com/.
2. In the left sidebar, click **Workers & Pages** → **Create** → **Create Worker**.
3. Name it `eql-inventory-proxy` and click **Deploy**.
4. Click **Edit code**, replace the default code with the contents of `cloudflare-worker/worker.js`, and click **Deploy** again.
5. Copy your Worker URL — it will look like:
   ```
   https://eql-inventory-proxy.<your-subdomain>.workers.dev
   ```
6. Open `app.js` and set `PROXY_BASE_URL` at the top to your Worker URL (no trailing slash), then commit and push to `main`:
   ```js
   const PROXY_BASE_URL = 'https://eql-inventory-proxy.<your-subdomain>.workers.dev';
   ```
   *(You can also test it right away without editing `app.js` by visiting `https://fyrwurm.github.io/EQL-Inventory-Advisor/?proxy=https://eql-inventory-proxy.<your-subdomain>.workers.dev`.)*

## Verify It Works

Open your Worker's capabilities URL in your browser:
```
https://eql-inventory-proxy.<your-subdomain>.workers.dev/capabilities
```
You should see:
```json
{"p99Fallback":true,"lucyFallback":true}
```
Once connected, the header pill on your GitHub Pages site will show **`P99 + Lucy active`** and automatically cross-reference `Sell`/`Unknown` items.
