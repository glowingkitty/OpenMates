# Web search providers: alternatives to the Brave Search API (December 2026)

Research date: 2026-12-21. Research only, nothing is integrated yet.
Scope: the web search app skill (results go to the LLM; snippets plus
`extra_snippets`) and the news, image and video search skills, all of which use
Brave today (`backend/shared/providers/brave/`).

Facts come from the providers' own docs, pricing and terms pages where we could
reach them. Items marked *(unverified)* come from third-party pages or could
not be confirmed on an official page. Prices change often. Read the live
pricing page and the current terms before signing anything. Many published
benchmarks are run by vendors who sell a competing API, so treat them as
rough guides only.

## Recommendation

| Role | Pick | Why, in plain words |
|---|---|---|
| **Best primary** | **Keep Brave**, and ask for Enterprise Zero Data Retention | Brave is still the only provider that has all of these at once: its own large index, web, news, image and video search in one API, and `extra_snippets`. Switching would mean adding two or three providers to cover what Brave covers alone. Grounding quality is good, though not the best. Brave's main weaknesses are pricing changes (the free tier ended in Feb 2026) and that zero data retention is only in the Enterprise plan. |
| **Best fallback** (web + news) | **Exa** | Exa has its own index and the top or near-top quality scores for LLM grounding. Its query-guided `highlights` are the closest match to `extra_snippets`. It has a `news` category and freshness controls. Zero data retention is included from the Growth plan, and EU data residency is available through sales. It is about $7 per 1,000 queries ($4 on the "lite" mode). The gap: it has no image or video search. |
| **Fallback for images and videos** | **Kagi Search API** (watch closely), else nothing | Kagi is the only privacy-minded alternative that covers web, news, images and videos in one API. It costs $12 per 1,000 and has been in public preview since May 2026, so it may still change. Microsoft Web IQ also covers all four for $7 per 1,000. But it forbids storing results, has no EU data residency and treats query data as Microsoft's own (separate controller), so it does not fit OpenMates. |
| **Best budget** | **Parallel Search** (or Staan for Europe) | Parallel costs from $1 per 1,000 queries with 10 results included, and it scored top or near top in grounding benchmarks. It offers fast and turbo modes and has a documented EU endpoint. Zero data retention needs its Scale plan. Staan costs EUR 2 per 1,000 for web search and EUR 4 for its AI content, with 1,000 free per month. |
| **Best EU / privacy** | **Staan** (the Qwant + Ecosia European index), with **Mojeek** as the second | Staan is a European-owned index hosted on OVHcloud in the EU. It says queries are not used for training, and it has an AI endpoint that returns content chunks and full page text. Limits: it covers only French, German and English (DE/FR/UK/US markets), has no news, image or video search, no SLA, and has been live for only about 16 months. Mojeek has its own UK index and European hosting, explicit "AI usage" rights, storage rights on its Business plan, 90-day retention by default with zero retention on request, and a DPA. Its index is small (about 9 billion pages). |

**Suggested setup:** keep Brave as the primary for all four skills. Add Exa as
the automatic fallback for web and news. Run a pilot of Staan (and Mojeek) on
German and French queries as the EU-sovereign option, perhaps offered to users
as a "European index" choice. Do not build on scraped-Google resellers or on
SearXNG.

**Before any integration:**
1. Run a small evaluation on about 200 real-style queries (synthetic, no user
   data) in English, German and French. Score answer correctness and latency.
2. Get each candidate's terms in writing. Check that results may be shown in
   an AI product, passed to an LLM and kept in a user's chat history, and that
   queries are not kept or used for training.
3. Sign a DPA with every provider used.

## Comparison table

Prices are list prices per 1,000 queries for the standard search call.

