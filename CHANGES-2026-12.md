# Change notes — December 2026

Local, review-ready changes. Scope was deliberately limited to code that needs
**no Google or Vercel access to make or verify**. Connecting the Ads account and
the Sheet, and the Vercel security hardening, are separate steps done once
access is granted.

## Summary

| # | Change | Files | Behaviour change |
| --- | --- | --- | --- |
| 1 | Google Ads **read-only by default** — the nine mutation tools are no longer registered unless explicitly enabled | `lib/mcp.ts`, `lib/flags.ts` | **Yes** — by default the server now exposes no Ads-mutation tool |
| 2 | **Developer token optional** — sent only when set, instead of throwing when absent | `lib/google-ads.ts`, `scripts/setup-check.ts` | No change for deployments that already have a token |
| 3 | New unit test + CI | `tests/write.test.ts`, `.github/workflows/ci.yml` | Test-only |
| 4 | Docs updated to match | `README.md`, `.env.example` | Docs-only |

Nothing was deleted: the mutation-tool code and its plan builders remain and are
still unit-tested, so Ads writes can be switched back on by configuration alone.

## 1. Google Ads read-only by default

The nine Ads mutation tools (`google_ads_set_campaign_budget`,
`google_ads_set_status`, `google_ads_add_keywords`, `google_ads_remove_keywords`,
`google_ads_set_keyword_bids`, `google_ads_add_negative_keywords`,
`google_ads_update_ad_copy`, `google_ads_create_campaign`,
`google_ads_create_ad_group`) are now registered **only** when the new flag is on:

```
ENABLE_ADS_WRITE_TOOLS=true
```

- **Unset / `false` / empty (default):** the tools are not registered at all, so
  there is no tool an AI client can call to change Ads. The server reads Ads and
  writes recommendations to the Sheet.
- **`true`:** the tools are registered again. Changes still require a non-empty
  `GOOGLE_ADS_WRITE_CUSTOMER_IDS` allowlist and the existing two-step
  confirm-token flow, so this is defence in depth, not a single switch.

The two **Sheet-write** tools (`worksheet_write_range`, `worksheet_append_rows`)
are unaffected — they are how recommendations are stored.

`whoami` now also returns `ads_write_tools_enabled` so a connected client can see
the state directly.

The flag parser lives in `lib/flags.ts` (dependency-free) so it is unit-testable
without importing the full MCP handler graph.

## 2. Developer token optional

Google sunset developer tokens on **2026-09-09**. The code previously did
`required('GOOGLE_ADS_DEVELOPER_TOKEN')`, which threw before any Ads call when the
token was absent — blocking any Cloud project created after the change.

Now `lib/google-ads.ts` adds the `developer-token` header only when the env var is
present, and `scripts/setup-check.ts` reports a missing token as a **warning**, not
a failure. Deployments that still have a token are unaffected.

## 3. Verification

```bash
npm run typecheck   # passes
npm test            # 28 tests, incl. the new ENABLE_ADS_WRITE_TOOLS test
```

> Note: running the tests locally needs a Node version where `tsx`/esbuild can
> spawn (Node 22, as in `engines` and the new CI). On very new Node builds (seen
> with Node 26 on Windows) esbuild can fail to spawn with `EBUSY`, which breaks
> the `tsx` test runner — unrelated to this code. CI pins Node 22 so the suite
> runs there regardless.

## 4. Not included here (need access / a decision)

- Connecting the Google Ads account and the master Sheet (env config).
- Deliberate Vercel security setup (Sensitive env vars, Preview deployment
  protection, `MCP_ALLOWED_ORIGINS`, `OAUTH_ALLOWED_SUBJECTS`, firewall rate
  limits).
- A dedicated recommendation engine / schema and scheduled reviews.
