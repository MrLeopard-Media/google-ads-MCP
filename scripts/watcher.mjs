// Standalone status watcher -> Telegram alerts.
//
// Plain Node .mjs on purpose: this machine's Node breaks `tsx`, and this needs
// zero dependencies (built-in fetch + fs). Run with: node scripts/watcher.mjs
//
//   node scripts/watcher.mjs              run checks, alert only on a change
//   node scripts/watcher.mjs --heartbeat  always send a full status message
//   node scripts/watcher.mjs --test       just send a "watcher online" ping
//
// What it checks (each is skipped if its env vars are missing):
//   1. Google OAuth refresh token  -> the silent killer (7-day expiry while the
//      consent screen is in Testing). A failed refresh = token is dead.
//   2. Master Google Sheet reachable with that token.
//   3. HTTP health of the deployed app, if HEALTH_URL or MCP_RESOURCE_URL is set.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const STATE_FILE = join(HERE, ".watcher-state.json");

const MODE =
  process.argv.includes("--test") ? "test"
  : process.argv.includes("--heartbeat") ? "heartbeat"
  : "check";

// ---- env -------------------------------------------------------------------
// Parse .env.local ourselves so `node scripts/watcher.mjs` just works, with no
// reliance on --env-file (behaviour differs across Node versions here).
function loadEnv() {
  const env = { ...process.env };
  const path = join(ROOT, ".env.local");
  if (existsSync(path)) {
    for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) env[key] = val; // real env wins
    }
  }
  return env;
}
const env = loadEnv();

const TG_TOKEN = env.TELEGRAM_BOT_TOKEN;
const TG_CHAT = env.TELEGRAM_CHAT_ID;

async function sendTelegram(text) {
  if (!TG_TOKEN || !TG_CHAT) {
    console.log("[watcher] Telegram not configured; message was:\n" + text);
    return;
  }
  const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: TG_CHAT, text, disable_web_page_preview: true }),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.ok) console.error("[watcher] Telegram send failed:", JSON.stringify(body));
  return body.ok;
}

// ---- checks ----------------------------------------------------------------
// Each returns { name, ok, detail }.

async function checkGoogleToken() {
  const name = "google-auth";
  const { GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, GOOGLE_ADS_REFRESH_TOKEN } = env;
  if (!GOOGLE_ADS_CLIENT_ID || !GOOGLE_ADS_CLIENT_SECRET || !GOOGLE_ADS_REFRESH_TOKEN) {
    return null; // not configured; skip silently
  }
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: GOOGLE_ADS_CLIENT_ID,
        client_secret: GOOGLE_ADS_CLIENT_SECRET,
        refresh_token: GOOGLE_ADS_REFRESH_TOKEN,
        grant_type: "refresh_token",
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.access_token) {
      return { name, ok: true, detail: "refresh OK", _accessToken: body.access_token };
    }
    const err = body.error || `HTTP ${res.status}`;
    const hint = err === "invalid_grant"
      ? "refresh token is DEAD (expired/revoked) - re-mint with: npm run google:token"
      : String(body.error_description || err);
    return { name, ok: false, detail: hint };
  } catch (e) {
    return { name, ok: false, detail: "network error: " + e.message };
  }
}

// The 7-day cliff: in a "Testing" OAuth app, a refresh token dies 7 days after
// it was ISSUED, and using it does not reset that clock. This check knows the
// mint date (GOOGLE_TOKEN_MINTED_AT, an ISO date) and warns BEFORE the cliff
// instead of only after the token is already dead. Publishing the consent
// screen to Production removes the expiry entirely -> leave the var empty then.
function checkTokenExpiry() {
  const name = "token-expiry";
  const minted = env.GOOGLE_TOKEN_MINTED_AT;
  if (!minted) return null; // not calibrated (or app is in Production) -> skip
  const mintedAt = new Date(minted);
  if (isNaN(mintedAt)) return { name, ok: false, detail: `bad GOOGLE_TOKEN_MINTED_AT: ${minted}` };
  const ttlDays = Number(env.GOOGLE_TOKEN_TESTING_TTL_DAYS || 7);
  const warnDays = Number(env.GOOGLE_TOKEN_WARN_DAYS || 1.5); // start warning this many days out
  const ageDays = (Date.now() - mintedAt.getTime()) / 86400000;
  const remaining = ttlDays - ageDays;
  const rem = remaining.toFixed(1);
  if (remaining <= 0) {
    return { name, ok: false, detail: `token is PAST its ${ttlDays}d testing expiry (minted ${minted}) - re-mint: npm run google:token` };
  }
  if (remaining <= warnDays) {
    return { name, ok: false, detail: `token expires in ~${rem}d (minted ${minted}) - re-mint soon, or publish the OAuth app to Production` };
  }
  return { name, ok: true, detail: `~${rem}d left of the ${ttlDays}d testing window (minted ${minted})` };
}