| Provider | Index | LLM content | News / Images / Video | Latency (indicative) | Price / 1k | Free tier | Rate limit | Privacy / hosting | Legal & terms | Stability |
|---|---|---|---|---|---|---|---|---|---|---|
| **Brave** (baseline) | Own, 35B+ pages | Snippet + up to 5 `extra_snippets`; LLM Context endpoint (1k–33k tokens, freshness filter) | Yes / Yes / Yes | ~0.5–1.2 s | $5 (Search); Answers $4 + tokens | $5 credit/month, card required (old 2k/month free tier ended Feb 2026) | 50 QPS | US company. Zero retention on Enterprise only; DPA-limited use on all plans | Storing results or training models needs a custom plan *(Sept 2026 terms update: unverified)* | Mature; pricing still changing |
| **Exa** | Own neural index | `text`, `highlights`, `summary`; `maxAgeHours` live fetch; date/domain filters | `news` category / No / No | ~0.45–0.75 s | $7 auto/fast, $4 lite; contents +$1 per 1k pages | $10/month credits, no card | 50 QPS (Growth) | US; SOC 2 Type II; ZDR from Growth; EU residency via sales | Display/storage terms: check ToS | Mature, top benchmark scores |
| **Tavily** | Cached copy plus live fetch; source not documented | `content` from up to 3 snippets, optional `raw_content`, `answer` | `topic=news` / images included in results / No | ~2 s | $8 pay-as-you-go → $5 on Growth | 1,000 credits/month | Not published | US entity, SCCs, SOC 2; no EU region; ZDR not confirmed | Not verified | Being acquired by Nebius (announced Feb 2026) |
| **Perplexity Search API** | Own ("same index as Perplexity") | Ranked results with a query-relevant snippet, dates, filters; 5 queries per request billed as 1 | Not documented | 0.2 s (fast mode, vendor claim) to several seconds | $5; Fast $1 | None found | 50 QPS | US; SOC 2; no training on API content; ZDR only with a written agreement; no EU region stated | Read API ToS | Launched 2025 |
| **Linkup** (France) | Not documented *(own-plus-partner hybrid: unverified)* | `searchResults`, `sourcedAnswer`, `structured`; deep mode | Not verified | n/a | $5 (results), $6 (answer); deep $50 | $20/month credit (work email) | Not published | EU company; GDPR, ISO 27001, SOC 2; EU-only processing and ZDR on Enterprise | Not verified | Young |
| **Parallel** | Own index plus live fetch | LLM-ready excerpts with publish date; `objective` plus multiple queries | No / preview image only / No | turbo ~0.2–0.3 s, fast ~0.7 s, advanced ~3 s | from $1 (10 results) | Free via MCP; $5/month on Build; up to $80 at signup | 600–3,000 requests/min | US; SOC 2; documented EU endpoint; ZDR only on Scale (async APIs keep data up to 8 days) | Not verified | Newer, fast-moving |
| **You.com** | Own plus blended sources | Up to 100 results per call; page extraction $1 per 1k | Not confirmed | n/a | $5 | $10 + $90 credits after verification (90 days) | Not published | US; ZDR on Enterprise only | Not checked | Established |
| **Jina** (Elastic) | Wraps an undisclosed upstream engine | Markdown results; full page text via Reader | No dedicated endpoints | ~2.5 s search | ≈ $0.50 (token-billed) | 10M tokens | 100–1,000 RPM | Owned by Elastic since Oct 2025; experimental EU option (Reader only); "do not cache" flag | Upstream source unknown, so legal risk unknown | Uncertain roadmap |
| **Kagi Search API** | Own small indexes (Teclis, TinyGem) plus blended upstream | Results with page-content snippets; Extract $4 per 1k pages | Yes / Yes / Yes (plus podcasts) | n/a | $12 | Not published | Not published | Strong privacy reputation; API data policy *(unverified)* | Not verified | Public preview since May 2026 |
| **Google-results resellers** (e.g. Serper, DataForSEO, Bright Data SERP) | None: scraped Google | Google snippets only | Yes / Yes / Yes | 1–3 s | ≈ $0.30–$2 | e.g. 2,500 free queries (Serper) | Varies | Varies; queries pass through to Google | **High risk.** Scraping breaks Google's terms. Google sued a SERP API vendor under the DMCA in Dec 2025; it dropped the case on 2026-12-17 *without prejudice*. Bad fit for a privacy product | Fragile by nature |
| **Microsoft Web IQ** (Bing successor) | Bing plus licensed data | Raw JSON: titles, URLs, snippets, timestamps; Browse $1 per 1k | Yes / Yes / Yes | 154 ms P95 (Microsoft's own claim) | $7 (Auto $8–9) | None; paid Azure only | 15 QPS default | Microsoft may log IP, query and results; separate GDPR controller; outside the DPA; **no EU data residency** | **No caching or storing**; excerpts at most 200 chars; attribution required | GA (Ignite 2026). Old Bing Search API retired 2025-08-11; "Grounding with Bing" ($14 per 1k) returns no raw results |
| **Google official** | Google | Custom Search JSON API closed to new customers and **shuts down 2027-01-01**; Gemini/Vertex grounding returns only a model answer, with strict display rules | n/a | n/a | $14 per 1k grounded queries *(unverified)* | 5k/month (grounding) | n/a | Logs some customer data temporarily | Cannot be used as a plain search API | Not an option |
| **Staan** (EUSP: Qwant + Ecosia) | Own European index (plus an unnamed "fallback") | Web Search (10 results); **Web Search for AI** (scored chunks and full page bodies); Fetch (URL to markdown, beta) | No / No / No | < 300 ms median | EUR 2 (web), EUR 4 (AI), Fetch EUR 0.50 | 1,000/month | Fetch 2 QPS; search not published; no SLA | **EU (OVHcloud), GDPR, no LLM training**, DPA on request; retention not stated | White-label allowed; ask for written caching and display terms | Young (prod since Aug 2025); FR/DE/EN only |
| **Mojeek** (UK) | Own (~9B pages) | Title, URL, query-dependent snippet only | Not on API page | n/a | GBP 2 (Startup), GBP 3 (Business) | Free credit on Startup (card required) | 5–10 QPS, 100k–400k/day | European infrastructure, no sub-processors, DPA, 90-day retention, ZDR on request | **"AI usage" allowed on all plans**; cache 1 h on Startup, storage on Business | Stable, small index |
| **Startpage** | Google results (resold) | n/a | n/a | n/a | No public API | n/a | n/a | Good consumer privacy | Scraping would break Startpage's and Google's terms | Not an option |
| **Qwant / Ecosia direct** | (Staan) | No public API; use Staan | n/a | n/a | n/a | n/a | n/a | n/a | Scraping is against their terms (bot protection) | Not an option |
| **SearXNG** (self-hosted) | None: metasearch over Google, Bing, Brave and others | Aggregated snippets | Yes / Yes / Yes (from upstream engines) | Variable | Server and proxy costs only | n/a | Upstream engines block or CAPTCHA datacenter IPs | Self-hosted, but queries still reach upstream engines | **Breaks upstream terms**; same legal risk as scraping | Unreliable at scale |
| **Marginalia** | Own "small web" index | Title, URL, description | No / No / No | n/a | Commercial key by email | Non-commercial key (CC-BY-NC-SA) | Not documented | Independent | Commercial key needed | Niche only |
| **Open Web Index** (OpenWebSearch.eu) | EU research index | Data downloads, no API yet | n/a | n/a | n/a | n/a | n/a | EU | Commercial licence not settled | Watch: API "in preparation" |
| **Firecrawl /search** | Upstream engines, source not confirmed | Search plus scraping of results | Not verified | n/a | ≈ $1.2–1.7 *(third-party)* | 500–1,000 credits | Plan-based | US | Upstream unknown | Established scraper |

Gone or not usable: the Bing Search API (retired 2025-08-11), Mullvad Leta
(retired 2025-11-27; it was only a proxy) and the Google Custom Search JSON API
(ends 2027-01-01).

## Notes per area

### Result quality for LLM grounding
- Independent scores disagree depending on who ran the test. In one
  2,182-question run (SimpleQA Verified and FreshQA), Parallel got 97.8%, Exa
  97.3%, a Google-results API 94.7%, Brave 93.1% and Tavily 91.8%. The vendor
  that ran it sells its own search API. In an agent benchmark (AIMultiple),
  Brave had the best overall agent score and the lowest latency.
- Perplexity's SimpleQA score was inflated in one test: its results included a
  copy of the benchmark with the answers.
- Closest match to `extra_snippets`: Exa `highlights`, Parallel excerpts,
  Tavily's multi-snippet `content`, Staan's scored chunks and Brave's own LLM
  Context endpoint. That last one is worth testing first, because it would
  need no new provider.

### News, images, video
Only Brave, Kagi, Microsoft Web IQ and the Google-results resellers cover all
three. Exa and Tavily cover news only (Tavily also returns images inside its
results). Whatever we choose, Brave or Kagi is needed for image and video
search unless we accept Web IQ's terms.

### Privacy and EU
- EU-owned and EU-hosted: Staan (France/Germany, OVHcloud) and Mojeek (UK,
  European infrastructure). Linkup is a French company with EU-only
  processing on Enterprise.
- US providers with an EU option: Parallel (EU endpoint), Exa (EU residency
  through sales). They remain subject to the US CLOUD Act.
- Zero data retention: Brave (Enterprise), Exa (Growth and above), Parallel
  (Scale, sync APIs), Perplexity (written agreement), Linkup (Enterprise),
  Mojeek (on request, included on Enterprise).
- Worst fit: Microsoft Web IQ, which may log queries and results, acts as a
  separate controller, sits outside the DPA and gives no EU residency.

### Own index versus scraping
Own index: Brave, Exa, Parallel, Perplexity, Kagi (partly), Staan, Mojeek and
Marginalia. Licensed: Microsoft Web IQ (Bing). Scraping or reselling Google
results: the SERP resellers, Startpage-based tools and SearXNG. Google's 2025
DMCA lawsuit against a SERP API vendor was dropped *without prejudice* on
2026-12-17, so the legal question is still open. Not documented: Tavily, Jina,
Linkup and Firecrawl.

### Stability
Ownership changes in the last 12 months: Jina was bought by Elastic (October
2025) and Tavily is being bought by Nebius (announced February 2026). Kagi's
API and Staan's Fetch are still preview or beta. Brave changed its pricing
twice in 2026.

## Sources

Brave
- https://brave.com/search/api/
- https://brave.com/blog/search-api-zero-data-retention/
- https://brave.com/learn/google-api-shutdown/
- https://www.implicator.ai/brave-drops-free-search-api-tier-puts-all-developers-on-metered-billing/ (secondary)
- https://apiserpent.com/blog/brave-search-changes-2026 (secondary)

Exa
- https://exa.ai/pricing
- https://docs.exa.ai/reference/search
- https://exa.ai/docs/reference/security

Tavily
- https://docs.tavily.com/documentation/api-reference/endpoint/search
- https://docs.tavily.com/documentation/api-credits
- https://help.tavily.com/articles/6781493822-data-retention
- https://nebius.com/newsroom/nebius-announces-agreement-to-acquire-tavily-to-add-agentic-search-to-its-ai-cloud-platform
- https://siliconangle.com/2026/02/10/ai-infrastructure-giant-nebius-buys-agentic-search-startup-tavily/

Perplexity
- https://www.perplexity.ai/api-platform/search-api
- https://docs.perplexity.ai/docs/search/quickstart
- https://docs.perplexity.ai/docs/getting-started/pricing
- https://docs.perplexity.ai/docs/resources/privacy-security.md

Linkup
- https://www.linkup.so/pricing
- https://docs.linkup.so/pages/security-and-privacy/overview

Parallel
- https://parallel.ai/pricing
- https://docs.parallel.ai/search/search-quickstart
- https://parallel.ai/articles/best-web-search-apis-eu-data-residency (vendor-written)
- https://parallel.ai/articles/best-fast-search-apis (vendor-written)

Microsoft
- https://learn.microsoft.com/en-us/lifecycle/announcements/bing-search-api-retirement
- https://www.microsoft.com/en-us/bing/apis/grounding-pricing
- https://learn.microsoft.com/en-us/azure/foundry-classic/agents/how-to/tools-classic/bing-grounding
- https://learn.microsoft.com/en-us/web-iq/resources/pricing
- https://learn.microsoft.com/web-iq/resources/faq
- https://www.microsoft.com/en-us/webiq/webiq-legal
- https://techcommunity.microsoft.com/blog/AzureDevCommunityBlog/whats-new-with-web-iq-ignite-2026-edition/4574183

Google
- https://developers.google.com/custom-search/v1/overview
- https://developers.google.com/custom-search/terms
- https://developers.google.com/web-search-service/overview
- https://docs.cloud.google.com/vertex-ai/generative-ai/docs/grounding/grounding-with-google-search
- https://docs.cloud.google.com/vertex-ai/generative-ai/docs/grounding/web-grounding-enterprise
- https://cloud.google.com/vertex-ai/generative-ai/pricing

Google-results resellers
- https://serper.dev
- https://dataforseo.com/pricing/serp/serp-api
- https://docs.brightdata.com/scraping-automation/serp-api/pricing-and-billing.md
- https://www.costbench.com/software/web-scraping/serper/ (secondary)

You.com, Jina, Kagi
- https://you.com/docs/administration/billing
- https://ir.elastic.co/News--Events/news/news-details/2025/Elastic-Completes-Acquisition-of-Jina-AI-a-Leader-in-Frontier-Models-for-Multimodal-and-Multilingual-Search/default.aspx
- https://jina.ai/api-dashboard/rate-limit
- https://kagi.com/api/pricing
- https://help.kagi.com/kagi/api/overview.html
- https://kagifeedback.org/d/10622-may-21st-2026-search-api-preview-opens-to-all-users

European and independent indexes
- https://docs.staan.ai/introduction
- https://staan.ai/faq
- https://techcrunch.com/2025/08/06/qwant-and-ecosia-debut-staan-a-european-search-index-that-aims-to-take-on-big-tech
- https://dotnetic.de/blog/in-search-of-a-european-search-engine-api/ (secondary)
- https://www.mojeek.com/services/search/web-search-api/
- https://about.marginalia-search.com/article/api
- https://docs.searxng.org/admin/searx.limiter.html
- https://github.com/searxng/searxng/issues/6371
- https://openwebsearch.eu/2026/04/
- https://www.privacyguides.org/news/2025/11/15/mullvad-set-to-retire-leta-search-proxy-on-nov-27-2025/
- https://www.firecrawl.dev/pricing.md

Benchmarks (mostly vendor-run)
- https://github.com/cloro-dev/web-search-api-benchmark
- https://cloro.com/blog/web-search-api-benchmark/
- https://websearchapi.space/blog/best-web-search-api (secondary)
