/**
 * Small, dependency-free environment feature flags, kept here so they can be
 * read and unit-tested without importing the full MCP handler graph.
 */

/**
 * Google Ads mutation tools are OFF by default, so the server is read-only on
 * Google Ads: it reads performance and writes recommendations into the master
 * Sheet, but exposes no tool that can change a campaign, budget, keyword or ad.
 * Set ENABLE_ADS_WRITE_TOOLS=true to deliberately register them again; even
 * then every change still needs a non-empty GOOGLE_ADS_WRITE_CUSTOMER_IDS
 * allowlist and the two-step confirm-token flow. The Sheet-write tools are
 * unaffected by this flag.
 */
export const adsWriteToolsEnabled = () => /^(1|true|yes|on)$/i.test((process.env.ENABLE_ADS_WRITE_TOOLS || '').trim());