async function checkSheet(accessToken) {
  const name = "master-sheet";
  const id = env.GOOGLE_SHEETS_SPREADSHEET_ID;
  if (!id || !accessToken) return null;
  try {
    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${id}?fields=spreadsheetId`,
      { headers: { authorization: `Bearer ${accessToken}` } },
    );
    if (res.ok) return { name, ok: true, detail: "readable" };
    const body = await res.json().catch(() => ({}));
    return { name, ok: false, detail: body?.error?.message || `HTTP ${res.status}` };
  } catch (e) {
    return { name, ok: false, detail: "network error: " + e.message };
  }
}

async function checkHealth() {
  const name = "http-health";
  let url = env.HEALTH_URL || env.MCP_RESOURCE_URL;
  if (!url || url.includes("YOUR-PROJECT")) return null; // not deployed yet
  try {
    const res = await fetch(url, { method: "GET", redirect: "manual" });
    // Any response under 500 means the server is up and routing.
    const ok = res.status < 500;
    return { name, ok, detail: `HTTP ${res.status} ${url}` };
  } catch (e) {
    return { name, ok: false, detail: `unreachable ${url}: ${e.message}` };
  }
}

// ---- state (only alert on change; avoid spamming) --------------------------
function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, "utf8")); } catch { return {}; }
}
function saveState(s) {
  try { writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); } catch {}
}

// ---- main ------------------------------------------------------------------
async function main() {
  if (MODE === "test") {
    const sent = await sendTelegram("Watcher online. This is a manual --test ping.");
    console.log(sent ? "test message sent" : "test message NOT sent");
    return;
  }

  const token = await checkGoogleToken();
  const results = [
    token,
    checkTokenExpiry(),
    await checkSheet(token?._accessToken),
    await checkHealth(),
  ].filter(Boolean);

  const prev = loadState();
  const now = new Date().toISOString();
  const nextState = { lastRun: now, checks: {} };
  const changed = [];

  for (const r of results) {
    nextState.checks[r.name] = r.ok;
    const was = prev.checks?.[r.name];
    if (was !== undefined && was !== r.ok) changed.push(r); // flipped since last run
    else if (was === undefined && !r.ok) changed.push(r);   // first-ever run, broken
  }

  const allOk = results.every((r) => r.ok);
  const line = (r) => `${r.ok ? "OK " : "FAIL"}  ${r.name}: ${r.detail}`;

  if (MODE === "heartbeat") {
    const header = allOk ? "Daily status: all systems OK" : "Daily status: ATTENTION NEEDED";
    await sendTelegram(`${header}\n\n${results.map(line).join("\n")}\n\n${now}`);
  } else if (changed.length > 0) {
    const broke = changed.some((r) => !r.ok);
    const header = broke ? "ALERT: a check started failing" : "Recovered: a check is healthy again";
    await sendTelegram(`${header}\n\n${changed.map(line).join("\n")}\n\n${now}`);
  } else {
    console.log(`[watcher] ${allOk ? "all OK" : "still failing"}, no change -> no message`);
  }

  saveState(nextState);
  for (const r of results) console.log(line(r));
}

main().catch(async (e) => {
  console.error("[watcher] crashed:", e);
  await sendTelegram("Watcher itself crashed: " + e.message).catch(() => {});
  process.exit(1);
});
