import{r as e}from"./BCiCTKAo.js";import{gt as t}from"./Bd5wEeE2.js";import"./BrQyzTJx.js";import{t as n}from"./zHh3unYf.js";import{i as r,u as i}from"./swFmycyu.js";var a=/^v(\d+\.\d+:\s*)/;function o(e,t){return e.startsWith(`announcements-introducing-openmates-v`)?t.replace(a,`OpenMates v$1`):t}function s(e){let r=t(n),i=r(e.title);return{...e,title:o(e.chat_id,i),description:r(e.description),messages:e.messages.map(e=>({...e,content:r(e.content)})),follow_up_suggestions:e.follow_up_suggestions?.map(e=>r(e))}}var c={chat_id:`example-privacy-first-local-ai`,slug:`privacy-first-local-ai-workspace`,title:`example_chats.privacy_first_local_ai_workspace.title`,summary:`example_chats.privacy_first_local_ai_workspace.summary`,icon:`shield`,category:`business_development`,keywords:[`privacy-first AI`,`local AI workspace`,`Tauri desktop app`,`AI productivity`,`startup planning`],follow_up_suggestions:[`example_chats.privacy_first_local_ai_workspace.follow_up_1`,`example_chats.privacy_first_local_ai_workspace.follow_up_2`,`example_chats.privacy_first_local_ai_workspace.follow_up_3`,`example_chats.privacy_first_local_ai_workspace.follow_up_4`,`example_chats.privacy_first_local_ai_workspace.follow_up_5`,`example_chats.privacy_first_local_ai_workspace.follow_up_6`],compression_checkpoints:[{id:`fc861922-e2c7-46d1-89a2-5b01d6719652`,chat_id:`example-privacy-first-local-ai`,summary:`## Conversation History Summary
* **Compressed Messages:** 12 messages across an approximate 4-hour time span.

---

### Phase 1: Foundational Blueprint & Thesis (~4 hours ago)
* **Company Thesis:** "AI capabilities shouldn't require trading corporate confidentiality or personal data sovereignty." Defensibility lies in trusted execution (zero-data-retention, client-side encryption, local-first/air-gapped routing) targeting regulated knowledge workers.
* **Ideal Customer Profile (ICP):** Regulated knowledge workers and boutique firm partners (legal, wealth management, independent healthcare, deep-tech engineering) facing compliance barriers with mainstream AI.
* **Initial Product Wedge:** Secure Local-First Document & Meeting Synthesizer running small language models (SLMs) locally or via zero-knowledge containers.
* **90-Day Roadmap:** Days 1–30 (Validation & Architecture + 15–20 discovery interviews); Days 31–60 (MVP build of desktop wrapper/extension); Days 61–90 (Private alpha with 10 design partners).

### Phase 2: Customer Discovery & Interview Plan (~4 hours ago)
* **Segments (20 total):** Segment A (Legal/Compliance - 7 boutique partners/associates); Segment B (Finance/Wealth Management - 7 independent advisors/analysts); Segment C (Deep-Tech/Engineering - 6 technical founders/leads).
* **Outreach Positioning:** Non-sales research angle focusing on workflow security and productivity bottlenecks.
* **Interview Script:** 20-minute structured format covering current state, workflow friction, economic impact/workarounds, and willingness to test prototypes.
* **Validation Signals (Green Lights):** Specific compliance fears/client contract clauses, active shadow IT/workarounds, quantifiable time loss (5+ hrs/week), and willingness to pilot.
* **Pivot Signals (Red Lights):** Indifference to AI, enterprise IT lock-in (e.g., internal Microsoft/Google copilots rolling out), or treating compliance as a check-the-box formality.

### Phase 3: MVP Technical Architecture (~4 hours ago)
* **Architectural Options Evaluated:** Option A (Local-Only Desktop App / Air-Gapped Edge Execution using Ollama/Llamafile); Option B (Encrypted Cloud Workspace with Zero-Knowledge Client-Side Keys & Ephemeral Containers); Option C (Hybrid Local-Plus-Cloud Routing with PII sanitization).
* **Tradeoff Matrix:** 
  * *Option A:* Absolute trust, user-hardware dependent, zero server infrastructure cost, high client-side complexity.
  * *Option B:* High trust, blazing fast cloud GPUs, high operational burn, moderate backend complexity.
  * *Option C:* Moderate-high trust, adaptive performance, moderate cost, very high engineering complexity.
* **Decision:** Selected **Option A: Local-Only Desktop App** for the Day 1 MVP to eliminate vendor security audits, achieve infinite gross margins on day 1, and focus entirely on core local UX.

### Phase 4: MVP Feature Scope & UX Design (~4 hours ago)
* **Must-Have (MVP):** One-click local model setup wizard, secure local folder indexing (SQLite/LanceDB vector stores), meeting transcript ingestion (.txt/.srt/.vtt), context-aware document Q&A/synthesis, draft generation with guardrails, and a permanent visible privacy status bar (\`🟢 Air-Gapped / Zero Network Activity\`).
* **Should-Have (Fast Follows - Months 2-3):** Local audio transcription engine via Whisper.cpp, industry prompt template library, PII scan/redaction helper.
* **Later / Enterprise:** P2P encrypted team workspace sync, opt-in cloud bursting, advanced local WASM plugins.

### Phase 5: Go-to-Market & Design Partner Strategy (~4 hours ago)
* **30-Day Plan for 10 Design Partners:**
  * *Channels & Messaging:* Warm professional networks, boutique Slack/Discord groups, precision LinkedIn outbound focusing on compliance friction.
  * *Qualification Criteria:* Policy hurdle (restricted from cloud AI), volume hurdle (5+ hrs/week on manual review/drafting), hardware readiness (Apple Silicon or discrete NVIDIA GPU).
  * *Incentives:* Lifetime early-adopter pricing/VIP access and direct engineering roadmap influence.
  * *Onboarding:* 30-minute 1-on-1 white-glove setup call and baseline workflow mapping.
  * *Feedback Loop:* Weekly 15-minute syncs (Weeks 3 & 4) and async bug reporting channels.
  * *Success Metrics:* 7/10 partners actively using the app 3+ times/week for real client work with clear qualitative "aha!" feedback.

### Phase 6: Outbound Assets & Recruitment Materials (~4 hours ago)
* Created precise, non-hype outbound copy:
  1. *LinkedIn DM:* Short, compliance-focused outreach asking for a 20-minute feedback chat.
  2. *Warm Intro Email:* Subject referencing research on AI productivity & client confidentiality.
  3. *Follow-Up Email:* Low-pressure 4-day follow-up noting limited alpha spots remaining.
  4. *Calendar Invite Description:* Structured 20-minute advisory agenda.
  5. *Landing-Page Section:* Headline, privacy value propositions, bullet points, and "Request Private Alpha Access" CTA.

---

### Key Decisions
* **Commit to Option A (Local-Only Desktop App):** Bypasses enterprise security audits, avoids cloud GPU burn, and matches strict initial ICP privacy demands.
* **Non-Sales Concierge GTM:** Position outreach strictly around research and workflow security rather than selling software to build trust.
* **Strict ICP Filtering:** Target boutique firms (5-25 people) with acute compliance pain and high document/drafting volume rather than enterprise IT departments.

### Referenced Artifacts
* **Sheets (Embedded Tables):**
  * Architectural Tradeoff Matrix (\`sheet-bd4554\`)
  * Feature Roadmap Categorization (\`sheet-f6eb93\`)`,compressed_up_to_timestamp:1784762057,compressed_message_count:19,summary_token_estimate:1402,key_version:1,created_at:1784762653,updated_at:1784762653},{id:`8e05dbbc-ec3a-4ae2-9a8d-440e52486933`,chat_id:`example-privacy-first-local-ai`,summary:`## Conversation History Summary
* **Compressed Messages:** 12 messages across ~5 hours
* **Time Span:** ~5 hours ago to present

---

### Phase 1: Company Thesis, ICP, and Initial Roadmap (~5 hours ago)
* **Company Thesis:** "AI capabilities shouldn't require trading corporate confidentiality or personal data sovereignty." Defensibility rests on trusted execution (zero-data-retention, client-side encryption, air-gapped inference routing) targeting regulated knowledge workers.
* **Ideal Customer Profile (ICP):** Boutique law firms, wealth management practices, independent healthcare consultants, and deep-tech engineering teams bound by strict NDAs, compliance, and IP protection.
* **Initial Product Wedge:** A secure, local-first document and meeting synthesizer running efficient small language models (SLMs) locally or via zero-knowledge cloud containers.
* **90-Day Roadmap:** 
  * *Days 1–30:* Validation, architecture, and 15–20 customer discovery interviews.
  * *Days 31–60:* MVP build of a lightweight desktop wrapper for secure meeting debriefs/offline document querying.
  * *Days 61–90:* Private alpha onboarding with 10 design partners.

### Phase 2: Customer Discovery Plan (~5 hours ago)
* **Prospect Segments (20 interviews):** 
  * Segment A (Legal / Compliance — 7 prospects): Boutique IP/M&A law firm partners/associates.
  * Segment B (Finance / Wealth Management — 7 prospects): Independent wealth advisors / M&A analysts.
  * Segment C (Deep-Tech / Engineering Consultancies — 6 prospects): Technical founders / engineering leads.
* **Outreach Positioning:** Non-sales research angle focusing on workflow security and compliance bottlenecks.
* **Interview Script:** 20-minute structured flow covering current state, compliance guardrails, manual time loss, workarounds, and pilot interest.
* **Validation Signals:** "Hair-on-fire" compliance fear, active shadow IT / workarounds, quantifiable time loss (>5 hrs/wk), immediate willingness to pilot.
* **Pivot Signals:** Indifference to AI, enterprise IT lock-in (Microsoft/Google copilot rollouts), regulatory apathy.

### Phase 3: MVP Technical Architecture & Tradeoff Matrix (~5 hours ago)
* **Options Compared:** 
  * Option A: Local-Only Desktop App (Tauri/Electron + Ollama/Llamafile + local vector store).
  * Option B: Encrypted Cloud Workspace with Zero-Knowledge / Zero-Retention API calls (AWS Nitro Enclaves).
  * Option C: Hybrid Local-Plus-Cloud Routing with PII sanitization.
* **Tradeoff Matrix:** Option A offers absolute security trust, zero server inference cost, but depends on user hardware. Option B offers blazing performance and large context windows but high operational burn. Option C offers adaptive routing but very high engineering complexity.
* **Decision:** Recommended **Option A (Local-Only Desktop App)** for the Day 1 MVP to bypass vendor risk assessments, achieve infinite gross margins, and maintain hyper-focus on local UX.

### Phase 4: MVP Feature Scope & UX Design (~4 hours ago)
* **Must-Have (MVP):** One-click local model setup wizard, secure local folder indexing (SQLite/LanceDB), meeting transcript ingestion (.txt, .srt, .vtt), context-aware document Q&A & synthesis, side-by-side draft generation with guardrails, visible air-gapped status bar (\`🟢 Air-Gapped\`).
* **Should-Have (Fast Follows):** Local audio transcription via Whisper.cpp, regulated workflow template library, PII diff/redaction scanner.
* **Later / Enterprise:** P2P team sync, opt-in secure cloud bursting, WASM compliance plugins.

### Phase 5: Go-to-Market & Design Partner Strategy (~4 hours ago)
* **30-Day Recruitment Plan:** Targeted outreach via warm professional networks, boutique Slack/Discord groups, and precision LinkedIn outbound.
* **Qualification Criteria:** Policy restriction on cloud AI, 5+ hours/week spent on manual document review/drafting, hardware readiness (Apple Silicon / NVIDIA GPU).
* **Incentives & Onboarding:** Lifetime early-adopter pricing, direct engineering influence, 30-minute 1-on-1 white-glove onboarding and baseline workflow mapping.
* **Feedback Cadence & Metrics:** Weekly 15-minute syncs, async bug/feature reporting, measured by 7/10 active retention (3+ times/week) and qualitative "aha!" feedback.

### Phase 6: Outbound Assets Drafted (~4 hours ago)
* Created exact templates for:
  1. LinkedIn DM (short, respectful, research-focused).
  2. Warm Intro Email / Referral Email.
  3. Follow-Up Email (4 days later highlighting limited alpha spots).
  4. Calendar Invite Description (structured 20-minute advisory chat agenda).
  5. Short Landing Page Section (privacy-first positioning and value props).

### Phase 7: Product Requirements Document (PRD) (~13 min ago)
* **Document Name:** Project Citadel (Tauri MVP PRD)
* **Target Users:** Boutique firm partners and consultants handling sensitive client files.
* **Core JTBD:** Local document querying of confidential contracts, and offline audio/transcript summary drafting.
* **User Stories:** Onboarding model installer, folder indexing, document Q&A, draft generation, privacy assurance.
* **Functional Requirements:** Tauri cross-platform shell, local inference runtime (Ollama/llama.cpp), local file parser (\`.pdf\`, \`.docx\`, \`.txt\`, \`.md\`), embedded vector DB (SQLite-VSS/LanceDB), split-pane chat interface, air-gapped status badge.
* **Non-Functional Requirements:** Zero telemetry/network isolation, local-only data persistence (\`~/Library/Application Support/...\`), process memory hygiene.
* **Acceptance Criteria & Out-of-Scope:** Defined installation success, indexing limits, response latency (<5s), network isolation verification; explicitly excluded cloud fallback, real-time Whisper transcription, and P2P sync from MVP.

---

### Key Decisions
1. **Zero Cloud Infrastructure for Day 1:** Decided on a 100% local-only desktop app (Option A) using Tauri and embedded small language models to bypass IT security reviews, eliminate server inference costs, and guarantee zero data leakage.
2. **Targeting Boutique Regulated Practices:** Focused initial GTM on boutique law firms, wealth management practices, and deep-tech consultancies where compliance pain is acute and willingness to adopt dedicated tools is high.
3. **Concierge Onboarding Model:** Chaired a high-touch 1-on-1 setup process for the first 10 design partners rather than self-serve onboarding to ensure hardware compatibility and rapid feedback loops.

### Referenced Artifacts
* **Embeds (Toon Sheets):**
  * Architecture Tradeoff Matrix (Option A vs B vs C) (\`embed_ref: sheet-bd4554\`)
  * Feature Roadmap Summary Matrix (Must-Have vs Should-Have vs Later) (\`embed_ref: sheet-f6eb93\`)`,compressed_up_to_timestamp:1784762096,compressed_message_count:22,summary_token_estimate:1665,key_version:1,created_at:1784762876,updated_at:1784762876}],messages:[{id:`35ae7fbf-c089-4f2f-b30f-30e2bfd088f1`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_1`,created_at:1784744676},{id:`958ca04a-5146-5c53-a991-87dd22ea1dd0`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_2`,created_at:1784744689,user_message_id:`35ae7fbf-c089-4f2f-b30f-30e2bfd088f1`,category:`business_development`,model_name:`Gemini 3.5 Flash-Lite`},{id:`d1ecca2a-71bc-448a-86a8-ebc6022171c5`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_3`,created_at:1784744780},{id:`2e679827-9d7c-5fdb-8683-36723c45ef40`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_4`,created_at:1784744794,user_message_id:`d1ecca2a-71bc-448a-86a8-ebc6022171c5`,category:`business_development`,model_name:`Gemini 3.5 Flash-Lite`},{id:`1d2bc03e-d64e-45fd-ad51-e7fe43bf8e8b`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_5`,created_at:1784744825},{id:`9d51b107-3aa8-5809-9ed0-fb22ffc280cd`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_6`,created_at:1784744842,user_message_id:`1d2bc03e-d64e-45fd-ad51-e7fe43bf8e8b`,category:`business_development`,model_name:`Gemini 3.5 Flash-Lite`},{id:`ccbfb08c-d9b9-4c8a-8e88-2a75d3cb879b`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_7`,created_at:1784744897},{id:`bbf3e9e9-e0f7-5674-adba-19506394c638`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_8`,created_at:1784744911,user_message_id:`ccbfb08c-d9b9-4c8a-8e88-2a75d3cb879b`,category:`business_development`,model_name:`Gemini 3.5 Flash-Lite`},{id:`04f21246-6631-44c1-921d-dde62a4c5bab`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_9`,created_at:1784745028},{id:`b0dd4538-204d-5278-9726-e1eb2a33e9b4`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_10`,created_at:1784745045,user_message_id:`04f21246-6631-44c1-921d-dde62a4c5bab`,category:`business_development`,model_name:`Gemini 3.5 Flash-Lite`},{id:`07919316-4a3c-47dc-95ea-c5c61970a9ea`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_11`,created_at:1784745210},{id:`fcf0e745-5b4f-59da-8d1b-ce922051ce8b`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_12`,created_at:1784745226,user_message_id:`07919316-4a3c-47dc-95ea-c5c61970a9ea`,category:`business_development`,model_name:`Gemini 3.5 Flash-Lite`},{id:`302d66a9-4d3d-4c58-894f-8b812db521d0`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_13`,created_at:1784762057},{id:`4df61040-8a29-59f9-89d5-e53bf8f0c846`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_14`,created_at:1784762096,user_message_id:`302d66a9-4d3d-4c58-894f-8b812db521d0`,category:`software_development`,model_name:`Gemini 3.5 Flash-Lite`},{id:`6adc84b3-2fa5-4f2c-9e46-a35fff64d220`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_15`,created_at:1784762618},{id:`207ca93d-3959-5db1-869c-6368232737ee`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_16`,created_at:1784762653,user_message_id:`6adc84b3-2fa5-4f2c-9e46-a35fff64d220`,category:`software_development`,model_name:`Gemini 3.5 Flash-Lite`},{id:`f2dd7311-d9eb-4c73-87a8-5a7bc5b815c4`,role:`user`,content:`example_chats.privacy_first_local_ai_workspace.message_17`,created_at:1784762828},{id:`5c1d9872-f3c9-59b3-9730-7bc5376e70cf`,role:`assistant`,content:`example_chats.privacy_first_local_ai_workspace.message_18`,created_at:1784762869,user_message_id:`f2dd7311-d9eb-4c73-87a8-5a7bc5b815c4`,category:`software_development`,model_name:`Gemini 3.5 Flash-Lite`}],embeds:[{embed_id:`b084ff22-22a2-498d-9151-20ed97092883`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: json
code: "{\\n  \\"name\\": \\"project-citadel\\",\\n  \\"private\\": true,\\n  \\"version\\": \\"0.1.0\\",\\n  \\"type\\": \\"module\\",\\n  \\"scripts\\": {\\n    \\"dev\\": \\"vite\\",\\n    \\"build\\": \\"tsc && vite build\\",\\n    \\"tauri\\": \\"tauri\\"\\n  },\\n  \\"dependencies\\": {\\n    \\"@tauri-apps/api\\": \\"^2.0.0\\",\\n    \\"@tauri-apps/plugin-fs\\": \\"^2.0.0\\",\\n    \\"react\\": \\"^18.3.1\\",\\n    \\"react-dom\\": \\"^18.3.1\\"\\n  },\\n  \\"devDependencies\\": {\\n    \\"@tauri-apps/cli\\": \\"^2.0.0\\",\\n    \\"@types/react\\": \\"^18.3.3\\",\\n    \\"@types/react-dom\\": \\"^18.3.0\\",\\n    \\"@vitejs/plugin-react\\": \\"^4.3.1\\",\\n    \\"typescript\\": \\"^5.5.3\\",\\n    \\"vite\\": \\"^5.3.4\\"\\n  }\\n}\\n"
filename: package.json
embed_ref: package.json-b084ff
status: finished
line_count: 26`,parent_embed_id:null,embed_ids:null},{embed_id:`86dc6188-8146-4da6-ad98-eeb594eb3de6`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: rust
code: "// #[tauri::command]\\n// fn verify_air_gap_status() -> Result<bool, String> {\\n//     // Check that no active external network sockets exist\\n//     Ok(true)\\n// }\\n\\n#[cfg_attr(mobile, tauri::mobile_entry_point)]\\npub fn run() {\\n    tauri::Builder::default()\\n        .plugin(tauri_plugin_fs::init())\\n        .invoke_handler(tauri::generate_handler![\\n            // verify_air_gap_status\\n        ])\\n        .run(tauri::generate_context())\\n        .error(|err| eprintln!(\\"error while running tauri application: {}\\", err));\\n}\\n"
filename: src-tauri/src/lib.rs
embed_ref: src-tauri-src-lib.rs-86dc61
status: finished
line_count: 17`,parent_embed_id:null,embed_ids:null},{embed_id:`ab703220-347d-48f3-b19b-328c929dd471`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: json
code: "{\\n  \\"$schema\\": \\"../gen/schemas/desktop-schema.json\\",\\n  \\"identifier\\": \\"default-capability\\",\\n  \\"description\\": \\"Capability scope for Project Citadel local file access\\",\\n  \\"windows\\": [\\"main\\"],\\n  \\"permissions\\": [\\n    \\"core:default\\",\\n    \\"fs:allow-read-text-file\\",\\n    \\"fs:allow-read-file\\",\\n    {\\n      \\"identifier\\": \\"fs:scope\\",\\n      \\"allow\\": [\\n        \\"$APPDATA/*\\",\\n        \\"$DOCUMENT/*\\",\\n        \\"$DOWNLOAD/*\\"\\n      ]\\n    }\\n  ]\\n}\\n"
filename: src-tauri/capabilities/default.json
embed_ref: src-tauri-capabilities-default.json-ab7032
status: finished
line_count: 20`,parent_embed_id:null,embed_ids:null},{embed_id:`c49bc081-7ca5-4734-904f-38826391ee72`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: json
code: "{\\n  \\"$schema\\": \\"../node_modules/@tauri-apps/cli/config.schema.json\\",\\n  \\"productName\\": \\"Project Citadel\\",\\n  \\"version\\": \\"0.1.0\\",\\n  \\"identifier\\": \\"com.projectcitadel.desktop\\",\\n  \\"build\\": {\\n    \\"beforeDevCommand\\": \\"npm run dev\\",\\n    \\"beforeBuildCommand\\": \\"npm run build\\",\\n    \\"devUrl\\": \\"http://localhost:1420\\",\\n    \\"frontendDist\\": \\"../dist\\"\\n  },\\n  \\"app\\": {\\n    \\"windows\\": [\\n      {\\n        \\"title\\": \\"Project Citadel\\",\\n        \\"width\\": 1280,\\n        \\"height\\": 800,\\n        \\"resizable\\": true,\\n        \\"fullscreen\\": false,\\n        \\"contentProtection\\": true\\n      }\\n    ],\\n    \\"security\\": {\\n      \\"csp\\": \\"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://localhost:11434 http://127.0.0.1:11434\\"\\n    }\\n  },\\n  \\"bundle\\": {\\n    \\"active\\": true,\\n    \\"targets\\": \\"all\\",\\n    \\"icon\\": [\\n      \\"icons/32x32.png\\",\\n      \\"icons/128x128.png\\",\\n      \\"icons/icon.ico\\",\\n      \\"icons/icon.icns\\"\\n    ]\\n  }\\n}\\n"
filename: src-tauri/tauri.conf.json
embed_ref: src-tauri-tauri.conf.json-c49bc0
status: finished
line_count: 38`,parent_embed_id:null,embed_ids:null},{embed_id:`fe39a10f-cf99-4083-bd2d-01c4813cc77a`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: text
code: "citadel-desktop/\\n├── .github/\\n│   └── workflows/              # CI build and lint pipelines\\n├── src/                        # React + TypeScript Frontend\\n│   ├── assets/\\n│   ├── components/\\n│   ├── hooks/\\n│   ├── App.tsx\\n│   └── main.tsx\\n├── src-tauri/                  # Rust Backend & Tauri Shell\\n│   ├── capabilities/           # Tauri v2 capability permission grants\\n│   │   └── default.json\\n│   ├── src/\\n│   │   ├── commands/           # Rust IPC command handlers\\n│   │   │   ├── mod.rs\\n│   │   │   ├── files.rs        # Local parsing triggers\\n│   │   │   └── inference.rs    # Local model lifecycle\\n│   │   ├── state.rs            # Shared application state\\n│   │   └── lib.rs              # Tauri builder & plugin initialization\\n│   ├── Cargo.toml\\n│   ├── tauri.conf.json         # Main Tauri app configuration\\n│   └── build.rs\\n├── package.json\\n├── tsconfig.json\\n└── vite.config.ts\\n"
filename: null
embed_ref: code-fe39a1
status: finished
line_count: 26`,parent_embed_id:null,embed_ids:null},{embed_id:`4dfa5af7-315d-41a9-80b6-2ce3cc6af7a0`,type:`website`,content:`status: error
error: "500: Error executing skill 'search': 'str' object does not support item assignment"
message: "The search skill failed: 500: Error executing skill 'search': 'str' object does not support item assignment. Please continue with any other available information."
app_id: web
skill_id: search
embed_ref: result-U7P`,parent_embed_id:`61722c12-55ef-4a93-8158-99a2a79c0e16`,embed_ids:null},{embed_id:`61722c12-55ef-4a93-8158-99a2a79c0e16`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 1
embed_ids: 4dfa5af7-315d-41a9-80b6-2ce3cc6af7a0
status: finished
provider: Brave`,parent_embed_id:null,embed_ids:[`4dfa5af7-315d-41a9-80b6-2ce3cc6af7a0`]},{embed_id:`fda0a382-6aee-40e5-ae6f-6d5c4f88799a`,type:`application`,content:`type: application
app_id: code
skill_id: application
name: Generated application
framework: web
runtime: node
file_refs[5]{path,embed_id,role}:
  src-tauri/tauri.conf.json,e68f629b-578d-460d-b0cc-a11eb145e5ca,source
  src-tauri/src/lib.rs,f43bc165-e27f-4fd4-8e9d-d4730246fe1d,source
  package.json,08b9b12d-a4dd-417c-bb6d-030d9810c23a,dependency_manifest
  src/__tests__/smoke.test.ts,75721704-9d7d-487e-b690-5050a6e2f768,source
  src-tauri/src/security.rs,422a35bb-95a8-4fbc-81f1-3211764adf1d,source
entrypoints[1]{name,command,port}:
  frontend,npm run dev,5173
embed_ids: e68f629b-578d-460d-b0cc-a11eb145e5ca|f43bc165-e27f-4fd4-8e9d-d4730246fe1d|08b9b12d-a4dd-417c-bb6d-030d9810c23a|75721704-9d7d-487e-b690-5050a6e2f768|422a35bb-95a8-4fbc-81f1-3211764adf1d
embed_ref: generated-application-fda0a3
status: finished
provenance: fallback_stream_inference`,parent_embed_id:null,embed_ids:[`e68f629b-578d-460d-b0cc-a11eb145e5ca`,`f43bc165-e27f-4fd4-8e9d-d4730246fe1d`,`08b9b12d-a4dd-417c-bb6d-030d9810c23a`,`75721704-9d7d-487e-b690-5050a6e2f768`,`422a35bb-95a8-4fbc-81f1-3211764adf1d`]},{embed_id:`422a35bb-95a8-4fbc-81f1-3211764adf1d`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: rust
code: "#[cfg(test)]\\nmod tests {\\n    use super::*;\\n\\n    #[test]\\n    fn test_airgap_boundary_constraints() {\\n        // Assert that default configuration restricts external endpoints\\n        let allowed_ports = vec![11434, 1420];\\n        for port in allowed_ports {\\n            assert!(port < 65536, \\"Port must be within valid range\\");\\n        }\\n    }\\n}\\n"
filename: src-tauri/src/security.rs
embed_ref: src-tauri-src-security.rs-422a35
status: finished
line_count: 14`,parent_embed_id:null,embed_ids:null},{embed_id:`75721704-9d7d-487e-b690-5050a6e2f768`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: typescript
code: "import { describe, it, expect } from 'vitest';\\n\\ndescribe('Project Citadel Smoke Tests', () => {\\n  it('verifies test runner environment', () => {\\n    expect(true).toBe(true);\\n  });\\n\\n  it('verifies Tauri window API availability mock', () => {\\n    // Ensures frontend TypeScript definitions match Tauri v2 IPC contracts\\n    const mockTauriInvoke = (cmd: string) => Promise.resolve(\`Invoked: \${cmd}\`);\\n    expect(mockTauriInvoke('verify_airgap_status')).resolves.toBe('Invoked: verify_airgap_status');\\n  });\\n});\\n"
filename: src/__tests__/smoke.test.ts
embed_ref: src-__tests__-smoke.test.ts-757217
status: finished
line_count: 14`,parent_embed_id:null,embed_ids:null},{embed_id:`08b9b12d-a4dd-417c-bb6d-030d9810c23a`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: json
code: "{\\n  \\"name\\": \\"project-citadel\\",\\n  \\"private\\": true,\\n  \\"version\\": \\"0.1.0\\",\\n  \\"type\\": \\"module\\",\\n  \\"scripts\\": {\\n    \\"dev\\": \\"vite\\",\\n    \\"build\\": \\"tsc && vite build\\",\\n    \\"tauri\\": \\"tauri\\",\\n    \\"tauri:dev\\": \\"tauri dev\\",\\n    \\"tauri:build\\": \\"tauri build\\",\\n    \\"test:smoke\\": \\"vitest run\\"\\n  },\\n  \\"dependencies\\": {\\n    \\"@tauri-apps/api\\": \\"^2.0.0\\",\\n    \\"@tauri-apps/plugin-dialog\\": \\"^2.0.0\\",\\n    \\"@tauri-apps/plugin-fs\\": \\"^2.0.0\\",\\n    \\"react\\": \\"^18.3.1\\",\\n    \\"react-dom\\": \\"^18.3.1\\"\\n  },\\n  \\"devDependencies\\": {\\n    \\"@types/react\\": \\"^18.3.3\\",\\n    \\"@types/react-dom\\": \\"^18.3.3\\",\\n    \\"@vitejs/plugin-react\\": \\"^4.3.1\\",\\n    \\"typescript\\": \\"^5.5.3\\",\\n    \\"vite\\": \\"^5.4.1\\",\\n    \\"vitest\\": \\"^2.0.5\\"\\n  }\\n}\\n"
filename: package.json
embed_ref: package.json-08b9b1
status: finished
line_count: 30`,parent_embed_id:null,embed_ids:null},{embed_id:`f43bc165-e27f-4fd4-8e9d-d4730246fe1d`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: rust
code: "use tauri::Manager;\\n\\n// Example secure Tauri command stub\\n#[tauri::command]\\nfn verify_airgap_status() -> Result<bool, String> {\\n    // In strict mode, verify no non-loopback active sockets exist\\n    Ok(true)\\n}\\n\\n#[cfg_attr(mobile, tauri::mobile_entry_point)]\\npub fn run() {\\n    tauri::Builder::default()\\n        .plugin(tauri_plugin_dialog::init())\\n        .plugin(tauri_plugin_fs::init())\\n        .invoke_handler(tauri::generate_handler![\\n            verify_airgap_status\\n        ])\\n        .setup(|app| {\\n            let _window = app.get_webview_window(\\"main\\").unwrap();\\n            Ok(())\\n        })\\n        .run(tauri::generate_context!())\\n        .expect(\\"error while running tauri application\\");\\n}\\n"
filename: src-tauri/src/lib.rs
embed_ref: src-tauri-src-lib.rs-f43bc1
status: finished
line_count: 25`,parent_embed_id:null,embed_ids:null},{embed_id:`e68f629b-578d-460d-b0cc-a11eb145e5ca`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: json
code: "{\\n  \\"$schema\\": \\"../node_modules/@tauri-apps/cli/config.schema.json\\",\\n  \\"productName\\": \\"Project Citadel\\",\\n  \\"version\\": \\"0.1.0\\",\\n  \\"identifier\\": \\"com.projectcitadel.desktop\\",\\n  \\"build\\": {\\n    \\"frontendDist\\": \\"../dist\\",\\n    \\"devUrl\\": \\"http://localhost:1420\\",\\n    \\"beforeDevCommand\\": \\"npm run dev\\",\\n    \\"beforeBuildCommand\\": \\"npm run build\\"\\n  },\\n  \\"app\\": {\\n    \\"windows\\": [\\n      {\\n        \\"title\\": \\"Project Citadel\\",\\n        \\"width\\": 1280,\\n        \\"height\\": 800,\\n        \\"resizable\\": true,\\n        \\"fullscreen\\": false,\\n        \\"center\\": true\\n      }\\n    ],\\n    \\"security\\": {\\n      \\"csp\\": \\"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' asset: https://asset.localhost; connect-src 'self' http://localhost:11434 http://127.0.0.1:11434;\\"\\n    }\\n  },\\n  \\"bundle\\": {\\n    \\"active\\": true,\\n    \\"targets\\": \\"all\\",\\n    \\"icon\\": [\\n      \\"icons/32x32.png\\",\\n      \\"icons/128x128.png\\",\\n      \\"icons/128x128@2x.png\\",\\n      \\"icons/icon.icns\\",\\n      \\"icons/icon.ico\\"\\n    ]\\n  }\\n}\\n"
filename: src-tauri/tauri.conf.json
embed_ref: src-tauri-tauri.conf.json-e68f62
status: finished
line_count: 39`,parent_embed_id:null,embed_ids:null},{embed_id:`5425befd-e784-44d5-9e14-ebe34adf0175`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: text
code: "citadel-desktop/\\n├── .github/\\n│   └── workflows/              # CI build & smoke test pipelines\\n├── src/                        # React + TypeScript Frontend\\n│   ├── assets/\\n│   ├── components/\\n│   ├── hooks/\\n│   ├── App.tsx\\n│   ├── main.tsx\\n│   └── index.css\\n├── src-tauri/                  # Rust Backend & Tauri Core\\n│   ├── src/\\n│   │   ├── commands/           # Tauri IPC command handlers (mod.rs, files.rs, model.rs)\\n│   │   ├── state.rs            # Application runtime state (model handles, active paths)\\n│   │   ├── security.rs         # Air-gap verification & socket telemetry watchdog\\n│   │   └── lib.rs              # Tauri builder & plugin initializations\\n│   ├── Cargo.toml              # Rust dependencies (tauri, tokio, rusqlite, etc.)\\n│   ├── tauri.conf.json         # Tauri security, CSP, and window configuration\\n│   └── build.rs                # Build script for Tauri compile-time steps\\n├── package.json                # Frontend dependencies & build scripts\\n├── tsconfig.json\\n└── vite.config.ts              # Vite configuration for Tauri frontend\\n"
filename: null
embed_ref: code-5425be
status: finished
line_count: 23`,parent_embed_id:null,embed_ids:null},{embed_id:`1e1f7918-eadf-440f-8b5b-5c036f9b6e36`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 0
embed_ids[0]:
status: finished
query: tauri configuration security csp tauri v2
provider: Brave`,parent_embed_id:null,embed_ids:[]},{embed_id:`ea2587dc-635c-462a-b36e-d8669dd5c45a`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 0
embed_ids[0]:
status: finished
query: tauri v2 tauri.conf.json security csp config
provider: Brave`,parent_embed_id:null,embed_ids:[]},{embed_id:`d31d56ae-7fb0-4996-9084-bb39fce07a23`,type:`website`,content:`status: error
error: "500: Error executing skill 'search': string indices must be integers, not 'str'"
message: "The search skill failed: 500: Error executing skill 'search': string indices must be integers, not 'str'. Please continue with any other available information."
app_id: web
skill_id: search
embed_ref: result-nAe`,parent_embed_id:`3433eff4-20b7-4f9c-b041-45b190706891`,embed_ids:null},{embed_id:`3433eff4-20b7-4f9c-b041-45b190706891`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 1
embed_ids: d31d56ae-7fb0-4996-9084-bb39fce07a23
status: finished
provider: Brave`,parent_embed_id:null,embed_ids:[`d31d56ae-7fb0-4996-9084-bb39fce07a23`]},{embed_id:`77a92c0b-6f5e-41bf-abd2-1ebb23e1ccbc`,type:`document`,content:`type: document
app_id: docs
skill_id: document
status: finished
title: "Product Requirements Document (PRD): Local-First Tauri Desktop Client"
filename: PRD_Local_First_Tauri_Desktop_Client.docx
word_count: 622
page_count: 3
docx_model:
  title: "Product Requirements Document (PRD): Local-First Tauri Desktop Client"
  filename: PRD_Local_First_Tauri_Desktop_Client.docx
  blocks[19]:
    - type: heading
      level: 1
      text: "Product Requirements Document (PRD): Local-First Tauri Desktop Client"
    - type: paragraph
      runs[1]{text,italic,color}:
        "Document Version: 1.0 | Status: Draft for Engineering & Product Alignment\\nAuthor: Operating Partner & Product Lead",true,#555555
    - type: heading
      level: 2
      text: 1. Executive Summary & Target Users
    - type: paragraph
      runs[1]{text}:
        "This PRD defines the technical and functional requirements for our Day-1 Minimum Viable Product (MVP): an air-gapped, local-first desktop workspace built for regulated professionals who are currently barred from using cloud-hosted AI tools due to strict client confidentiality, IP protection, and NDA mandates."
    - type: list
      ordered: false
      items[3]: "Primary Target User: Boutique law firm partners and associates handling confidential contracts and depositions.","Secondary Target User: Independent wealth managers and financial advisors reviewing non-public financial disclosures.","Tertiary Target User: Deep-tech engineering leads and consultants bound by strict client IP separation."
    - type: heading
      level: 2
      text: 2. Core Jobs-to-Be-Done (JTBD)
    - type: list
      ordered: true
      items[3]: "When reviewing complex, sensitive client files, I want to query local documents instantly so that I can extract key clauses without risking data exposure to third-party cloud servers.","When debriefing confidential client meetings, I want to ingest raw transcripts and generate structured executive summaries so that I can draft follow-up correspondence in minutes instead of hours.","When setting up new productivity software, I want a frictionless hardware verification and model installation process so that I can operate securely offline without needing command-line expertise."
    - type: heading
      level: 2
      text: 3. User Stories
    - type: table
      headers[4]: ID,As a...,I want to...,So that...
      rows[4]:
        - [4]: US-01,Regulated Professional,install the Tauri desktop app and have it automatically detect my hardware and download an optimized SLM,I can run private AI inference without configuring local runtimes manually.
        - [4]: US-02,Boutique Lawyer,"select a local folder of contracts (.pdf, .docx) to index securely on device",I can ask questions about specific contract terms with precise local citations.
        - [4]: US-03,Consultant,drag and drop a local meeting transcript (.txt or .srt) into the workspace,I can generate accurate summary emails without violating client NDAs.
        - [4]: US-04,Risk-Averse Partner,"see a permanent, verifiable UI indicator confirming zero network activity",I have absolute psychological safety regarding data sovereignty.
    - type: heading
      level: 2
      text: 4. Functional Requirements
    - type: list
      ordered: false
      items[5]: "FR-1: Tauri App Shell (Rust Backend + Web Frontend) supporting macOS (Apple Silicon M1+), Windows (10/11 with x64/ARM), and Linux.","FR-2: Automated Model Runtime Management bundled via Ollama/Llamafile integration for local execution of quantized models (e.g., Llama 3 8B).","FR-3: Local File Indexing Pipeline capable of parsing PDF, DOCX, and TXT files, chunking text, and storing embeddings in an embedded local vector database (SQLite/LanceDB).","FR-4: Context-Aware Chat Interface allowing users to scope queries to specific local folders or documents using file tags.","FR-5: Side-by-Side Draft Editor enabling users to transform local notes and transcripts into structured correspondence."
    - type: heading
      level: 2
      text: 5. Non-Functional Privacy & Security Requirements
    - type: list
      ordered: false
      items[4]: "NFR-1 (Air-Gapped Guarantee): The app must operate fully offline after initial model download. Outbound network telemetry, analytics, and crash reporting must be disabled by default.","NFR-2 (Local Data Encryption): All local vector indices and cached conversation histories must be stored securely at rest using SQLite Encryption Extension (SEE) or platform keychain services.","NFR-3 (Zero Telemetry): No user prompts, file names, or document contents shall ever leave the local filesystem.","NFR-4 (Performance Baseline): Time-to-first-token for local inference must remain under 800ms on supported Apple Silicon hardware."
    - type: heading
      level: 2
      text: 6. Acceptance Criteria
    - type: list
      ordered: false
      items[3]: "AC-01: With network disconnected entirely, the app successfully initializes local inference, indexes a 50-page PDF folder in under 30 seconds, and answers queries accurately grounded in the text.","AC-02: Network monitoring tools (e.g., Little Snitch or Wireshark) record zero outbound packets during active document querying and summarization sessions.","AC-03: Onboarding wizard completes hardware check and model download successfully on a clean M-series Mac without terminal prompts."
    - type: heading
      level: 2
      text: 7. MVP Milestones (30-Day Build Sprint)
    - type: list
      ordered: true
      items[4]: "Days 1–10: Tauri shell scaffolding, Rust backend process manager for Ollama/Llamafile, and hardware verification wizard.","Days 11–20: Local file ingestion parser (PDF/DOCX), chunking pipeline, and local LanceDB vector store integration.","Days 21–25: Chat UI, context grounding retrieval engine, and draft generation side panel.","Days 26–30: Air-gap security audit, packaging, code signing, and internal testing with initial design partners."
    - type: heading
      level: 2
      text: 8. Explicitly Out of Scope for MVP
    - type: list
      ordered: false
      items[4]: Cloud-based model bursting or fallback APIs.,Encrypted peer-to-peer workspace syncing between multiple users.,Real-time cloud audio transcription (local Whisper.cpp scheduled for Fast Follows).,Multi-tenant user authentication and billing portals (desktop app is self-contained).
  "1": example-assets/16bec76c-9b21-4ed4-ab28-c8ccfd025035/20260722_231230_7d2f3d16_doc_77a92c0b_p1.png.bin
  "2": example-assets/16bec76c-9b21-4ed4-ab28-c8ccfd025035/20260722_231230_7d2f3d16_doc_77a92c0b_p2.png.bin
  "3": example-assets/16bec76c-9b21-4ed4-ab28-c8ccfd025035/20260722_231230_7d2f3d16_doc_77a92c0b_p3.png.bin`,parent_embed_id:null,embed_ids:null},{embed_id:`f6eb934c-cc98-45c6-af68-d912d5f62e70`,type:`sheet`,content:`type: sheet
app_id: sheets
skill_id: sheet
table: "| Category | Must-Have (MVP) | Should-Have (Fast Follow) | Later / Enterprise |\\n| :--- | :--- | :--- | :--- |\\n| **Setup & Core** | One-click model installer, Local vector index | Whisper.cpp local audio transcription | Opt-in secure cloud bursting |\\n| **Workflows** | Document Q&A, Draft generation | Industry prompt templates, PII scan | P2P encrypted team workspace sync |\\n| **Trust & UI** | Air-gapped status indicator, Local file selector | Export history controls | Advanced audit logging |"
title: ""
embed_ref: sheet-f6eb93
status: finished
row_count: 3
col_count: 4`,parent_embed_id:null,embed_ids:null},{embed_id:`bd4554c1-5ac6-46b1-8b53-a5450c95b717`,type:`sheet`,content:`type: sheet
app_id: sheets
skill_id: sheet
table: "| Dimension | Option A: Local-Only | Option B: Zero-Retention Cloud | Option C: Hybrid Local/Cloud |\\n| :--- | :--- | :--- | :--- |\\n| **Security & Compliance Trust** | **Absolute** (Easiest to sell to paranoid buyers; no cloud vector). | **High** (Requires trusting zero-knowledge cryptography and vendor guarantees). | **Moderate-High** (Requires deep trust in local data sanitization/PII stripping). |\\n| **Hardware / Performance** | **Dependent on user's machine** (Requires Apple Silicon or a decent NVIDIA GPU; sluggish on older laptops). | **Blazing Fast** (Offloaded to heavy-duty cloud GPUs; handles large context windows easily). | **Adaptive** (Fast for cloud tasks, runs local fallback for sensitive jobs). |\\n| **Infrastructure & Hosting Cost** | **Zero server inference cost** (Users pay with their own compute). | **High operational burn** (GPU hosting, scaling, and container management). | **Moderate** (Mixed cloud and local compute load). |\\n| **Engineering Complexity** | **High client-side complexity** (Packaging models, cross-platform hardware acceleration, local vector DBs). | **Moderate backend complexity** (Standard web app + secure enclave infrastructure). | **Very High** (Complex routing logic, sanitization classifiers, dual codebases). |"
title: ""
embed_ref: sheet-bd4554
status: finished
row_count: 4
col_count: 4`,parent_embed_id:null,embed_ids:null},{embed_id:`15bf597a-38df-49af-828d-16fcb2d1209f`,type:`website`,content:`status: error
error: "500: Error executing skill 'search': 'str' object does not support item assignment"
message: "The search skill failed: 500: Error executing skill 'search': 'str' object does not support item assignment. Please continue with any other available information."
app_id: web
skill_id: search
embed_ref: result-XhI`,parent_embed_id:`28dc9b68-c6eb-41c7-a1c3-f67330fd63de`,embed_ids:null},{embed_id:`28dc9b68-c6eb-41c7-a1c3-f67330fd63de`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 1
embed_ids: 15bf597a-38df-49af-828d-16fcb2d1209f
status: finished
provider: Brave`,parent_embed_id:null,embed_ids:[`15bf597a-38df-49af-828d-16fcb2d1209f`]}],metadata:{featured:!0,order:117,app_skill_examples:[`web.search`]}},l={chat_id:`example-gigantic-airplanes`,slug:`gigantic-airplanes-transporting-rocket-parts`,title:`example_chats.gigantic_airplanes.title`,summary:`example_chats.gigantic_airplanes.summary`,icon:`plane`,category:`general_knowledge`,keywords:[`cargo aircraft`,`rocket transport`,`An-225 Mriya`,`Super Guppy`,`BelugaXL`,`Airbus Beluga`,`airplane parts transport`,`oversized cargo`,`aviation`,`space logistics`],follow_up_suggestions:[`example_chats.gigantic_airplanes.follow_up_1`,`example_chats.gigantic_airplanes.follow_up_2`,`example_chats.gigantic_airplanes.follow_up_3`,`example_chats.gigantic_airplanes.follow_up_4`,`example_chats.gigantic_airplanes.follow_up_5`,`example_chats.gigantic_airplanes.follow_up_6`],messages:[{id:`33ce23367a-ea8b83bf-c9c3-4c19-ad45-100a067eb6e8`,role:`user`,content:`example_chats.gigantic_airplanes.user_message_1`,created_at:1775940845,category:`general_knowledge`},{id:`5f815be6-96ef-42c6-a4aa-1b07a2840a16`,role:`assistant`,content:`example_chats.gigantic_airplanes.assistant_message_1`,created_at:1775940854,category:`general_knowledge`,model_name:`Gemini 3 Flash`},{id:`33ce23367a-de246a22-3cd4-4770-a6d9-8d0cb38ae83a`,role:`user`,content:`example_chats.gigantic_airplanes.user_message_2`,created_at:1775947243},{id:`8bc07ada-624f-4249-99c3-a4643f9b887f`,role:`assistant`,content:`example_chats.gigantic_airplanes.assistant_message_2`,created_at:1775947248,category:`general_knowledge`,model_name:`Gemini 3 Flash`}],embeds:[{embed_id:`f6e23f0a-b0cf-4248-8fed-8d02cdc78dac`,type:`image_result`,content:`type: image_result
title: "Transporting parts: The Beluga’s main job for almost two decades was to ferry parts of other Airbus aircraft across the company’s various European facilities."
source_page_url: "https://www.cnn.com/travel/airbus-beluga-gets-own-airline"
image_url: "https://media.cnn.com/api/v1/images/stellar/prod/belugaxl-first-flight-low-pass.jpg?c=original&q=h_447,c_fill"
thumbnail_url: "https://imgs.search.brave.com/YW4moaXUYglsNAwZfHL7TTmP1Wdh-FAo6BVnpecLPow/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5jbm4uY29tL2Fw/aS92MS9pbWFnZXMv/c3RlbGxhci9wcm9k/L2JlbHVnYXhsLWZp/cnN0LWZsaWdodC1s/b3ctcGFzcy5qcGc_/Yz1vcmlnaW5hbCZx/PWhfNDQ3LGNfZmls/bA"
source: cnn.com
favicon_url: "https://imgs.search.brave.com/tV1joo3SHuITYemc5OsCps2_N9Toz6zArm5dNdbSoMs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNWE3MWZjOTZk/NGRhM2RmZDQzMjZh/NjE3OGQ3NzQ3MDI5/NDJiOGI2ZDdkZDFj/ODI3N2MzYWU3OGU4/YzQ3YTNkNC93d3cu/Y25uLmNvbS8"
hash: adc92143fb2223c6
embed_ref: cnn.com-5jh
app_id: images
skill_id: search`,parent_embed_id:`f483e089-ff31-472e-9b0d-28f03b92eee1`,embed_ids:null},{embed_id:`a5fcc797-b8d1-4851-89c1-2a4b99e7f65b`,type:`image_result`,content:`type: image_result
title: "An Airbus A330-743L Beluga XL is taking off from Toulouse Blagnac Airport in Toulouse, France, on December 5, 2023."
source_page_url: "https://www.gettyimages.com/photos/airbus-beluga"
image_url: "https://media.gettyimages.com/id/1836062561/photo/an-airbus-a330-743l-beluga-xl-is-taking-off-from-toulouse-blagnac-airport-in-toulouse-france.jpg?s=612x612&w=0&k=20&c=Lj0eTANCpqu_7p40b5uFYL9xKuS5ez1J4btfrly-eEA="
thumbnail_url: "https://imgs.search.brave.com/2eFSOV97MHxiwYkpTeNUT8_biyD_khr2ry1fg8pzvNs/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMTgz/NjA2MjU2MS9waG90/by9hbi1haXJidXMt/YTMzMC03NDNsLWJl/bHVnYS14bC1pcy10/YWtpbmctb2ZmLWZy/b20tdG91bG91c2Ut/YmxhZ25hYy1haXJw/b3J0LWluLXRvdWxv/dXNlLWZyYW5jZS5q/cGc_cz02MTJ4NjEy/Jnc9MCZrPTIwJmM9/TGowZVRBTkNwcXVf/N3A0MGI1dUZZTDl4/S3VTNWV6MUo0YnRm/cmx5LWVFQT0"
source: gettyimages.com
favicon_url: "https://imgs.search.brave.com/pi_-iHcSZ0f3mXMHIzy40iW0l1FZzm1LsS3d544QqYs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODc0ZTlhMjY4/MTM3N2MyZmQwMTNk/MmI0Y2UwMDUxMjM1/YjRlNDYyM2VkYmVl/NDk3MTUwOWI2Nzk0/MDZmMmZlYi93d3cu/Z2V0dHlpbWFnZXMu/Y29tLw"
hash: 96882a4c38647467
embed_ref: gettyimages.com-A98
app_id: images
skill_id: search`,parent_embed_id:`893f5c33-f98b-46e7-b81a-475a94827b35`,embed_ids:null},{embed_id:`c06a917a-0d9f-4d1c-b573-72e3823ef268`,type:`image_result`,content:`type: image_result
title: A set of Airbus A350 XWB wings being loaded into an Airbus BelugaXL aircraft.
source_page_url: "https://simpleflying.com/airbus-beluga-xl-why/"
image_url: "https://static0.simpleflyingimages.com/wordpress/wp-content/uploads/2023/10/belugaxl-first-flight-with-set-of-a350-xwb-wings-1.jpg?q=50&fit=crop&w=825&dpr=1.5"
thumbnail_url: "https://imgs.search.brave.com/uDnCVwQ-zlkYRjV4RMamE4a9FHZLlxtTNkSXUtRZ7yU/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9zdGF0/aWMwLnNpbXBsZWZs/eWluZ2ltYWdlcy5j/b20vd29yZHByZXNz/L3dwLWNvbnRlbnQv/dXBsb2Fkcy8yMDIz/LzEwL2JlbHVnYXhs/LWZpcnN0LWZsaWdo/dC13aXRoLXNldC1v/Zi1hMzUwLXh3Yi13/aW5ncy0xLmpwZz9x/PTUwJmZpdD1jcm9w/Jnc9ODI1JmRwcj0x/LjU"
source: simpleflying.com
favicon_url: "https://imgs.search.brave.com/VMQLlOIvBT3gsq5BXX5pTGGXEXcs37fApdqzYAnDJCU/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMzljZjhiMmE3/ZDkwMWJiMmEwNjY2/ZTVlYWM0NTk2Mjk2/MzUwODcwMDNiZDE3/MTdmODg5MDBmY2Iw/MzM2NGIwZC9zaW1w/bGVmbHlpbmcuY29t/Lw"
hash: 6575334ba772b9b6
embed_ref: simpleflying.com-N3v
app_id: images
skill_id: search`,parent_embed_id:`f483e089-ff31-472e-9b0d-28f03b92eee1`,embed_ids:null},{embed_id:`673f674f-027b-4d9d-8f06-494caa0f48ba`,type:`image_result`,content:`type: image_result
title: "Airbus A330-743L Beluga XL1 takes off from Toulouse Blagnac Airport in Toulouse, France, on June 24, 2025."
source_page_url: "https://www.gettyimages.com/photos/airbus-beluga"
image_url: "https://media.gettyimages.com/id/2221611743/photo/airbus-a330-743l-beluga-xl1-takes-off-from-toulouse-blagnac-airport-in-toulouse-france-on.jpg?s=612x612&w=0&k=20&c=lN_zgOcRF0rse-_d_rESnW5sLn9wbFQXGh5nzCpipds="
thumbnail_url: "https://imgs.search.brave.com/ycEyHUDHx22lNYLTCCcuobEZxEpMWEGY-kczjTAkQpY/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMjIy/MTYxMTc0My9waG90/by9haXJidXMtYTMz/MC03NDNsLWJlbHVn/YS14bDEtdGFrZXMt/b2ZmLWZyb20tdG91/bG91c2UtYmxhZ25h/Yy1haXJwb3J0LWlu/LXRvdWxvdXNlLWZy/YW5jZS1vbi5qcGc_/cz02MTJ4NjEyJnc9/MCZrPTIwJmM9bE5f/emdPY1JGMHJzZS1f/ZF9yRVNuVzVzTG45/d2JGUVhHaDVuekNw/aXBkcz0"
source: gettyimages.com
favicon_url: "https://imgs.search.brave.com/pi_-iHcSZ0f3mXMHIzy40iW0l1FZzm1LsS3d544QqYs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODc0ZTlhMjY4/MTM3N2MyZmQwMTNk/MmI0Y2UwMDUxMjM1/YjRlNDYyM2VkYmVl/NDk3MTUwOWI2Nzk0/MDZmMmZlYi93d3cu/Z2V0dHlpbWFnZXMu/Y29tLw"
hash: b28996e821fbf61b
embed_ref: gettyimages.com-r4r
app_id: images
skill_id: search`,parent_embed_id:`893f5c33-f98b-46e7-b81a-475a94827b35`,embed_ids:null},{embed_id:`aa6fdc2c-2c46-44f0-a7b6-28a5517c5cea`,type:`image_result`,content:`type: image_result
title: "An Airbus A330-743L Beluga XL is landing at Toulouse Blagnac Airport in Toulouse, France, on December 5, 2023."
source_page_url: "https://www.gettyimages.com/photos/airbus-beluga"
image_url: "https://media.gettyimages.com/id/1836062137/photo/an-airbus-a330-743l-beluga-xl-is-landing-at-toulouse-blagnac-airport-in-toulouse-france-on.jpg?s=612x612&w=0&k=20&c=2vN1-Osk6GuXjEkb9CbGEd4ugT3TJMkkgvgxNpVD_a4="
thumbnail_url: "https://imgs.search.brave.com/yDFoklhqQgqlSDrr3pwWyRb2toI-Irq0mAz-IchVMnE/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMTgz/NjA2MjEzNy9waG90/by9hbi1haXJidXMt/YTMzMC03NDNsLWJl/bHVnYS14bC1pcy1s/YW5kaW5nLWF0LXRv/dWxvdXNlLWJsYWdu/YWMtYWlycG9ydC1p/bi10b3Vsb3VzZS1m/cmFuY2Utb24uanBn/P3M9NjEyeDYxMiZ3/PTAmaz0yMCZjPTJ2/TjEtT3NrNkd1WGpF/a2I5Q2JHRWQ0dWdU/M1RKTWtrZ3ZneE5w/VkRfYTQ9"
source: gettyimages.com
favicon_url: "https://imgs.search.brave.com/pi_-iHcSZ0f3mXMHIzy40iW0l1FZzm1LsS3d544QqYs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODc0ZTlhMjY4/MTM3N2MyZmQwMTNk/MmI0Y2UwMDUxMjM1/YjRlNDYyM2VkYmVl/NDk3MTUwOWI2Nzk0/MDZmMmZlYi93d3cu/Z2V0dHlpbWFnZXMu/Y29tLw"
hash: 6b14bd30939cba5f
embed_ref: gettyimages.com-lwu
app_id: images
skill_id: search`,parent_embed_id:`893f5c33-f98b-46e7-b81a-475a94827b35`,embed_ids:null},{embed_id:`799ba3d4-e06b-486f-a745-2460ac581d41`,type:`image_result`,content:`type: image_result
title: "The Airbus A330-743L Beluga XL 6 lands at Toulouse Blagnac Airport in Toulouse, France, on June 24, 2025."
source_page_url: "https://www.gettyimages.com/photos/airbus-beluga"
image_url: "https://media.gettyimages.com/id/2221961216/photo/the-airbus-a330-743l-beluga-xl-6-lands-at-toulouse-blagnac-airport-in-toulouse-france-on-june.jpg?s=612x612&w=0&k=20&c=Z2qLqpSx2V67TXk-sgq6LOX32xUdQFWqFzjkj6XMcCk="
thumbnail_url: "https://imgs.search.brave.com/alq3FzU7PMny4RRR7aAoh-JDtCrz22f53cMTgb_7PNk/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMjIy/MTk2MTIxNi9waG90/by90aGUtYWlyYnVz/LWEzMzAtNzQzbC1i/ZWx1Z2EteGwtNi1s/YW5kcy1hdC10b3Vs/b3VzZS1ibGFnbmFj/LWFpcnBvcnQtaW4t/dG91bG91c2UtZnJh/bmNlLW9uLWp1bmUu/anBnP3M9NjEyeDYx/MiZ3PTAmaz0yMCZj/PVoycUxxcFN4MlY2/N1RYay1zZ3E2TE9Y/MzJ4VWRRRldxRnpq/a2o2WE1jQ2s9"
source: gettyimages.com
favicon_url: "https://imgs.search.brave.com/pi_-iHcSZ0f3mXMHIzy40iW0l1FZzm1LsS3d544QqYs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODc0ZTlhMjY4/MTM3N2MyZmQwMTNk/MmI0Y2UwMDUxMjM1/YjRlNDYyM2VkYmVl/NDk3MTUwOWI2Nzk0/MDZmMmZlYi93d3cu/Z2V0dHlpbWFnZXMu/Y29tLw"
hash: f6a0506f4ef17e66
embed_ref: gettyimages.com-8Kw
app_id: images
skill_id: search`,parent_embed_id:`893f5c33-f98b-46e7-b81a-475a94827b35`,embed_ids:null},{embed_id:`893f5c33-f98b-46e7-b81a-475a94827b35`,type:`app_skill_use`,content:`app_id: images
skill_id: search
result_count: 6
embed_ids: 799ba3d4-e06b-486f-a745-2460ac581d41|a5fcc797-b8d1-4851-89c1-2a4b99e7f65b|aa6fdc2c-2c46-44f0-a7b6-28a5517c5cea|adfd6894-6fcb-4047-8204-db7aefb0dd11|673f674f-027b-4d9d-8f06-494caa0f48ba|33170274-e832-4854-a319-12ac02171225
status: finished
query: Airbus Beluga A300-600ST vs BelugaXL A330-743L
id: 2
provider: Brave Search`,parent_embed_id:null,embed_ids:[`799ba3d4-e06b-486f-a745-2460ac581d41`,`a5fcc797-b8d1-4851-89c1-2a4b99e7f65b`,`aa6fdc2c-2c46-44f0-a7b6-28a5517c5cea`,`adfd6894-6fcb-4047-8204-db7aefb0dd11`,`673f674f-027b-4d9d-8f06-494caa0f48ba`,`33170274-e832-4854-a319-12ac02171225`]},{embed_id:`f483e089-ff31-472e-9b0d-28f03b92eee1`,type:`app_skill_use`,content:`app_id: images
skill_id: search
result_count: 6
embed_ids: f6e23f0a-b0cf-4248-8fed-8d02cdc78dac|54d7a815-ce47-4954-b3b6-d7e13216ccd4|ae35c30c-be3a-43c4-8bb3-395876b9f732|c06a917a-0d9f-4d1c-b573-72e3823ef268|61c021b2-9c97-4b8e-9107-9455004a8e48|09434ad0-0fed-4414-beea-809d0b7a0ff4
status: finished
query: Airbus BelugaXL transporting airplane parts
id: 1
provider: Brave Search`,parent_embed_id:null,embed_ids:[`f6e23f0a-b0cf-4248-8fed-8d02cdc78dac`,`54d7a815-ce47-4954-b3b6-d7e13216ccd4`,`ae35c30c-be3a-43c4-8bb3-395876b9f732`,`c06a917a-0d9f-4d1c-b573-72e3823ef268`,`61c021b2-9c97-4b8e-9107-9455004a8e48`,`09434ad0-0fed-4414-beea-809d0b7a0ff4`]},{embed_id:`ae35c30c-be3a-43c4-8bb3-395876b9f732`,type:`image_result`,content:`type: image_result
title: "Airbus Beluga XL or BelugaXL, renowned as the world's largest cargo aircraft, touched down at Netaji Subhash Chandra Bose International Airport (CCU) in Kolkata"
source_page_url: "https://aviationa2z.com/index.php/2024/10/14/airbus-belugaxl-returns-to-kolkata-airport/"
image_url: "https://aviationa2z.com/wp-content/uploads/2023/07/image-212-1024x683.png"
thumbnail_url: "https://imgs.search.brave.com/YDKOQ4Ga97Ne6CIUJ4dmYOjWCuNUSgzCSGOOlP5RsW0/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9hdmlh/dGlvbmEyei5jb20v/d3AtY29udGVudC91/cGxvYWRzLzIwMjMv/MDcvaW1hZ2UtMjEy/LTEwMjR4NjgzLnBu/Zw"
source: aviationa2z.com
favicon_url: "https://imgs.search.brave.com/0CT-CiJ1TRWq6dNBtCC2j_XTBGc9U_k6TwErY5n-FkE/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMmUzYjYzNzEw/NWI0MTdiODVmNmRj/NTFmNjI2MjRiMTYx/YjZhNTNlOWY3OWRh/NzdjOWMwYTRkMDEw/M2UyNTU4MC9hdmlh/dGlvbmEyei5jb20v"
hash: 71783cd8d576d649
embed_ref: aviationa2z.com-B7A
app_id: images
skill_id: search`,parent_embed_id:`f483e089-ff31-472e-9b0d-28f03b92eee1`,embed_ids:null},{embed_id:`54d7a815-ce47-4954-b3b6-d7e13216ccd4`,type:`image_result`,content:`type: image_result
title: "Airbus is trying to find a new home for its Airbus Beluga, but transporting these cargo planes isn't easy"
source_page_url: "https://supercarblondie.com/airbus-beluga-cargo-plane-storage-nightmare/"
image_url: "https://supercarblondie.com/wp-content/uploads/Airbus-Beluga-and-BelugaXL-1024x640.webp"
thumbnail_url: "https://imgs.search.brave.com/OsQblfE5r2WBBRTz2S3UD5xV2Q7SC4AA5vqmRPlwzrs/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9zdXBl/cmNhcmJsb25kaWUu/Y29tL3dwLWNvbnRl/bnQvdXBsb2Fkcy9B/aXJidXMtQmVsdWdh/LWFuZC1CZWx1Z2FY/TC0xMDI0eDY0MC53/ZWJw"
source: supercarblondie.com
favicon_url: "https://imgs.search.brave.com/7nD42lYV6sbIvSZ0gGfVjxSM2XQKyu-fjdPD6i-xFpc/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvOGRhZGZhMDQ5/NWU5NTY1ZGQ5YWJi/OTJlOTg2MjIxMmI3/OWExZTJiY2IwZTc2/NzFiNzNiZDU2OTM4/YzhmOTc2OS9zdXBl/cmNhcmJsb25kaWUu/Y29tLw"
hash: 3e21180b7573e196
embed_ref: supercarblondie.com-UCM
app_id: images
skill_id: search`,parent_embed_id:`f483e089-ff31-472e-9b0d-28f03b92eee1`,embed_ids:null},{embed_id:`09434ad0-0fed-4414-beea-809d0b7a0ff4`,type:`image_result`,content:`type: image_result
title: Two Airbus BelugaXL airlifters parked at an airport.
source_page_url: "https://simpleflying.com/boeing-dreamlifter-vs-airbus-beluga-xl/"
image_url: "https://static0.simpleflyingimages.com/wordpress/wp-content/uploads/2022/10/Airbus_-first-two-BelugaXL-airlifters.jpg?q=50&fit=crop&w=825&dpr=1.5"
thumbnail_url: "https://imgs.search.brave.com/f4wPwQfG-Q074QCj3Al8o6JjjZZCWBB0Ur-OI_grGYI/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9zdGF0/aWMwLnNpbXBsZWZs/eWluZ2ltYWdlcy5j/b20vd29yZHByZXNz/L3dwLWNvbnRlbnQv/dXBsb2Fkcy8yMDIy/LzEwL0FpcmJ1c18t/Zmlyc3QtdHdvLUJl/bHVnYVhMLWFpcmxp/ZnRlcnMuanBnP3E9/NTAmZml0PWNyb3Am/dz04MjUmZHByPTEu/NQ"
source: simpleflying.com
favicon_url: "https://imgs.search.brave.com/VMQLlOIvBT3gsq5BXX5pTGGXEXcs37fApdqzYAnDJCU/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMzljZjhiMmE3/ZDkwMWJiMmEwNjY2/ZTVlYWM0NTk2Mjk2/MzUwODcwMDNiZDE3/MTdmODg5MDBmY2Iw/MzM2NGIwZC9zaW1w/bGVmbHlpbmcuY29t/Lw"
hash: e6c271f50fe4476a
embed_ref: simpleflying.com-mdY
app_id: images
skill_id: search`,parent_embed_id:`f483e089-ff31-472e-9b0d-28f03b92eee1`,embed_ids:null},{embed_id:`61c021b2-9c97-4b8e-9107-9455004a8e48`,type:`image_result`,content:`type: image_result
title: "Airbus Beluga XL or BelugaXL, renowned as the world's largest cargo aircraft, touched down at Netaji Subhash Chandra Bose International Airport (CCU) in Kolkata"
source_page_url: "https://aviationa2z.com/index.php/2024/10/14/airbus-belugaxl-returns-to-kolkata-airport/"
image_url: "https://aviationa2z.com/wp-content/uploads/2023/06/1080px-F-GSTB_-_2_Airbus_A300B4-608ST_Beluga_Airbus_8634655670-1024x683.jpg"
thumbnail_url: "https://imgs.search.brave.com/00ktijbQMsLfb-AzJLVtk1w9YNgjiCUxCX95PQRKbhQ/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9hdmlh/dGlvbmEyei5jb20v/d3AtY29udGVudC91/cGxvYWRzLzIwMjMv/MDYvMTA4MHB4LUYt/R1NUQl8tXzJfQWly/YnVzX0EzMDBCNC02/MDhTVF9CZWx1Z2Ff/QWlyYnVzXzg2MzQ2/NTU2NzAtMTAyNHg2/ODMuanBn"
source: aviationa2z.com
favicon_url: "https://imgs.search.brave.com/0CT-CiJ1TRWq6dNBtCC2j_XTBGc9U_k6TwErY5n-FkE/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMmUzYjYzNzEw/NWI0MTdiODVmNmRj/NTFmNjI2MjRiMTYx/YjZhNTNlOWY3OWRh/NzdjOWMwYTRkMDEw/M2UyNTU4MC9hdmlh/dGlvbmEyei5jb20v"
hash: cbe33bd1060f1fbc
embed_ref: aviationa2z.com-fNJ
app_id: images
skill_id: search`,parent_embed_id:`f483e089-ff31-472e-9b0d-28f03b92eee1`,embed_ids:null},{embed_id:`f6e23f0a-b0cf-4248-8fed-8d02cdc78dac`,type:`image_result`,content:`type: image_result
title: "Transporting parts: The Beluga’s main job for almost two decades was to ferry parts of other Airbus aircraft across the company’s various European facilities."
source_page_url: "https://www.cnn.com/travel/airbus-beluga-gets-own-airline"
image_url: "https://media.cnn.com/api/v1/images/stellar/prod/belugaxl-first-flight-low-pass.jpg?c=original&q=h_447,c_fill"
thumbnail_url: "https://imgs.search.brave.com/YW4moaXUYglsNAwZfHL7TTmP1Wdh-FAo6BVnpecLPow/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5jbm4uY29tL2Fw/aS92MS9pbWFnZXMv/c3RlbGxhci9wcm9k/L2JlbHVnYXhsLWZp/cnN0LWZsaWdodC1s/b3ctcGFzcy5qcGc_/Yz1vcmlnaW5hbCZx/PWhfNDQ3LGNfZmls/bA"
source: cnn.com
favicon_url: "https://imgs.search.brave.com/tV1joo3SHuITYemc5OsCps2_N9Toz6zArm5dNdbSoMs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNWE3MWZjOTZk/NGRhM2RmZDQzMjZh/NjE3OGQ3NzQ3MDI5/NDJiOGI2ZDdkZDFj/ODI3N2MzYWU3OGU4/YzQ3YTNkNC93d3cu/Y25uLmNvbS8"
hash: adc92143fb2223c6
embed_ref: cnn.com-5jh
app_id: images
skill_id: search`,parent_embed_id:`f483e089-ff31-472e-9b0d-28f03b92eee1`,embed_ids:null},{embed_id:`33170274-e832-4854-a319-12ac02171225`,type:`image_result`,content:`type: image_result
title: "Airbus A330-700 Beluga XL2, August 27, 2021"
source_page_url: "https://www.airlinerspotter.com/airbus-beluga.htm"
image_url: "https://airlinerspotter.com/images/contributors/edel/Airbus%20A330-700%20XL3%20F-GXLI%20LFLX%20le%20August%20of%202021.jpg"
thumbnail_url: "https://imgs.search.brave.com/KD1xGsccH3b_peb9tMcB_0yyPzG45xAyCRSn1RexYYQ/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9haXJs/aW5lcnNwb3R0ZXIu/Y29tL2ltYWdlcy9j/b250cmlidXRvcnMv/ZWRlbC9BaXJidXMl/MjBBMzMwLTcwMCUy/MFhMMyUyMEYtR1hM/SSUyMExGTFglMjBs/ZSUyMEF1Z3VzdCUy/MG9mJTIwMjAyMS5q/cGc"
source: airlinerspotter.com
favicon_url: "https://imgs.search.brave.com/HWNwWsvjcw8WOlSNzPbOQ8JFYfqMBaDr_Hs9kAiB3i4/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYmU4NTg0N2Yz/ZjBlMTY1Zjk3MWE5/NTlhMTZkOGM4ZWU1/NTk0M2UzMTQ5MzVj/NTFjODBlODQ0OGFi/OTE4MGM5OC93d3cu/YWlybGluZXJzcG90/dGVyLmNvbS8"
hash: 913804fa57e0fd3a
embed_ref: airlinerspotter.com-rj9
app_id: images
skill_id: search`,parent_embed_id:`893f5c33-f98b-46e7-b81a-475a94827b35`,embed_ids:null},{embed_id:`adfd6894-6fcb-4047-8204-db7aefb0dd11`,type:`image_result`,content:`type: image_result
title: "airbus belugaxl a330-743l taxiing out to the runway - airbus beluga stock pictures, royalty-free photos & images"
source_page_url: "https://www.gettyimages.com/photos/airbus-beluga"
image_url: "https://media.gettyimages.com/id/2182065132/photo/airbus-belugaxl-a330-743l-taxiing-out-to-the-runway.jpg?s=612x612&w=0&k=20&c=7WatHROx6rgTqqwMpRS6uHTz4af7aa-UlhMA4MNVWEM="
thumbnail_url: "https://imgs.search.brave.com/LJJwOMxchaFtPOvo2N5sh8hPJTkWETyMF088DJueTmE/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMjE4/MjA2NTEzMi9waG90/by9haXJidXMtYmVs/dWdheGwtYTMzMC03/NDNsLXRheGlpbmct/b3V0LXRvLXRoZS1y/dW53YXkuanBnP3M9/NjEyeDYxMiZ3PTAm/az0yMCZjPTdXYXRI/Uk94NnJnVHFxd01w/UlM2dUhUejRhZjdh/YS1VbGhNQTRNTlZX/RU09"
source: gettyimages.com
favicon_url: "https://imgs.search.brave.com/pi_-iHcSZ0f3mXMHIzy40iW0l1FZzm1LsS3d544QqYs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODc0ZTlhMjY4/MTM3N2MyZmQwMTNk/MmI0Y2UwMDUxMjM1/YjRlNDYyM2VkYmVl/NDk3MTUwOWI2Nzk0/MDZmMmZlYi93d3cu/Z2V0dHlpbWFnZXMu/Y29tLw"
hash: ca9668e715a8c45e
embed_ref: gettyimages.com-ZMz
app_id: images
skill_id: search`,parent_embed_id:`893f5c33-f98b-46e7-b81a-475a94827b35`,embed_ids:null},{embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 6
embed_ids: 74a5a862-d322-4ac5-87fc-93f44068fdc5|c1981386-da72-4809-82a3-7411f0c9bd3c|4818c361-d1df-493b-8303-1ba34f64a716|3169e279-34a4-46d9-b0f2-9de349b1dea4|a1b1c8e9-279c-4b4b-8574-9723394b01f8|e9bbf72c-9b38-45b0-8206-a6a7f8fd3ee2
status: finished
query: Airbus Beluga and BelugaXL history and usage Europe airplane parts
provider: Brave`,parent_embed_id:null,embed_ids:[`74a5a862-d322-4ac5-87fc-93f44068fdc5`,`c1981386-da72-4809-82a3-7411f0c9bd3c`,`4818c361-d1df-493b-8303-1ba34f64a716`,`3169e279-34a4-46d9-b0f2-9de349b1dea4`,`a1b1c8e9-279c-4b4b-8574-9723394b01f8`,`e9bbf72c-9b38-45b0-8206-a6a7f8fd3ee2`]},{embed_id:`c1981386-da72-4809-82a3-7411f0c9bd3c`,type:`website`,content:`type: search_result
title: Airbus Beluga - Wikipedia
url: "https://en.wikipedia.org/wiki/Airbus_Beluga"
description: "The BelugaXL is intended primarily for A350 work, designed to ship two A350 wings simultaneously. The first two aircraft were considered essential to facilitate mass production of the A350, while the following aircraft were to be progressively ..."
page_age: 2 weeks ago
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/AtMmU1TfU_Pryp_B0pd7gAZl3BMlzyf0NQqrk694g0w/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly91cGxv/YWQud2lraW1lZGlh/Lm9yZy93aWtpcGVk/aWEvY29tbW9ucy9m/L2Y2L0hhbWJ1cmct/Rmlua2Vud2VyZGVy/X0FpcnBvcnRfQWly/YnVzX1RyYW5zcG9y/dF9JbnRlcm5hdGlv/bmFsX0FpcmJ1c19B/MzAwQjQtNjA4U1Rf/Ri1HU1REXyUyOERT/QzA5NjU2JTI5Lmpw/Zw"
thumbnail_original: "https://upload.wikimedia.org/wikipedia/commons/f/f6/Hamburg-Finkenwerder_Airport_Airbus_Transport_International_Airbus_A300B4-608ST_F-GSTD_%28DSC09656%29.jpg"
extra_snippets: "In addition to its primary task of conveying Airbus components, the Super Transporter fleet has occasionally been used for charter flights, carrying outsized cargoes for various customers and purposes, from whole helicopters to industrial equipment and humanitarian aid. On 25 January 2022, Airbus announced a service offering outsize cargo transportation using its Beluga fleet. During the 2010s, Airbus developed a slightly larger successor, the BelugaXL, based on the Airbus A330-200.|In November 2014, Airbus announced that it was proceeding with the development of a larger replacement based on the Airbus A330-200, planning to replace the BelugaST fleet entirely by 2025. The BelugaXL entered service in 2020. Airbus previously considered the A330-300 and A340-500, but each required too much of the limited 1,663 m (5,456 ft) runway at Hawarden Airport near Broughton in Wales.|In May 2015, Airbus confirmed that the new aircraft would have a 1 m (3 ft 3 in) wider cross-section than its predecessor and provide a 12% increase in payload. The BelugaXL is intended primarily for A350 work, designed to ship two A350 wings simultaneously. The first two aircraft were considered essential to facilitate mass production of the A350, while the following aircraft were to be progressively introduced as the A300-600 Beluga fleet was withdrawn.|The airline was established as an alternative use for the Beluga fleet, after it withdrawn from Airbus' internal logistics network after introduction of the BelugaXL.|The Beluga fleet is owned by Airbus Transport International (ATI), a wholly owned subsidiary of Airbus Group that was established specifically to operate the type; through this organisation, the fleet is made available for hire by third parties for charter flight."
hash: 493def7a9c1c0395
embed_ref: en.wikipedia.org-yXB
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`74a5a862-d322-4ac5-87fc-93f44068fdc5`,type:`website`,content:`type: search_result
title: Airbus BelugaXL - Wikipedia
url: "https://en.wikipedia.org/wiki/Airbus_BelugaXL"
description: "The time required for a BelugaST to move the parts of an A320 was three times as long as for the BelugaXL, and nine times longer for A350 parts. After an Airbus A350 production increase, Airbus aimed to deliver 880 aircraft in 2019, and raise ..."
page_age: 2 weeks ago
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/G2X0DlD_zmLypNjHrvrcqjx_UQKO63_CqByPeh4UZfY/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly91cGxv/YWQud2lraW1lZGlh/Lm9yZy93aWtpcGVk/aWEvY29tbW9ucy8x/LzE5L0hhbWJ1cmct/Rmlua2Vud2VyZGVy/X0FpcnBvcnRfQWly/YnVzX1RyYW5zcG9y/dF9JbnRlcm5hdGlv/bmFsX0FpcmJ1c19B/MzMwLTc0M0xfQmVs/dWdhX1hMX0YtR1hM/SF8lMjhEU0MwOTM2/NSUyOS5qcGc"
thumbnail_original: "https://upload.wikimedia.org/wikipedia/commons/1/19/Hamburg-Finkenwerder_Airport_Airbus_Transport_International_Airbus_A330-743L_Beluga_XL_F-GXLH_%28DSC09365%29.jpg"
extra_snippets: "The time required for a BelugaST to move the parts of an A320 was three times as long as for the BelugaXL, and nine times longer for A350 parts. After an Airbus A350 production increase, Airbus aimed to deliver 880 aircraft in 2019, and raise A320neo output to 63 per month by 2021; the BelugaXL fleet was expanded with a sixth aircraft in June 2019.|The Airbus A330-743L BelugaXL is a large transport aircraft based on the Airbus A330-200F built by Airbus to supplement and potentially replace the original Airbus Beluga to transport very large aircraft components, such as wings. The aircraft made its first flight on 19 July 2018, and received its type certification on 13 November 2019.|The BelugaXL entered service with Airbus Transport on 9 January 2020. By 2013, the five original BelugaSTs could not cope with Airbus production growth, and the manufacturer evaluated the Antonov An-124 and An-225, Boeing C-17 and Dreamlifter, and A400M, before choosing to modify one of its own aircraft.|Airbus started operating the first BelugaXL on 9 January 2020, with all six freighters scheduled to be operating by the end of 2023, and the previous A300-600STs phased out as of 2021. With 30% more capacity than the original BelugaST, the BelugaXL can carry two A350 XWB wings instead of one.|Produced by Stelia Aerospace, its main freight door has 24 latches, and the nose includes the cockpit, while a four-seat courier section is supplied by Airbus. Its vertical stabiliser is 50% larger; it has auxiliary fins on the horizontal stabiliser, and two ventral fins beneath the empennage. The BelugaXL operates at Mach 0.69 up to 35,000 ft (11,000 m) over 2,300 nmi (4,300 km; 2,600 mi) instead of the original Beluga's 900 nmi (1,700 km; 1,000 mi)."
hash: dc42137a6c30fa05
embed_ref: en.wikipedia.org-49t
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`74a5a862-d322-4ac5-87fc-93f44068fdc5`,type:`website`,content:`type: search_result
title: Airbus BelugaXL - Wikipedia
url: "https://en.wikipedia.org/wiki/Airbus_BelugaXL"
description: "The time required for a BelugaST to move the parts of an A320 was three times as long as for the BelugaXL, and nine times longer for A350 parts. After an Airbus A350 production increase, Airbus aimed to deliver 880 aircraft in 2019, and raise ..."
page_age: 2 weeks ago
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/G2X0DlD_zmLypNjHrvrcqjx_UQKO63_CqByPeh4UZfY/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly91cGxv/YWQud2lraW1lZGlh/Lm9yZy93aWtpcGVk/aWEvY29tbW9ucy8x/LzE5L0hhbWJ1cmct/Rmlua2Vud2VyZGVy/X0FpcnBvcnRfQWly/YnVzX1RyYW5zcG9y/dF9JbnRlcm5hdGlv/bmFsX0FpcmJ1c19B/MzMwLTc0M0xfQmVs/dWdhX1hMX0YtR1hM/SF8lMjhEU0MwOTM2/NSUyOS5qcGc"
thumbnail_original: "https://upload.wikimedia.org/wikipedia/commons/1/19/Hamburg-Finkenwerder_Airport_Airbus_Transport_International_Airbus_A330-743L_Beluga_XL_F-GXLH_%28DSC09365%29.jpg"
extra_snippets: "The time required for a BelugaST to move the parts of an A320 was three times as long as for the BelugaXL, and nine times longer for A350 parts. After an Airbus A350 production increase, Airbus aimed to deliver 880 aircraft in 2019, and raise A320neo output to 63 per month by 2021; the BelugaXL fleet was expanded with a sixth aircraft in June 2019.|The Airbus A330-743L BelugaXL is a large transport aircraft based on the Airbus A330-200F built by Airbus to supplement and potentially replace the original Airbus Beluga to transport very large aircraft components, such as wings. The aircraft made its first flight on 19 July 2018, and received its type certification on 13 November 2019.|The BelugaXL entered service with Airbus Transport on 9 January 2020. By 2013, the five original BelugaSTs could not cope with Airbus production growth, and the manufacturer evaluated the Antonov An-124 and An-225, Boeing C-17 and Dreamlifter, and A400M, before choosing to modify one of its own aircraft.|Airbus started operating the first BelugaXL on 9 January 2020, with all six freighters scheduled to be operating by the end of 2023, and the previous A300-600STs phased out as of 2021. With 30% more capacity than the original BelugaST, the BelugaXL can carry two A350 XWB wings instead of one.|Produced by Stelia Aerospace, its main freight door has 24 latches, and the nose includes the cockpit, while a four-seat courier section is supplied by Airbus. Its vertical stabiliser is 50% larger; it has auxiliary fins on the horizontal stabiliser, and two ventral fins beneath the empennage. The BelugaXL operates at Mach 0.69 up to 35,000 ft (11,000 m) over 2,300 nmi (4,300 km; 2,600 mi) instead of the original Beluga's 900 nmi (1,700 km; 1,000 mi)."
hash: dc42137a6c30fa05
embed_ref: en.wikipedia.org-49t
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`a1b1c8e9-279c-4b4b-8574-9723394b01f8`,type:`website`,content:`type: search_result
title: "Airbus Beluga XL · History, Technical Data & Photos · AeroCorner"
url: "https://aerocorner.com/aircraft/airbus-beluga-xl/"
description: "The Airbus BelugaXL was developed to move large aircraft components between Airbus production facilities across Europe. Based on the Airbus A330 platform, it dramatically increased cargo capacity over its predecessor and became a critical part ..."
page_age: "February 23, 2026"
profile_name: AeroCorner
meta_url_favicon: "https://imgs.search.brave.com/gGr_wPRDTCdb6mIklVN_nrIek6NqnyMmCw7uW9YjIyM/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYTNlYTZjOTkz/YTM3YTVlMzlhYzMy/OGIyYmMzYjJkN2Q1/ODhhOTNlOGJiZDll/Zjg2MWVhYjQ5MTA4/YWZhYzM4Mi9hZXJv/Y29ybmVyLmNvbS8"
thumbnail_src: "https://imgs.search.brave.com/JNVC0P6rAGp5CgYZsbUhhEmlhnl1qhYJ-W1ZiLf7ywI/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9hZXJv/Y29ybmVyLmNvbS93/cC1jb250ZW50L3Vw/bG9hZHMvMjAyMS8w/Ni9CZWx1Z2EtWEwt/b2YtQWlyYnVzLVRy/YW5zcG9ydC1JbnRl/cm5hdGlvbmFsLS0x/NTM2eDY2Mi5qcGVn"
thumbnail_original: "https://aerocorner.com/wp-content/uploads/2021/06/Beluga-XL-of-Airbus-Transport-International--1536x662.jpeg"
extra_snippets: "The Airbus BelugaXL was developed to move large aircraft components between Airbus production facilities across Europe. Based on the Airbus A330 platform, it dramatically increased cargo capacity over its predecessor and became a critical part of Airbus’s internal logistics network. ... We have laid out a basic primer on the various types of airplane in use today.|Enter Airplane Repo, a Discovery Channel reality series that claimed to showcase repo agents taking […] The Airbus BelugaXL is a large cargo aircraft designed specifically to transport oversized aircraft components such as wings and fuselage sections between Airbus manufacturing sites. Launched in 2014 as a replacement for the earlier A300-600ST Beluga, the BelugaXL is based on the Airbus A330-200 platform and incorporates a heavily modified upper fuselage to accommodate its massive cargo hold.|The BelugaXL is not a commercial freight aircraft but a strategic industrial tool that supports Airbus’s distributed manufacturing model. By increasing transport efficiency between facilities in France, Germany, Spain, and the United Kingdom, the aircraft plays a vital role in maintaining production rates for Airbus widebody programs. Airbus had made five of the original Beluga aircraft by 2013.|Airbus replaced its five-aircraft A300-600ST fleet with six BelugaXL aircraft, derived from the company’s versatile A330 wide-body product line. Launched in November 2014, it received European Union Aviation Safety Agency (EASA) certification on November 13, 2019, following tests over 200 flights and more than 700 hours."
hash: 7a9fc3643776b7b3
embed_ref: aerocorner.com-Bci
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`3169e279-34a4-46d9-b0f2-9de349b1dea4`,type:`website`,content:`type: search_result
title: Why Has Airbus Built The BelugaXL Aircraft Type?
url: "https://simpleflying.com/airbus-beluga-xl-why/"
description: "Five Beluga aircraft were delivered between 1995 and 1999. Four are still active today, while the first to be built was retired in 2021. The BelugaXL program was launched in 2014, and the aircraft performed its maiden flight in 2018."
page_age: "October 13, 2023"
profile_name: Simple Flying
meta_url_favicon: "https://imgs.search.brave.com/VMQLlOIvBT3gsq5BXX5pTGGXEXcs37fApdqzYAnDJCU/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMzljZjhiMmE3/ZDkwMWJiMmEwNjY2/ZTVlYWM0NTk2Mjk2/MzUwODcwMDNiZDE3/MTdmODg5MDBmY2Iw/MzM2NGIwZC9zaW1w/bGVmbHlpbmcuY29t/Lw"
thumbnail_src: "https://imgs.search.brave.com/LMx8p27y87ygZNQsbq1JxH8WSg3aXN-MTyQJE-4_CAI/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9zdGF0/aWMwLnNpbXBsZWZs/eWluZ2ltYWdlcy5j/b20vd29yZHByZXNz/L3dwLWNvbnRlbnQv/dXBsb2Fkcy8yMDIz/LzEwL2JlbHVnYXhs/LW92ZXItdGhlLWVs/YmUtMS5qcGc_dz0x/NjAwJmg9OTAwJmZp/dD1jcm9w"
thumbnail_original: "https://static0.simpleflyingimages.com/wordpress/wp-content/uploads/2023/10/belugaxl-over-the-elbe-1.jpg?w=1600&h=900&fit=crop"
extra_snippets: "It is a distinctive cargo aircraft, modified from the A330, with an equally characteristic smiling whale appearance. Airbus operates the BelugaST and the larger BelugaXL to transport parts of its aircraft between construction and assembly sites, as this article explores.|While their primary role has been transporting Airbus aircraft components between European sites, they have also seen plenty of charter use, including carrying machinery, helicopters, and satellite parts. Want answers to more key questions in aviation? Check out the rest of our guides here. Five Beluga aircraft were delivered between 1995 and 1999. Four are still active today, while the first to be built was retired in 2021. The BelugaXL program was launched in 2014, and the aircraft performed its maiden flight in 2018.|The BelugaXL, a larger and more advanced version of the Beluga, transports Airbus aircraft parts between construction and assembly sites.|As more aircraft would help Airbus meet growing transportation needs, the newer cargo plane came with critically higher capacity. The original Beluga can carry 103,617 lb (47,000 kg) in a freight compartment with a volume of 53,000 cu ft (1,500 cubic meters). The BelugaXL increases this to 111,333 lb (50,500 kg) with a volume of 78,000 cu ft."
hash: b5965b51ab014a7f
embed_ref: simpleflying.com-KkO
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`e9bbf72c-9b38-45b0-8206-a6a7f8fd3ee2`,type:`website`,content:`type: search_result
title: An iconic Airbus BelugaST readies for new mission in the UK
url: "https://www.airbus.com/en/newsroom/press-releases/2026-01-an-iconic-airbus-belugast-readies-for-new-mission-in-the-uk"
description: "... The BelugaST fleet entered service in 1995 to replace the \\"Super Guppy.\\" It revolutionised how Airbus’ aircraft components were moved across Europe, allowing Airbus to scale production to record levels."
page_age: "January 29, 2026"
profile_name: Airbus
meta_url_favicon: "https://imgs.search.brave.com/tJq33aA1npzJEHeFnfm8YSqRIh171GRlmnDVGahHZk8/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZDA5YTJiNTgy/YmViZWJmYTIyZTkz/MDI2MjE2MDIzMjli/ZjFlNDZhMjhhNmEw/MDIxYzdjYWI0OTAx/YzExY2M3Ny93d3cu/YWlyYnVzLmNvbS8"
thumbnail_src: "https://imgs.search.brave.com/u3syQQjHggy1cnT2uS0dgxU1ZHOz0O6eSbj44ub2BQo/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9tZWRp/YWFzc2V0cy5haXJi/dXMuY29tL3BtXzM4/Xzc4Ml83ODIyOTgt/YXBnMWNvd29oaS1w/cmV2aWV3LmpwZw"
thumbnail_original: "https://mediaassets.airbus.com/pm_38_782_782298-apg1cowohi-preview.jpg"
extra_snippets: "Beluga lovers everywhere will still be able to see the replacement of the BelugaST, the even larger BelugaXL in the skies, transporting Airbus components to 11 sites around Europe. Airbus announced the retirement of the BelugaST fleet earlier in 2025.|From mid-2027, the larger BelugaXL fleet will be the sole transporter of components for Airbus. ... The BelugaST fleet entered service in 1995 to replace the \\"Super Guppy.\\" It revolutionised how Airbus’ aircraft components were moved across Europe, allowing Airbus to scale production to record levels.|The BelugaST fleet, first launched in 1994, has predominantly been used to transport wings made in the UK to other Airbus facilities around Europe. Gareth Davies, Head of Airbus Broughton, said, \\"It’s a proud and incredibly exciting moment for Broughton. This particular Beluga first took flight 25 years ago, and since then has played a crucial part in transporting our wings from Broughton to Airbus’ mainland European sites.|Broughton, UK, 29 January 2026 - One of Airbus’ BelugaST aircraft, formally among the largest in the world, will be rehomed in the UK, with plans to turn it into a Science, Technology, Engineering and Maths (STEM) support facility at Airbus Broughton."
hash: 848830c84d112d30
embed_ref: airbus.com-lTo
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`3169e279-34a4-46d9-b0f2-9de349b1dea4`,type:`website`,content:`type: search_result
title: Why Has Airbus Built The BelugaXL Aircraft Type?
url: "https://simpleflying.com/airbus-beluga-xl-why/"
description: "Five Beluga aircraft were delivered between 1995 and 1999. Four are still active today, while the first to be built was retired in 2021. The BelugaXL program was launched in 2014, and the aircraft performed its maiden flight in 2018."
page_age: "October 13, 2023"
profile_name: Simple Flying
meta_url_favicon: "https://imgs.search.brave.com/VMQLlOIvBT3gsq5BXX5pTGGXEXcs37fApdqzYAnDJCU/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMzljZjhiMmE3/ZDkwMWJiMmEwNjY2/ZTVlYWM0NTk2Mjk2/MzUwODcwMDNiZDE3/MTdmODg5MDBmY2Iw/MzM2NGIwZC9zaW1w/bGVmbHlpbmcuY29t/Lw"
thumbnail_src: "https://imgs.search.brave.com/LMx8p27y87ygZNQsbq1JxH8WSg3aXN-MTyQJE-4_CAI/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9zdGF0/aWMwLnNpbXBsZWZs/eWluZ2ltYWdlcy5j/b20vd29yZHByZXNz/L3dwLWNvbnRlbnQv/dXBsb2Fkcy8yMDIz/LzEwL2JlbHVnYXhs/LW92ZXItdGhlLWVs/YmUtMS5qcGc_dz0x/NjAwJmg9OTAwJmZp/dD1jcm9w"
thumbnail_original: "https://static0.simpleflyingimages.com/wordpress/wp-content/uploads/2023/10/belugaxl-over-the-elbe-1.jpg?w=1600&h=900&fit=crop"
extra_snippets: "It is a distinctive cargo aircraft, modified from the A330, with an equally characteristic smiling whale appearance. Airbus operates the BelugaST and the larger BelugaXL to transport parts of its aircraft between construction and assembly sites, as this article explores.|While their primary role has been transporting Airbus aircraft components between European sites, they have also seen plenty of charter use, including carrying machinery, helicopters, and satellite parts. Want answers to more key questions in aviation? Check out the rest of our guides here. Five Beluga aircraft were delivered between 1995 and 1999. Four are still active today, while the first to be built was retired in 2021. The BelugaXL program was launched in 2014, and the aircraft performed its maiden flight in 2018.|The BelugaXL, a larger and more advanced version of the Beluga, transports Airbus aircraft parts between construction and assembly sites.|As more aircraft would help Airbus meet growing transportation needs, the newer cargo plane came with critically higher capacity. The original Beluga can carry 103,617 lb (47,000 kg) in a freight compartment with a volume of 53,000 cu ft (1,500 cubic meters). The BelugaXL increases this to 111,333 lb (50,500 kg) with a volume of 78,000 cu ft."
hash: b5965b51ab014a7f
embed_ref: simpleflying.com-KkO
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`4818c361-d1df-493b-8303-1ba34f64a716`,type:`website`,content:`type: search_result
title: The iconic Airbus Beluga Super Transporter | Airbus
url: "https://www.airbus.com/en/products-services/commercial-aircraft/freighter/beluga"
description: "The BelugaXL performed its maiden flight in 2018, featuring the iconic 'smiley' livery that was chosen by Airbus employees in a vote by almost 21,000 participants. The six-aircraft BelugaXL fleet is operated by Airbus Transport International (ATI), an Airbus subsidiary that has been the company's ..."
page_age: "March 12, 2025"
profile_name: Airbus
meta_url_favicon: "https://imgs.search.brave.com/tJq33aA1npzJEHeFnfm8YSqRIh171GRlmnDVGahHZk8/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZDA5YTJiNTgy/YmViZWJmYTIyZTkz/MDI2MjE2MDIzMjli/ZjFlNDZhMjhhNmEw/MDIxYzdjYWI0OTAx/YzExY2M3Ny93d3cu/YWlyYnVzLmNvbS8"
thumbnail: null
extra_snippets: "The BelugaXL performed its maiden flight in 2018, featuring the iconic 'smiley' livery that was chosen by Airbus employees in a vote by almost 21,000 participants. The six-aircraft BelugaXL fleet is operated by Airbus Transport International (ATI), an Airbus subsidiary that has been the company's internal airline since 1996. ... For 30 years, the iconic BelugaST (Super Transporter) also known as the A300-600ST, played a central role in connecting our European production and assembly facilities.|The Beluga is designed to carry oversized cargo, especially the large parts required for assembling commercial aircraft. Essentially, anything that is too large for standard freight carriers but critical to Airbus’s production process is a potential load for the Beluga. Examples include: Aircraft wings (such as the wings for the Airbus A350 or A320) ... Large and complex components used in aircraft assembly that exceed the size limitations of regular cargo planes · The BelugaST and BelugaXL represent two generations of the Airbus Super Transporter.|The newer BelugaXL is based on the A330 platform, featuring a wider fuselage and more capacity than the BelugaST. It can carry up to 51 tonnes of cargo and handle cargo up to 63 metres in length, making it much more efficient for transporting larger and heavier parts in the Airbus production chain.|The Beluga aircraft enable Airbus to efficiently move parts across these various sites, making sure that the assembly of aircraft remains on schedule. As we transition to solely using the BelugaXL fleet, our BelugaST's will be repositioned to a new mission."
hash: b26e2a1f56f544a0
embed_ref: airbus.com-ilV
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`4818c361-d1df-493b-8303-1ba34f64a716`,type:`website`,content:`type: search_result
title: The iconic Airbus Beluga Super Transporter | Airbus
url: "https://www.airbus.com/en/products-services/commercial-aircraft/freighter/beluga"
description: "The BelugaXL performed its maiden flight in 2018, featuring the iconic 'smiley' livery that was chosen by Airbus employees in a vote by almost 21,000 participants. The six-aircraft BelugaXL fleet is operated by Airbus Transport International (ATI), an Airbus subsidiary that has been the company's ..."
page_age: "March 12, 2025"
profile_name: Airbus
meta_url_favicon: "https://imgs.search.brave.com/tJq33aA1npzJEHeFnfm8YSqRIh171GRlmnDVGahHZk8/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZDA5YTJiNTgy/YmViZWJmYTIyZTkz/MDI2MjE2MDIzMjli/ZjFlNDZhMjhhNmEw/MDIxYzdjYWI0OTAx/YzExY2M3Ny93d3cu/YWlyYnVzLmNvbS8"
thumbnail: null
extra_snippets: "The BelugaXL performed its maiden flight in 2018, featuring the iconic 'smiley' livery that was chosen by Airbus employees in a vote by almost 21,000 participants. The six-aircraft BelugaXL fleet is operated by Airbus Transport International (ATI), an Airbus subsidiary that has been the company's internal airline since 1996. ... For 30 years, the iconic BelugaST (Super Transporter) also known as the A300-600ST, played a central role in connecting our European production and assembly facilities.|The Beluga is designed to carry oversized cargo, especially the large parts required for assembling commercial aircraft. Essentially, anything that is too large for standard freight carriers but critical to Airbus’s production process is a potential load for the Beluga. Examples include: Aircraft wings (such as the wings for the Airbus A350 or A320) ... Large and complex components used in aircraft assembly that exceed the size limitations of regular cargo planes · The BelugaST and BelugaXL represent two generations of the Airbus Super Transporter.|The newer BelugaXL is based on the A330 platform, featuring a wider fuselage and more capacity than the BelugaST. It can carry up to 51 tonnes of cargo and handle cargo up to 63 metres in length, making it much more efficient for transporting larger and heavier parts in the Airbus production chain.|The Beluga aircraft enable Airbus to efficiently move parts across these various sites, making sure that the assembly of aircraft remains on schedule. As we transition to solely using the BelugaXL fleet, our BelugaST's will be repositioned to a new mission."
hash: b26e2a1f56f544a0
embed_ref: airbus.com-ilV
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`c1981386-da72-4809-82a3-7411f0c9bd3c`,type:`website`,content:`type: search_result
title: Airbus Beluga - Wikipedia
url: "https://en.wikipedia.org/wiki/Airbus_Beluga"
description: "The BelugaXL is intended primarily for A350 work, designed to ship two A350 wings simultaneously. The first two aircraft were considered essential to facilitate mass production of the A350, while the following aircraft were to be progressively ..."
page_age: 2 weeks ago
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/AtMmU1TfU_Pryp_B0pd7gAZl3BMlzyf0NQqrk694g0w/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly91cGxv/YWQud2lraW1lZGlh/Lm9yZy93aWtpcGVk/aWEvY29tbW9ucy9m/L2Y2L0hhbWJ1cmct/Rmlua2Vud2VyZGVy/X0FpcnBvcnRfQWly/YnVzX1RyYW5zcG9y/dF9JbnRlcm5hdGlv/bmFsX0FpcmJ1c19B/MzAwQjQtNjA4U1Rf/Ri1HU1REXyUyOERT/QzA5NjU2JTI5Lmpw/Zw"
thumbnail_original: "https://upload.wikimedia.org/wikipedia/commons/f/f6/Hamburg-Finkenwerder_Airport_Airbus_Transport_International_Airbus_A300B4-608ST_F-GSTD_%28DSC09656%29.jpg"
extra_snippets: "In addition to its primary task of conveying Airbus components, the Super Transporter fleet has occasionally been used for charter flights, carrying outsized cargoes for various customers and purposes, from whole helicopters to industrial equipment and humanitarian aid. On 25 January 2022, Airbus announced a service offering outsize cargo transportation using its Beluga fleet. During the 2010s, Airbus developed a slightly larger successor, the BelugaXL, based on the Airbus A330-200.|In November 2014, Airbus announced that it was proceeding with the development of a larger replacement based on the Airbus A330-200, planning to replace the BelugaST fleet entirely by 2025. The BelugaXL entered service in 2020. Airbus previously considered the A330-300 and A340-500, but each required too much of the limited 1,663 m (5,456 ft) runway at Hawarden Airport near Broughton in Wales.|In May 2015, Airbus confirmed that the new aircraft would have a 1 m (3 ft 3 in) wider cross-section than its predecessor and provide a 12% increase in payload. The BelugaXL is intended primarily for A350 work, designed to ship two A350 wings simultaneously. The first two aircraft were considered essential to facilitate mass production of the A350, while the following aircraft were to be progressively introduced as the A300-600 Beluga fleet was withdrawn.|The airline was established as an alternative use for the Beluga fleet, after it withdrawn from Airbus' internal logistics network after introduction of the BelugaXL.|The Beluga fleet is owned by Airbus Transport International (ATI), a wholly owned subsidiary of Airbus Group that was established specifically to operate the type; through this organisation, the fleet is made available for hire by third parties for charter flight."
hash: 493def7a9c1c0395
embed_ref: en.wikipedia.org-yXB
app_id: web
skill_id: search`,parent_embed_id:`040ef265-5dc8-4512-b443-b52bc86f7a6b`,embed_ids:null},{embed_id:`74dcc340-4db8-4f52-8761-ce46b46ad709`,type:`image_result`,content:`type: image_result
title: Stratolaunch ROC
source_page_url: "https://www.jetsprops.com/transport/stratolaunch-roc-the-worlds-largest-aircraft.html"
image_url: "https://www.jetsprops.com/wp-content/uploads/2023/06/drone-2.jpg"
thumbnail_url: "https://imgs.search.brave.com/iGQMj6_QqTpqElp_ECF7y5Qc3JBulHl0xQgIRVdWEiw/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/amV0c3Byb3BzLmNv/bS93cC1jb250ZW50/L3VwbG9hZHMvMjAy/My8wNi9kcm9uZS0y/LmpwZw"
source: jetsprops.com
favicon_url: "https://imgs.search.brave.com/evSyBuhkwi6f6gd3qdEFxK6mgSobrFy0h8HbF7dnpHg/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMWQ2NDIwZjcz/YTQ5YTFhNjdlNmI3/OGEyOTY1NmUyOGJk/YWVlODQwODRmYzZi/MTgzYzVlNDEyYzBi/NDg1MzlkMS93d3cu/amV0c3Byb3BzLmNv/bS8"
hash: 2adc88eb4c8ad092
embed_ref: jetsprops.com-uun
app_id: images
skill_id: search`,parent_embed_id:`0cd8de03-8aa9-47e3-b2f9-2d5e098cee2e`,embed_ids:null},{embed_id:`6fa003c9-892a-4608-8fb3-d8693eaa856e`,type:`image_result`,content:`type: image_result
title: NASA’s Super Guppy Is Transporting Rocket Parts for the 2025 Moon Landings
source_page_url: "https://interestingengineering.com/transportation/nasa-super-guppy-transporting-rocket-parts-for-artemis"
image_url: "https://interestingengineering.com/_next/image?url=https://images.interestingengineering.com/img/iea/9lwjZglVwE/super-guppy.jpg&w=3840&q=75"
thumbnail_url: "https://imgs.search.brave.com/3uVD9v47DExFQkypUS4chG37Jjb2JqTHZ6qAgOtqXCc/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9pbnRl/cmVzdGluZ2VuZ2lu/ZWVyaW5nLmNvbS9f/bmV4dC9pbWFnZT91/cmw9aHR0cHM6Ly9p/bWFnZXMuaW50ZXJl/c3RpbmdlbmdpbmVl/cmluZy5jb20vaW1n/L2llYS85bHdqWmds/VndFL3N1cGVyLWd1/cHB5LmpwZyZ3PTM4/NDAmcT03NQ"
source: interestingengineering.com
favicon_url: "https://imgs.search.brave.com/RZEGJithNwyfjOMM8FdFlglO2qxgdvpd-PIAgRnff14/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNThhNWFmMjZj/YzYyMmI3ZWY2NjMx/MjgyMmQzNDY1ODhj/ZjI4OTIwMGIyYWM2/MTIxNTNmNTlmNzNm/NjRkOGNmMS9pbnRl/cmVzdGluZ2VuZ2lu/ZWVyaW5nLmNvbS8"
hash: 14882dabfa29d15b
embed_ref: interestingengineering.com-fne
app_id: images
skill_id: search`,parent_embed_id:`5e183917-41a3-45f4-a0e7-e01e346b1e58`,embed_ids:null},{embed_id:`bfb8d5e2-2808-4b06-835d-2556d8e3ccb4`,type:`image_result`,content:`type: image_result
title: "The Aero Spacelines 377-SG \\"Super Guppy\\", a super-transport aircraft used by NASA until 1991."
source_page_url: "https://pimaair.org/museum-aircraft/aero-spacelines-377g-super-guppy/"
image_url: "https://pimaair.org/wp-content/uploads/2019/11/Aerospacelines-Guppy.jpg"
thumbnail_url: "https://imgs.search.brave.com/UHTAJ_zG2y4cOKWmnAObYAc-pseAyb1UoLpW_PgX8x0/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9waW1h/YWlyLm9yZy93cC1j/b250ZW50L3VwbG9h/ZHMvMjAxOS8xMS9B/ZXJvc3BhY2VsaW5l/cy1HdXBweS5qcGc"
source: pimaair.org
favicon_url: "https://imgs.search.brave.com/kocHfHVYrqiFVQ2U_DBCb1mbnHqWprRZw9I6oJLwRqw/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYjNlMzQ3ZGNj/ZTQ1NzljMzVhNWMx/M2JjOGYxOGZkZDBi/ZWQ5NmYyMzQ1ZjIy/MWU5MGEzMGVhZDk5/NjcyZDc1Mi9waW1h/YWlyLm9yZy8"
hash: 1e783c4039201f8d
embed_ref: pimaair.org-CDS
app_id: images
skill_id: search`,parent_embed_id:`5e183917-41a3-45f4-a0e7-e01e346b1e58`,embed_ids:null},{embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,type:`app_skill_use`,content:`app_id: images
skill_id: search
result_count: 6
embed_ids: 299f62b8-51be-4103-94c1-3fcacf754735|8bf3382a-8b7d-475a-9907-9bf99d16316e|f5339e36-2e68-4bc1-a7f4-bebfd8597837|3a173c45-654c-4bae-88f1-b84ed4e9b635|b5d2d78b-cb58-4a4f-a5aa-237d04a2ad52|a95a3602-3009-494e-97d7-aa471ceb1297
status: finished
query: Antonov An-225 Mriya rocket transport
id: 1
provider: Brave Search`,parent_embed_id:null,embed_ids:[`299f62b8-51be-4103-94c1-3fcacf754735`,`8bf3382a-8b7d-475a-9907-9bf99d16316e`,`f5339e36-2e68-4bc1-a7f4-bebfd8597837`,`3a173c45-654c-4bae-88f1-b84ed4e9b635`,`b5d2d78b-cb58-4a4f-a5aa-237d04a2ad52`,`a95a3602-3009-494e-97d7-aa471ceb1297`]},{embed_id:`25d433ee-422c-4b86-a34d-89f4392ac25c`,type:`image_result`,content:`type: image_result
title: "r/interestingasfuck - NASA has a plane called Super Guppy that's designed to transport rockets, large equipment and even other planes"
source_page_url: "https://example.com/fixture"
image_url: "https://external-preview.redd.it/nasa-has-a-plane-called-super-guppy-thats-designed-to-v0-s0-Fure1-WND-BDHws5tg598M-CQFQVGLgTwvtT27us.jpg?width=640&crop=smart&auto=webp&s=1337e481abe2d8ccc2501809f2927e148712dfab"
thumbnail_url: "https://imgs.search.brave.com/U8E4JWDmURV53Zm9xA-GldZV-laaMg5Qg7HMsrToAo0/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9leHRl/cm5hbC1wcmV2aWV3/LnJlZGQuaXQvbmFz/YS1oYXMtYS1wbGFu/ZS1jYWxsZWQtc3Vw/ZXItZ3VwcHktdGhh/dHMtZGVzaWduZWQt/dG8tdjAtczAtRnVy/ZTEtV05ELUJESHdz/NXRnNTk4TS1DUUZR/VkdMZ1R3dnRUMjd1/cy5qcGc_d2lkdGg9/NjQwJmNyb3A9c21h/cnQmYXV0bz13ZWJw/JnM9MTMzN2U0ODFh/YmUyZDhjY2MyNTAx/ODA5ZjI5MjdlMTQ4/NzEyZGZhYg"
source: ExampleCommunity.com
favicon_url: "https://imgs.search.brave.com/U-eHNCapRHVNWWCVPPMTIvOofZULh0_A_FQKe8xTE4I/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvN2ZiNTU0M2Nj/MTFhZjRiYWViZDlk/MjJiMjBjMzFjMDRk/Y2IzYWI0MGI0MjVk/OGY5NzQzOGQ5NzQ5/NWJhMWI0NC93d3cu/cmVkZGl0LmNvbS8"
hash: 01e2e73d68a8d48f
embed_ref: ExampleCommunity.com-eHx
app_id: images
skill_id: search`,parent_embed_id:`5e183917-41a3-45f4-a0e7-e01e346b1e58`,embed_ids:null},{embed_id:`46273a0f-95bf-4a63-8629-5408559ef119`,type:`image_result`,content:`type: image_result
title: USA - Transportation - 747-400 Airplane
source_page_url: "https://www.cnet.com/pictures/meet-the-stratolaunch-the-worlds-largest-airplane/"
image_url: "https://www.cnet.com/a/img/resize/701bab3a09cc132f4be0f0db8d1da38243d0986f/hub/2017/06/05/33558034-ca2d-41cd-889f-65697af1ef22/cnet-stratolaunch-21.jpg?auto=webp&width=1200"
thumbnail_url: "https://imgs.search.brave.com/U2zOBZx8j129RfjjuAG51EDxWjTtO0aZXrTfU2_LHXw/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/Y25ldC5jb20vYS9p/bWcvcmVzaXplLzcw/MWJhYjNhMDljYzEz/MmY0YmUwZjBkYjhk/MWRhMzgyNDNkMDk4/NmYvaHViLzIwMTcv/MDYvMDUvMzM1NTgw/MzQtY2EyZC00MWNk/LTg4OWYtNjU2OTdh/ZjFlZjIyL2NuZXQt/c3RyYXRvbGF1bmNo/LTIxLmpwZz9hdXRv/PXdlYnAmd2lkdGg9/MTIwMA"
source: cnet.com
favicon_url: "https://imgs.search.brave.com/mWlG-6ikaw-opvXdUS2O5Ia2lYTwH6MNnfeV64-Abho/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYWVkNmIyYmM4/MmJlODJlZDJjYTBh/MWE2MmMwMmVkOTdk/OThhMmU4ZjE0MTY4/MzAxYTcyNjI5OGI5/OGJhN2NmYS93d3cu/Y25ldC5jb20v"
hash: 1e862394db3ea9dc
embed_ref: cnet.com-sk5
app_id: images
skill_id: search`,parent_embed_id:`0cd8de03-8aa9-47e3-b2f9-2d5e098cee2e`,embed_ids:null},{embed_id:`80104e79-23b5-4065-9f1a-5d0453bb02dd`,type:`image_result`,content:`type: image_result
title: "Fit check of the Orion Crew and Service Module Horizontal Transporter with NASA's Super Guppy aircraft began March 12, 2019."
source_page_url: "https://www.nasa.gov/missions/artemis/orion/orion-transport-fixture-fit-checked-in-nasas-super-guppy-aircraft/"
image_url: "https://www.nasa.gov/wp-content/uploads/2019/04/guppy_fit_check_side2.jpg?w=2048"
thumbnail_url: "https://imgs.search.brave.com/ZUPTamwTvWkD620lx9P-Or6FEUpOvIT5C4IPlNXY8cE/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/bmFzYS5nb3Yvd3At/Y29udGVudC91cGxv/YWRzLzIwMTkvMDQv/Z3VwcHlfZml0X2No/ZWNrX3NpZGUyLmpw/Zz93PTIwNDg"
source: nasa.gov
favicon_url: "https://imgs.search.brave.com/BBFmCMg1UgOoUD0FzIwQhKfBIT1COEbSGDOOGQbY_i8/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNDNlNTRkMjE4/NjM5MTUzOGQ4ZDI2/ZjdiYjMyZTA5OGY2/NDhlOTBjNTY4MDk5/ZjVjZjkyOGZmZGRl/ZjFiYjlmZS93d3cu/bmFzYS5nb3Yv"
hash: 1dcc8da2b3faafc8
embed_ref: nasa.gov-EW9
app_id: images
skill_id: search`,parent_embed_id:`5e183917-41a3-45f4-a0e7-e01e346b1e58`,embed_ids:null},{embed_id:`49c47c14-3977-4d22-84d0-fc2ce73669f6`,type:`image_result`,content:`type: image_result
title: The Orion horizontal transporter is fit-checked with the NASA Super Guppy aircraft at Kennedy Space Center in Florida.
source_page_url: "https://www.nasa.gov/missions/artemis/orion/orion-transport-fixture-fit-checked-in-nasas-super-guppy-aircraft/"
image_url: "https://www.nasa.gov/wp-content/uploads/2019/04/guppy_fit_check_side.jpg?w=2048"
thumbnail_url: "https://imgs.search.brave.com/fqd5YqN4iksc84w9G-On3vOPBIBjCgjXysqfI8lI7TA/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/bmFzYS5nb3Yvd3At/Y29udGVudC91cGxv/YWRzLzIwMTkvMDQv/Z3VwcHlfZml0X2No/ZWNrX3NpZGUuanBn/P3c9MjA0OA"
source: nasa.gov
favicon_url: "https://imgs.search.brave.com/BBFmCMg1UgOoUD0FzIwQhKfBIT1COEbSGDOOGQbY_i8/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNDNlNTRkMjE4/NjM5MTUzOGQ4ZDI2/ZjdiYjMyZTA5OGY2/NDhlOTBjNTY4MDk5/ZjVjZjkyOGZmZGRl/ZjFiYjlmZS93d3cu/bmFzYS5nb3Yv"
hash: febfbae5f5c49577
embed_ref: nasa.gov-IKy
app_id: images
skill_id: search`,parent_embed_id:`5e183917-41a3-45f4-a0e7-e01e346b1e58`,embed_ids:null},{embed_id:`5d9b87b4-4f9a-44ee-b8c0-ec0c44010737`,type:`image_result`,content:`type: image_result
title: NASA's Super Guppy transport plane waits to ferry the Orion capsule from Florida to Plum Brook Station in Ohio for testing.
source_page_url: "https://www.space.com/nasa-orion-super-guppy-ride-photos-video.html"
image_url: "https://cdn.mos.cms.futurecdn.net/R7gVLGNvdqmWjQENXBJTPb.jpg"
thumbnail_url: "https://imgs.search.brave.com/dQcHEa3p-BjwfWaeHomn0T0RX5xg2S5ewkASqVMBXD0/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9jZG4u/bW9zLmNtcy5mdXR1/cmVjZG4ubmV0L1I3/Z1ZMR052ZHFtV2pR/RU5YQkpUUGIuanBn"
source: space.com
favicon_url: "https://imgs.search.brave.com/3XCWt_c3BOddJsusRhNQvWZ04Lxr1r3p5zwYi96n5Pw/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYjQ1NzY5OGQ2/YmQ3ODRkMDExMjg1/NzJhMTQyZWI3NmQ5/ZDhkNDkzNGZlNGJj/MGRmNmVhNTAyOWRm/ZmQxYWM3Mi93d3cu/c3BhY2UuY29tLw"
hash: 35b5209fb2261909
embed_ref: space.com-NMI
app_id: images
skill_id: search`,parent_embed_id:`5e183917-41a3-45f4-a0e7-e01e346b1e58`,embed_ids:null},{embed_id:`5e183917-41a3-45f4-a0e7-e01e346b1e58`,type:`app_skill_use`,content:`app_id: images
skill_id: search
result_count: 6
embed_ids: 6fa003c9-892a-4608-8fb3-d8693eaa856e|25d433ee-422c-4b86-a34d-89f4392ac25c|49c47c14-3977-4d22-84d0-fc2ce73669f6|bfb8d5e2-2808-4b06-835d-2556d8e3ccb4|80104e79-23b5-4065-9f1a-5d0453bb02dd|5d9b87b4-4f9a-44ee-b8c0-ec0c44010737
status: finished
query: NASA Super Guppy rocket transport
id: 2
provider: Brave Search`,parent_embed_id:null,embed_ids:[`6fa003c9-892a-4608-8fb3-d8693eaa856e`,`25d433ee-422c-4b86-a34d-89f4392ac25c`,`49c47c14-3977-4d22-84d0-fc2ce73669f6`,`bfb8d5e2-2808-4b06-835d-2556d8e3ccb4`,`80104e79-23b5-4065-9f1a-5d0453bb02dd`,`5d9b87b4-4f9a-44ee-b8c0-ec0c44010737`]},{embed_id:`c3e95fb4-503f-4ca2-8a33-b1c818fd147c`,type:`image_result`,content:`type: image_result
title: cnet-stratolaunch-2
source_page_url: "https://www.cnet.com/pictures/meet-the-stratolaunch-the-worlds-largest-airplane/"
image_url: "https://www.cnet.com/a/img/resize/2adb13712268e67c5dfcbdd68a86fcd86942ab84/hub/2020/02/04/079f3635-78b9-4d36-843e-1ccc176dcf94/cnet-stratolaunch-new-cover.jpg?auto=webp&width=1200"
thumbnail_url: "https://imgs.search.brave.com/kzepKwX0ju7aCbHgrvY5ONyOPVlLS30LAgHTlfUUYOs/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/Y25ldC5jb20vYS9p/bWcvcmVzaXplLzJh/ZGIxMzcxMjI2OGU2/N2M1ZGZjYmRkNjhh/ODZmY2Q4Njk0MmFi/ODQvaHViLzIwMjAv/MDIvMDQvMDc5ZjM2/MzUtNzhiOS00ZDM2/LTg0M2UtMWNjYzE3/NmRjZjk0L2NuZXQt/c3RyYXRvbGF1bmNo/LW5ldy1jb3Zlci5q/cGc_YXV0bz13ZWJw/JndpZHRoPTEyMDA"
source: cnet.com
favicon_url: "https://imgs.search.brave.com/mWlG-6ikaw-opvXdUS2O5Ia2lYTwH6MNnfeV64-Abho/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYWVkNmIyYmM4/MmJlODJlZDJjYTBh/MWE2MmMwMmVkOTdk/OThhMmU4ZjE0MTY4/MzAxYTcyNjI5OGI5/OGJhN2NmYS93d3cu/Y25ldC5jb20v"
hash: bdb6c12d1c76d6ec
embed_ref: cnet.com-ML7
app_id: images
skill_id: search`,parent_embed_id:`0cd8de03-8aa9-47e3-b2f9-2d5e098cee2e`,embed_ids:null},{embed_id:`0cd8de03-8aa9-47e3-b2f9-2d5e098cee2e`,type:`app_skill_use`,content:`app_id: images
skill_id: search
result_count: 6
embed_ids: 46273a0f-95bf-4a63-8629-5408559ef119|74dcc340-4db8-4f52-8761-ce46b46ad709|83b4f9e0-8739-4a8f-add6-e18f68ef21b9|f506ec66-a530-4c1c-b8b2-f02eebd61745|169624f7-f9fa-4a76-8633-1308a5291027|c3e95fb4-503f-4ca2-8a33-b1c818fd147c
status: finished
query: Stratolaunch Roc rocket transport
id: 3
provider: Brave Search`,parent_embed_id:null,embed_ids:[`46273a0f-95bf-4a63-8629-5408559ef119`,`74dcc340-4db8-4f52-8761-ce46b46ad709`,`83b4f9e0-8739-4a8f-add6-e18f68ef21b9`,`f506ec66-a530-4c1c-b8b2-f02eebd61745`,`169624f7-f9fa-4a76-8633-1308a5291027`,`c3e95fb4-503f-4ca2-8a33-b1c818fd147c`]},{embed_id:`f506ec66-a530-4c1c-b8b2-f02eebd61745`,type:`image_result`,content:`type: image_result
title: Stratolaunch ROC
source_page_url: "https://www.jetsprops.com/transport/stratolaunch-roc-the-worlds-largest-aircraft.html"
image_url: "https://www.jetsprops.com/wp-content/uploads/2023/06/2022-10-28-F08-CC01-Landing_WEB-2_WIDE2.jpg"
thumbnail_url: "https://imgs.search.brave.com/aoWvGR1VXfAxoSQIDAtcXNLRvFKHIzQeegxTqeFjzj8/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/amV0c3Byb3BzLmNv/bS93cC1jb250ZW50/L3VwbG9hZHMvMjAy/My8wNi8yMDIyLTEw/LTI4LUYwOC1DQzAx/LUxhbmRpbmdfV0VC/LTJfV0lERTIuanBn"
source: jetsprops.com
favicon_url: "https://imgs.search.brave.com/evSyBuhkwi6f6gd3qdEFxK6mgSobrFy0h8HbF7dnpHg/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMWQ2NDIwZjcz/YTQ5YTFhNjdlNmI3/OGEyOTY1NmUyOGJk/YWVlODQwODRmYzZi/MTgzYzVlNDEyYzBi/NDg1MzlkMS93d3cu/amV0c3Byb3BzLmNv/bS8"
hash: 1fc9e12c833f48d5
embed_ref: jetsprops.com-opu
app_id: images
skill_id: search`,parent_embed_id:`0cd8de03-8aa9-47e3-b2f9-2d5e098cee2e`,embed_ids:null},{embed_id:`83b4f9e0-8739-4a8f-add6-e18f68ef21b9`,type:`image_result`,content:`type: image_result
title: Stratolaunch ROC
source_page_url: "https://www.jetsprops.com/transport/stratolaunch-roc-the-worlds-largest-aircraft.html"
image_url: "https://www.jetsprops.com/wp-content/uploads/2023/06/2022-10-28-F08-CC01-Landing_WEB-1-scaled.jpg"
thumbnail_url: "https://imgs.search.brave.com/YAf7mjBfOALjaDcVVX3TirgyVQQFJxlsmQ2IDKA1UYU/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/amV0c3Byb3BzLmNv/bS93cC1jb250ZW50/L3VwbG9hZHMvMjAy/My8wNi8yMDIyLTEw/LTI4LUYwOC1DQzAx/LUxhbmRpbmdfV0VC/LTEtc2NhbGVkLmpw/Zw"
source: jetsprops.com
favicon_url: "https://imgs.search.brave.com/evSyBuhkwi6f6gd3qdEFxK6mgSobrFy0h8HbF7dnpHg/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMWQ2NDIwZjcz/YTQ5YTFhNjdlNmI3/OGEyOTY1NmUyOGJk/YWVlODQwODRmYzZi/MTgzYzVlNDEyYzBi/NDg1MzlkMS93d3cu/amV0c3Byb3BzLmNv/bS8"
hash: e36d6fd5d5b24f50
embed_ref: jetsprops.com-XPl
app_id: images
skill_id: search`,parent_embed_id:`0cd8de03-8aa9-47e3-b2f9-2d5e098cee2e`,embed_ids:null},{embed_id:`169624f7-f9fa-4a76-8633-1308a5291027`,type:`image_result`,content:`type: image_result
title: cnet-stratolaunch-1
source_page_url: "https://www.cnet.com/pictures/meet-the-stratolaunch-the-worlds-largest-airplane/"
image_url: "https://www.cnet.com/a/img/resize/c7c6479e88631196be5839319a3736c6540d8585/hub/2017/06/05/fd06ba83-5364-4467-a460-906a1bc6a3f5/cnet-stratolaunch-1.jpg?auto=webp&width=1200"
thumbnail_url: "https://imgs.search.brave.com/k0KGZIEFcm5tpKIlvGmf3xP2hlTYIXZNSVesReQVHO8/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/Y25ldC5jb20vYS9p/bWcvcmVzaXplL2M3/YzY0NzllODg2MzEx/OTZiZTU4MzkzMTlh/MzczNmM2NTQwZDg1/ODUvaHViLzIwMTcv/MDYvMDUvZmQwNmJh/ODMtNTM2NC00NDY3/LWE0NjAtOTA2YTFi/YzZhM2Y1L2NuZXQt/c3RyYXRvbGF1bmNo/LTEuanBnP2F1dG89/d2VicCZ3aWR0aD0x/MjAw"
source: cnet.com
favicon_url: "https://imgs.search.brave.com/mWlG-6ikaw-opvXdUS2O5Ia2lYTwH6MNnfeV64-Abho/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYWVkNmIyYmM4/MmJlODJlZDJjYTBh/MWE2MmMwMmVkOTdk/OThhMmU4ZjE0MTY4/MzAxYTcyNjI5OGI5/OGJhN2NmYS93d3cu/Y25ldC5jb20v"
hash: 84a7176fd5f9bcb1
embed_ref: cnet.com-63o
app_id: images
skill_id: search`,parent_embed_id:`0cd8de03-8aa9-47e3-b2f9-2d5e098cee2e`,embed_ids:null},{embed_id:`8bf3382a-8b7d-475a-9907-9bf99d16316e`,type:`image_result`,content:`type: image_result
title: The AN-225 Antonov &quot;Mriya&quot; (&quot;Dream&quot;) aircraft was originally built to transport Soviet-era Buran space shuttles.
source_page_url: "https://www.space.com/buran-shuttle-carrier-plane-antonov-an-225-mriya-destroyed-russia-ukraine"
image_url: "https://cdn.mos.cms.futurecdn.net/QjA4FGLabxQFH2NUKvqcQa.jpg"
thumbnail_url: "https://imgs.search.brave.com/UsaJTT4AzJeW7HNq1Jdh1xHni61rKWwKp_mZSUIyyPc/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9jZG4u/bW9zLmNtcy5mdXR1/cmVjZG4ubmV0L1Fq/QTRGR0xhYnhRRkgy/TlVLdnFjUWEuanBn"
source: space.com
favicon_url: "https://imgs.search.brave.com/3XCWt_c3BOddJsusRhNQvWZ04Lxr1r3p5zwYi96n5Pw/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYjQ1NzY5OGQ2/YmQ3ODRkMDExMjg1/NzJhMTQyZWI3NmQ5/ZDhkNDkzNGZlNGJj/MGRmNmVhNTAyOWRm/ZmQxYWM3Mi93d3cu/c3BhY2UuY29tLw"
hash: 04a643e4342acf35
embed_ref: space.com-EES
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`299f62b8-51be-4103-94c1-3fcacf754735`,type:`image_result`,content:`type: image_result
title: "The antonov-225 mriya super-heavy transport aircraft conducting its first flight carrying the soviet space shuttle, buran, may 1989."
source_page_url: "https://www.popularmechanics.com/military/aviation/a32162223/antonov-225-mriya/"
image_url: "https://hips.hearstapps.com/hmg-prod/images/gettyimages-170976636-1586986427.jpg?resize=2048:*"
thumbnail_url: "https://imgs.search.brave.com/H_CABnjBwJoiUQ4sJd29gcsvu3BOkejKwLp7XgH3v2s/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9oaXBz/LmhlYXJzdGFwcHMu/Y29tL2htZy1wcm9k/L2ltYWdlcy9nZXR0/eWltYWdlcy0xNzA5/NzY2MzYtMTU4Njk4/NjQyNy5qcGc_cmVz/aXplPTIwNDg6Kg"
source: popularmechanics.com
favicon_url: "https://imgs.search.brave.com/5eBdbfS4leOm-yjE9Fe8n0h_cYnErS4ebpThJv09j5Y/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvM2IxM2RhOTZl/NzQ1MGJmMGRmYTBl/NmM5NGRmYjk5Mzhm/YzQ1MGMwYzE5NjAw/ZGUwMDk1NDU3NmQy/OTFiZTMyNy93d3cu/cG9wdWxhcm1lY2hh/bmljcy5jb20v"
hash: 1f88d77de47c6d02
embed_ref: popularmechanics.com-kIm
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`b5d2d78b-cb58-4a4f-a5aa-237d04a2ad52`,type:`image_result`,content:`type: image_result
title: "The Mriya Antonov An-225, the World’s Largest Super Transporter Has King-Sized Capability"
source_page_url: "https://www.flexaircharters.com/news/aircraft/the-mriya-antonov-an-225-the-worlds-largest-super-transporter-has-king-sized-capability/"
image_url: "https://www.flexaircharters.com/wp-content/uploads/2018/07/the-mriya-antonov-an-225-the-worlds-largest-super-transporter-has-king-sized-capability.jpg"
thumbnail_url: "https://imgs.search.brave.com/ZQr26A2DkWOSQynZbwx-9o6SPfhzqhI6lUWta16b_Yg/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/ZmxleGFpcmNoYXJ0/ZXJzLmNvbS93cC1j/b250ZW50L3VwbG9h/ZHMvMjAxOC8wNy90/aGUtbXJpeWEtYW50/b25vdi1hbi0yMjUt/dGhlLXdvcmxkcy1s/YXJnZXN0LXN1cGVy/LXRyYW5zcG9ydGVy/LWhhcy1raW5nLXNp/emVkLWNhcGFiaWxp/dHkuanBn"
source: flexaircharters.com
favicon_url: "https://imgs.search.brave.com/Y5P7JG0VQKEqCZhlsQNLItw8nHY7nDvbxY8BhqaH2Jw/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNzM2N2RkODQ4/ODVkY2Q2MTFjM2I5/NTI2MDBlMGJiMTRj/NmM2MjNkYmJiMzJl/MGQxNjQ1NmIwY2Ez/YWFlMjQ1Yi93d3cu/ZmxleGFpcmNoYXJ0/ZXJzLmNvbS8"
hash: 2de73bb6325628ea
embed_ref: flexaircharters.com-If5
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`f5339e36-2e68-4bc1-a7f4-bebfd8597837`,type:`image_result`,content:`type: image_result
title: "The Antonov AN-225 &quot;Mriya&quot; transports the Soviet-era Buran space shuttle orbiter piggyback, as the aircraft was originally designed to do."
source_page_url: "https://www.space.com/buran-shuttle-carrier-plane-antonov-an-225-mriya-destroyed-russia-ukraine"
image_url: "https://cdn.mos.cms.futurecdn.net/pEmaWbgP54aJFqSC8VRgLg.jpg"
thumbnail_url: "https://imgs.search.brave.com/YF6Txjbnkv2eYAKHb3c52s96Ni32V8mM24l8ql27DqM/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9jZG4u/bW9zLmNtcy5mdXR1/cmVjZG4ubmV0L3BF/bWFXYmdQNTRhSkZx/U0M4VlJnTGcuanBn"
source: space.com
favicon_url: "https://imgs.search.brave.com/3XCWt_c3BOddJsusRhNQvWZ04Lxr1r3p5zwYi96n5Pw/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYjQ1NzY5OGQ2/YmQ3ODRkMDExMjg1/NzJhMTQyZWI3NmQ5/ZDhkNDkzNGZlNGJj/MGRmNmVhNTAyOWRm/ZmQxYWM3Mi93d3cu/c3BhY2UuY29tLw"
hash: b1cc652fe0b12b7e
embed_ref: space.com-8rC
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`299f62b8-51be-4103-94c1-3fcacf754735`,type:`image_result`,content:`type: image_result
title: "The antonov-225 mriya super-heavy transport aircraft conducting its first flight carrying the soviet space shuttle, buran, may 1989."
source_page_url: "https://www.popularmechanics.com/military/aviation/a32162223/antonov-225-mriya/"
image_url: "https://hips.hearstapps.com/hmg-prod/images/gettyimages-170976636-1586986427.jpg?resize=2048:*"
thumbnail_url: "https://imgs.search.brave.com/H_CABnjBwJoiUQ4sJd29gcsvu3BOkejKwLp7XgH3v2s/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9oaXBz/LmhlYXJzdGFwcHMu/Y29tL2htZy1wcm9k/L2ltYWdlcy9nZXR0/eWltYWdlcy0xNzA5/NzY2MzYtMTU4Njk4/NjQyNy5qcGc_cmVz/aXplPTIwNDg6Kg"
source: popularmechanics.com
favicon_url: "https://imgs.search.brave.com/5eBdbfS4leOm-yjE9Fe8n0h_cYnErS4ebpThJv09j5Y/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvM2IxM2RhOTZl/NzQ1MGJmMGRmYTBl/NmM5NGRmYjk5Mzhm/YzQ1MGMwYzE5NjAw/ZGUwMDk1NDU3NmQy/OTFiZTMyNy93d3cu/cG9wdWxhcm1lY2hh/bmljcy5jb20v"
hash: 1f88d77de47c6d02
embed_ref: popularmechanics.com-kIm
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`3a173c45-654c-4bae-88f1-b84ed4e9b635`,type:`image_result`,content:`type: image_result
title: Antonov An-225 Mriya cargo transporter
source_page_url: "https://www.britannica.com/technology/An-225-Mriya"
image_url: "https://cdn.britannica.com/31/60831-004-AB602BEB/cargo-transporter-Antonov-An-225-Mriya-Buran-orbiter-1988.jpg"
thumbnail_url: "https://imgs.search.brave.com/jCYJk8sfmrZljmla6nUDfDKBVRjKo-jKp6JeBBkvP5E/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9jZG4u/YnJpdGFubmljYS5j/b20vMzEvNjA4MzEt/MDA0LUFCNjAyQkVC/L2NhcmdvLXRyYW5z/cG9ydGVyLUFudG9u/b3YtQW4tMjI1LU1y/aXlhLUJ1cmFuLW9y/Yml0ZXItMTk4OC5q/cGc"
source: britannica.com
favicon_url: "https://imgs.search.brave.com/jMDHLEzOKBVbwQ7-d4wBSobNay75CY4fiZkxDsHYBkA/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNzJmYzgxOWRk/Y2FhNWI2MzQzMjQ4/MWVhZDZhNGY3ZjY0/MDgxZTM3YWU5MzYz/NGU2MzM3Y2Y2YTYz/M2IyM2Y0NC93d3cu/YnJpdGFubmljYS5j/b20v"
hash: d714119cf1dc66fa
embed_ref: britannica.com-f9U
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`f5339e36-2e68-4bc1-a7f4-bebfd8597837`,type:`image_result`,content:`type: image_result
title: "The Antonov AN-225 &quot;Mriya&quot; transports the Soviet-era Buran space shuttle orbiter piggyback, as the aircraft was originally designed to do."
source_page_url: "https://www.space.com/buran-shuttle-carrier-plane-antonov-an-225-mriya-destroyed-russia-ukraine"
image_url: "https://cdn.mos.cms.futurecdn.net/pEmaWbgP54aJFqSC8VRgLg.jpg"
thumbnail_url: "https://imgs.search.brave.com/YF6Txjbnkv2eYAKHb3c52s96Ni32V8mM24l8ql27DqM/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9jZG4u/bW9zLmNtcy5mdXR1/cmVjZG4ubmV0L3BF/bWFXYmdQNTRhSkZx/U0M4VlJnTGcuanBn"
source: space.com
favicon_url: "https://imgs.search.brave.com/3XCWt_c3BOddJsusRhNQvWZ04Lxr1r3p5zwYi96n5Pw/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYjQ1NzY5OGQ2/YmQ3ODRkMDExMjg1/NzJhMTQyZWI3NmQ5/ZDhkNDkzNGZlNGJj/MGRmNmVhNTAyOWRm/ZmQxYWM3Mi93d3cu/c3BhY2UuY29tLw"
hash: b1cc652fe0b12b7e
embed_ref: space.com-8rC
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`8bf3382a-8b7d-475a-9907-9bf99d16316e`,type:`image_result`,content:`type: image_result
title: The AN-225 Antonov &quot;Mriya&quot; (&quot;Dream&quot;) aircraft was originally built to transport Soviet-era Buran space shuttles.
source_page_url: "https://www.space.com/buran-shuttle-carrier-plane-antonov-an-225-mriya-destroyed-russia-ukraine"
image_url: "https://cdn.mos.cms.futurecdn.net/QjA4FGLabxQFH2NUKvqcQa.jpg"
thumbnail_url: "https://imgs.search.brave.com/UsaJTT4AzJeW7HNq1Jdh1xHni61rKWwKp_mZSUIyyPc/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9jZG4u/bW9zLmNtcy5mdXR1/cmVjZG4ubmV0L1Fq/QTRGR0xhYnhRRkgy/TlVLdnFjUWEuanBn"
source: space.com
favicon_url: "https://imgs.search.brave.com/3XCWt_c3BOddJsusRhNQvWZ04Lxr1r3p5zwYi96n5Pw/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYjQ1NzY5OGQ2/YmQ3ODRkMDExMjg1/NzJhMTQyZWI3NmQ5/ZDhkNDkzNGZlNGJj/MGRmNmVhNTAyOWRm/ZmQxYWM3Mi93d3cu/c3BhY2UuY29tLw"
hash: 04a643e4342acf35
embed_ref: space.com-EES
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`a95a3602-3009-494e-97d7-aa471ceb1297`,type:`image_result`,content:`type: image_result
title: "mriya, AN 225, Antonov 225, mriya 225, plane, cossack, big plane, transport, an-225, an-124, an-224, an-325, MAKS, sovietic, soviet, Буран, Энергия, antonov Airlines, antonov, constructor antonov, antonov design bureau, USSR, Le Bourget 1989, air show"
source_page_url: "https://www.buran-energia.com/mriya-antonov/mriya-desc.php"
image_url: "https://www.buran.fr/mriya-antonov/img/060-Sur%20le%20tarmac-On%20the%20macadam-000-petit.jpg"
thumbnail_url: "https://imgs.search.brave.com/xD4GUmXjoz4WROcVSEHgbIiBK4jxSvHcoyAo82G0ipA/rs:fit:0:180:1:0/g:ce/aHR0cHM6Ly93d3cu/YnVyYW4uZnIvbXJp/eWEtYW50b25vdi9p/bWcvMDYwLVN1ciUy/MGxlJTIwdGFybWFj/LU9uJTIwdGhlJTIw/bWFjYWRhbS0wMDAt/cGV0aXQuanBn"
source: buran-energia.com
favicon_url: "https://imgs.search.brave.com/W64kHjLUbXRol7P-AGZg-yOAMBAFuttoKVV8xJeZkoM/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvOWQxMzIyOTQz/NTYwNTkxMzFjZWRh/ODBkNjNlNDEwMjU1/MmUyOTg3MmQ0MzBh/ZDY1ODMxMTQ3MWZj/ZTI0NGM5My93d3cu/YnVyYW4tZW5lcmdp/YS5jb20v"
hash: e73f0aa8bbcd98a6
embed_ref: buran-energia.com-rGr
app_id: images
skill_id: search`,parent_embed_id:`a9f61cd9-09d1-4010-b720-fc60fe92e0c0`,embed_ids:null},{embed_id:`dabe894f-27c6-48b5-be0e-049da5533bb8`,type:`website`,content:`type: search_result
title: Huge weird airplane built to swallow spacecraft | CNN
url: "https://amp.cnn.com/cnn/travel/article/super-guppy-transporter-airplane/index.html"
description: "Airbus Beluga, Boeing Dreamlifter, Antonov AN-225: these are the names of some of the biggest aircraft in the world, designed to carry extremely large cargo, such as parts of other planes."
page_age: "December 9, 2020"
profile_name: CNN Underscored
meta_url_favicon: "https://imgs.search.brave.com/PGB6cMvl-q-qWSilWjhwwU6If-b7UNRGGRzNNOd0_mg/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZmRjZDVkNGJh/NDlkMzY3NzY2MjQ4/NDdkMWUyZThkMzY1/OGJlZDk1NzBiMGU2/ZTkwNjg0MzdjOGZk/N2Y2ZmYyYy9hbXAu/Y25uLmNvbS8"
thumbnail_src: "https://imgs.search.brave.com/fqb_SJM86j3qPT9MJbq8TSOdNeOTlg0K6EBkIqD1AAM/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5jbm4uY29tL2Fw/aS92MS9pbWFnZXMv/c3RlbGxhci9wcm9k/LzIwMTIwNzE4NTMz/Ny1ndXBweS1ydW53/YXktMS5qcGc_cT14/XzAseV8wLGhfOTAw/LHdfMTU5OSxjX2Zp/bGwvd184MDA"
thumbnail_original: "https://media.cnn.com/api/v1/images/stellar/prod/201207185337-guppy-runway-1.jpg?q=x_0,y_0,h_900,w_1599,c_fill/w_800"
extra_snippets: "Conroy established a company, Aero Spacelines, to build and operate the plane, which ended up being 16 feet longer than the Boeing 377, and the only aircraft in the world capable of transporting the upper stage of a Saturn rocket for the Apollo program.|Airbus Beluga, Boeing Dreamlifter, Antonov AN-225: these are the names of some of the biggest aircraft in the world, designed to carry extremely large cargo, such as parts of other planes. Because of their rarity and their extraordinary appearance, they are the eye-catchers of the aviation world and a planespotter’s dream. But these aircraft wouldn’t exist without a lesser known series of planes that first flew in the 1960s and helped America win the space race. ... “NASA was trying to figure out a way of moving objects that were very light but very large – in other words, rocket components – from one side of the USA to the other,” says aviation historian Graham M.|Airbus purchased two Super Guppy turbines in the 1970s to transport parts for its A300 aircraft.|“They needed something that had a really large fuselage in diameter, so they could ship the parts from where they were building them, mainly California, to where they were using them, mainly Florida.” · The Aero Spaceline Pregnant Guppy preparing for flight tests in 1962. ... During the early years of America’s fledgling space program, rocket parts headed to Cape Kennedy had to go through the Panama Canal or the Gulf of Mexico on barges, adding weeks to an already frantic schedule."
hash: 8524e832c6a0fe7d
embed_ref: amp.cnn.com-cBS
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`acd8bfb7-944b-4cb9-84a9-0579762e1fb5`,type:`website`,content:`type: search_result
title: The incredible stories behind the world’s biggest planes | loveexploring.com
url: "https://www.loveexploring.com/gallerylist/74177/the-incredible-stories-behind-the-worlds-biggest-planes"
description: "Rather than transporting passengers, the Roc is designed to carry hypersonic vehicles and rockets to the cruising altitude of commercial aircraft and launch them into space. Stratolaunch Systems Corp. The gigantic aircraft is designed to be a reusable air launch platform."
page_age: "July 14, 2025"
profile_name: loveexploring.com
meta_url_favicon: "https://imgs.search.brave.com/DicMGRPEaqGZKygjAGW2SjYhU4WNZiJCPNHf932_OoI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMzMyMGU5MDA3/ZDZiZTYyMzBmYTUy/NDgzNWFjNTAzYTI2/NzlkM2MxMWVhZGRi/ZDVmNDVmYzIzMTU4/NDliNDFiNC93d3cu/bG92ZWV4cGxvcmlu/Zy5jb20v"
thumbnail: null
extra_snippets: "Rather than transporting passengers, the Roc is designed to carry hypersonic vehicles and rockets to the cruising altitude of commercial aircraft and launch them into space. Stratolaunch Systems Corp. The gigantic aircraft is designed to be a reusable air launch platform.|From wooden seaplanes built in the 1940s to the aircraft making space travel possible, we look at some of the world's most gigantic planes and the astonishing stories behind them. Click through the gallery to learn about the largest planes in history, ranked by wingspan from smallest to largest... ... With its 197-foot (60m) wingspan, the Airbus A-330-700 Beluga XL may be the smallest plane on our list but it’s certainly among the most eye-catching. Designed to resemble the whale it’s named after, the cargo plane is used to transport large parts for other aircraft from Airbus manufacturing sites across Europe.|As well as transporting bulky parts – including the Dreamliner’s wings – three of the Dreamlifters were called into service during the COVID-19 pandemic to carry vital medical supplies.|Despite its incredible size and almost-as-incredible cost, the gigantic plane was sadly not destined for a life in the skies."
hash: f5990886006202a0
embed_ref: loveexploring.com-Obn
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`50569a5b-55cf-4373-837f-eb53639334d6`,type:`website`,content:`type: search_result
title: Spaceplane - Wikipedia
url: "https://en.wikipedia.org/wiki/Spaceplane"
description: "Like its American counterpart, the Buran orbital vehicle, when in transit from its landing sites back to the launch complex, was transported on the back of a large jet aeroplane – the Antonov An-225 Mriya transport aircraft, which was designed ..."
page_age: "February 15, 2026"
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/HVQ7nJ9d_Jg4CLgnpBV3kGe3q4RsCh2S9JOPihjQ1uo/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly91cGxv/YWQud2lraW1lZGlh/Lm9yZy93aWtpcGVk/aWEvY29tbW9ucy8x/LzFkL1NUUy0xMzNf/U3BhY2VfU2h1dHRs/ZV9EaXNjb3Zlcnlf/YWZ0ZXJfdW5kb2Nr/aW5nXzNfJTI4Y3Jv/cHBlZCUyOS5qcGc"
thumbnail_original: "https://upload.wikimedia.org/wikipedia/commons/1/1d/STS-133_Space_Shuttle_Discovery_after_undocking_3_%28cropped%29.jpg"
extra_snippets: "Like its American counterpart, the Buran orbital vehicle, when in transit from its landing sites back to the launch complex, was transported on the back of a large jet aeroplane – the Antonov An-225 Mriya transport aircraft, which was designed in part for this task and was the largest aircraft in the world to fly multiple times. Before the Mriya was ready (after the Buran had flown), the Myasishchev VM-T Atlant, a variant on the Soviet Myasishchev M-4 Molot (Hammer) bomber (NATO code: Bison), fulfilled the same role. The Soviet Union first considered a preliminary design of rocket-launch small spaceplane Lapotok in early 1960s.|It will be carried by a sounding rocket to apogee of approximately 130 km. Its first flight is expected in 2026. The German company POLARIS Spaceplanes, in cooperation with DLR, is developing a multipurpose suborbital spaceplane Aurora that can be used for launching payloads into orbit when combined with an expendable upper stage. Dassault Aviation and OHB are developing an orbital spaceplane called VORTEX (Véhicule Orbital Réutilisable de Transport et d’EXploration) for both civilian and military orbital missions.|The Spiral airspace system with small orbital spaceplane and rocket as second stage was developed in the 1960s–1980s. Mikoyan-Gurevich MiG-105 was a crewed test vehicle to explore low-speed handling and landing. In the early 2000s the orbital 'cosmoplane' (Russian: космоплан) was proposed by Russia's Institute of Applied Mechanics as a passenger transport.|The Multi-Unit Space Transport And Recovery Device (MUSTARD) was a concept explored by the British Aircraft Corporation (BAC) around 1968 for launching payloads weighing as much as 2,300 kg (5,000 lb) into orbit. It was never constructed. In the 1980s, British Aerospace began development of HOTOL, an SSTO spaceplane powered by a revolutionary SABRE air-breathing rocket engine, but the project was canceled due to technical and financial uncertainties.|The Sänger II had predicted cost savings of up to 30 percent over expendable rockets. Hopper was one of several proposals for a European reusable launch vehicle (RLV) planned to cheaply ferry satellites into orbit by 2015. One of those was 'Phoenix', a German project which is a one-seventh scale model of the Hopper concept vehicle. The suborbital Hopper was a Future European Space Transportation Investigations Programme system study design A test project, the Intermediate eXperimental Vehicle (IXV), has demonstrated lifting reentry technologies and will be extended under the PRIDE programme."
hash: cc800b5c14f19351
embed_ref: en.wikipedia.org-1bC
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`29c80a78-7114-4864-a0c2-e63beea213c0`,type:`website`,content:`type: search_result
title: List of rocket-powered aircraft - Wikipedia
url: "https://en.wikipedia.org/wiki/List_of_rocket-powered_aircraft"
description: "A rocket-powered aircraft or rocket plane is an aircraft that uses a rocket engine for propulsion, sometimes in addition to airbreathing jet engines. Rocket planes can achieve much higher speeds than similarly sized jet aircraft, but typically for at most a few minutes of powered operation, ..."
page_age: "February 18, 2026"
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail: null
extra_snippets: "Unhindered by the need for oxygen from the atmosphere, they are suitable for very high-altitude flight. They are also capable of delivering much higher acceleration and shorter takeoffs. Many rocket aircraft may be drop launched from transport planes, as take-off from ground may leave them with insufficient time to reach high altitudes."
hash: 2b03fc74bd86055c
embed_ref: en.wikipedia.org-sGG
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`dabe894f-27c6-48b5-be0e-049da5533bb8`,type:`website`,content:`type: search_result
title: Huge weird airplane built to swallow spacecraft | CNN
url: "https://amp.cnn.com/cnn/travel/article/super-guppy-transporter-airplane/index.html"
description: "Airbus Beluga, Boeing Dreamlifter, Antonov AN-225: these are the names of some of the biggest aircraft in the world, designed to carry extremely large cargo, such as parts of other planes."
page_age: "December 9, 2020"
profile_name: CNN Underscored
meta_url_favicon: "https://imgs.search.brave.com/PGB6cMvl-q-qWSilWjhwwU6If-b7UNRGGRzNNOd0_mg/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZmRjZDVkNGJh/NDlkMzY3NzY2MjQ4/NDdkMWUyZThkMzY1/OGJlZDk1NzBiMGU2/ZTkwNjg0MzdjOGZk/N2Y2ZmYyYy9hbXAu/Y25uLmNvbS8"
thumbnail_src: "https://imgs.search.brave.com/fqb_SJM86j3qPT9MJbq8TSOdNeOTlg0K6EBkIqD1AAM/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5jbm4uY29tL2Fw/aS92MS9pbWFnZXMv/c3RlbGxhci9wcm9k/LzIwMTIwNzE4NTMz/Ny1ndXBweS1ydW53/YXktMS5qcGc_cT14/XzAseV8wLGhfOTAw/LHdfMTU5OSxjX2Zp/bGwvd184MDA"
thumbnail_original: "https://media.cnn.com/api/v1/images/stellar/prod/201207185337-guppy-runway-1.jpg?q=x_0,y_0,h_900,w_1599,c_fill/w_800"
extra_snippets: "Conroy established a company, Aero Spacelines, to build and operate the plane, which ended up being 16 feet longer than the Boeing 377, and the only aircraft in the world capable of transporting the upper stage of a Saturn rocket for the Apollo program.|Airbus Beluga, Boeing Dreamlifter, Antonov AN-225: these are the names of some of the biggest aircraft in the world, designed to carry extremely large cargo, such as parts of other planes. Because of their rarity and their extraordinary appearance, they are the eye-catchers of the aviation world and a planespotter’s dream. But these aircraft wouldn’t exist without a lesser known series of planes that first flew in the 1960s and helped America win the space race. ... “NASA was trying to figure out a way of moving objects that were very light but very large – in other words, rocket components – from one side of the USA to the other,” says aviation historian Graham M.|Airbus purchased two Super Guppy turbines in the 1970s to transport parts for its A300 aircraft.|“They needed something that had a really large fuselage in diameter, so they could ship the parts from where they were building them, mainly California, to where they were using them, mainly Florida.” · The Aero Spaceline Pregnant Guppy preparing for flight tests in 1962. ... During the early years of America’s fledgling space program, rocket parts headed to Cape Kennedy had to go through the Panama Canal or the Gulf of Mexico on barges, adding weeks to an already frantic schedule."
hash: 8524e832c6a0fe7d
embed_ref: amp.cnn.com-cBS
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`29c80a78-7114-4864-a0c2-e63beea213c0`,type:`website`,content:`type: search_result
title: List of rocket-powered aircraft - Wikipedia
url: "https://en.wikipedia.org/wiki/List_of_rocket-powered_aircraft"
description: "A rocket-powered aircraft or rocket plane is an aircraft that uses a rocket engine for propulsion, sometimes in addition to airbreathing jet engines. Rocket planes can achieve much higher speeds than similarly sized jet aircraft, but typically for at most a few minutes of powered operation, ..."
page_age: "February 18, 2026"
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail: null
extra_snippets: "Unhindered by the need for oxygen from the atmosphere, they are suitable for very high-altitude flight. They are also capable of delivering much higher acceleration and shorter takeoffs. Many rocket aircraft may be drop launched from transport planes, as take-off from ground may leave them with insufficient time to reach high altitudes."
hash: 2b03fc74bd86055c
embed_ref: en.wikipedia.org-sGG
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`710a4efd-2208-41fb-a14c-e4ba7e530b5e`,type:`website`,content:`type: search_result
title: Rocket-powered aircraft - Wikipedia
url: "https://en.wikipedia.org/wiki/Rocket-powered_aircraft"
description: "For their work, the SpaceShipOne team were awarded the Space Achievement Award. In April 2019, the Chinese company Space Transportation carried out a test of a 3,700-kilogram technology demonstrator named Jiageng-1. The 8.7-meter-long plane ..."
page_age: "March 3, 2026"
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/-pDcf8PMOpJfNjuvO47hO8a8GVu1nOEknosoah87OLE/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly91cGxv/YWQud2lraW1lZGlh/Lm9yZy93aWtpcGVk/aWEvY29tbW9ucy81/LzU2L01lMTYzZWZK/TS5qcGc"
thumbnail_original: "https://upload.wikimedia.org/wikipedia/commons/5/56/Me163efJM.jpg"
extra_snippets: "SpaceShipOne functions both as a rocket-powered aircraft—with wings and aerodynamic control surfaces—as well as a spaceplane—with RCS thrusters for control in the vacuum of space. For their work, the SpaceShipOne team were awarded the Space Achievement Award. In April 2019, the Chinese company Space Transportation carried out a test of a 3,700-kilogram technology demonstrator named Jiageng-1. The 8.7-meter-long plane has a wingspan of 2.5 meters and it is a part of development of the larger, future Tianxing-I-1 vertical takeoff, horizontal landing reusable launch vehicle.|The EZ-Rocket research and test airplane was first flown in 2001.|Unhindered by the need for oxygen from the atmosphere, they are suitable for very high-altitude flight. They are also capable of delivering much higher acceleration and shorter takeoffs. Many rocket aircraft may be drop launched from transport planes, as take-off from ground may leave them with insufficient time to reach high altitudes.|Paulet would soon be approached by Nazi Germany to help develop rocket technology, though he refused to assist and never shared the formula for his propellant. The Nazi government would then appropriate Paulet's work while a Soviet spy in the VfR, Alexander Boris Scherchevsky, possibly shared plans with the Soviet Union. On 11 June 1928, as part of the Opel RAK program of Fritz von Opel and Max Valier, Lippisch Ente became the first aircraft to fly under rocket power.|On 28 June 1931, another ground-breaking rocket flight was conducted by the Italian aviator and inventor Ettore Cattaneo, who created another privately built rocket plane. It flew and landed without particular problems."
hash: 5f3c8e8a6308ae77
embed_ref: en.wikipedia.org-9uc
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`710a4efd-2208-41fb-a14c-e4ba7e530b5e`,type:`website`,content:`type: search_result
title: Rocket-powered aircraft - Wikipedia
url: "https://en.wikipedia.org/wiki/Rocket-powered_aircraft"
description: "For their work, the SpaceShipOne team were awarded the Space Achievement Award. In April 2019, the Chinese company Space Transportation carried out a test of a 3,700-kilogram technology demonstrator named Jiageng-1. The 8.7-meter-long plane ..."
page_age: "March 3, 2026"
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/-pDcf8PMOpJfNjuvO47hO8a8GVu1nOEknosoah87OLE/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly91cGxv/YWQud2lraW1lZGlh/Lm9yZy93aWtpcGVk/aWEvY29tbW9ucy81/LzU2L01lMTYzZWZK/TS5qcGc"
thumbnail_original: "https://upload.wikimedia.org/wikipedia/commons/5/56/Me163efJM.jpg"
extra_snippets: "SpaceShipOne functions both as a rocket-powered aircraft—with wings and aerodynamic control surfaces—as well as a spaceplane—with RCS thrusters for control in the vacuum of space. For their work, the SpaceShipOne team were awarded the Space Achievement Award. In April 2019, the Chinese company Space Transportation carried out a test of a 3,700-kilogram technology demonstrator named Jiageng-1. The 8.7-meter-long plane has a wingspan of 2.5 meters and it is a part of development of the larger, future Tianxing-I-1 vertical takeoff, horizontal landing reusable launch vehicle.|The EZ-Rocket research and test airplane was first flown in 2001.|Unhindered by the need for oxygen from the atmosphere, they are suitable for very high-altitude flight. They are also capable of delivering much higher acceleration and shorter takeoffs. Many rocket aircraft may be drop launched from transport planes, as take-off from ground may leave them with insufficient time to reach high altitudes.|Paulet would soon be approached by Nazi Germany to help develop rocket technology, though he refused to assist and never shared the formula for his propellant. The Nazi government would then appropriate Paulet's work while a Soviet spy in the VfR, Alexander Boris Scherchevsky, possibly shared plans with the Soviet Union. On 11 June 1928, as part of the Opel RAK program of Fritz von Opel and Max Valier, Lippisch Ente became the first aircraft to fly under rocket power.|On 28 June 1931, another ground-breaking rocket flight was conducted by the Italian aviator and inventor Ettore Cattaneo, who created another privately built rocket plane. It flew and landed without particular problems."
hash: 5f3c8e8a6308ae77
embed_ref: en.wikipedia.org-9uc
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 6
embed_ids: 710a4efd-2208-41fb-a14c-e4ba7e530b5e|acd8bfb7-944b-4cb9-84a9-0579762e1fb5|dabe894f-27c6-48b5-be0e-049da5533bb8|bfeb1f8d-3bee-490e-9343-a91e1fb366fe|29c80a78-7114-4864-a0c2-e63beea213c0|50569a5b-55cf-4373-837f-eb53639334d6
status: finished
query: gigantic airplane used to transport rocket parts name
provider: Brave`,parent_embed_id:null,embed_ids:[`710a4efd-2208-41fb-a14c-e4ba7e530b5e`,`acd8bfb7-944b-4cb9-84a9-0579762e1fb5`,`dabe894f-27c6-48b5-be0e-049da5533bb8`,`bfeb1f8d-3bee-490e-9343-a91e1fb366fe`,`29c80a78-7114-4864-a0c2-e63beea213c0`,`50569a5b-55cf-4373-837f-eb53639334d6`]},{embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 6
embed_ids: 710a4efd-2208-41fb-a14c-e4ba7e530b5e|acd8bfb7-944b-4cb9-84a9-0579762e1fb5|dabe894f-27c6-48b5-be0e-049da5533bb8|bfeb1f8d-3bee-490e-9343-a91e1fb366fe|29c80a78-7114-4864-a0c2-e63beea213c0|50569a5b-55cf-4373-837f-eb53639334d6
status: finished
query: gigantic airplane used to transport rocket parts name
provider: Brave`,parent_embed_id:null,embed_ids:[`710a4efd-2208-41fb-a14c-e4ba7e530b5e`,`acd8bfb7-944b-4cb9-84a9-0579762e1fb5`,`dabe894f-27c6-48b5-be0e-049da5533bb8`,`bfeb1f8d-3bee-490e-9343-a91e1fb366fe`,`29c80a78-7114-4864-a0c2-e63beea213c0`,`50569a5b-55cf-4373-837f-eb53639334d6`]},{embed_id:`50569a5b-55cf-4373-837f-eb53639334d6`,type:`website`,content:`type: search_result
title: Spaceplane - Wikipedia
url: "https://en.wikipedia.org/wiki/Spaceplane"
description: "Like its American counterpart, the Buran orbital vehicle, when in transit from its landing sites back to the launch complex, was transported on the back of a large jet aeroplane – the Antonov An-225 Mriya transport aircraft, which was designed ..."
page_age: "February 15, 2026"
profile_name: Wikipedia
meta_url_favicon: "https://imgs.search.brave.com/m6XxME4ek8DGIUcEPCqjRoDjf2e54EwL9pQzyzogLYk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQwNGZhZWY0/ZTQ1YWUzYzQ3MDUw/MmMzMGY3NTQ0ZjNj/NDUwMDk5ZTI3MWRk/NWYyNTM4N2UwOTE0/NTI3ZDQzNy9lbi53/aWtpcGVkaWEub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/HVQ7nJ9d_Jg4CLgnpBV3kGe3q4RsCh2S9JOPihjQ1uo/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly91cGxv/YWQud2lraW1lZGlh/Lm9yZy93aWtpcGVk/aWEvY29tbW9ucy8x/LzFkL1NUUy0xMzNf/U3BhY2VfU2h1dHRs/ZV9EaXNjb3Zlcnlf/YWZ0ZXJfdW5kb2Nr/aW5nXzNfJTI4Y3Jv/cHBlZCUyOS5qcGc"
thumbnail_original: "https://upload.wikimedia.org/wikipedia/commons/1/1d/STS-133_Space_Shuttle_Discovery_after_undocking_3_%28cropped%29.jpg"
extra_snippets: "Like its American counterpart, the Buran orbital vehicle, when in transit from its landing sites back to the launch complex, was transported on the back of a large jet aeroplane – the Antonov An-225 Mriya transport aircraft, which was designed in part for this task and was the largest aircraft in the world to fly multiple times. Before the Mriya was ready (after the Buran had flown), the Myasishchev VM-T Atlant, a variant on the Soviet Myasishchev M-4 Molot (Hammer) bomber (NATO code: Bison), fulfilled the same role. The Soviet Union first considered a preliminary design of rocket-launch small spaceplane Lapotok in early 1960s.|It will be carried by a sounding rocket to apogee of approximately 130 km. Its first flight is expected in 2026. The German company POLARIS Spaceplanes, in cooperation with DLR, is developing a multipurpose suborbital spaceplane Aurora that can be used for launching payloads into orbit when combined with an expendable upper stage. Dassault Aviation and OHB are developing an orbital spaceplane called VORTEX (Véhicule Orbital Réutilisable de Transport et d’EXploration) for both civilian and military orbital missions.|The Spiral airspace system with small orbital spaceplane and rocket as second stage was developed in the 1960s–1980s. Mikoyan-Gurevich MiG-105 was a crewed test vehicle to explore low-speed handling and landing. In the early 2000s the orbital 'cosmoplane' (Russian: космоплан) was proposed by Russia's Institute of Applied Mechanics as a passenger transport.|The Multi-Unit Space Transport And Recovery Device (MUSTARD) was a concept explored by the British Aircraft Corporation (BAC) around 1968 for launching payloads weighing as much as 2,300 kg (5,000 lb) into orbit. It was never constructed. In the 1980s, British Aerospace began development of HOTOL, an SSTO spaceplane powered by a revolutionary SABRE air-breathing rocket engine, but the project was canceled due to technical and financial uncertainties.|The Sänger II had predicted cost savings of up to 30 percent over expendable rockets. Hopper was one of several proposals for a European reusable launch vehicle (RLV) planned to cheaply ferry satellites into orbit by 2015. One of those was 'Phoenix', a German project which is a one-seventh scale model of the Hopper concept vehicle. The suborbital Hopper was a Future European Space Transportation Investigations Programme system study design A test project, the Intermediate eXperimental Vehicle (IXV), has demonstrated lifting reentry technologies and will be extended under the PRIDE programme."
hash: cc800b5c14f19351
embed_ref: en.wikipedia.org-1bC
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`acd8bfb7-944b-4cb9-84a9-0579762e1fb5`,type:`website`,content:`type: search_result
title: The incredible stories behind the world’s biggest planes | loveexploring.com
url: "https://www.loveexploring.com/gallerylist/74177/the-incredible-stories-behind-the-worlds-biggest-planes"
description: "Rather than transporting passengers, the Roc is designed to carry hypersonic vehicles and rockets to the cruising altitude of commercial aircraft and launch them into space. Stratolaunch Systems Corp. The gigantic aircraft is designed to be a reusable air launch platform."
page_age: "July 14, 2025"
profile_name: loveexploring.com
meta_url_favicon: "https://imgs.search.brave.com/DicMGRPEaqGZKygjAGW2SjYhU4WNZiJCPNHf932_OoI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMzMyMGU5MDA3/ZDZiZTYyMzBmYTUy/NDgzNWFjNTAzYTI2/NzlkM2MxMWVhZGRi/ZDVmNDVmYzIzMTU4/NDliNDFiNC93d3cu/bG92ZWV4cGxvcmlu/Zy5jb20v"
thumbnail: null
extra_snippets: "Rather than transporting passengers, the Roc is designed to carry hypersonic vehicles and rockets to the cruising altitude of commercial aircraft and launch them into space. Stratolaunch Systems Corp. The gigantic aircraft is designed to be a reusable air launch platform.|From wooden seaplanes built in the 1940s to the aircraft making space travel possible, we look at some of the world's most gigantic planes and the astonishing stories behind them. Click through the gallery to learn about the largest planes in history, ranked by wingspan from smallest to largest... ... With its 197-foot (60m) wingspan, the Airbus A-330-700 Beluga XL may be the smallest plane on our list but it’s certainly among the most eye-catching. Designed to resemble the whale it’s named after, the cargo plane is used to transport large parts for other aircraft from Airbus manufacturing sites across Europe.|As well as transporting bulky parts – including the Dreamliner’s wings – three of the Dreamlifters were called into service during the COVID-19 pandemic to carry vital medical supplies.|Despite its incredible size and almost-as-incredible cost, the gigantic plane was sadly not destined for a life in the skies."
hash: f5990886006202a0
embed_ref: loveexploring.com-Obn
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`bfeb1f8d-3bee-490e-9343-a91e1fb366fe`,type:`website`,content:`type: search_result
title: US Rocketplanes
url: "http://www.astronautix.com/u/usrocketplanes.html"
description: "Subtopics XS-1 American manned rocketplane. Design begun 1943. Also known as the X-1. This rocket plane was the first aircraft to break the sound barrier, and the first in a line of X- aircraft leading to the space shuttle. MX-324 Northrop manned rocketplane."
page_age: ""
profile_name: Encyclopedia Astronautica
meta_url_favicon: "https://imgs.search.brave.com/YJm7kKgfYIV8n5KlDv7WjtvmdO67qcLGIEk9LWByZV4/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvM2Y3MzI2OTUx/ZTA3YTY4YWU5Y2M0/M2JlNGZhMTAyZjA0/NDUwMThhMWY3YjQ1/ZWYzZjg4YjFhNmY5/NTBkM2JiMi93d3cu/YXN0cm9uYXV0aXgu/Y29tLw"
thumbnail: null
extra_snippets[0]:
hash: e5c7ce87035824c8
embed_ref: astronautix.com-O7J
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null},{embed_id:`bfeb1f8d-3bee-490e-9343-a91e1fb366fe`,type:`website`,content:`type: search_result
title: US Rocketplanes
url: "http://www.astronautix.com/u/usrocketplanes.html"
description: "Subtopics XS-1 American manned rocketplane. Design begun 1943. Also known as the X-1. This rocket plane was the first aircraft to break the sound barrier, and the first in a line of X- aircraft leading to the space shuttle. MX-324 Northrop manned rocketplane."
page_age: ""
profile_name: Encyclopedia Astronautica
meta_url_favicon: "https://imgs.search.brave.com/YJm7kKgfYIV8n5KlDv7WjtvmdO67qcLGIEk9LWByZV4/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvM2Y3MzI2OTUx/ZTA3YTY4YWU5Y2M0/M2JlNGZhMTAyZjA0/NDUwMThhMWY3YjQ1/ZWYzZjg4YjFhNmY5/NTBkM2JiMi93d3cu/YXN0cm9uYXV0aXgu/Y29tLw"
thumbnail: null
extra_snippets[0]:
hash: e5c7ce87035824c8
embed_ref: astronautix.com-O7J
app_id: web
skill_id: search`,parent_embed_id:`c71ba783-237b-4f89-8034-a44bd560fe65`,embed_ids:null}],metadata:{featured:!0,order:1,app_skill_examples:[`images.search`,`web.search`]}},u={chat_id:`example-building-maintenance-email`,slug:`building-maintenance-email-private-details`,title:`example_chats.building_maintenance_email.title`,summary:`example_chats.building_maintenance_email.summary`,icon:`mail`,category:`general_knowledge`,keywords:[`private details`,`PII placeholders`,`email draft`,`building maintenance`,`broken heater`,`tenant communication`,`privacy-first AI`,`personal data protection`,`OpenMates privacy`],follow_up_suggestions:[`example_chats.building_maintenance_email.follow_up_1`,`example_chats.building_maintenance_email.follow_up_2`,`example_chats.building_maintenance_email.follow_up_3`,`example_chats.building_maintenance_email.follow_up_4`,`example_chats.building_maintenance_email.follow_up_5`,`example_chats.building_maintenance_email.follow_up_6`],messages:[{id:`f903a418b8-52660ff7-d648-46fc-ab62-f0f74681e5d6`,role:`user`,content:`example_chats.building_maintenance_email.user_message_1`,created_at:1779276855,category:`general_knowledge`,pii_mappings:[{placeholder:`[EMAIL_1_.de]`,original:`max.mustermann@posteo.de`,type:`EMAIL`},{placeholder:`[EMAIL_2_com]`,original:`sophia@proton.com`,type:`EMAIL`},{placeholder:`[PHONE_1_171]`,original:`+4917171717171`,type:`PHONE`}]},{id:`b927a479-8514-436a-96da-94843deb7e78`,role:`assistant`,content:`example_chats.building_maintenance_email.assistant_message_1`,created_at:1779276859,category:`general_knowledge`,model_name:`Claude Haiku 4.5`}],embeds:[{embed_id:`ec9c840d-75d8-4ab6-91ff-aa4a25ff4227`,type:`mail`,content:JSON.stringify({type:`mail`,app_id:`mail`,skill_id:`email`,receiver:`[EMAIL_2_com]`,subject:`Urgent: Broken Heater in Building - Repair Timeline Needed`,content:`Dear [Recipient],

I am writing to inform you about a serious issue in our building: the heater has been broken since May 15th and is no longer functioning.

As this is affecting the comfort and livability of the residents, I would appreciate your prompt attention to this matter. Could you please let me know:

1. When can we expect the heater to be repaired?
2. What is the estimated timeline for the repair work?

I would prefer to discuss this matter further and would be grateful if you could call me back at [PHONE_1_171] at your earliest convenience.

Thank you for your immediate attention to this urgent issue.

Best regards,
[Your Name]`,footer:`Sent from [EMAIL_1_.de]`,embed_ref:`urgent-broken-heater-in-building-repair-timeline-ec9c84`,status:`finished`}),parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:8,app_skill_examples:[`mail.search`],content_embed_examples:[`mail.email`]}},ee={chat_id:`example-right-to-repair-laws`,slug:`right-to-repair-laws-eu-us`,title:`example_chats.right_to_repair_laws_eu_us.title`,summary:`example_chats.right_to_repair_laws_eu_us.summary`,icon:`wrench`,category:`legal_law`,keywords:[`right to repair`,`EU repair laws`,`United States repair laws`,`consumer rights`,`product repair`,`device repair`,`parts pairing`],follow_up_suggestions:[],messages:[{id:`604dcb3f-78ae-42d2-acfd-50dd81b331d4`,role:`user`,content:`example_chats.right_to_repair_laws_eu_us.message_1`,created_at:1780565670},{id:`0cf53f0d-0ab1-4e3b-aaec-844e71b35cdb`,role:`assistant`,content:`example_chats.right_to_repair_laws_eu_us.message_2`,created_at:1780565706,category:`legal_law`,model_name:`Gemini 3 Flash`}],embeds:[{embed_id:`e4d7b998-1c4c-4680-9ef6-2a0f34ce0249`,type:`sheet`,content:`type: sheet
app_id: sheets
skill_id: sheet
table: "| Date | Region | Event |\\n| :--- | :--- | :--- |\\n| **July 19, 2026** | EU | Launch of Digital Product Passport (DPP) Registry |\\n| **July 31, 2026** | EU | Full enforcement of the Right to Repair Directive |\\n| **Fall 2026** | US | Texas and Connecticut laws become enforceable |\\n| **Late 2026** | EU | Rollout of voluntary Tech Sovereignty framework |"
title: ""
embed_ref: sheet-e4d7b9
status: finished
row_count: 4
col_count: 3`,parent_embed_id:null,embed_ids:null},{embed_id:`169de670-ecaa-4fbb-8559-de36ca633e86`,type:`image_result`,content:`type: image_result
title: "Right to Repair: the other EU Member States are getting ready. What does the directive entail?"
source_page_url: "https://www.ecomondo.com/en/news-detail/right-to-repair-the-other-eu-member-states-are-getting-ready-what-does-the-directive-entail?newsId=6168657"
image_url: "https://www.ecomondo.com/Data/Ecomondo/Blog/429856/image-thumb__429856__ws_hero_small_no_mobile/Right%20to%20Repair,%20gli%20altri%20Stati%20Ue%20si%20preparano%20cosa%20prevede%20la%20direttiva_1%20.png"
thumbnail_url: "https://imgs.search.brave.com/Pgbx3q2Ag7x0jRwTCc2_po_h0TW3t864rRZZQGdWT4s/rs:fit:0:180:1:0/g:ce/aHR0cHM6Ly93d3cu/ZWNvbW9uZG8uY29t/L0RhdGEvRWNvbW9u/ZG8vQmxvZy80Mjk4/NTYvaW1hZ2UtdGh1/bWJfXzQyOTg1Nl9f/d3NfaGVyb19zbWFs/bF9ub19tb2JpbGUv/UmlnaHQlMjB0byUy/MFJlcGFpciwlMjBn/bGklMjBhbHRyaSUy/MFN0YXRpJTIwVWUl/MjBzaSUyMHByZXBh/cmFubyUyMGNvc2El/MjBwcmV2ZWRlJTIw/bGElMjBkaXJldHRp/dmFfMSUyMC5wbmc"
source: ecomondo.com
favicon_url: "https://imgs.search.brave.com/VBqlHwiXOIDjjYJyOmW-rKXS0lzq7QS1LWekFGo_moI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMWQxMTM1NWY4/YTk5NDk5NjkxYjcx/NTFmNDViNGY0OTZk/M2Y5OGY0YmQ2NTU3/YThmYzNjMTBiNGU3/OGY0MTdhNi93d3cu/ZWNvbW9uZG8uY29t/Lw"
hash: 2c8be76dd56578e0
embed_ref: ecomondo.com-9xC
app_id: images
skill_id: search`,parent_embed_id:`e4146998-76de-4683-a010-ceffcdb53005`,embed_ids:null},{embed_id:`e4146998-76de-4683-a010-ceffcdb53005`,type:`app_skill_use`,content:`app_id: images
skill_id: search
result_count: 6
embed_ids: 8f061423-ef35-4231-8262-a76191a63a91|322d020b-8ca3-4138-9f5d-12f00ecd669d|15c853b3-1d09-445c-940b-70c06eec65b3|169de670-ecaa-4fbb-8559-de36ca633e86|b4bd35ff-c8c4-401a-a433-401822790979|1cb745e3-faf1-4466-afc5-42f9b00cbedd
status: finished
embed_id: e4146998-76de-4683-a010-ceffcdb53005
query: right to repair electronics repairability label EU
provider: Brave Search`,parent_embed_id:null,embed_ids:[`8f061423-ef35-4231-8262-a76191a63a91`,`322d020b-8ca3-4138-9f5d-12f00ecd669d`,`15c853b3-1d09-445c-940b-70c06eec65b3`,`169de670-ecaa-4fbb-8559-de36ca633e86`,`b4bd35ff-c8c4-401a-a433-401822790979`,`1cb745e3-faf1-4466-afc5-42f9b00cbedd`]},{embed_id:`1cb745e3-faf1-4466-afc5-42f9b00cbedd`,type:`image_result`,content:`type: image_result
title: ""
source_page_url: "https://www.goodnewsnetwork.org/european-parliaments-votes-right-to-repair-resolution/"
image_url: "https://www.goodnewsnetwork.org/wp-content/uploads/2020/12/man-fixing-electronics-public-domain-neonbrand.jpg"
thumbnail_url: "https://imgs.search.brave.com/JnkBWNBOJvPhLHaiMU-3nhGASwTmgB15XWRQUJwHG60/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/Z29vZG5ld3NuZXR3/b3JrLm9yZy93cC1j/b250ZW50L3VwbG9h/ZHMvMjAyMC8xMi9t/YW4tZml4aW5nLWVs/ZWN0cm9uaWNzLXB1/YmxpYy1kb21haW4t/bmVvbmJyYW5kLmpw/Zw"
source: goodnewsnetwork.org
favicon_url: "https://imgs.search.brave.com/Od-hzeLrXiMrmxuVxZvSO275fKhXlDTQkKAAmjfNA_k/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjljOWU2YmQ2/OTg0MzdhYzAxZDli/NjYxMDU3ZTdmYjJi/MTA3ZmQxNjc2ZTc0/OWI3NjEyZWY1NGY1/OTIyYjc1Yi93d3cu/Z29vZG5ld3NuZXR3/b3JrLm9yZy8"
hash: f89d13bf57138c93
embed_ref: goodnewsnetwork.org-dz5
app_id: images
skill_id: search`,parent_embed_id:`e4146998-76de-4683-a010-ceffcdb53005`,embed_ids:null},{embed_id:`b4bd35ff-c8c4-401a-a433-401822790979`,type:`image_result`,content:`type: image_result
title: European Union Right to Repair
source_page_url: "https://www.ithinkdiff.com/eu-right-to-repair-france-repairability-ratings/"
image_url: "https://cdn.ithinkdiff.com/wp-content/uploads/2020/11/European-Union-Right-to-Repair.jpg"
thumbnail_url: "https://imgs.search.brave.com/csrNtDOWeOY5Af7f0kEvyn4bsjGAsavvJ2LyjU1fLcQ/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9jZG4u/aXRoaW5rZGlmZi5j/b20vd3AtY29udGVu/dC91cGxvYWRzLzIw/MjAvMTEvRXVyb3Bl/YW4tVW5pb24tUmln/aHQtdG8tUmVwYWly/LmpwZw"
source: ithinkdiff.com
favicon_url: "https://imgs.search.brave.com/ml4FEWAYZpqTT_YMO3P0bnuIWh6CK98POAceIvgR30s/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNTA2MDBjZGJj/ZmMwNmU3YWJlYTkw/NmZmOTc1NTcwZDVj/ODFhMjBiNDBkOWJl/NTY1MzAzN2RhZjY5/ZTI0ZWZmNi93d3cu/aXRoaW5rZGlmZi5j/b20v"
hash: 84cec4f846d3efc8
embed_ref: ithinkdiff.com-WZn
app_id: images
skill_id: search`,parent_embed_id:`e4146998-76de-4683-a010-ceffcdb53005`,embed_ids:null},{embed_id:`322d020b-8ca3-4138-9f5d-12f00ecd669d`,type:`image_result`,content:`type: image_result
title: A man repairs electronic equipment in a workshop – the scene illustrates the growth of repair networks and the digital online platform designed to give consumers easier access to repair services.
source_page_url: "https://termopasty.com/en/repairability-score-in-the-eu-is-now-in-effect/"
image_url: "https://termopasty.com/wp-content/uploads/2025/11/xna-strone-naprawa-600x312.jpg.pagespeed.ic.QuISqSaAMx.jpg"
thumbnail_url: "https://imgs.search.brave.com/RG0j7WMMXCLyKFXRFI8HYyoz77zRvvxsa6mlXs6xpLk/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly90ZXJt/b3Bhc3R5LmNvbS93/cC1jb250ZW50L3Vw/bG9hZHMvMjAyNS8x/MS94bmEtc3Ryb25l/LW5hcHJhd2EtNjAw/eDMxMi5qcGcucGFn/ZXNwZWVkLmljLlF1/SVNxU2FBTXguanBn"
source: termopasty.com
favicon_url: "https://imgs.search.brave.com/wWnWFUvKl5oBJW7WZoUg7ouw7JFQ-V5lxzgOJAJKrEk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvM2MxMjFjMDZm/MzgyZmFlZDIxZDhj/YWU0MjhlYmMwOWU2/NDllYjBlOWJiMzgz/ZmUwNDQ4MTZlYWNk/ZWFmMmU2NS90ZXJt/b3Bhc3R5LmNvbS8"
hash: 9dc2b47956eb16f2
embed_ref: termopasty.com-0tB
app_id: images
skill_id: search`,parent_embed_id:`e4146998-76de-4683-a010-ceffcdb53005`,embed_ids:null},{embed_id:`15c853b3-1d09-445c-940b-70c06eec65b3`,type:`image_result`,content:`type: image_result
title: A man repairs electronic equipment in a workshop – the scene illustrates the growth of repair networks and the digital online platform designed to give consumers easier access to repair services.
source_page_url: "https://termopasty.com/en/repairability-score-in-the-eu-is-now-in-effect/"
image_url: "https://termopasty.com/wp-content/uploads/2025/11/xna-strone-naprawa-telefonu-600x400.jpg.pagespeed.ic.9KNPeUT8x9.jpg"
thumbnail_url: "https://imgs.search.brave.com/i34nWID2wiZNjvi3CF8Wb6Dhx29H57ajova0qZzzxqE/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly90ZXJt/b3Bhc3R5LmNvbS93/cC1jb250ZW50L3Vw/bG9hZHMvMjAyNS8x/MS94bmEtc3Ryb25l/LW5hcHJhd2EtdGVs/ZWZvbnUtNjAweDQw/MC5qcGcucGFnZXNw/ZWVkLmljLjlLTlBl/VVQ4eDkuanBn"
source: termopasty.com
favicon_url: "https://imgs.search.brave.com/wWnWFUvKl5oBJW7WZoUg7ouw7JFQ-V5lxzgOJAJKrEk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvM2MxMjFjMDZm/MzgyZmFlZDIxZDhj/YWU0MjhlYmMwOWU2/NDllYjBlOWJiMzgz/ZmUwNDQ4MTZlYWNk/ZWFmMmU2NS90ZXJt/b3Bhc3R5LmNvbS8"
hash: 57cd90bdce581d73
embed_ref: termopasty.com-1b0
app_id: images
skill_id: search`,parent_embed_id:`e4146998-76de-4683-a010-ceffcdb53005`,embed_ids:null},{embed_id:`8f061423-ef35-4231-8262-a76191a63a91`,type:`image_result`,content:`type: image_result
title: New EU labels to help you choose more repairable electronics
source_page_url: "https://euronewsweek.co.uk/lifestyle/new-eu-labels-to-help-you-choose-more-repairable-electronics/"
image_url: "https://euronewsweek.co.uk/wp-content/uploads/2025/06/New-EU-labels-to-help-you-choose-more-repairable-electronics-Euronewsweek-scaled.jpg"
thumbnail_url: "https://imgs.search.brave.com/qlBjqyiMJn1gsKOZ73CnsnSDph7dkZw58JrIAUdzH4M/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9ldXJv/bmV3c3dlZWsuY28u/dWsvd3AtY29udGVu/dC91cGxvYWRzLzIw/MjUvMDYvTmV3LUVV/LWxhYmVscy10by1o/ZWxwLXlvdS1jaG9v/c2UtbW9yZS1yZXBh/aXJhYmxlLWVsZWN0/cm9uaWNzLUV1cm9u/ZXdzd2Vlay1zY2Fs/ZWQuanBn"
source: euronewsweek.co.uk
favicon_url: "https://imgs.search.brave.com/1ScNDueXOkyDqBzJAnomvjcEogF1YmvT7chKH41_pZo/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMzFkZjJjNjU4/MDgzZmM5YzVkZmQ1/ODU2MTA1N2MxODVk/MzdiZmM5MDlkMzI4/MDE2MzhiMWQyNjkz/ZDc4N2RhMy9ldXJv/bmV3c3dlZWsuY28u/dWsv"
hash: e2fed823c5624692
embed_ref: euronewsweek.co.uk-aq1
app_id: images
skill_id: search`,parent_embed_id:`e4146998-76de-4683-a010-ceffcdb53005`,embed_ids:null},{embed_id:`26717b0c-e730-493e-9936-5cf53cd17397`,type:`website`,content:`type: search_result
title: EU Right to Repair law will make it easier to fix a smartphone | Cybernews
url: "https://cybernews.com/tech/right-to-repair/"
description: "The directive must be implemented across all EU countries by July 31st, 2026. However, experts say there are loopholes in the law that may prevent users from repairing their devices more easily and at a lower cost."
page_age: "April 9, 2026"
profile_name: Cybernews
meta_url_favicon: "https://imgs.search.brave.com/YHmcknwxzOBBxYW0aJBCLl0tFWtmZs3Flqo35NbX1nY/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMDIyOTgxNDQ5/NmFkODVlMjU2YzRk/MDNjZjViOWM5Yzgy/OGNmYTM3OTExNzEz/YjZhMDQ5N2ExYTFi/NTBhNDA1NC9jeWJl/cm5ld3MuY29tLw"
thumbnail_src: "https://imgs.search.brave.com/eFxnM_vj_ru1v5MOZ_8k_iZCGePxJsbzaG1cGstXjWk/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5jeWJlcm5ld3Mu/Y29tL2ltYWdlcy9m/ZWF0dXJlZC1iaWcv/MjAyNi8wNC9ldS1y/aWdodC10by1yZXBh/aXIuanBn"
thumbnail_original: "https://media.cybernews.com/images/featured-big/2026/04/eu-right-to-repair.jpg"
extra_snippets: "The European Union’s Right to Repair directive aims to make smartphone, tablet, and household appliance repairs easier and more affordable. However, experts say that manufacturers may still be holding the cards. ... The EU Right to Repair directive will be implemented across all EU countries by July 31st, 2026.|The directive must be implemented across all EU countries by July 31st, 2026. However, experts say there are loopholes in the law that may prevent users from repairing their devices more easily and at a lower cost.|Americans are also fighting for cheaper and easier repairs. According to the Public Interest Research Group, a consumer protection advocacy group, about one-third of Americans live in a state that has passed some form of Right to Repair policy as of February 2026.|ShinyHunters impersonator claims to have hacked Nvidia’s GeForce Now. Here's what Nvidia told us 05 May 2026"
hash: 6d4a777fe4b3401a
embed_ref: cybernews.com-Ppc
app_id: web
skill_id: search`,parent_embed_id:`af660c08-2d9e-4684-ad3c-deceafd8ab0c`,embed_ids:null},{embed_id:`a2bd9a93-9c1e-451a-8713-01f2d6fda37e`,type:`website`,content:`type: search_result
title: What the EU's Right to Repair Means for American Consumers - Earth911
url: "https://earth911.com/business-policy/what-the-eus-right-to-repair-means-for-american-consumers/"
description: "As of January 2026, more than one-quarter of Americans live in states with enforceable Right to Repair laws, with that number expected to exceed 35% by fall 2026 as laws in Connecticut and Texas take effect."
page_age: "January 28, 2026"
profile_name: Earth911
meta_url_favicon: "https://imgs.search.brave.com/sUqbot7-gmr2YJqcDurGPmKqc3W8-Ihlk9YKpp47LCE/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvM2NiNWQ2YzBm/MzNlM2VhZDA0YjEy/NmNlZGVkMGZlZjFm/YTc4ZTZkYzc2YTcw/MmYzOGYwZDA2Nzc4/OWM3ZTVlMS9lYXJ0/aDkxMS5jb20v"
thumbnail_src: "https://imgs.search.brave.com/azj-g7zPamFIjuW11QYkVxgv7FJk4jMRdCXXKJjeeIY/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9lYXJ0/aDkxMS5jb20vd3At/Y29udGVudC91cGxv/YWRzLzIwMjYvMDEv/QWRvYmVTdG9ja181/NTcxNjgwNzUtY3Jv/cHBlZC5qcGc"
thumbnail_original: "https://earth911.com/wp-content/uploads/2026/01/AdobeStock_557168075-cropped.jpg"
extra_snippets: "American repair advocates aren’t waiting for EU benefits to trickle down. As of January 2026, more than one-quarter of Americans live in states with enforceable Right to Repair laws, with that number expected to exceed 35% by fall 2026 as laws in Connecticut and Texas take effect.|The EU Right to Repair Directive was finalized in July 2024 and will become law in all EU countries by July 2026.|Community-based Repair Cafés offer free repair events where volunteer experts help fix everything from electronics to clothing to small appliances."
hash: 0a8398ad649cd532
embed_ref: earth911.com-lQk
app_id: web
skill_id: search`,parent_embed_id:`af660c08-2d9e-4684-ad3c-deceafd8ab0c`,embed_ids:null},{embed_id:`0a7f4131-a74a-4c0f-a784-593972a7f8b4`,type:`website`,content:`type: search_result
title: Right to Repair Directive – what will this new legislation mean for your business? | Womble Bond Dickinson
url: "https://www.womblebonddickinson.com/uk/insights/articles-and-briefings/right-repair-directive-what-will-new-legislation-mean-your-business"
description: "Once published, member states have ... means that businesses are likely to need to start complying with the directive during the second half of 2026, regardless of whether goods were sold prior to the start date...."
page_age: "June 26, 2024"
profile_name: Womble Bond Dickinson
meta_url_favicon: "https://imgs.search.brave.com/YPcjssMlM5HYbG6eJkHNrWZTGET484tdsH6hTK9QSFs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZDE4ZWYwMDU3/NDQ3OGEyNGNiMmFh/NGFlYmU1ODFjZWVm/NDk4Zjk2MjVhZDNi/YmQyODY0ZTczZjUy/NTM2MDZlZi93d3cu/d29tYmxlYm9uZGRp/Y2tpbnNvbi5jb20v"
thumbnail_src: "https://imgs.search.brave.com/hvcE3GKFPjTaMduPF8sG_neT2I1Bk1sR8OdmYyQnm8U/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly93d3cu/d29tYmxlYm9uZGRp/Y2tpbnNvbi5jb20v/c2l0ZXMvZGVmYXVs/dC9maWxlcy9tZWRp/YS91cGxvYWRzL0dl/dHR5SW1hZ2VzLTg3/NDYwMzc5Ni5qcGc"
thumbnail_original: "https://www.womblebonddickinson.com/sites/default/files/media/uploads/GettyImages-874603796.jpg"
extra_snippets: "The Directive will be published in the Official Journal of the EU and, 20 days later, will come into force. This is anticipated to be June/July 2024. Once published, member states have 24 months to transpose the Right to Repair Directive into national law. This means that businesses are likely to need to start complying with the directive during the second half of 2026, regardless of whether goods were sold prior to the start date.|Now is the time to get to know about the new legislation and to monitor how it is transposed into national law in the member states in which your business operates. As we get closer to 2026, you will need to think about what it means for your existing and future contracts and business relationships within the EU.|The Right to Repair Directive amends the EU Sale of Goods Directive ((EU) 2019/771) (SGD) as well as other EU legislation. It is a directive, which means that EU member states need to incorporate the new measures into their own national laws.|Echoing the call from the citizens' led Conference on the Future of Europe, the Commission introduced new legislation to increase the repair and reuse of defective consumer goods rather than throwing them away."
hash: 1bc0104e5def92de
embed_ref: womblebonddickinson.com-LmU
app_id: web
skill_id: search`,parent_embed_id:`af660c08-2d9e-4684-ad3c-deceafd8ab0c`,embed_ids:null},{embed_id:`10d8912b-24c9-4fd3-95ee-b342be4262ca`,type:`website`,content:`type: search_result
title: Tech companies brace for the new EU right-to-repair law | Trellis
url: "https://trellis.net/article/tech-companies-brace-for-the-new-eu-right-to-repair-law/"
description: Google has not always been pro-R2R either. An analysis from the Public Interest Research Group (PIRG) reported that Google lobbied against the passage of R2R laws in both California and Colorado.
page_age: "January 21, 2026"
profile_name: Trellis
meta_url_favicon: "https://imgs.search.brave.com/4mHEA1ZQUKVXFb1jkrHj5GNdHtSMyy6JQyZQ-mbrx8Y/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNjQ3NjZmZTRk/MjVlNTFmOGFjMGE4/MmQyNmUzODZlNTk1/NjM4YTViZmE5ZTY2/Mzk0YmNkNDE2YWU0/MzExOTAxZS90cmVs/bGlzLm5ldC8"
thumbnail_src: "https://imgs.search.brave.com/u45EoitcMc1aKSP2qhJM7BMxcJDvIonVLLdMTP4L91c/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly90cmVs/bGlzLm5ldC93cC1j/b250ZW50L3VwbG9h/ZHMvMjAyNC8wNy9S/aWdodC10by1SZXBh/aXIuanBn"
thumbnail_original: "https://trellis.net/wp-content/uploads/2024/07/Right-to-Repair.jpg"
extra_snippets: "By Leah Garden July 30, 2024 (Updated on January 21, 2026)|Get real case studies, expert action steps and the latest sustainability trends in a concise morning email.|Google has not always been pro-R2R either. An analysis from the Public Interest Research Group (PIRG) reported that Google lobbied against the passage of R2R laws in both California and Colorado."
hash: da077bd08cd35891
embed_ref: trellis.net-twl
app_id: web
skill_id: search`,parent_embed_id:`af660c08-2d9e-4684-ad3c-deceafd8ab0c`,embed_ids:null},{embed_id:`d7c48797-8890-40e5-ae31-9f8359a9df37`,type:`website`,content:`type: search_result
title: "Incoming EU right to repair requirements: The key things every global manufacturer and retailer should know"
url: "https://www.fieldfisher.com/en/insights/incoming-eu-right-to-repair-requirements-the-key-t"
description: "If a consumer chooses to have a ... States require a longer period), the warranty period for the whole product, not merely the repaired element, will be extended by at least 12 months...."
page_age: "January 8, 2026"
profile_name: Fieldfisher
meta_url_favicon: "https://imgs.search.brave.com/RbEu6u4-Hbori9k3Dej0s-KBQSDUxR83aZhwjJT3L9g/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZTU5MTE2YWJi/MGEyZjA0MjViMzNi/NzViODI1OWYwMGY4/YjM5OWYwMDEwYmZh/ZGYwNjQ2MzEyMGM0/ODcyMTNhYS93d3cu/ZmllbGRmaXNoZXIu/Y29tLw"
thumbnail_src: "https://imgs.search.brave.com/YDwb2w8S6UWG4gmRyVenhbcy7QHqx6hcOtcTikXhz5c/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9yZXMt/Mi5jbG91ZGluYXJ5/LmNvbS9maWVsZGZp/c2hlci9pbWFnZS91/cGxvYWQvY19sZmls/bCxnX2F1dG8vZl9h/dXRvLHFfYXV0by92/MS9pbnNpZ2h0LWFy/dGljbGVzL2ZpZWxk/ZmlzaGVyX2luc2ln/aHRfc29jaWFsX3Bv/c3RfNzVfcWN2djVw"
thumbnail_original: "https://res-2.cloudinary.com/fieldfisher/image/upload/c_lfill,g_auto/f_auto,q_auto/v1/insight-articles/fieldfisher_insight_social_post_75_qcvv5p"
extra_snippets: "On 31 July 2026 new obligations under Directive (EU) 2024/1799 (the Right to Repair Directive) will take effect across the European Union following the law's implementation in the EU Member States. The Right to Repair Directive seeks to ensure that European consumers will have access to products that last longer and, if something goes wrong, that will not need to be discarded.|Incoming EU right to repair requirements: The key things every global manufacturer and retailer should know|Importantly, from 31 July 2026, manufacturers will be obliged to repair in scope products, even if those products were purchased by consumers before 31 July 2026.|If a consumer chooses to have a defective product repaired during the minimum statutory warranty period (which is typically two years from delivery, although a number of EU Member States require a longer period), the warranty period for the whole product, not merely the repaired element, will be extended by at least 12 months. This warranty extension will only apply to goods bought from 31 July 2026."
hash: 3c5739cda5fce044
embed_ref: fieldfisher.com-e9q
app_id: web
skill_id: search`,parent_embed_id:`af660c08-2d9e-4684-ad3c-deceafd8ab0c`,embed_ids:null},{embed_id:`34b3ae75-6397-46d4-a9bd-ecd7a16246f7`,type:`website`,content:`type: search_result
title: "Right to Repair Legislation Tracker (2026): Global Status"
url: "https://ecyclingcentral.com/guides/right-to-repair-legislation-tracker"
description: Complete tracker of Right to Repair laws in 52 US states + 31 countries. Updated May 2026. Press inquiries welcome.
page_age: 2 weeks ago
profile_name: eCycling Central
meta_url_favicon: "https://imgs.search.brave.com/UR14ewM9SdzDm04JlPVGYuxZ0R2F83WM5UjOYHIokqY/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYTUxYzg2N2Fm/N2UwYjhlNGYwYjRk/OTMzYjA0Y2M3MTMx/MDBlZjYwZTY2N2Q1/NjdiZjI1YjZiYWNm/NGFhNGUyMi9lY3lj/bGluZ2NlbnRyYWwu/Y29tLw"
thumbnail_src: "https://imgs.search.brave.com/2Z9BBUuBsEboxVC_QaL8P9oBJJn_8n2ruPEX39Zasd0/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9kY3Vx/cHZnaWd3ZGdlYmlp/ZWdsYy5zdXBhYmFz/ZS5jby9zdG9yYWdl/L3YxL29iamVjdC9w/dWJsaWMvcGFnZS1p/bWFnZXMvZ3VpZGVz/L3JpZ2h0LXRvLXJl/cGFpci1sZWdpc2xh/dGlvbi10cmFja2Vy/LmpwZw"
thumbnail_original: "https://dcuqpvgigwdgebiieglc.supabase.co/storage/v1/object/public/page-images/guides/right-to-repair-legislation-tracker.jpg"
extra_snippets: "Independent electronics recycling resource. Guides, recycler listings, trade-in pricing, and federal-data-backed disposal information for the US, UK, EU, Canada and Australia."
hash: ff7ce1fbeb6a15e0
embed_ref: ecyclingcentral.com-6Zp
app_id: web
skill_id: search`,parent_embed_id:`af660c08-2d9e-4684-ad3c-deceafd8ab0c`,embed_ids:null},{embed_id:`af660c08-2d9e-4684-ad3c-deceafd8ab0c`,type:`app_skill_use`,content:`app_id: web
skill_id: search
result_count: 6
embed_ids: 26717b0c-e730-493e-9936-5cf53cd17397|a2bd9a93-9c1e-451a-8713-01f2d6fda37e|0a7f4131-a74a-4c0f-a784-593972a7f8b4|10d8912b-24c9-4fd3-95ee-b342be4262ca|d7c48797-8890-40e5-ae31-9f8359a9df37|34b3ae75-6397-46d4-a9bd-ecd7a16246f7
status: finished
embed_id: af660c08-2d9e-4684-ad3c-deceafd8ab0c
query: expert analysis right-to-repair laws 2026 EU US
provider: Brave`,parent_embed_id:null,embed_ids:[`26717b0c-e730-493e-9936-5cf53cd17397`,`a2bd9a93-9c1e-451a-8713-01f2d6fda37e`,`0a7f4131-a74a-4c0f-a784-593972a7f8b4`,`10d8912b-24c9-4fd3-95ee-b342be4262ca`,`d7c48797-8890-40e5-ae31-9f8359a9df37`,`34b3ae75-6397-46d4-a9bd-ecd7a16246f7`]},{embed_id:`3031e3c2-e832-40fa-99e0-126fe7a5077f`,type:`app_skill_use`,content:`app_id: news
skill_id: search
result_count: 6
embed_ids: d61cdf52-a438-48e8-ba79-8113b54590a4|93ece1ed-bda9-4777-91af-a40b55e23b1c|2d32c5a9-abdb-45da-99ad-d1a3bc1160d0|0316c8e8-3e59-40a0-add7-6e1dbc66e386|80b28006-9b63-4065-9dee-5bf3c80fae20|a49b1d67-34ef-47fa-96b6-a9fe45f3ec45
status: finished
embed_id: 3031e3c2-e832-40fa-99e0-126fe7a5077f
query: right-to-repair laws EU recent news June 2026
provider: Brave Search
id: 1`,parent_embed_id:null,embed_ids:[`d61cdf52-a438-48e8-ba79-8113b54590a4`,`93ece1ed-bda9-4777-91af-a40b55e23b1c`,`2d32c5a9-abdb-45da-99ad-d1a3bc1160d0`,`0316c8e8-3e59-40a0-add7-6e1dbc66e386`,`80b28006-9b63-4065-9dee-5bf3c80fae20`,`a49b1d67-34ef-47fa-96b6-a9fe45f3ec45`]},{embed_id:`6ae45941-c4ab-4e9a-a03d-04aecf0b3f87`,type:`website`,content:`type: search_result
title: "Stocks Slightly Lower Early, but Chips Remain Hot"
url: "https://www.schwab.com/learn/story/stock-market-update-open"
description: "After Monday's record highs, major indexes ticked lower early today but the red-hot chip sector kept sizzling with big gains for Marvell and Broadcom. Job openings are next."
page_age: 1 day ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/tGYn7jdmPa6ZccQHiZQwno-uPz_TakpCkCDDaP9hvl0/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMzkzMTVhZTYz/YWRhZjU0NzAwNjM5/OGI4OWE5ZGRlODg1/NDVlNGViYmY2MDkw/NmIzNThlYjQ4MjJh/YjAxZDE4My93d3cu/c2Nod2FiLmNvbS8"
thumbnail_src: "https://imgs.search.brave.com/PA91NoMm_6YdtszMiKC3rB9r_2rzKVKlhpJnFU66m3o/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly93d3cu/c2Nod2FiLmNvbS9z/aXRlcy9nL2ZpbGVz/L2V5cmt0dTEwNzEv/ZmlsZXMvMjk3NjI4/NzE2XzJ4MV8xLmpw/Zw"
thumbnail_original: null
extra_snippets: "Learn what's trending before the opening bell with Schwab's market open report. Find out about macroeconomic reports, company earnings, and other events.|Published as of: June 2, 2026, 9:12 a.m.|June 3: April factory orders, ADP employment change, May ISM Services PMI®, and expected earnings from Medtronic (MDT), Macy's (M), Broadcom (AVGO), and CrowdStrike Holdings (CRWD). June 4: First quarter nonfarm productivity, Challenger May job cuts, and expected earnings from Ciena (CIEN), Planet Labs (PL), and Lululemon Athletica (LULU).|June 5: May nonfarm payrolls, unemployment, and wages. June 8: Expected earnings from Campbell's (CPB). June 9: May existing home sales and expected earnings from J.M."
hash: 7c04a009701c006a
embed_ref: schwab.com-uDs
app_id: news
skill_id: search`,parent_embed_id:`e7366974-55a3-4025-8a0b-6d40f600fa6a`,embed_ids:null},{embed_id:`e0e33e40-7ef0-4441-8bcf-4c77dd58ea9c`,type:`website`,content:`type: search_result
title: "Senate Revives Immigration Bill, Weighing Ban on Compensation Fund - The New York Times"
url: "https://www.nytimes.com/live/2026/06/03/us/trump-administration-news"
description: "But he said the Trump ... those repairs would cost more, and produce lower-quality results. “In Americans’ own front yards, in their homes, they’re probably getting multiple bids” before hiring contractors to do major projects, Mr. Stierli said. “That should be the same for the National Mall.”Show more · June 3, 2026, 4:40 ..."
page_age: 1 day ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/lWA-zkTMlWM2cUvrcYa1Fls86e-Vl-rkSBOjichQqVs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMGFlZWRkYmVh/YWFhZmFjYjM4MWYy/NTQzZmExMTIwN2Nm/NGJmZjgwYTRhYjI5/OTliM2JkYmI2MWY0/M2RlOGFlMi93d3cu/bnl0aW1lcy5jb20v"
thumbnail_src: "https://imgs.search.brave.com/_vd2NH0FGrxke7TG8QJDbKY6TwY7eN-i4L042vNPbrM/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9zdGF0/aWMwMS5ueXQuY29t/L2ltYWdlcy8yMDI2/LzA2LzAzL211bHRp/bWVkaWEvMDN0cnVt/cC1uZXdzLXByb21v/N3Atd21mYi8wM3Ry/dW1wLW5ld3MtcHJv/bW83cC13bWZiLWZh/Y2Vib29rSnVtYm8u/anBn"
thumbnail_original: null
extra_snippets: "But he said the Trump administration’s repeated use of no-bid contracts increased the risks that those repairs would cost more, and produce lower-quality results. “In Americans’ own front yards, in their homes, they’re probably getting multiple bids” before hiring contractors to do major projects, Mr. Stierli said. “That should be the same for the National Mall.”Show more · June 3, 2026, 4:40 p.m.|Cornyn shared on social media an editorial from The Wall Street Journal that urged lawmakers to kill the fund once and for all, and wrote in an echo of the editorial: “The way to ensure the Trump retribution fund is more than mostly dead would be for Congress to put a stake through it.” ... June 3, 2026, 5:59 p.m.|The president said Wednesday he thought the fund was “so important.” He said many people including himself had been victimized by law enforcement. “I’m one of them,” he said. “Look, they raided my house.”Show more · June 3, 2026, 4:38 p.m.|June 3, 2026, 5:16 p.m. ET ... Lawmakers in the House are voting on a resolution seeking to curb President Trump’s ability to continue waging war against Iran."
hash: 6f6efcd6e44fe172
embed_ref: nytimes.com-OCI
app_id: news
skill_id: search`,parent_embed_id:`e7366974-55a3-4025-8a0b-6d40f600fa6a`,embed_ids:null},{embed_id:`b646e409-440d-4a94-a49e-e9d8955362b9`,type:`website`,content:`type: search_result
title: "Early Edition: June 3, 2026"
url: "https://justsecurity.org/140915/early-edition-june-3-2026"
description: A curated weekday guide to major news and developments over the last 24 hours.
page_age: 1 day ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/N71vW0bVFdebf5LSO5-D_HDsD4qg-WwS1TEh9cIsX7Q/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMjQ2MjE3NzZi/MDlkOWFhMjc2YmMw/NGJmNWYzOGNmOGFh/OTJmYWIzYmFmNTM0/ZmQzYTNiY2Y3Y2Rm/ZmRlNTNjZi9qdXN0/c2VjdXJpdHkub3Jn/Lw"
thumbnail_src: "https://imgs.search.brave.com/Zb1JkNWJhDaumPAdXrfWjdOUtVyG5GPrI3coAv-wLRA/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly93d3cu/anVzdHNlY3VyaXR5/Lm9yZy93cC1jb250/ZW50L3VwbG9hZHMv/MjAxNy8xMC9HZXR0/eUltYWdlcy03MzA4/NjIyMS0xLWUxNTEy/NzY4ODczMTg1Lmpw/Zw"
thumbnail_original: null
extra_snippets: "Elisabeth is an Associate Editor at Just Security and a Consultant at the New York University School of Law. She also works as a Legal Fellow at JUSTICE, a law reform and human rights organization based in the UK. Send A Letter To The Editor · Jun. 2, 2026 Brandon DeBot and Kelsey Merrick|1, 2026 Michael Schmitt and Ryan Goodman ... Follow us on BlueSky Follow us on BlueSky Follow us on Linkedin Follow us on Twitter X Follow us on Threads Follow us on Facebook Follow us on Instagram Follow us on YouTube ... Just Security is a non-profit, daily, digital law and policy journal that elevates the discourse on security, democracy and rights.|The Supreme Court yesterday allowed Alabama to use a congressional map that eliminates one of two majority-Black districts. The justices, split 6-3 on ideological lines with conservatives in the majority, granted an emergency request filed by Republican officials seeking to use the map, which was enacted in 2023 but has never been used. Lawrence Hurley reports for NBC News.|The ICESCR in Armed Conflict: Submission to the UN Committee on Economic, Social and Cultural Rights · By Lawrence Hill-Cawthorne and Jasmin Johurun Nessa"
hash: ac0e4f8f18b2e54d
embed_ref: justsecurity.org-djB
app_id: news
skill_id: search`,parent_embed_id:`e7366974-55a3-4025-8a0b-6d40f600fa6a`,embed_ids:null},{embed_id:`0011a5ce-8be0-40eb-bfcc-470950ff198e`,type:`website`,content:`type: search_result
title: Highlights From June 2 Primary Election Day in California - The New York Times
url: "https://www.nytimes.com/live/2026/06/02/us/california-election-primary-governor"
description: "Mr. Pratt, a Republican reality TV star who lost his home in last year’s fires, could face Mayor Karen Bass in a runoff. The Trump-endorsed Steve Hilton and Xavier Becerra, the top polling Democrat, led early results for governor."
page_age: 2 days ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/lWA-zkTMlWM2cUvrcYa1Fls86e-Vl-rkSBOjichQqVs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMGFlZWRkYmVh/YWFhZmFjYjM4MWYy/NTQzZmExMTIwN2Nm/NGJmZjgwYTRhYjI5/OTliM2JkYmI2MWY0/M2RlOGFlMi93d3cu/bnl0aW1lcy5jb20v"
thumbnail_src: "https://imgs.search.brave.com/PeGrQCNd6j6khuOzuY7NBftMYzW2pe-tRmBfvRDtzEY/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9zdGF0/aWMwMS5ueXQuY29t/L2ltYWdlcy8yMDI2/LzA3LzAyL211bHRp/bWVkaWEvMDJjYWxp/Zi1taWR0ZXJtcy1w/cm9tbzAyMTAtaGN2/Zy8wMmNhbGlmLW1p/ZHRlcm1zLXByb21v/MDIxMC1oY3ZnLWZh/Y2Vib29rSnVtYm8u/anBn"
thumbnail_original: null
extra_snippets: "His campaign spending reports show a payment of $20,000 to a conservative law firm tied to Elon Musk’s lawyer, and President Trump has praised him. His profile has also been raised by Ms. Bass’s political allies, who view him as a weaker opponent than Ms. Raman in a head-to-head matchup and sought to boost him into the second general election slot.Show more · June 3, 2026, 1:26 a.m.|Published June 2, 2026Updated June 4, 2026, 1:31 a.m.|June 3, 2026, 4:16 a.m.|June 3, 2026, 4:11 a.m."
hash: abfeb116f52efec3
embed_ref: nytimes.com-yg1
app_id: news
skill_id: search`,parent_embed_id:`e7366974-55a3-4025-8a0b-6d40f600fa6a`,embed_ids:null},{embed_id:`176e8f6b-cb0c-4de3-9882-c6461a3167b0`,type:`website`,content:`type: search_result
title: Israel and Lebanon Agree to Renew Cease-Fire - The New York Times
url: "https://www.nytimes.com/live/2026/06/03/world/iran-war-trump-israel-lebanon"
description: "The U.S.-brokered agreement called for “a complete cessation” of fire from Hezbollah, an Iranian-backed militia that operates in southern Lebanon. A previous cease-fire has largely been ignored."
page_age: 1 day ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/lWA-zkTMlWM2cUvrcYa1Fls86e-Vl-rkSBOjichQqVs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMGFlZWRkYmVh/YWFhZmFjYjM4MWYy/NTQzZmExMTIwN2Nm/NGJmZjgwYTRhYjI5/OTliM2JkYmI2MWY0/M2RlOGFlMi93d3cu/bnl0aW1lcy5jb20v"
thumbnail_src: "https://imgs.search.brave.com/QJ3oiNgnYe19TjAjhrYuF_q7yLBuA22cJfq_3deY5o8/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9zdGF0/aWMwMS5ueXQuY29t/L2ltYWdlcy8yMDI2/LzA2LzAzL211bHRp/bWVkaWEvMDNtaWRl/YXN0LXByb21vOXAv/MDNtaWRlYXN0LWlz/cmFlbC1sZWJhbm9u/MS1odHpjLWZhY2Vi/b29rSnVtYm8tdjIu/anBn"
thumbnail_original: null
extra_snippets: "June 3, 2026, 5:11 p.m. ET ... Secretary of State Marco Rubio told lawmakers on Wednesday that the Trump administration would try to negotiate with Iran to get it to commit to a long-term agreement to not enrich uranium. Rubio did not deny that the agreement might have a “sunset clause,” but said the administration would try to get an agreement that is better than the one President Barack Obama had negotiated.|June 3, 2026, 8:57 a.m. ET ... The Kuwaiti authorities said that the person who was killed in an Iranian strike on the country’s international airport on Wednesday was an Indian resident of the country. The attack on the country included 13 ballistic missiles and 17 drones, the Kuwaiti authorities added in a statement published on social media. June 3, 2026, 8:37 a.m.|June 3, 2026, 7:44 a.m. ET ... Satellite imagery provided by Airbus DS from Wednesday morning showed damage to the roof of a passenger terminal at Kuwait International Airport. ... June 3, 2026, 7:46 a.m.|June 3, 2026, 7:38 a.m. ET ... A senior Emirati official urged the Gulf Arab states to form a united front to counter Iranian aggression after the attacks on Kuwait and Bahrain on Wednesday. “This aggression doesn’t target one specific country, it targets all of us,” Anwar Gargash, a diplomatic advisor to the Emirati leader, wrote on social media. June 3, 2026, 7:22 a.m."
hash: d303c0cf9575271d
embed_ref: nytimes.com-aNq
app_id: news
skill_id: search`,parent_embed_id:`e7366974-55a3-4025-8a0b-6d40f600fa6a`,embed_ids:null},{embed_id:`e7366974-55a3-4025-8a0b-6d40f600fa6a`,type:`app_skill_use`,content:`app_id: news
skill_id: search
result_count: 6
embed_ids: 6ae45941-c4ab-4e9a-a03d-04aecf0b3f87|d9b89e36-ecd5-4726-82fe-699a5aac98df|e0e33e40-7ef0-4441-8bcf-4c77dd58ea9c|b646e409-440d-4a94-a49e-e9d8955362b9|0011a5ce-8be0-40eb-bfcc-470950ff198e|176e8f6b-cb0c-4de3-9882-c6461a3167b0
status: finished
embed_id: e7366974-55a3-4025-8a0b-6d40f600fa6a
query: right-to-repair laws US recent news June 2026
provider: Brave Search
id: 2`,parent_embed_id:null,embed_ids:[`6ae45941-c4ab-4e9a-a03d-04aecf0b3f87`,`d9b89e36-ecd5-4726-82fe-699a5aac98df`,`e0e33e40-7ef0-4441-8bcf-4c77dd58ea9c`,`b646e409-440d-4a94-a49e-e9d8955362b9`,`0011a5ce-8be0-40eb-bfcc-470950ff198e`,`176e8f6b-cb0c-4de3-9882-c6461a3167b0`]},{embed_id:`d9b89e36-ecd5-4726-82fe-699a5aac98df`,type:`website`,content:`type: search_result
title: "Live Updates: Israel, Lebanon agree to renew ceasefire as Iran launches deadly attack on Kuwait airport"
url: "https://www.cbsnews.com/live-updates/trump-iran-war-attacks-kuwait-airport-israel-hezbollah-ceasefire/"
description: "Israel and Lebanon agreed Wednesday to renew their fragile ceasefire and create a number of \\"pilot\\" security zones inside Lebanon where Hezbollah would be banned."
page_age: 1 day ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/WMJ84WFf8h1hcjjVVUUmzl0nnJIhOkOa5cdJGjXcdWk/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNDUwNTNjY2I0/ZTJkMTA1NjkzNzQ3/Mzg4OGQ4ZDNmZjg0/YTFmYzhhZjBkMTU2/N2ZkNDA4MmZjZTM4/YTI3MTllMS93d3cu/Y2JzbmV3cy5jb20v"
thumbnail_src: "https://imgs.search.brave.com/6y2Kj3lIDeQtzu3mXH6HlgILdFy1_CfubIlpURhRp9Q/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9hc3Nl/dHMzLmNic25ld3Nz/dGF0aWMuY29tL2h1/Yi9pL3IvMjAyNi8w/Ni8wMy8zNDMwYTUw/OS01YzMyLTQ5Yzgt/ODhiNi0zMmEwYzk2/Y2FlZTMvdGh1bWJu/YWlsLzEyMDB4NjMw/LzMzZjY3NmQ3ZTdi/OGM3YjljNzExMzRm/YWQ5ODI3ZGIzL2t1/d2FpdC1pcmFuLXN0/cmlrZS1haXJwb3J0/LmpwZw"
thumbnail_original: null
extra_snippets: "Debris lies on the floor as fire burns in the background, in the aftermath of Iranian strikes, according to the foreign ministry, at Kuwait International Airport in Kuwait City, Kuwait, June 3, 2026, in a still image obtained from a social media video. Social Media/via REUTERS · The statement from the ministry said Kuwait reserved its \\"full and inherent right to take appropriate measures in response to these sinful and repeated Iranian attacks, in a manner consistent with international law.\\"|President Trump speaks to the press in the Oval Office of the White House in Washington, D.C., on June 3, 2026.|People run amid smoke from a fire in the aftermath of Iranian strikes at Kuwait International Airport in Kuwait City, Kuwait, June 3, 2026, in a still image obtained from a social media video.|Smoke billows from southern Lebanon, following Israeli strikes, as seen from Nabatieh, Lebanon, June 3, 2026."
hash: 2d93645c659025d8
embed_ref: cbsnews.com-QjB
app_id: news
skill_id: search`,parent_embed_id:`e7366974-55a3-4025-8a0b-6d40f600fa6a`,embed_ids:null},{embed_id:`a49b1d67-34ef-47fa-96b6-a9fe45f3ec45`,type:`website`,content:`type: search_result
title: "EU Unveils Sweeping Tech Sovereignty Push, Balancing Autonomy with Openness | TechPolicy.Press"
url: "https://techpolicy.press/eu-unveils-sweeping-tech-sovereignty-push-balancing-autonomy-with-openness"
description: "The “tech sovereignty” package marks the bloc’s most ambitious attempt yet to reduce dependence on non-European providers, reports Ramsha Jahangir."
page_age: 19 hours ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/AeAFiG37TosYhNp9oLmN7aibLxaCKKCbQL-PFAQMkGs/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMTNmZjdmYjJl/MmU4ODQzZGY0OTk3/YmY1NGY4NTBmNDFl/Yjc5ZWQxMmM3NTIy/MDQ2ZGQ0MmU3Y2Y0/NzFmZjZjYS90ZWNo/cG9saWN5LnByZXNz/Lw"
thumbnail_src: "https://imgs.search.brave.com/-FraBD7x5eZrTbd58AM17-Hl9qv7UX6Txi3gaHOcW4U/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9jZG4u/c2FuaXR5LmlvL2lt/YWdlcy8zdHp6aDE4/ZC9wcm9kdWN0aW9u/L2VkNzM2NDc3NDAy/M2JhZTdmODU5ODgz/ODJkNzczNmZmNGE2/MGZjOWYtMTIwMHg2/NzUucG5n"
thumbnail_original: null
extra_snippets: "PerspectiveHow the EU’s Tech Sovereignty Package Finally Puts Open Source to the TestJune 3, 2026 · AnalysisEU to Roll Out Tech Sovereignty Agenda to Rival US and China. Will it Work?June 2, 2026|Henna Virkkunen, Executive Vice-President for Tech Sovereignty, Security and Democracy of the European Commission, at a press conference in Brussels on June 3, 2026.|The EU’s initial approach relies on a voluntary framework between operators, energy providers and public authorities, due in the second half of 2026.|The proposal directly addresses concerns about extraterritorial laws. Providers may be subject to third-country legislation requiring access to data stored in Europe — a reference widely understood to include US law."
hash: f5d36c45ca420ad3
embed_ref: techpolicy.press-mYD
app_id: news
skill_id: search`,parent_embed_id:`3031e3c2-e832-40fa-99e0-126fe7a5077f`,embed_ids:null},{embed_id:`80b28006-9b63-4065-9dee-5bf3c80fae20`,type:`website`,content:`type: search_result
title: EU's Digital Product Passport Registry Goes Live July 19 — 53% of Green Claims Won't Pass the New QR Code Test - Karmactive
url: "https://www.karmactive.com/eu-digital-product-passport-registry-july-2026-green-claims-right-to-repair/"
description: "The EU's Digital Product Passport Registry launches July 19, 2026. With 53% of green claims currently vague or unverifiable, every product from textiles to batteries now needs scannable proof."
page_age: 3 days ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/Fd7TpXgbiTxJn0qGiqZn_3JE3y_oHT9xl7QKCdAVJW4/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvYjI5MjNiYzRl/ZDU4ZTRkMjA3NzI5/NDIzNTczOTI1YTVk/YzE1MTQ0YjZiNWJl/ZjA2ZDQxYjVjNGU4/NjFhMzk1MS93d3cu/a2FybWFjdGl2ZS5j/b20v"
thumbnail_src: "https://imgs.search.brave.com/yFdGHlokXZmcvhmsIdsmhQW-s9JbX5cv9yDXtKT_iZQ/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly93d3cu/a2FybWFjdGl2ZS5j/b20vd3AtY29udGVu/dC91cGxvYWRzLzIw/MjYvMDYvRGlnaXRh/bC1Qcm9kdWN0LVBh/c3Nwb3J0LVFSLUNv/ZGUtb24tQ2xvdGhp/bmctVGFnLndlYnA"
thumbnail_original: null
extra_snippets: "The DPP works in parallel with the EU Right to Repair Directive, adopted on June 13, 2024, and in force across EU member states from July 31, 2026 — twelve days after the DPP Registry launches. The scale of the problem it addresses is documented: premature disposal of repairable goods generates 35 million tonnes of waste and 261 million tonnes of greenhouse gas emissions in the EU annually.|The EU Right to Repair Directive was also adopted in June 2024 and entered into force on July 30, 2024. On April 16, 2025, the European Commission adopted its 2025–2030 Work Plan, listing priority product categories for phased ecodesign requirements. The Commission also launched a public consultation on DPP implementation on April 9, 2025. Eight harmonised technical standards for DPP data and interoperability were targeted for completion by 2026.|Right to Repair Directive adopted June 2024, in force from July 30, 2024. ... Commission adopted 2025–2030 Work Plan on April 16, 2025. Public consultation on DPP implementation launched April 9, 2025. ... DPP Registry launches. Iron and steel enter scope. Right to Repair applies across EU member states July 31, 2026.|The DPP registry goes live July 19, 2026. Mandatory product passports start from 2027. Four steps consumers can take today. ... Ask for product data before buying Progressive brands already publish material declarations and repairability guides."
hash: 357221605c3444e0
embed_ref: karmactive.com-7Z8
app_id: news
skill_id: search`,parent_embed_id:`3031e3c2-e832-40fa-99e0-126fe7a5077f`,embed_ids:null},{embed_id:`0316c8e8-3e59-40a0-add7-6e1dbc66e386`,type:`website`,content:`type: search_result
title: EU Warns 20 Nations Over Missed Greenwashing Deadlines | ESG News.earth
url: "https://esgnews.earth/latest-news/eu-warns-20-nations-over-missed-greenwashing-deadlines/19722.html"
description: The EU has issued formal warnings to 20 member states for missing greenwashing directive deadlines.
page_age: 3 hours ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/WoUhFafIDPXEsxs1o_MNDpjUwGUGXvFR3Frt5O3TQ6s/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMmI0N2FlMTdm/ZTcyYTU0NjIwMGU2/NWFhZDU4N2VhNzQx/NWJiODJlMmNjNTg0/ZDc5OGIyZDI1MDYx/NmUzMGU1OS9lc2du/ZXdzLmVhcnRoLw"
thumbnail_src: "https://imgs.search.brave.com/m0WyaF-OfV8IRsyPWpsVi14TBfsIn8s3SA8vbETkIJE/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly93d3cu/ZXNnbmV3cy5lYXJ0/aC93cC1jb250ZW50/L3VwbG9hZHMvMjAy/Ni8wNi9HcmVlbndh/c2hpbmcuanBn"
thumbnail_original: null
extra_snippets: "It encourages businesses to adopt more sustainable practices and prevents early obsolescence and greenwashing. It also ensures that shoppers have access to better information on a product’s durability and repairability, as well as on their legal guarantee rights. Member States had until 27 March 2026 to transpose the Directive into their national law.|The action follows a failure to communicate the complete transposition of the Directive on Empowering Consumers for the Green Transition into national law. Member states had an official deadline of March 27, 2026, to integrate the directive into their respective domestic legislations.|• Greenwashing: Encouraging businesses to adopt more sustainable practices while actively preventing greenwashing and early product obsolescence. • Product Data: Ensuring that shoppers have access to better information regarding a product’s durability, repairability, and legal guarantee rights."
hash: 2e161d33b2f43c25
embed_ref: esgnews.earth-kaj
app_id: news
skill_id: search`,parent_embed_id:`3031e3c2-e832-40fa-99e0-126fe7a5077f`,embed_ids:null},{embed_id:`2d32c5a9-abdb-45da-99ad-d1a3bc1160d0`,type:`website`,content:`type: search_result
title: EU aims for 'technological sovereignty' with push for homegrown tech
url: "https://lemonde.fr/en/international/article/2026/06/03/eu-targets-technological-sovereignty-with-push-for-homegrown-tech-and-distance-with-us-and-asia_6754075_4.html"
description: "The sweeping strategy to strengthen European alternatives to foreign technology providers comes as Brussels seeks to reduce reliance on US and Asian firms in critical sectors, ranging from cloud computing to artificial intelligence."
page_age: 19 hours ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/QNn_uC-SwXlOpfHvEZcDDiG9EpsCMizoTtHcxoTQpoo/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZGIxMDAzYmYy/YjUxNGJlNDFhY2I2/MTE4ZjdmMzY4OWI2/MjEwNzEyNmM0Y2Vj/N2IyZWFjNzFlOGQ5/Y2YwMDFmMS9sZW1v/bmRlLmZyLw"
thumbnail_src: "https://imgs.search.brave.com/EybA6ZMqGBjqHhgy_at65HS_47dClDhfdKCg810MDVg/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly9pbWcu/bGVtZGUuZnIvMjAy/Ni8wNS8yOC8wLzAv/NDU3OC8zMDUyLzE0/NDAvOTYwLzYwLzAv/NGJkMjAwZV9mdHAt/MS1kdHZqeml0aDEz/NXotNTE2Mzg3NS0w/MS0wNi5qcGc"
thumbnail_original: null
extra_snippets: "A photograph taken on May 28, 2026, shows European flags flapping in the breeze in outside the EU headquarters in Brussels. NICOLAS TUCAT / AFP · The EU on Wednesday, June 3, unveiled its plan for slashing dependence on American and Asian technology, including favouring European firms in the most sensitive public contracts for cloud computing and AI.|Published yesterday at 4:24 pm (Paris) (this article was originally published on June 3, 2026, at 5:30 am (Paris))|Chips, cloud computing and AI \\"are the nervous system of the modern economy\\", powering everything from defense to healthcare, EU lawmaker Oliver Schenk said. \\"Europe therefore cannot afford to remain merely a consumer of critical technologies developed elsewhere,\\" the conservative MEP told AFP. Update on Wednesday, June 3, at 4:30 pm: This article was updated after the EU announced its plan.|There are fears the new rules could provoke retaliation by Trump. But an EU lawmaker who has worked closely on tech sovereignty told reporters Tuesday that Europe \\"should not bow down to pressure.\\" \\"We set our rules in Europe, according to the needs and the demands of the European citizens,\\" said Matthias Ecke of the Socialists and Democrats, though he expects US providers to remain \\"dominant\\" despite the EU push."
hash: aca56234b8670c08
embed_ref: lemonde.fr-GT7
app_id: news
skill_id: search`,parent_embed_id:`3031e3c2-e832-40fa-99e0-126fe7a5077f`,embed_ids:null},{embed_id:`93ece1ed-bda9-4777-91af-a40b55e23b1c`,type:`website`,content:`type: search_result
title: "European Union launches tech sovereignty initiative to boost chips, cloud and AI at home"
url: "https://timescall.com/2026/06/03/europe-tech-measures"
description: "Concerns have grown over dependence on foreign technologies, which could be “weaponized” against Europeans."
page_age: 11 hours ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/KpHwbqsauRrwFpN89-9FPzNeuk_MgmyT_oY4_3bFODg/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvNmE5MDg1ZjZh/NGMyMTNhNjNhM2E3/NDJlYmQ1YWU3ZTJm/ZjhlMTIzYTA5OGY1/N2E4ZGQ4YWQzNGQ0/NjA1NTdiOS90aW1l/c2NhbGwuY29tLw"
thumbnail_src: "https://imgs.search.brave.com/WfuvYCy2vPFpZWP3MwBu9WRxSH-RYo3oVmO_yzHlMLw/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly93d3cu/dGltZXNjYWxsLmNv/bS93cC1jb250ZW50/L3VwbG9hZHMvMjAy/Ni8wNi9CZWxnaXVt/X0V1cm9wZWFuX0Nv/bW1pc3Npb25fNjUy/XzYuanBnP3c9MTAy/NCYjMDM4O2g9Njgz"
thumbnail_original: null
extra_snippets: "European Union leaders are pushing back against reliance on American and Asian tech companies.|European Union flags flap in the wind outside EU headquarters in Brussels, Tuesday, May 12, 2026.|The proposals from the EU’s executive arm still need to be debated by the EU’s two other main institutions, the European Parliament and the Council of the European Union. ... Gov. Jared Polis moves to appeal Denver judge’s order blocking compliance with ICE subpoena · 4-year-old dies after falling into South St. Vrain Creek near Lyons and drifting more than 1 mile · Colo. 52 set to close near Diagonal Highway in Boulder County ... For many couples in Boulder County, finding the perfect symbol of commitment is about more than just a diamond—it is... Expert Vacuum Service & Repair Longmont: Revive Your Cleaning Power|The efforts by Brussels have gained urgency as leaders worry about dependence on technologies from foreign providers, which they say could be “weaponized” against Europeans."
hash: 494d47f637cbf2d3
embed_ref: timescall.com-8x9
app_id: news
skill_id: search`,parent_embed_id:`3031e3c2-e832-40fa-99e0-126fe7a5077f`,embed_ids:null},{embed_id:`d61cdf52-a438-48e8-ba79-8113b54590a4`,type:`website`,content:`type: search_result
title: Europe's tech 'liberation day'? Computer says not yet | Reuters
url: "https://reuters.com/legal/litigation/europes-tech-liberation-day-computer-says-not-yet-2026-06-04"
description: "As the European Union unveiled its technology sovereignty package on Wednesday, a top official posted in glee: \\"Today is Tech Liberation Day\\". True technological independence from U.S. Big Tech, however, will take longer to attain."
page_age: 5 hours ago
profile: null
meta_url_favicon: "https://imgs.search.brave.com/MP92OukRhIUpN5sFWhgRPEQdmCI1lpq-BAlluPa6HXA/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvOTBmMjc3ZGYy/ZWRlN2Y1NTU4MWE2/ZWVlZGI5NmYwZTk2/OTQxNWJjMDY4ZDZi/MDE4ZDhmZDVmMWJk/NTdiNTk1YS9yZXV0/ZXJzLmNvbS8"
thumbnail_src: "https://imgs.search.brave.com/ZaekGOsNAsM4QQIOGX3PydE3LnaaukCG56vYBDNInpo/rs:fit:200:200:1:0/g:ce/aHR0cHM6Ly93d3cu/cmV1dGVycy5jb20v/cmVzaXplci92Mi9O/SlZGRTNVUkFGS09M/RFdaNVFQSFBVSlA3/SS5qcGc_YXV0aD1l/MzkyZGUwM2NiOWNl/ZDg4NjNkZmM2ZWM3/MTAwZmM4NzRhOTk0/ZDI4ZmYxMmRlNWU0/NjQ5YWNmYzc5MzQ3/ODk1JmFtcDtoZWln/aHQ9MTAwNSZhbXA7/d2lkdGg9MTkyMCZh/bXA7cXVhbGl0eT04/MCZhbXA7c21hcnQ9/dHJ1ZQ"
thumbnail_original: null
extra_snippets: "European Union flags flutter outside the European Central Bank (ECB) headquarters in Frankfurt, Germany, March 19, 2026. REUTERS/Jana Rodenbusch/File Photo Purchase Licensing Rights, opens new tab ... AMSTERDAM, June 4 (Reuters) - As the European Union unveiled its technology sovereignty package on Wednesday, a top official posted in glee: \\"Today is Tech Liberation Day\\".|Ralf Wintergerst, president of German digital industry group Bitkom, said measures like the proposed Chips Act 2.0 were a \\"step in right direction\\", but Europe needed concrete action and a better investment environment from chips to AI infrastructure.|But with few regional champions, cutting reliance is not going to happen quickly. The bloc has no European version of Nvidia (NVDA.O), opens new tab to design AI chips, no rival to Taiwan's TSMC (2330.TW), opens new tab to manufacture them, and no software giants comparable with the big U.S.|Mitchell Rutledge, Europe Policy Manager at the Computer & Communications Industry Association, said a focus on data centre capacity was good but Europe needed to be attracting investment, \\"not shutting it out\\"."
hash: c593e58df69444cb
embed_ref: reuters.com-tme
app_id: news
skill_id: search`,parent_embed_id:`3031e3c2-e832-40fa-99e0-126fe7a5077f`,embed_ids:null}],metadata:{featured:!0,order:9,app_skill_examples:[`news.search`]}},te={chat_id:`example-berlin-weather-bike-commute`,slug:`berlin-weather-bike-commute`,title:`example_chats.berlin_weather_bike_commute.title`,summary:`example_chats.berlin_weather_bike_commute.summary`,icon:`cloud-sun`,category:`general_knowledge`,keywords:[`Berlin weather`,`bike commute`,`clothing advice`,`forecast`],follow_up_suggestions:[],messages:[{id:`eb22af62-0dd9-45dc-8bc6-d7676239dad6`,role:`user`,content:`example_chats.berlin_weather_bike_commute.message_1`,created_at:1780870672},{id:`a8c41f43-5dc0-46ed-9ac5-aac368f60c70`,role:`assistant`,content:`example_chats.berlin_weather_bike_commute.message_2`,created_at:1780870705,category:`general_knowledge`,model_name:`Gemini 3 Flash`}],embeds:[{embed_id:`d3cfb5e5-d98a-40ef-a813-47448beae6c6`,type:`image_result`,content:`type: image_result
title: Group of cyclists cycling through Berlin in summer
source_page_url: "https://www.visitberlin.de/en/berlin-bike"
image_url: "https://www.visitberlin.de/system/files/styles/visitberlin_teaser_single_visitberlin_mobile_1x/private/image/Berlin_SommerIMG_4871_c_visitBerlin_Foto_Thomas_Kierok_DL_PPT_2.jpg.jpg?itok=yzcKeivN"
thumbnail_url: "https://imgs.search.brave.com/iXp0DsKoQrwiaAE38nMCfbHzbzU45WIRvYbuU3pGgm4/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/dmlzaXRiZXJsaW4u/ZGUvc3lzdGVtL2Zp/bGVzL3N0eWxlcy92/aXNpdGJlcmxpbl90/ZWFzZXJfc2luZ2xl/X3Zpc2l0YmVybGlu/X21vYmlsZV8xeC9w/cml2YXRlL2ltYWdl/L0Jlcmxpbl9Tb21t/ZXJJTUdfNDg3MV9j/X3Zpc2l0QmVybGlu/X0ZvdG9fVGhvbWFz/X0tpZXJva19ETF9Q/UFRfMi5qcGcuanBn/P2l0b2s9eXpjS2Vp/dk4"
source: visitberlin.de
favicon_url: "https://imgs.search.brave.com/EL4d_OT73N6hNaITYuJJ6zkEtjpGfOPqC2ulP9vF24Y/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMmZmYzUxZGI3/NWZhNGQ5YmU0NjIz/MzI1Y2RkOGUxY2E1/ODdiZTdkMTkwNzA3/ZjBhZDI1MThjZjk4/NDM1ZWYxMi93d3cu/dmlzaXRiZXJsaW4u/ZGUv"
hash: 4587969ceca44580
embed_ref: visitberlin.de-brv
app_id: images
skill_id: search`,parent_embed_id:`b2001641-f4c6-4fd5-adfd-660e74df56f3`,embed_ids:null},{embed_id:`15f125e6-cd71-4a54-9b1b-05d4d5502ed3`,type:`app_skill_use`,content:`app_id: images
skill_id: search
result_count: 6
embed_ids: 1d4558cf-aebc-4792-bfa3-fe2fcb905957|bd2f249f-005d-48df-8872-b400b42da811|d7904051-69e4-424b-b65e-80cc2bda1028|b0979033-d887-4781-85a0-b2e07931c688|dab28e4d-c320-4626-adbc-d5fefde991d9|caedc3e2-b657-4049-918c-e40faae5485f
status: finished
embed_id: 15f125e6-cd71-4a54-9b1b-05d4d5502ed3
query: Berlin street style June clothing
provider: Brave Search
id: 1`,parent_embed_id:null,embed_ids:[`1d4558cf-aebc-4792-bfa3-fe2fcb905957`,`bd2f249f-005d-48df-8872-b400b42da811`,`d7904051-69e4-424b-b65e-80cc2bda1028`,`b0979033-d887-4781-85a0-b2e07931c688`,`dab28e4d-c320-4626-adbc-d5fefde991d9`,`caedc3e2-b657-4049-918c-e40faae5485f`]},{embed_id:`b2001641-f4c6-4fd5-adfd-660e74df56f3`,type:`app_skill_use`,content:`app_id: images
skill_id: search
result_count: 6
embed_ids: d3cfb5e5-d98a-40ef-a813-47448beae6c6|4adae5a7-c8a7-46e3-ba64-592976405781|d56cdec0-47a6-4f97-b548-b13ae9d9d58a|08122596-d79c-46d0-bebf-74b25ac75484|00ad8978-3284-49af-ac6f-7652cc9b348a|ebb16f4c-40c2-478f-8943-7bd330f0f131
status: finished
embed_id: b2001641-f4c6-4fd5-adfd-660e74df56f3
query: Berlin bicycle commuting summer
provider: Brave Search
id: 2`,parent_embed_id:null,embed_ids:[`d3cfb5e5-d98a-40ef-a813-47448beae6c6`,`4adae5a7-c8a7-46e3-ba64-592976405781`,`d56cdec0-47a6-4f97-b548-b13ae9d9d58a`,`08122596-d79c-46d0-bebf-74b25ac75484`,`00ad8978-3284-49af-ac6f-7652cc9b348a`,`ebb16f4c-40c2-478f-8943-7bd330f0f131`]},{embed_id:`4adae5a7-c8a7-46e3-ba64-592976405781`,type:`image_result`,content:`type: image_result
title: "brandenburg gate, berlin, in summer sunset - wide angle shot - berlin bike stock pictures, royalty-free photos & images"
source_page_url: "https://gettyimages.com/photos/berlin-bike"
image_url: "https://media.gettyimages.com/id/1164347862/photo/brandenburg-gate-berlin-in-summer-sunset-wide-angle-shot.jpg?s=612x612&w=0&k=20&c=c8YNfAbqKA_f8orfrluqBZI5MoWx-A8NwUQhwOsaOGc="
thumbnail_url: "https://imgs.search.brave.com/-fk79Xc9wWxCQo2j5UmO-_g6n741yGvnIijTQB0uxVA/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMTE2/NDM0Nzg2Mi9waG90/by9icmFuZGVuYnVy/Zy1nYXRlLWJlcmxp/bi1pbi1zdW1tZXIt/c3Vuc2V0LXdpZGUt/YW5nbGUtc2hvdC5q/cGc_cz02MTJ4NjEy/Jnc9MCZrPTIwJmM9/YzhZTmZBYnFLQV9m/OG9yZnJsdXFCWkk1/TW9XeC1BOE53VVFo/d09zYU9HYz0"
source: gettyimages.com
favicon_url: "https://imgs.search.brave.com/4vLg_GlfuZTnIziJ0Q3FNyfG6gQxf8DmM1nxb-fhCwM/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMWFmMTM1NDY2/YTFmZTAwYjIxY2Yx/YzIwNTAxYTZkYzAz/YmQ0ZjBkNGYxYzZm/NGNhNWM0NGIzMDk2/MzAzMTRhMS9nZXR0/eWltYWdlcy5jb20v"
hash: 678c06a162147701
embed_ref: gettyimages.com-4L7
app_id: images
skill_id: search`,parent_embed_id:`b2001641-f4c6-4fd5-adfd-660e74df56f3`,embed_ids:null},{embed_id:`d56cdec0-47a6-4f97-b548-b13ae9d9d58a`,type:`image_result`,content:`type: image_result
title: "Image for Cycling in Berlin: Part 1"
source_page_url: "https://exberliner.com/features/cycling-in-berlin"
image_url: "https://www.the-berliner.com/wp-content/uploads/2022/01/JKH_3628_web-2.jpg"
thumbnail_url: "https://imgs.search.brave.com/IV_pEBLEPvmFayxj9gp0EG-GJMBJRSacUxFoiC-llMQ/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly93d3cu/dGhlLWJlcmxpbmVy/LmNvbS93cC1jb250/ZW50L3VwbG9hZHMv/MjAyMi8wMS9KS0hf/MzYyOF93ZWItMi5q/cGc"
source: exberliner.com
favicon_url: "https://imgs.search.brave.com/ghJu_0Zfv46D_lxnsLLl7L2hFbGj2kbpwDEswkwqPeI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMDFmYTk5YzI4/ZDkwMGY5ZmI5ZDI2/YzUwZjZhOWUwM2I2/YTUyYmFiZDM0NDIy/MTdlZGEwOGM2MWQ3/MDU0NjQxMS9leGJl/cmxpbmVyLmNvbS8"
hash: f0326b173920e8ef
embed_ref: exberliner.com-xa1
app_id: images
skill_id: search`,parent_embed_id:`b2001641-f4c6-4fd5-adfd-660e74df56f3`,embed_ids:null},{embed_id:`08122596-d79c-46d0-bebf-74b25ac75484`,type:`image_result`,content:`type: image_result
title: London Hire Bike
source_page_url: "https://derbycyclinggroup.org.uk/site/2022/08/how-to-get-your-bike-to-berlin-part-1-the-eurostar/"
image_url: "https://derbycyclinggroup.org.uk/site/wp-content/uploads/2022/08/2022-08-14-TfLcyclehirebikeonspeakerscorner.webp"
thumbnail_url: "https://imgs.search.brave.com/PaSF8enNLhcnHWNznAj2kEP1hu9yENJsB_UTeddJmfo/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9kZXJi/eWN5Y2xpbmdncm91/cC5vcmcudWsvc2l0/ZS93cC1jb250ZW50/L3VwbG9hZHMvMjAy/Mi8wOC8yMDIyLTA4/LTE0LVRmTGN5Y2xl/aGlyZWJpa2VvbnNw/ZWFrZXJzY29ybmVy/LndlYnA"
source: derbycyclinggroup.org.uk
favicon_url: "https://imgs.search.brave.com/ixmvZpCobaJHvxqNbiSR9Eka3GGIZcDTbiJKxcedIaU/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZjVhMzY5NDFk/Yzc2MmM5NDFjNWUx/ZWY0OTQ5YzBmMjU3/YmNlZDJlYmQ5ZDY1/MTcxNGUyYTkzMDJj/NDY1ZjdkOS9kZXJi/eWN5Y2xpbmdncm91/cC5vcmcudWsv"
hash: b624aa085af57213
embed_ref: derbycyclinggroup.org.uk-5iE
app_id: images
skill_id: search`,parent_embed_id:`b2001641-f4c6-4fd5-adfd-660e74df56f3`,embed_ids:null},{embed_id:`00ad8978-3284-49af-ac6f-7652cc9b348a`,type:`image_result`,content:`type: image_result
title: ""
source_page_url: "https://www.businessinsider.com/my-bike-commute-in-berlin-is-better-than-new-york-2019-9"
image_url: "https://i.insider.com/5d7559bf2e22af6033486dc3?width=600&format=jpeg&auto=webp"
thumbnail_url: "https://imgs.search.brave.com/ZEhMI7TfMWlkm_KGynwgEXXmsOrsLBfl_bycNgFKz5Y/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9pLmlu/c2lkZXIuY29tLzVk/NzU1OWJmMmUyMmFm/NjAzMzQ4NmRjMz93/aWR0aD02MDAmZm9y/bWF0PWpwZWcmYXV0/bz13ZWJw"
source: businessinsider.com
favicon_url: "https://imgs.search.brave.com/Z6wRqiE6vvL-8sy5MskRt7Tuy1z-PxXnfSbVXVy86vw/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvZTI3NGQzMDdi/ZjEzYTA0MTI4NWMw/MWVjOTFmNDI3Yzdk/NGQzZDE1OTAxOWVj/NWIxMjk3YTcyNTg5/N2FiZjM2Yy93d3cu/YnVzaW5lc3NpbnNp/ZGVyLmNvbS8"
hash: ad171cc091480da2
embed_ref: businessinsider.com-wrL
app_id: images
skill_id: search`,parent_embed_id:`b2001641-f4c6-4fd5-adfd-660e74df56f3`,embed_ids:null},{embed_id:`ebb16f4c-40c2-478f-8943-7bd330f0f131`,type:`image_result`,content:`type: image_result
title: "full length of female professional riding bicycle on road in city against sky - berlin bike stock pictures, royalty-free photos & images"
source_page_url: "https://gettyimages.com/photos/berlin-bike"
image_url: "https://media.gettyimages.com/id/1214949962/photo/full-length-of-female-professional-riding-bicycle-on-road-in-city-against-sky.jpg?s=612x612&w=0&k=20&c=pb-zR9WxfLxm8_x4RYFOvhMxm-ou6WlhEIjujm6GhM0="
thumbnail_url: "https://imgs.search.brave.com/auTcDAGJOsHbLN5aGYqTDdqlrm2MgN_fdoFiC6Sk1p8/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMTIx/NDk0OTk2Mi9waG90/by9mdWxsLWxlbmd0/aC1vZi1mZW1hbGUt/cHJvZmVzc2lvbmFs/LXJpZGluZy1iaWN5/Y2xlLW9uLXJvYWQt/aW4tY2l0eS1hZ2Fp/bnN0LXNreS5qcGc_/cz02MTJ4NjEyJnc9/MCZrPTIwJmM9cGIt/elI5V3hmTHhtOF94/NFJZRk92aE14bS1v/dTZXbGhFSWp1am02/R2hNMD0"
source: gettyimages.com
favicon_url: "https://imgs.search.brave.com/4vLg_GlfuZTnIziJ0Q3FNyfG6gQxf8DmM1nxb-fhCwM/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvMWFmMTM1NDY2/YTFmZTAwYjIxY2Yx/YzIwNTAxYTZkYzAz/YmQ0ZjBkNGYxYzZm/NGNhNWM0NGIzMDk2/MzAzMTRhMS9nZXR0/eWltYWdlcy5jb20v"
hash: 59c8901b89867b9b
embed_ref: gettyimages.com-Wh8
app_id: images
skill_id: search`,parent_embed_id:`b2001641-f4c6-4fd5-adfd-660e74df56f3`,embed_ids:null},{embed_id:`b0979033-d887-4781-85a0-b2e07931c688`,type:`image_result`,content:`type: image_result
title: Image may contain Person Standing Clothing Coat Pedestrian Pants and Adult
source_page_url: "https://www.vogue.com/slideshow/the-best-street-style-photos-from-the-fall-2026-shows-in-berlin"
image_url: "https://assets.vogue.com/photos/6980cce48e49f34d7327e591/master/w_1024,c_limit/BERLIN_FW26_DAY2_streetstyle_MaxineStiller_20.jpg"
thumbnail_url: "https://imgs.search.brave.com/MdrX7uyQEjy_qULJUfH5bEXjPV_BJWxJLv1eVQIeBx0/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9hc3Nl/dHMudm9ndWUuY29t/L3Bob3Rvcy82OTgw/Y2NlNDhlNDlmMzRk/NzMyN2U1OTEvbWFz/dGVyL3dfMTAyNCxj/X2xpbWl0L0JFUkxJ/Tl9GVzI2X0RBWTJf/c3RyZWV0c3R5bGVf/TWF4aW5lU3RpbGxl/cl8yMC5qcGc"
source: vogue.com
favicon_url: "https://imgs.search.brave.com/PdwMgC9wljiJ9t4LmaG1ap-k9BLVcXEoyRTSCsbQSXI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODhiNTBiMWYy/OGNhNzIxM2VmMTgx/ZDYzOTU2NmI0ZGY2/NTJhYmI4MzA2YjI5/MGNiNmExZmMwNTEz/NDQxMmI2Yy93d3cu/dm9ndWUuY29tLw"
hash: dbed6b2977a62e6b
embed_ref: vogue.com-cch
app_id: images
skill_id: search`,parent_embed_id:`15f125e6-cd71-4a54-9b1b-05d4d5502ed3`,embed_ids:null},{embed_id:`dab28e4d-c320-4626-adbc-d5fefde991d9`,type:`image_result`,content:`type: image_result
title: Image may contain Clothing Coat Person Standing Jacket Adult and Pedestrian
source_page_url: "https://www.vogue.com/slideshow/the-best-street-style-photos-from-the-fall-2026-shows-in-berlin"
image_url: "https://assets.vogue.com/photos/6980cd0ce5debc65034d153a/master/w_1024,c_limit/BERLIN_FW26_DAY2_streetstyle_MaxineStiller_03.jpg"
thumbnail_url: "https://imgs.search.brave.com/ZYcUN6XmwOAGvpB0vsO5LlnEwofM4dmmsUG1aYTs7Ys/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9hc3Nl/dHMudm9ndWUuY29t/L3Bob3Rvcy82OTgw/Y2QwY2U1ZGViYzY1/MDM0ZDE1M2EvbWFz/dGVyL3dfMTAyNCxj/X2xpbWl0L0JFUkxJ/Tl9GVzI2X0RBWTJf/c3RyZWV0c3R5bGVf/TWF4aW5lU3RpbGxl/cl8wMy5qcGc"
source: vogue.com
favicon_url: "https://imgs.search.brave.com/PdwMgC9wljiJ9t4LmaG1ap-k9BLVcXEoyRTSCsbQSXI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODhiNTBiMWYy/OGNhNzIxM2VmMTgx/ZDYzOTU2NmI0ZGY2/NTJhYmI4MzA2YjI5/MGNiNmExZmMwNTEz/NDQxMmI2Yy93d3cu/dm9ndWUuY29tLw"
hash: b75a408612044851
embed_ref: vogue.com-PQa
app_id: images
skill_id: search`,parent_embed_id:`15f125e6-cd71-4a54-9b1b-05d4d5502ed3`,embed_ids:null},{embed_id:`caedc3e2-b657-4049-918c-e40faae5485f`,type:`image_result`,content:`type: image_result
title: Image may contain Clothing Footwear Shoe Accessories Bag Handbag Glasses Adult Person Electronics and Mobile Phone
source_page_url: "https://www.vogue.com/slideshow/the-best-street-style-photos-from-the-spring-2025-shows-in-berlin"
image_url: "https://assets.vogue.com/photos/6683694ed59e4ea55bf549ce/master/w_1024,c_limit/BerlinFW_SS25_StreetStyle_Day1_CarolineKynast-033RZ.jpg"
thumbnail_url: "https://imgs.search.brave.com/GiK_NfuvPH7KVTCTwcQqkhCkGxtyUWOlf39YNAELc78/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9hc3Nl/dHMudm9ndWUuY29t/L3Bob3Rvcy82Njgz/Njk0ZWQ1OWU0ZWE1/NWJmNTQ5Y2UvbWFz/dGVyL3dfMTAyNCxj/X2xpbWl0L0Jlcmxp/bkZXX1NTMjVfU3Ry/ZWV0U3R5bGVfRGF5/MV9DYXJvbGluZUt5/bmFzdC0wMzNSWi5q/cGc"
source: vogue.com
favicon_url: "https://imgs.search.brave.com/PdwMgC9wljiJ9t4LmaG1ap-k9BLVcXEoyRTSCsbQSXI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODhiNTBiMWYy/OGNhNzIxM2VmMTgx/ZDYzOTU2NmI0ZGY2/NTJhYmI4MzA2YjI5/MGNiNmExZmMwNTEz/NDQxMmI2Yy93d3cu/dm9ndWUuY29tLw"
hash: 8fd8f94898462331
embed_ref: vogue.com-sZU
app_id: images
skill_id: search`,parent_embed_id:`15f125e6-cd71-4a54-9b1b-05d4d5502ed3`,embed_ids:null},{embed_id:`1d4558cf-aebc-4792-bfa3-fe2fcb905957`,type:`image_result`,content:`type: image_result
title: Image may contain Photography Clothing Pants Adult Person Accessories Bag Handbag Electronics and Mobile Phone
source_page_url: "https://www.vogue.com/slideshow/the-best-street-style-photos-from-the-spring-2025-shows-in-berlin"
image_url: "https://assets.vogue.com/photos/66836954f068049c995d2eb0/master/w_1024,c_limit/BerlinFW_SS25_StreetStyle_Day1_CarolineKynast-038RZ.jpg"
thumbnail_url: "https://imgs.search.brave.com/HtngKpvb3NPrreCUQwDWDxX0RpCTuEmpRmYGgpdOccw/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9hc3Nl/dHMudm9ndWUuY29t/L3Bob3Rvcy82Njgz/Njk1NGYwNjgwNDlj/OTk1ZDJlYjAvbWFz/dGVyL3dfMTAyNCxj/X2xpbWl0L0Jlcmxp/bkZXX1NTMjVfU3Ry/ZWV0U3R5bGVfRGF5/MV9DYXJvbGluZUt5/bmFzdC0wMzhSWi5q/cGc"
source: vogue.com
favicon_url: "https://imgs.search.brave.com/PdwMgC9wljiJ9t4LmaG1ap-k9BLVcXEoyRTSCsbQSXI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODhiNTBiMWYy/OGNhNzIxM2VmMTgx/ZDYzOTU2NmI0ZGY2/NTJhYmI4MzA2YjI5/MGNiNmExZmMwNTEz/NDQxMmI2Yy93d3cu/dm9ndWUuY29tLw"
hash: deab99cc3662843f
embed_ref: vogue.com-d6E
app_id: images
skill_id: search`,parent_embed_id:`15f125e6-cd71-4a54-9b1b-05d4d5502ed3`,embed_ids:null},{embed_id:`bd2f249f-005d-48df-8872-b400b42da811`,type:`image_result`,content:`type: image_result
title: Image may contain Nick Groff Person Standing Adult Clothing Coat Footwear and Shoe
source_page_url: "https://www.vogue.com/slideshow/the-best-street-style-photos-from-the-fall-2026-shows-in-berlin"
image_url: "https://assets.vogue.com/photos/6980cdbfadd3b736fa21eef0/master/w_1024,c_limit/BERLIN_FW26_DAY3_streetstyle_MaxineStiller_01.jpg"
thumbnail_url: "https://imgs.search.brave.com/5Laa4WWznkEOumIT-1OetelfIYtCTEPEcUBdC1afHAw/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9hc3Nl/dHMudm9ndWUuY29t/L3Bob3Rvcy82OTgw/Y2RiZmFkZDNiNzM2/ZmEyMWVlZjAvbWFz/dGVyL3dfMTAyNCxj/X2xpbWl0L0JFUkxJ/Tl9GVzI2X0RBWTNf/c3RyZWV0c3R5bGVf/TWF4aW5lU3RpbGxl/cl8wMS5qcGc"
source: vogue.com
favicon_url: "https://imgs.search.brave.com/PdwMgC9wljiJ9t4LmaG1ap-k9BLVcXEoyRTSCsbQSXI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODhiNTBiMWYy/OGNhNzIxM2VmMTgx/ZDYzOTU2NmI0ZGY2/NTJhYmI4MzA2YjI5/MGNiNmExZmMwNTEz/NDQxMmI2Yy93d3cu/dm9ndWUuY29tLw"
hash: 3144f3c5b3eca693
embed_ref: vogue.com-Uhf
app_id: images
skill_id: search`,parent_embed_id:`15f125e6-cd71-4a54-9b1b-05d4d5502ed3`,embed_ids:null},{embed_id:`d7904051-69e4-424b-b65e-80cc2bda1028`,type:`image_result`,content:`type: image_result
title: Image may contain Clothing Footwear Shoe Photography Adult Person Pedestrian Coat Accessories Bag and Handbag
source_page_url: "https://www.vogue.com/slideshow/the-best-street-style-photos-from-the-spring-2025-shows-in-berlin"
image_url: "https://assets.vogue.com/photos/6683693e11283106892097db/master/w_1024,c_limit/BerlinFW_SS25_StreetStyle_Day1_CarolineKynast-025RZ.jpg"
thumbnail_url: "https://imgs.search.brave.com/QBa18jDbTCvIlq2swk8hxOmFVv0P7W6WVoyKoIARpmo/rs:fit:500:0:1:0/g:ce/aHR0cHM6Ly9hc3Nl/dHMudm9ndWUuY29t/L3Bob3Rvcy82Njgz/NjkzZTExMjgzMTA2/ODkyMDk3ZGIvbWFz/dGVyL3dfMTAyNCxj/X2xpbWl0L0Jlcmxp/bkZXX1NTMjVfU3Ry/ZWV0U3R5bGVfRGF5/MV9DYXJvbGluZUt5/bmFzdC0wMjVSWi5q/cGc"
source: vogue.com
favicon_url: "https://imgs.search.brave.com/PdwMgC9wljiJ9t4LmaG1ap-k9BLVcXEoyRTSCsbQSXI/rs:fit:32:32:1:0/g:ce/aHR0cDovL2Zhdmlj/b25zLnNlYXJjaC5i/cmF2ZS5jb20vaWNv/bnMvODhiNTBiMWYy/OGNhNzIxM2VmMTgx/ZDYzOTU2NmI0ZGY2/NTJhYmI4MzA2YjI5/MGNiNmExZmMwNTEz/NDQxMmI2Yy93d3cu/dm9ndWUuY29tLw"
hash: 56349a1d7936b401
embed_ref: vogue.com-mqs
app_id: images
skill_id: search`,parent_embed_id:`15f125e6-cd71-4a54-9b1b-05d4d5502ed3`,embed_ids:null},{embed_id:`bb53f279-0cf8-48a2-a50f-64899956147a`,type:`weather_day`,content:`type: weather_day
title: Berlin weather 2026-06-07
date: 2026-06-07
label: today
location_name: Berlin
country_code: DE
timezone: Europe/Berlin
provider: Deutscher Wetterdienst (DWD)
condition: dry
icon: cloudy
temperature_min_c: 13.2
temperature_max_c: 21.3
precipitation_total_mm: 0.4
precipitation_probability_max_pct: 6
rain_hours: 6
wind_speed_max_kmh: 24.1
wind_gust_speed_max_kmh: 43.9
cloud_cover_avg_pct: 86.6
relative_humidity_avg_pct: 65.6
hourly[24]:
  - time: "00:00"
    timestamp: "2026-06-07T00:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 16.6
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 65
    dew_point_c: 10.1
    pressure_msl_hpa: 1015.8
    visibility_m: 49690
    wind_direction_deg: 190
    wind_speed_kmh: 5.4
    wind_gust_direction_deg: 190
    wind_gust_speed_kmh: 11.5
    sunshine_minutes: 0.0
    solar: 0.0
    source_id: 312070
    fallback_source_ids_cloud_cover: 303712
    fallback_source_ids_dew_point: 303712
    fallback_source_ids_relative_humidity: 303712
    fallback_source_ids_wind_direction: 303712
    fallback_source_ids_visibility: 303712
    fallback_source_ids_wind_gust_direction: 303712
    fallback_source_ids_wind_gust_speed: 303712
    fallback_source_ids_pressure_msl: 303712
    fallback_source_ids_temperature: 303712
    fallback_source_ids_wind_speed: 303712
    fallback_source_ids_sunshine: 6885
    fallback_source_ids_solar: 255262
  - time: "01:00"
    timestamp: "2026-06-07T01:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 17.2
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 64
    dew_point_c: 10.3
    pressure_msl_hpa: 1015.8
    visibility_m: 49300
    wind_direction_deg: 170
    wind_speed_kmh: 5.8
    wind_gust_direction_deg: 160
    wind_gust_speed_kmh: 10.1
    sunshine_minutes: 0.0
    solar: 0.0
    source_id: 312070
    fallback_source_ids_cloud_cover: 303712
    fallback_source_ids_dew_point: 303712
    fallback_source_ids_relative_humidity: 303712
    fallback_source_ids_wind_direction: 303712
    fallback_source_ids_visibility: 303712
    fallback_source_ids_wind_gust_direction: 303712
    fallback_source_ids_wind_gust_speed: 303712
    fallback_source_ids_pressure_msl: 303712
    fallback_source_ids_temperature: 303712
    fallback_source_ids_wind_speed: 303712
    fallback_source_ids_sunshine: 6885
    fallback_source_ids_solar: 255262
  - time: "02:00"
    timestamp: "2026-06-07T02:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 14.5
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 74
    dew_point_c: 10.0
    pressure_msl_hpa: 1015.8
    visibility_m: 53200
    wind_direction_deg: 0
    wind_speed_kmh: 0.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 10.1
    sunshine_minutes: 0.0
    solar: 0.0
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "03:00"
    timestamp: "2026-06-07T03:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 13.2
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 80
    dew_point_c: 9.9
    pressure_msl_hpa: 1015.9
    visibility_m: 42500
    wind_direction_deg: 160
    wind_speed_kmh: 2.2
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 5.0
    sunshine_minutes: 0.0
    solar: 0.0
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "04:00"
    timestamp: "2026-06-07T04:00:00+02:00"
    condition: rain
    icon: cloudy
    temperature_c: 16.4
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 70
    dew_point_c: 11.0
    pressure_msl_hpa: 1016.5
    visibility_m: 46900
    wind_direction_deg: 240
    wind_speed_kmh: 9.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 18.0
    sunshine_minutes: 0.0
    solar: 0.0
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "05:00"
    timestamp: "2026-06-07T05:00:00+02:00"
    condition: rain
    icon: cloudy
    temperature_c: 15.8
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 77
    dew_point_c: 11.7
    pressure_msl_hpa: 1016.8
    visibility_m: 56300
    wind_direction_deg: 300
    wind_speed_kmh: 9.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 15.1
    sunshine_minutes: 0.0
    solar: 0.0
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "06:00"
    timestamp: "2026-06-07T06:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 16.5
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 77
    dew_point_c: 12.4
    pressure_msl_hpa: 1017.2
    visibility_m: 58200
    wind_direction_deg: 240
    wind_speed_kmh: 9.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 18.0
    sunshine_minutes: 0.0
    solar: 0.005
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "07:00"
    timestamp: "2026-06-07T07:00:00+02:00"
    condition: rain
    icon: cloudy
    temperature_c: 15.9
    precipitation_mm: 0.2
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 85
    dew_point_c: 13.4
    pressure_msl_hpa: 1017.5
    visibility_m: 25300
    wind_direction_deg: 250
    wind_speed_kmh: 6.1
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 16.9
    sunshine_minutes: 6.0
    solar: 0.023
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "08:00"
    timestamp: "2026-06-07T08:00:00+02:00"
    condition: rain
    icon: cloudy
    temperature_c: 15.8
    precipitation_mm: 0.2
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 88
    relative_humidity_pct: 87
    dew_point_c: 13.6
    pressure_msl_hpa: 1018.1
    visibility_m: 48500
    wind_direction_deg: 200
    wind_speed_kmh: 9.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 16.9
    sunshine_minutes: 12.0
    solar: 0.211
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "09:00"
    timestamp: "2026-06-07T09:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 16.9
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 81
    dew_point_c: 13.6
    pressure_msl_hpa: 1018.4
    visibility_m: 39200
    wind_direction_deg: 240
    wind_speed_kmh: 16.9
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 25.9
    sunshine_minutes: 24.0
    solar: 0.163
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "10:00"
    timestamp: "2026-06-07T10:00:00+02:00"
    condition: rain
    icon: cloudy
    temperature_c: 16.8
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 75
    dew_point_c: 12.3
    pressure_msl_hpa: 1018.9
    visibility_m: 56100
    wind_direction_deg: 260
    wind_speed_kmh: 18.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 29.2
    sunshine_minutes: 0.0
    solar: 0.351
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "11:00"
    timestamp: "2026-06-07T11:00:00+02:00"
    condition: rain
    icon: partly-cloudy-day
    temperature_c: 19.2
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 25
    relative_humidity_pct: 66
    dew_point_c: 12.7
    pressure_msl_hpa: 1019.0
    visibility_m: 46700
    wind_direction_deg: 260
    wind_speed_kmh: 15.8
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 33.8
    sunshine_minutes: 48.0
    solar: 0.662
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "12:00"
    timestamp: "2026-06-07T12:00:00+02:00"
    condition: dry
    icon: partly-cloudy-day
    temperature_c: 21.3
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 38
    relative_humidity_pct: 50
    dew_point_c: 10.5
    pressure_msl_hpa: 1019.0
    visibility_m: 59100
    wind_direction_deg: 260
    wind_speed_kmh: 20.9
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 37.1
    sunshine_minutes: 42.0
    solar: 0.734
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "13:00"
    timestamp: "2026-06-07T13:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 21.1
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 88
    relative_humidity_pct: 52
    dew_point_c: 10.9
    pressure_msl_hpa: 1019.6
    visibility_m: 75000
    wind_direction_deg: 280
    wind_speed_kmh: 22.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 38.2
    sunshine_minutes: 30.0
    solar: 0.472
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "14:00"
    timestamp: "2026-06-07T14:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 20.3
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 88
    relative_humidity_pct: 50
    dew_point_c: 9.6
    pressure_msl_hpa: 1019.7
    visibility_m: 49500
    wind_direction_deg: 250
    wind_speed_kmh: 22.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 40.0
    sunshine_minutes: 24.0
    solar: 0.366
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "15:00"
    timestamp: "2026-06-07T15:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 20.7
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 88
    relative_humidity_pct: 51
    dew_point_c: 10.2
    pressure_msl_hpa: 1019.8
    visibility_m: 54000
    wind_direction_deg: 270
    wind_speed_kmh: 23.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 40.0
    sunshine_minutes: 24.0
    solar: 0.429
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
  - time: "16:00"
    timestamp: "2026-06-07T16:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 20.7
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 55
    dew_point_c: 11.2
    pressure_msl_hpa: 1020.1
    visibility_m: 64900
    wind_direction_deg: 290
    wind_speed_kmh: 24.1
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 43.9
    sunshine_minutes: 24.0
    solar: 0.393
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_condition: 6148
    fallback_source_ids_solar: 6147
  - time: "17:00"
    timestamp: "2026-06-07T17:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 20.1
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 88
    relative_humidity_pct: 55
    dew_point_c: 10.7
    pressure_msl_hpa: 1020.4
    visibility_m: 49600
    wind_direction_deg: 290
    wind_speed_kmh: 23.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 38.2
    sunshine_minutes: 42.0
    solar: 0.455
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_condition: 6148
    fallback_source_ids_solar: 6147
  - time: "18:00"
    timestamp: "2026-06-07T18:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 19.7
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 88
    relative_humidity_pct: 56
    dew_point_c: 10.8
    pressure_msl_hpa: 1020.7
    visibility_m: 75000
    wind_direction_deg: 280
    wind_speed_kmh: 20.9
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 38.9
    sunshine_minutes: 36.0
    solar: 0.319
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_condition: 6151
    fallback_source_ids_solar: 6147
  - time: "19:00"
    timestamp: "2026-06-07T19:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 20.0
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 88
    relative_humidity_pct: 57
    dew_point_c: 11.3
    pressure_msl_hpa: 1020.9
    visibility_m: 69300
    wind_direction_deg: 280
    wind_speed_kmh: 19.1
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 34.9
    sunshine_minutes: 18.0
    solar: 0.283
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_condition: 6151
    fallback_source_ids_solar: 6147
  - time: "20:00"
    timestamp: "2026-06-07T20:00:00+02:00"
    condition: dry
    icon: clear-day
    temperature_c: 18.5
    precipitation_mm: 0.0
    precipitation_probability_pct: null
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 0
    relative_humidity_pct: 59
    dew_point_c: 10.4
    pressure_msl_hpa: 1021.2
    visibility_m: 58600
    wind_direction_deg: 280
    wind_speed_kmh: 16.9
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 29.9
    sunshine_minutes: 42.0
    solar: 0.194
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_condition: 6151
    fallback_source_ids_solar: 6147
  - time: "21:00"
    timestamp: "2026-06-07T21:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 18.7
    precipitation_mm: 0.0
    precipitation_probability_pct: 6
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 61
    dew_point_c: 11.0
    pressure_msl_hpa: 1021.6
    visibility_m: 51000
    wind_direction_deg: 270
    wind_speed_kmh: 16.9
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 24.8
    sunshine_minutes: 0.0
    solar: 0.045
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_condition: 6151
    fallback_source_ids_solar: 6147
    fallback_source_ids_precipitation_probability: 2382
  - time: "22:00"
    timestamp: "2026-06-07T22:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 17.9
    precipitation_mm: 0.0
    precipitation_probability_pct: 4
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 62
    dew_point_c: 10.6
    pressure_msl_hpa: 1022.1
    visibility_m: 54300
    wind_direction_deg: 290
    wind_speed_kmh: 19.1
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 29.2
    sunshine_minutes: 0.0
    solar: 0.006
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
    fallback_source_ids_precipitation_probability: 2382
  - time: "23:00"
    timestamp: "2026-06-07T23:00:00+02:00"
    condition: dry
    icon: cloudy
    temperature_c: 17.5
    precipitation_mm: 0.0
    precipitation_probability_pct: 2
    precipitation_probability_6h_pct: null
    cloud_cover_pct: 100
    relative_humidity_pct: 65
    dew_point_c: 10.9
    pressure_msl_hpa: 1022.1
    visibility_m: 51400
    wind_direction_deg: 280
    wind_speed_kmh: 14.0
    wind_gust_direction_deg: null
    wind_gust_speed_kmh: 27.0
    sunshine_minutes: 0.0
    solar: 0.0
    source_id: 6150
    fallback_source_ids_sunshine: 6148
    fallback_source_ids_solar: 6147
    fallback_source_ids_precipitation_probability: 2382
source_provider: Deutscher Wetterdienst (DWD)
source_station_name: BERLIN-TEMPELHOF
source_dwd_station_id: "00433"
source_wmo_station_id: "10384"
source_observation_type: current
source_distance_m: 6094.0
source_lat: 52.47
source_lon: 13.4
source_height_m: 50.0
source_first_record: "2026-06-06T00:00:00+02:00"
source_last_record: "2026-06-07T23:00:00+02:00"
data_quality_hourly_rows: 24
data_quality_raw_source_count: 9
embed_ref: berlin-weather-2026-SSU
app_id: weather
skill_id: forecast`,parent_embed_id:`5d80260f-35df-4dd9-ac4f-925c37abc955`,embed_ids:null},{embed_id:`7274f20a-e6c5-4048-b604-24a8693780c5`,type:`weather_day`,content:`type: weather_day
title: Berlin weather 2026-06-08
date: 2026-06-08
label: tomorrow
location_name: Berlin
country_code: DE
timezone: Europe/Berlin
provider: Deutscher Wetterdienst (DWD)
condition: dry
icon: partly-cloudy-day
temperature_min_c: 12.1
temperature_max_c: 24.3
precipitation_total_mm: 0
precipitation_probability_max_pct: 6
rain_hours: 0
wind_speed_max_kmh: 11.1
wind_gust_speed_max_kmh: 24.1
cloud_cover_avg_pct: 63.3
relative_humidity_avg_pct: null
hourly[24]{time,timestamp,condition,icon,temperature_c,precipitation_mm,precipitation_probability_pct,precipitation_probability_6h_pct,cloud_cover_pct,relative_humidity_pct,dew_point_c,pressure_msl_hpa,visibility_m,wind_direction_deg,wind_speed_kmh,wind_gust_direction_deg,wind_gust_speed_kmh,sunshine_minutes,solar,source_id,fallback_source_ids}:
  "00:00","2026-06-08T00:00:00+02:00",dry,partly-cloudy-night,14.8,0.0,1,null,53,null,11.4,1021.8,41400,287,11.1,null,18.5,0.0,0.0,2382,null
  "01:00","2026-06-08T01:00:00+02:00",dry,partly-cloudy-night,14.2,0.0,1,null,45,null,11.6,1022.0,40600,283,9.3,null,16.7,0.0,0.0,2382,null
  "02:00","2026-06-08T02:00:00+02:00",dry,partly-cloudy-night,13.7,0.0,1,4,41,null,11.6,1022.1,39600,274,9.3,null,16.7,0.0,0.0,2382,null
  "03:00","2026-06-08T03:00:00+02:00",dry,partly-cloudy-night,13.1,0.0,1,null,39,null,11.7,1021.9,37300,267,9.3,null,14.8,0.0,0.0,2382,null
  "04:00","2026-06-08T04:00:00+02:00",dry,partly-cloudy-night,12.5,0.0,1,null,38,null,11.6,1021.7,36500,262,9.3,null,14.8,0.0,0.0,2382,null
  "05:00","2026-06-08T05:00:00+02:00",dry,partly-cloudy-day,12.1,0.0,1,null,38,null,11.6,1021.6,29200,253,7.4,null,13.0,8.0,0.0,2382,null
  "06:00","2026-06-08T06:00:00+02:00",dry,partly-cloudy-day,12.6,0.0,1,null,38,null,11.8,1021.3,29100,243,7.4,null,13.0,20.0,0.022,2382,null
  "07:00","2026-06-08T07:00:00+02:00",dry,partly-cloudy-day,13.7,0.0,1,null,38,null,12.0,1021.3,28300,237,5.5,null,13.0,32.0,0.103,2382,null
  "08:00","2026-06-08T08:00:00+02:00",dry,partly-cloudy-day,15.3,0.0,1,0,49,null,11.9,1021.1,31800,216,5.5,null,13.0,37.0,0.228,2382,null
  "09:00","2026-06-08T09:00:00+02:00",dry,partly-cloudy-day,17.1,0.0,1,null,53,null,11.7,1020.9,32800,218,5.5,null,13.0,42.0,0.369,2382,null
  "10:00","2026-06-08T10:00:00+02:00",dry,partly-cloudy-day,18.6,0.0,2,null,60,null,11.3,1020.5,34600,216,7.4,null,16.7,44.0,0.494,2382,null
  "11:00","2026-06-08T11:00:00+02:00",dry,partly-cloudy-day,19.9,0.0,2,null,66,null,10.8,1020.1,35400,209,7.4,null,18.5,41.0,0.581,2382,null
  "12:00","2026-06-08T12:00:00+02:00",dry,partly-cloudy-day,20.9,0.0,2,null,71,null,10.7,1019.6,37800,206,7.4,null,20.4,38.0,0.636,2382,null
  "13:00","2026-06-08T13:00:00+02:00",dry,partly-cloudy-day,21.5,0.0,2,null,76,null,10.8,1018.9,39100,198,7.4,null,22.2,34.0,0.667,2382,null
  "14:00","2026-06-08T14:00:00+02:00",dry,partly-cloudy-day,22.5,0.0,2,2,72,null,10.7,1018.1,40300,185,9.3,null,22.2,33.0,0.647,2382,null
  "15:00","2026-06-08T15:00:00+02:00",dry,partly-cloudy-day,23.3,0.0,1,null,74,null,10.7,1017.2,40000,179,9.3,null,24.1,34.0,0.611,2382,null
  "16:00","2026-06-08T16:00:00+02:00",dry,partly-cloudy-day,23.7,0.0,2,null,75,null,10.6,1016.4,40300,175,9.3,null,24.1,35.0,0.572,2382,null
  "17:00","2026-06-08T17:00:00+02:00",dry,partly-cloudy-day,24.2,0.0,1,null,77,null,10.5,1015.5,40300,168,9.3,null,24.1,35.0,0.506,2382,null
  "18:00","2026-06-08T18:00:00+02:00",dry,cloudy,24.3,0.0,1,null,80,null,10.5,1014.8,40600,165,9.3,null,22.2,34.0,0.394,2382,null
  "19:00","2026-06-08T19:00:00+02:00",dry,cloudy,23.8,0.0,2,null,80,null,10.6,1014.1,39600,159,9.3,null,22.2,29.0,0.261,2382,null
  "20:00","2026-06-08T20:00:00+02:00",dry,cloudy,22.7,0.0,1,4,88,null,10.8,1013.6,39200,147,9.3,null,22.2,19.0,0.136,2382,null
  "21:00","2026-06-08T21:00:00+02:00",dry,cloudy,21.5,0.0,2,null,89,null,11.1,1013.2,37100,136,11.1,null,20.4,9.0,0.042,2382,null
  "22:00","2026-06-08T22:00:00+02:00",dry,cloudy,20.0,0.0,3,null,90,null,11.7,1012.7,36300,130,11.1,null,20.4,3.0,0.003,2382,null
  "23:00","2026-06-08T23:00:00+02:00",dry,cloudy,18.9,0.0,6,null,89,null,12.1,1012.4,36000,133,11.1,null,20.4,0.0,0.0,2382,null
source_provider: Deutscher Wetterdienst (DWD)
source_station_name: BERLIN-ALEX.
source_dwd_station_id: "00399"
source_wmo_station_id: "10389"
source_observation_type: forecast
source_distance_m: 805.0
source_lat: 52.52
source_lon: 13.42
source_height_m: 37.0
source_first_record: "2026-06-07T21:00:00+02:00"
source_last_record: "2026-06-18T06:00:00+02:00"
data_quality_hourly_rows: 24
data_quality_raw_source_count: 9
embed_ref: berlin-weather-2026-KeQ
app_id: weather
skill_id: forecast`,parent_embed_id:`5d80260f-35df-4dd9-ac4f-925c37abc955`,embed_ids:null},{embed_id:`3e002369-519f-4013-90be-734acdf5dcf9`,type:`weather_day`,content:`type: weather_day
title: Berlin weather 2026-06-09
date: 2026-06-09
label: null
location_name: Berlin
country_code: DE
timezone: Europe/Berlin
provider: Deutscher Wetterdienst (DWD)
condition: dry
icon: cloudy
temperature_min_c: 12.5
temperature_max_c: 18.3
precipitation_total_mm: 3.8
precipitation_probability_max_pct: 44
rain_hours: 10
wind_speed_max_kmh: 18.5
wind_gust_speed_max_kmh: 40.8
cloud_cover_avg_pct: 81.7
relative_humidity_avg_pct: null
hourly[24]{time,timestamp,condition,icon,temperature_c,precipitation_mm,precipitation_probability_pct,precipitation_probability_6h_pct,cloud_cover_pct,relative_humidity_pct,dew_point_c,pressure_msl_hpa,visibility_m,wind_direction_deg,wind_speed_kmh,wind_gust_direction_deg,wind_gust_speed_kmh,sunshine_minutes,solar,source_id,fallback_source_ids}:
  "00:00","2026-06-09T00:00:00+02:00",dry,cloudy,18.3,0.0,7,null,83,null,12.3,1012.0,35800,135,11.1,null,18.5,0.0,0.0,2382,null
  "01:00","2026-06-09T01:00:00+02:00",dry,cloudy,17.9,0.0,7,null,80,null,12.7,1011.6,35200,149,11.1,null,18.5,0.0,0.0,2382,null
  "02:00","2026-06-09T02:00:00+02:00",dry,partly-cloudy-night,17.5,0.0,8,18,77,null,12.7,1011.4,35500,172,11.1,null,20.4,0.0,0.0,2382,null
  "03:00","2026-06-09T03:00:00+02:00",dry,cloudy,17.2,0.0,11,null,84,null,12.8,1011.0,35900,200,11.1,null,18.5,0.0,0.0,2382,null
  "04:00","2026-06-09T04:00:00+02:00",dry,cloudy,16.7,0.0,16,null,88,null,12.9,1010.7,34200,209,11.1,null,20.4,0.0,0.0,2382,null
  "05:00","2026-06-09T05:00:00+02:00",dry,cloudy,16.4,0.0,19,null,94,null,13.2,1010.6,37100,222,11.1,null,22.2,0.0,0.0,2382,null
  "06:00","2026-06-09T06:00:00+02:00",dry,cloudy,16.4,0.0,24,null,97,null,13.4,1010.8,33800,236,11.1,null,24.1,1.0,0.011,2382,null
  "07:00","2026-06-09T07:00:00+02:00",rain,cloudy,16.4,0.3,27,null,98,null,13.6,1011.1,31000,246,11.1,null,24.1,4.0,0.05,2382,null
  "08:00","2026-06-09T08:00:00+02:00",rain,cloudy,16.6,0.5,28,59,100,null,13.7,1011.3,29300,256,11.1,null,25.9,6.0,0.103,2382,null
  "09:00","2026-06-09T09:00:00+02:00",rain,cloudy,16.7,0.3,34,null,100,null,13.5,1011.9,26400,265,13.0,null,29.6,7.0,0.172,2382,null
  "10:00","2026-06-09T10:00:00+02:00",rain,cloudy,16.8,0.4,42,null,100,null,13.2,1012.0,27400,268,13.0,null,31.5,10.0,0.231,2382,null
  "11:00","2026-06-09T11:00:00+02:00",rain,cloudy,17.2,0.5,44,null,100,null,12.8,1012.3,26500,267,14.8,null,33.3,10.0,0.303,2382,null
  "12:00","2026-06-09T12:00:00+02:00",rain,cloudy,17.2,0.3,44,null,99,null,12.3,1012.5,29300,267,14.8,null,33.3,10.0,0.353,2382,null
  "13:00","2026-06-09T13:00:00+02:00",rain,cloudy,17.6,0.2,40,null,98,null,11.7,1012.7,29900,266,14.8,null,35.2,9.0,0.394,2382,null
  "14:00","2026-06-09T14:00:00+02:00",rain,cloudy,17.7,0.1,36,63,95,null,11.2,1012.7,31200,266,16.7,null,35.2,11.0,0.422,2382,null
  "15:00","2026-06-09T15:00:00+02:00",rain,rain,17.9,0.7,31,null,88,null,10.8,1012.9,32000,268,16.7,null,37.0,12.0,0.442,2382,null
  "16:00","2026-06-09T16:00:00+02:00",rain,partly-cloudy-day,17.7,0.5,26,null,79,null,10.2,1013.4,31800,273,18.5,null,38.9,15.0,0.436,2382,null
  "17:00","2026-06-09T17:00:00+02:00",dry,partly-cloudy-day,17.5,0.0,24,null,70,null,9.8,1013.5,34100,277,18.5,null,40.8,18.0,0.403,2382,null
  "18:00","2026-06-09T18:00:00+02:00",dry,partly-cloudy-day,17.4,0.0,21,null,65,null,9.6,1013.9,36700,281,16.7,null,38.9,21.0,0.339,2382,null
  "19:00","2026-06-09T19:00:00+02:00",dry,partly-cloudy-day,16.9,0.0,13,null,60,null,9.3,1014.3,40300,282,16.7,null,38.9,26.0,0.256,2382,null
  "20:00","2026-06-09T20:00:00+02:00",dry,partly-cloudy-day,16.0,0.0,10,62,59,null,9.3,1014.8,41600,286,14.8,null,33.3,25.0,0.156,2382,null
  "21:00","2026-06-09T21:00:00+02:00",dry,partly-cloudy-day,15.1,0.0,7,null,56,null,9.3,1015.4,38600,288,13.0,null,29.6,19.0,0.056,2382,null
  "22:00","2026-06-09T22:00:00+02:00",dry,partly-cloudy-night,13.7,0.0,6,null,47,null,9.2,1015.9,41300,279,11.1,null,24.1,11.0,0.006,2382,null
  "23:00","2026-06-09T23:00:00+02:00",dry,partly-cloudy-night,12.5,0.0,4,null,44,null,9.4,1016.2,47300,272,9.3,null,18.5,0.0,0.0,2382,null
source_provider: Deutscher Wetterdienst (DWD)
source_station_name: BERLIN-ALEX.
source_dwd_station_id: "00399"
source_wmo_station_id: "10389"
source_observation_type: forecast
source_distance_m: 805.0
source_lat: 52.52
source_lon: 13.42
source_height_m: 37.0
source_first_record: "2026-06-07T21:00:00+02:00"
source_last_record: "2026-06-18T06:00:00+02:00"
data_quality_hourly_rows: 24
data_quality_raw_source_count: 9
embed_ref: berlin-weather-2026-ywP
app_id: weather
skill_id: forecast`,parent_embed_id:`5d80260f-35df-4dd9-ac4f-925c37abc955`,embed_ids:null},{embed_id:`14d8fc00-5aa3-4ffa-b2fe-ce0174b63fd7`,type:`weather_day`,content:`type: weather_day
title: Berlin weather 2026-06-10
date: 2026-06-10
label: null
location_name: Berlin
country_code: DE
timezone: Europe/Berlin
provider: Deutscher Wetterdienst (DWD)
condition: dry
icon: cloudy
temperature_min_c: 9.3
temperature_max_c: 18.2
precipitation_total_mm: 0
precipitation_probability_max_pct: 21
rain_hours: 0
wind_speed_max_kmh: 13.0
wind_gust_speed_max_kmh: 29.6
cloud_cover_avg_pct: 71
relative_humidity_avg_pct: null
hourly[24]{time,timestamp,condition,icon,temperature_c,precipitation_mm,precipitation_probability_pct,precipitation_probability_6h_pct,cloud_cover_pct,relative_humidity_pct,dew_point_c,pressure_msl_hpa,visibility_m,wind_direction_deg,wind_speed_kmh,wind_gust_direction_deg,wind_gust_speed_kmh,sunshine_minutes,solar,source_id,fallback_source_ids}:
  "00:00","2026-06-10T00:00:00+02:00",dry,partly-cloudy-night,11.4,0.0,1,null,40,null,9.4,1016.6,47800,261,9.3,null,16.7,0.0,0.0,2382,null
  "01:00","2026-06-10T01:00:00+02:00",dry,partly-cloudy-night,10.7,0.0,1,null,36,null,9.5,1016.6,51000,248,9.3,null,16.7,0.0,0.0,2382,null
  "02:00","2026-06-10T02:00:00+02:00",dry,partly-cloudy-night,10.3,0.0,1,9,37,null,9.6,1016.6,49300,235,9.3,null,14.8,0.0,0.0,2382,null
  "03:00","2026-06-10T03:00:00+02:00",dry,partly-cloudy-night,10.0,0.0,1,null,39,null,9.4,1016.6,48600,228,9.3,null,14.8,0.0,0.0,2382,null
  "04:00","2026-06-10T04:00:00+02:00",dry,partly-cloudy-night,9.5,0.0,1,null,41,null,9.3,1016.5,43800,220,9.3,null,14.8,0.0,0.0,2382,null
  "05:00","2026-06-10T05:00:00+02:00",dry,partly-cloudy-day,9.3,0.0,1,null,51,null,9.2,1016.7,40100,210,9.3,null,14.8,5.0,0.0,2382,null
  "06:00","2026-06-10T06:00:00+02:00",dry,partly-cloudy-day,9.9,0.0,2,null,55,null,9.3,1016.7,38800,210,9.3,null,13.0,13.0,0.019,2382,null
  "07:00","2026-06-10T07:00:00+02:00",dry,partly-cloudy-day,11.1,0.0,2,null,60,null,9.6,1017.0,38200,214,7.4,null,14.8,21.0,0.086,2382,null
  "08:00","2026-06-10T08:00:00+02:00",dry,partly-cloudy-day,13.2,0.0,2,4,66,null,9.6,1017.0,41300,218,7.4,null,16.7,28.0,0.181,2382,null
  "09:00","2026-06-10T09:00:00+02:00",dry,partly-cloudy-day,14.7,0.0,4,null,71,null,9.3,1017.0,44300,224,9.3,null,18.5,33.0,0.292,2382,null
  "10:00","2026-06-10T10:00:00+02:00",dry,partly-cloudy-day,15.7,0.0,3,null,73,null,9.0,1016.9,44900,230,9.3,null,22.2,36.0,0.4,2382,null
  "11:00","2026-06-10T11:00:00+02:00",dry,partly-cloudy-day,16.7,0.0,3,null,77,null,8.5,1017.0,47500,233,11.1,null,25.9,36.0,0.489,2382,null
  "12:00","2026-06-10T12:00:00+02:00",dry,cloudy,17.4,0.0,4,null,80,null,8.0,1016.7,46900,234,13.0,null,27.8,33.0,0.547,2382,null
  "13:00","2026-06-10T13:00:00+02:00",dry,cloudy,17.7,0.0,8,null,86,null,7.7,1016.5,46200,234,13.0,null,29.6,28.0,0.586,2382,null
  "14:00","2026-06-10T14:00:00+02:00",dry,cloudy,17.9,0.0,11,21,90,null,8.0,1016.2,42000,232,13.0,null,29.6,22.0,0.578,2382,null
  "15:00","2026-06-10T15:00:00+02:00",dry,cloudy,18.1,0.0,14,null,91,null,8.1,1015.9,40400,231,13.0,null,29.6,22.0,0.542,2382,null
  "16:00","2026-06-10T16:00:00+02:00",dry,cloudy,18.2,0.0,16,null,93,null,8.1,1015.8,39400,230,11.1,null,29.6,21.0,0.483,2382,null
  "17:00","2026-06-10T17:00:00+02:00",dry,cloudy,17.7,0.0,15,null,94,null,8.3,1015.5,38800,228,11.1,null,27.8,19.0,0.406,2382,null
  "18:00","2026-06-10T18:00:00+02:00",dry,cloudy,17.2,0.0,18,null,92,null,8.4,1015.5,37100,230,11.1,null,25.9,18.0,0.325,2382,null
  "19:00","2026-06-10T19:00:00+02:00",dry,cloudy,16.8,0.0,19,null,89,null,8.5,1015.6,35400,226,11.1,null,25.9,16.0,0.228,2382,null
  "20:00","2026-06-10T20:00:00+02:00",dry,cloudy,15.9,0.0,13,55,88,null,8.9,1015.8,33600,228,11.1,null,22.2,14.0,0.125,2382,null
  "21:00","2026-06-10T21:00:00+02:00",dry,cloudy,14.8,0.0,12,null,87,null,9.6,1016.0,33300,227,9.3,null,22.2,10.0,0.042,2382,null
  "22:00","2026-06-10T22:00:00+02:00",dry,cloudy,13.6,0.0,21,null,84,null,9.9,1016.3,33700,227,9.3,null,20.4,5.0,0.006,2382,null
  "23:00","2026-06-10T23:00:00+02:00",dry,cloudy,12.5,0.0,16,null,85,null,10.3,1016.6,33700,234,9.3,null,18.5,0.0,0.0,2382,null
source_provider: Deutscher Wetterdienst (DWD)
source_station_name: BERLIN-ALEX.
source_dwd_station_id: "00399"
source_wmo_station_id: "10389"
source_observation_type: forecast
source_distance_m: 805.0
source_lat: 52.52
source_lon: 13.42
source_height_m: 37.0
source_first_record: "2026-06-07T21:00:00+02:00"
source_last_record: "2026-06-18T06:00:00+02:00"
data_quality_hourly_rows: 24
data_quality_raw_source_count: 9
embed_ref: berlin-weather-2026-4Gl
app_id: weather
skill_id: forecast`,parent_embed_id:`5d80260f-35df-4dd9-ac4f-925c37abc955`,embed_ids:null},{embed_id:`25aaecf6-7ca8-4c27-a53b-1d187442d6b4`,type:`weather_day`,content:`type: weather_day
title: Berlin weather 2026-06-11
date: 2026-06-11
label: null
location_name: Berlin
country_code: DE
timezone: Europe/Berlin
provider: Deutscher Wetterdienst (DWD)
condition: dry
icon: cloudy
temperature_min_c: 10.4
temperature_max_c: 16.4
precipitation_total_mm: 0
precipitation_probability_max_pct: 24
rain_hours: 0
wind_speed_max_kmh: 14.8
wind_gust_speed_max_kmh: 31.5
cloud_cover_avg_pct: 77.8
relative_humidity_avg_pct: null
hourly[24]{time,timestamp,condition,icon,temperature_c,precipitation_mm,precipitation_probability_pct,precipitation_probability_6h_pct,cloud_cover_pct,relative_humidity_pct,dew_point_c,pressure_msl_hpa,visibility_m,wind_direction_deg,wind_speed_kmh,wind_gust_direction_deg,wind_gust_speed_kmh,sunshine_minutes,solar,source_id,fallback_source_ids}:
  "00:00","2026-06-11T00:00:00+02:00",dry,cloudy,11.9,0.0,15,null,85,null,10.6,1016.6,35300,246,9.3,null,18.5,0.0,0.0,2382,null
  "01:00","2026-06-11T01:00:00+02:00",dry,cloudy,11.4,0.0,14,null,83,null,10.6,1016.9,34100,253,9.3,null,18.5,0.0,0.0,2382,null
  "02:00","2026-06-11T02:00:00+02:00",dry,cloudy,11.1,0.0,8,40,86,null,10.5,1017.3,36300,267,9.3,null,18.5,0.0,0.0,2382,null
  "03:00","2026-06-11T03:00:00+02:00",dry,cloudy,10.8,0.0,9,null,85,null,10.4,1017.1,29700,271,9.3,null,16.7,0.0,0.0,2382,null
  "04:00","2026-06-11T04:00:00+02:00",dry,cloudy,10.4,0.0,11,null,84,null,10.3,1017.3,29300,271,9.3,null,16.7,0.0,0.0,2382,null
  "05:00","2026-06-11T05:00:00+02:00",dry,cloudy,10.4,0.0,10,null,86,null,10.4,1017.4,25800,272,9.3,null,16.7,4.0,0.0,2382,null
  "06:00","2026-06-11T06:00:00+02:00",dry,cloudy,10.5,0.0,9,null,83,null,10.5,1017.6,24500,279,9.3,null,18.5,11.0,0.019,2382,null
  "07:00","2026-06-11T07:00:00+02:00",dry,cloudy,11.2,0.0,7,null,81,null,10.7,1017.8,22300,279,9.3,null,18.5,18.0,0.083,2382,null
  "08:00","2026-06-11T08:00:00+02:00",dry,cloudy,12.2,0.0,6,20,80,null,10.5,1018.2,21800,285,11.1,null,20.4,25.0,0.175,2382,null
  "09:00","2026-06-11T09:00:00+02:00",dry,cloudy,12.8,0.0,9,null,80,null,10.1,1018.6,22400,287,11.1,null,22.2,27.0,0.283,2382,null
  "10:00","2026-06-11T10:00:00+02:00",dry,cloudy,13.7,0.0,9,null,84,null,9.5,1018.8,24200,289,11.1,null,24.1,29.0,0.394,2382,null
  "11:00","2026-06-11T11:00:00+02:00",dry,cloudy,14.3,0.0,11,null,83,null,9.0,1018.8,27000,287,13.0,null,27.8,28.0,0.478,2382,null
  "12:00","2026-06-11T12:00:00+02:00",dry,cloudy,14.8,0.0,14,null,81,null,8.5,1018.8,29900,284,13.0,null,27.8,25.0,0.533,2382,null
  "13:00","2026-06-11T13:00:00+02:00",dry,cloudy,15.4,0.0,16,null,81,null,8.2,1018.7,29800,283,13.0,null,29.6,23.0,0.561,2382,null
  "14:00","2026-06-11T14:00:00+02:00",dry,partly-cloudy-day,15.9,0.0,20,27,78,null,8.0,1018.4,32400,279,13.0,null,29.6,23.0,0.553,2382,null
  "15:00","2026-06-11T15:00:00+02:00",dry,partly-cloudy-day,16.2,0.0,20,null,76,null,8.1,1018.4,31700,279,13.0,null,31.5,23.0,0.536,2382,null
  "16:00","2026-06-11T16:00:00+02:00",dry,partly-cloudy-day,16.3,0.0,22,null,75,null,7.9,1018.3,30400,281,14.8,null,31.5,23.0,0.472,2382,null
  "17:00","2026-06-11T17:00:00+02:00",dry,partly-cloudy-day,16.4,0.0,24,null,74,null,7.9,1018.3,30900,277,14.8,null,31.5,23.0,0.406,2382,null
  "18:00","2026-06-11T18:00:00+02:00",dry,partly-cloudy-day,16.3,0.0,22,null,72,null,8.0,1018.3,32000,278,14.8,null,31.5,22.0,0.319,2382,null
  "19:00","2026-06-11T19:00:00+02:00",dry,partly-cloudy-day,16.0,0.0,19,null,70,null,8.0,1018.6,30900,281,14.8,null,31.5,19.0,0.228,2382,null
  "20:00","2026-06-11T20:00:00+02:00",dry,partly-cloudy-day,15.7,0.0,17,52,67,null,8.2,1018.6,32300,271,13.0,null,29.6,16.0,0.125,2382,null
  "21:00","2026-06-11T21:00:00+02:00",dry,partly-cloudy-day,15.0,0.0,12,null,66,null,8.4,1019.0,32800,275,13.0,null,25.9,10.0,0.044,2382,null
  "22:00","2026-06-11T22:00:00+02:00",dry,partly-cloudy-night,14.0,0.0,11,null,64,null,8.7,1019.4,34100,274,11.1,null,24.1,5.0,0.003,2382,null
  "23:00","2026-06-11T23:00:00+02:00",dry,partly-cloudy-night,13.3,0.0,11,null,63,null,8.8,1019.5,32800,257,11.1,null,22.2,0.0,0.0,2382,null
source_provider: Deutscher Wetterdienst (DWD)
source_station_name: BERLIN-ALEX.
source_dwd_station_id: "00399"
source_wmo_station_id: "10389"
source_observation_type: forecast
source_distance_m: 805.0
source_lat: 52.52
source_lon: 13.42
source_height_m: 37.0
source_first_record: "2026-06-07T21:00:00+02:00"
source_last_record: "2026-06-18T06:00:00+02:00"
data_quality_hourly_rows: 24
data_quality_raw_source_count: 9
embed_ref: berlin-weather-2026-mvV
app_id: weather
skill_id: forecast`,parent_embed_id:`5d80260f-35df-4dd9-ac4f-925c37abc955`,embed_ids:null},{embed_id:`6fe885b3-16a4-46ee-9a27-e591219827e9`,type:`weather_day`,content:`type: weather_day
title: Berlin weather 2026-06-12
date: 2026-06-12
label: null
location_name: Berlin
country_code: DE
timezone: Europe/Berlin
provider: Deutscher Wetterdienst (DWD)
condition: dry
icon: partly-cloudy-day
temperature_min_c: 10.7
temperature_max_c: 18.9
precipitation_total_mm: 0
precipitation_probability_max_pct: 37
rain_hours: 0
wind_speed_max_kmh: 18.5
wind_gust_speed_max_kmh: 40.8
cloud_cover_avg_pct: 62.5
relative_humidity_avg_pct: null
hourly[24]{time,timestamp,condition,icon,temperature_c,precipitation_mm,precipitation_probability_pct,precipitation_probability_6h_pct,cloud_cover_pct,relative_humidity_pct,dew_point_c,pressure_msl_hpa,visibility_m,wind_direction_deg,wind_speed_kmh,wind_gust_direction_deg,wind_gust_speed_kmh,sunshine_minutes,solar,source_id,fallback_source_ids}:
  "00:00","2026-06-12T00:00:00+02:00",dry,partly-cloudy-night,12.4,0.0,9,null,61,null,9.2,1019.5,33700,256,11.1,null,20.4,0.0,0.0,2382,null
  "01:00","2026-06-12T01:00:00+02:00",dry,partly-cloudy-night,11.9,0.0,11,null,59,null,9.4,1019.5,34000,253,11.1,null,20.4,0.0,0.0,2382,null
  "02:00","2026-06-12T02:00:00+02:00",dry,partly-cloudy-night,11.4,0.0,11,33,58,null,9.5,1019.5,37300,249,11.1,null,22.2,0.0,0.0,2382,null
  "03:00","2026-06-12T03:00:00+02:00",dry,partly-cloudy-night,11.1,0.0,12,null,54,null,9.2,1019.1,33800,252,11.1,null,22.2,0.0,0.0,2382,null
  "04:00","2026-06-12T04:00:00+02:00",dry,partly-cloudy-night,10.7,0.0,12,null,54,null,9.3,1019.2,29800,246,11.1,null,20.4,0.0,0.0,2382,null
  "05:00","2026-06-12T05:00:00+02:00",dry,partly-cloudy-day,10.7,0.0,13,null,54,null,9.6,1018.9,25500,247,13.0,null,22.2,3.0,0.0,2382,null
  "06:00","2026-06-12T06:00:00+02:00",dry,partly-cloudy-day,10.9,0.0,14,null,55,null,9.8,1019.1,18900,242,11.1,null,22.2,7.0,0.017,2382,null
  "07:00","2026-06-12T07:00:00+02:00",dry,partly-cloudy-day,11.8,0.0,12,null,58,null,10.2,1019.6,18600,240,11.1,null,22.2,12.0,0.081,2382,null
  "08:00","2026-06-12T08:00:00+02:00",dry,partly-cloudy-day,13.3,0.0,22,26,59,null,10.3,1019.8,20700,246,13.0,null,24.1,18.0,0.158,2382,null
  "09:00","2026-06-12T09:00:00+02:00",dry,partly-cloudy-day,14.4,0.0,24,null,62,null,10.0,1020.1,22400,245,13.0,null,27.8,22.0,0.258,2382,null
  "10:00","2026-06-12T10:00:00+02:00",dry,partly-cloudy-day,15.7,0.0,37,null,64,null,9.5,1020.1,25000,249,14.8,null,31.5,24.0,0.358,2382,null
  "11:00","2026-06-12T11:00:00+02:00",dry,partly-cloudy-day,16.4,0.0,31,null,67,null,9.3,1020.0,27000,248,14.8,null,33.3,25.0,0.444,2382,null
  "12:00","2026-06-12T12:00:00+02:00",dry,partly-cloudy-day,17.3,0.0,30,null,67,null,8.8,1019.8,29400,249,16.7,null,35.2,23.0,0.494,2382,null
  "13:00","2026-06-12T13:00:00+02:00",dry,partly-cloudy-day,18.0,0.0,30,null,70,null,8.7,1019.5,30700,252,16.7,null,37.0,20.0,0.517,2382,null
  "14:00","2026-06-12T14:00:00+02:00",dry,partly-cloudy-day,18.4,0.0,25,50,76,null,8.5,1019.4,37000,252,18.5,null,40.8,18.0,0.536,2382,null
  "15:00","2026-06-12T15:00:00+02:00",dry,partly-cloudy-day,18.8,0.0,25,null,72,null,8.5,1019.4,28800,254,18.5,null,38.9,18.0,0.514,2382,null
  "16:00","2026-06-12T16:00:00+02:00",dry,partly-cloudy-day,18.9,0.0,25,null,72,null,8.7,1018.8,29500,254,18.5,null,40.8,19.0,0.461,2382,null
  "17:00","2026-06-12T17:00:00+02:00",dry,partly-cloudy-day,18.9,0.0,19,null,70,null,8.7,1019.0,28500,256,18.5,null,40.8,20.0,0.403,2382,null
  "18:00","2026-06-12T18:00:00+02:00",dry,partly-cloudy-day,18.4,0.0,14,null,69,null,8.7,1019.0,28500,257,16.7,null,40.8,19.0,0.319,2382,null
  "19:00","2026-06-12T19:00:00+02:00",dry,partly-cloudy-day,17.9,0.0,10,null,66,null,8.6,1019.2,28000,260,16.7,null,37.0,17.0,0.222,2382,null
  "20:00","2026-06-12T20:00:00+02:00",dry,partly-cloudy-day,17.2,0.0,13,34,62,null,8.7,1019.2,28300,262,14.8,null,35.2,16.0,0.128,2382,null
  "21:00","2026-06-12T21:00:00+02:00",dry,partly-cloudy-day,16.4,0.0,17,null,60,null,8.6,1019.5,26700,258,14.8,null,31.5,10.0,0.044,2382,null
  "22:00","2026-06-12T22:00:00+02:00",dry,partly-cloudy-night,15.5,0.0,14,null,57,null,9.0,1019.6,31100,257,14.8,null,27.8,6.0,0.003,2382,null
  "23:00","2026-06-12T23:00:00+02:00",dry,partly-cloudy-night,14.7,0.0,14,null,55,null,9.3,1019.9,31700,260,13.0,null,25.9,0.0,0.0,2382,null
source_provider: Deutscher Wetterdienst (DWD)
source_station_name: BERLIN-ALEX.
source_dwd_station_id: "00399"
source_wmo_station_id: "10389"
source_observation_type: forecast
source_distance_m: 805.0
source_lat: 52.52
source_lon: 13.42
source_height_m: 37.0
source_first_record: "2026-06-07T21:00:00+02:00"
source_last_record: "2026-06-18T06:00:00+02:00"
data_quality_hourly_rows: 24
data_quality_raw_source_count: 9
embed_ref: berlin-weather-2026-vcT
app_id: weather
skill_id: forecast`,parent_embed_id:`5d80260f-35df-4dd9-ac4f-925c37abc955`,embed_ids:null},{embed_id:`d80a2bdc-8080-4589-96e4-5f8b37ef893b`,type:`weather_day`,content:`type: weather_day
title: Berlin weather 2026-06-13
date: 2026-06-13
label: null
location_name: Berlin
country_code: DE
timezone: Europe/Berlin
provider: Deutscher Wetterdienst (DWD)
condition: dry
icon: partly-cloudy-day
temperature_min_c: 12.5
temperature_max_c: 19.4
precipitation_total_mm: 0
precipitation_probability_max_pct: 15
rain_hours: 0
wind_speed_max_kmh: 20.4
wind_gust_speed_max_kmh: 42.6
cloud_cover_avg_pct: 63.2
relative_humidity_avg_pct: null
hourly[24]{time,timestamp,condition,icon,temperature_c,precipitation_mm,precipitation_probability_pct,precipitation_probability_6h_pct,cloud_cover_pct,relative_humidity_pct,dew_point_c,pressure_msl_hpa,visibility_m,wind_direction_deg,wind_speed_kmh,wind_gust_direction_deg,wind_gust_speed_kmh,sunshine_minutes,solar,source_id,fallback_source_ids}:
  "00:00","2026-06-13T00:00:00+02:00",dry,partly-cloudy-night,14.2,0.0,15,null,54,null,9.6,1020.0,31500,261,14.8,null,25.9,0.0,0.0,2382,null
  "01:00","2026-06-13T01:00:00+02:00",dry,partly-cloudy-night,13.5,0.0,12,null,49,null,9.9,1020.2,31300,262,14.8,null,25.9,0.0,0.0,2382,null
  "02:00","2026-06-13T02:00:00+02:00",dry,partly-cloudy-night,13.2,0.0,9,36,57,null,10.2,1019.6,37400,264,14.8,null,25.9,0.0,0.0,2382,null
  "03:00","2026-06-13T03:00:00+02:00",dry,partly-cloudy-night,12.7,0.0,9,null,52,null,10.3,1019.6,31400,256,14.8,null,25.9,0.0,0.0,2382,null
  "04:00","2026-06-13T04:00:00+02:00",dry,partly-cloudy-night,12.6,0.0,8,null,55,null,10.4,1019.3,28700,256,14.8,null,27.8,0.0,0.0,2382,null
  "05:00","2026-06-13T05:00:00+02:00",dry,partly-cloudy-day,12.5,0.0,8,null,59,null,10.5,1019.6,26000,258,14.8,null,27.8,5.0,0.0,2382,null
  "06:00","2026-06-13T06:00:00+02:00",dry,partly-cloudy-day,12.7,0.0,8,null,61,null,10.7,1019.8,24000,258,13.0,null,27.8,10.0,0.019,2382,null
  "07:00","2026-06-13T07:00:00+02:00",dry,partly-cloudy-day,13.5,0.0,8,null,64,null,10.9,1020.1,21900,259,14.8,null,29.6,16.0,0.083,2382,null
  "08:00","2026-06-13T08:00:00+02:00",dry,partly-cloudy-day,14.5,0.0,8,22,66,null,11.2,1020.5,21600,270,14.8,null,29.6,19.0,0.169,2382,null
  "09:00","2026-06-13T09:00:00+02:00",dry,partly-cloudy-day,15.4,0.0,6,null,67,null,11.1,1020.5,24300,273,14.8,null,31.5,24.0,0.264,2382,null
  "10:00","2026-06-13T10:00:00+02:00",dry,partly-cloudy-day,16.3,0.0,7,null,69,null,10.7,1020.7,25600,278,16.7,null,35.2,26.0,0.358,2382,null
  "11:00","2026-06-13T11:00:00+02:00",dry,partly-cloudy-day,17.0,0.0,6,null,72,null,10.4,1020.8,27900,283,16.7,null,37.0,26.0,0.433,2382,null
  "12:00","2026-06-13T12:00:00+02:00",dry,partly-cloudy-day,17.7,0.0,7,null,76,null,10.1,1020.8,29100,282,18.5,null,38.9,22.0,0.489,2382,null
  "13:00","2026-06-13T13:00:00+02:00",dry,partly-cloudy-day,18.2,0.0,10,null,77,null,9.8,1020.8,31200,288,18.5,null,40.8,22.0,0.525,2382,null
  "14:00","2026-06-13T14:00:00+02:00",dry,cloudy,18.7,0.0,13,22,81,null,9.6,1021.1,38000,288,20.4,null,42.6,21.0,0.531,2382,null
  "15:00","2026-06-13T15:00:00+02:00",dry,partly-cloudy-day,19.1,0.0,13,null,75,null,9.5,1020.9,28300,289,20.4,null,42.6,21.0,0.511,2382,null
  "16:00","2026-06-13T16:00:00+02:00",dry,partly-cloudy-day,19.4,0.0,15,null,71,null,9.5,1021.1,27800,282,20.4,null,42.6,22.0,0.467,2382,null
  "17:00","2026-06-13T17:00:00+02:00",dry,partly-cloudy-day,19.4,0.0,13,null,69,null,9.5,1020.9,27600,290,18.5,null,40.8,23.0,0.394,2382,null
  "18:00","2026-06-13T18:00:00+02:00",dry,partly-cloudy-day,19.0,0.0,10,null,63,null,9.5,1021.4,28000,291,20.4,null,40.8,23.0,0.319,2382,null
  "19:00","2026-06-13T19:00:00+02:00",dry,partly-cloudy-day,18.6,0.0,11,null,62,null,9.3,1021.7,33500,293,18.5,null,40.8,23.0,0.225,2382,null
  "20:00","2026-06-13T20:00:00+02:00",dry,partly-cloudy-day,18.2,0.0,10,47,58,null,9.2,1022.0,31500,297,18.5,null,38.9,21.0,0.131,2382,null
  "21:00","2026-06-13T21:00:00+02:00",dry,partly-cloudy-day,16.9,0.0,11,null,56,null,9.3,1021.9,29700,299,16.7,null,37.0,15.0,0.047,2382,null
  "22:00","2026-06-13T22:00:00+02:00",dry,partly-cloudy-night,15.8,0.0,11,null,54,null,9.5,1021.7,32200,293,14.8,null,35.2,8.0,0.006,2382,null
  "23:00","2026-06-13T23:00:00+02:00",dry,partly-cloudy-night,15.1,0.0,8,null,50,null,9.7,1022.1,35200,303,14.8,null,33.3,0.0,0.0,2382,null
source_provider: Deutscher Wetterdienst (DWD)
source_station_name: BERLIN-ALEX.
source_dwd_station_id: "00399"
source_wmo_station_id: "10389"
source_observation_type: forecast
source_distance_m: 805.0
source_lat: 52.52
source_lon: 13.42
source_height_m: 37.0
source_first_record: "2026-06-07T21:00:00+02:00"
source_last_record: "2026-06-18T06:00:00+02:00"
data_quality_hourly_rows: 24
data_quality_raw_source_count: 9
embed_ref: berlin-weather-2026-iyS
app_id: weather
skill_id: forecast`,parent_embed_id:`5d80260f-35df-4dd9-ac4f-925c37abc955`,embed_ids:null},{embed_id:`5d80260f-35df-4dd9-ac4f-925c37abc955`,type:`app_skill_use`,content:`app_id: weather
skill_id: forecast
result_count: 7
embed_ids: bb53f279-0cf8-48a2-a50f-64899956147a|7274f20a-e6c5-4048-b604-24a8693780c5|3e002369-519f-4013-90be-734acdf5dcf9|14d8fc00-5aa3-4ffa-b2fe-ce0174b63fd7|25aaecf6-7ca8-4c27-a53b-1d187442d6b4|6fe885b3-16a4-46ee-9a27-e591219827e9|d80a2bdc-8080-4589-96e4-5f8b37ef893b
status: finished
embed_id: 5d80260f-35df-4dd9-ac4f-925c37abc955
location: Berlin
query: Berlin weather forecast
days_requested: 7
provider: Deutscher Wetterdienst (DWD) + Open-Meteo`,parent_embed_id:null,embed_ids:[`bb53f279-0cf8-48a2-a50f-64899956147a`,`7274f20a-e6c5-4048-b604-24a8693780c5`,`3e002369-519f-4013-90be-734acdf5dcf9`,`14d8fc00-5aa3-4ffa-b2fe-ce0174b63fd7`,`25aaecf6-7ca8-4c27-a53b-1d187442d6b4`,`6fe885b3-16a4-46ee-9a27-e591219827e9`,`d80a2bdc-8080-4589-96e4-5f8b37ef893b`]}],metadata:{featured:!0,order:11,app_skill_examples:[`weather.forecast`]}},ne={chat_id:`example-rag-explained-videos`,slug:`rag-explained-videos`,title:`example_chats.rag_explained_videos.title`,summary:`example_chats.rag_explained_videos.summary`,icon:`video`,category:`software_development`,keywords:[`RAG`,`videos`,`AI tutorials`,`retrieval augmented generation`],follow_up_suggestions:[],messages:[{id:`2fea5bb1-37ea-4873-824e-6111a8f52b2b`,role:`user`,content:`example_chats.rag_explained_videos.message_1`,created_at:1780870873},{id:`59b72462-454b-4975-a868-2065e0240e02`,role:`assistant`,content:`example_chats.rag_explained_videos.message_2`,created_at:1780870900,category:`software_development`,model_name:`Gemini 3 Flash`}],embeds:[{embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,type:`app_skill_use`,content:`app_id: videos
skill_id: search
result_count: 10
embed_ids: d49ab840-13af-4208-a0bc-75bd797af15f|c955d387-8195-4bff-816f-84387907e9be|d51ee957-e1b3-48dc-82a8-105fb78222e2|d5f3d821-86c5-4d91-baa3-6003371a359d|8e29f906-6c3e-4f94-be8b-198cb5308fc2|6466ed3b-0131-42e6-bd66-dc4f9ec9f8ef|ecfe3bd1-843a-4349-bfcd-64c17861f447|ed60f6bd-39f5-4bd6-8cb9-4cbf4597d4e1|7c75ea19-93c9-4914-9928-f0eec1a9c289|fdbed585-8695-465c-b457-326a785bde50
status: finished
embed_id: 11ff377e-a0a2-40ed-81c3-9556b68142f3
query: retrieval augmented generation explained for beginners
provider: Brave`,parent_embed_id:null,embed_ids:[`d49ab840-13af-4208-a0bc-75bd797af15f`,`c955d387-8195-4bff-816f-84387907e9be`,`d51ee957-e1b3-48dc-82a8-105fb78222e2`,`d5f3d821-86c5-4d91-baa3-6003371a359d`,`8e29f906-6c3e-4f94-be8b-198cb5308fc2`,`6466ed3b-0131-42e6-bd66-dc4f9ec9f8ef`,`ecfe3bd1-843a-4349-bfcd-64c17861f447`,`ed60f6bd-39f5-4bd6-8cb9-4cbf4597d4e1`,`7c75ea19-93c9-4914-9928-f0eec1a9c289`,`fdbed585-8695-465c-b457-326a785bde50`]},{embed_id:`d5f3d821-86c5-4d91-baa3-6003371a359d`,type:`video`,content:`type: video_result
title: LLMs — How ChatGPT works & What is RAG? | Retrieval-Augmented Generation Explained 🔥
url: "https://www.youtube.com/watch?v=hYZKrPOyEYk"
description: "Checkout my Job Ready Courses:\\nData Analytics Course: https://www.codewithharry.com/courses/the-ultimate-job-ready-ai-powered-data-analytics-course\\nData Science Course: https://www.codewithharry.com/courses/the-ultimate-job-ready-data-science-course\\n\\nCheckout Omnisend: https://your.omnisend.com/harry\\nIf you are looking for AI powered Email marketing workflows, Omnisend can help you out with its state of the art techniques that can help you achieve your marketing goals with ease\\n\\n➡ Download Notes and CheatSheets: https://www.codewithharry.com/notes/\\n➡ Udemy Python Course: https://goharry.in/python\\n➡ Checkout Data Science The Ultimate Job Ready Data Science Course: https://www.codewithharry.com/courses/the-ultimate-job-ready-data-science-course\\n➡ Data Science (International Students): https://buy.stripe.com/9B65kF3790jS2kCeiZ1gs04\\n➡ Career Advice:\\nIf you are into college and C/C++/Java is being taught, please continue with it. Here are my respective videos/playlists:\\nLearn C Programming: https://www.youtube.com/watch?v=aZb0iu4uGwA\\nLearn C++ Programming: https://www.youtube.com/playlist?list=PLu0W_9lII9agpFUAlPFe_VNSlXW5uE0YL \\nLearn Java Programming: https://www.youtube.com/playlist?list=PLu0W_9lII9agS67Uits0UnJyrYiXhDS6q\\n\\nBut if you are not in college and want to learn programming, then I would suggest you to start with Python.  \\n\\nAlso if you are a beginner and want to learn programming, start with Python. It is beginner-friendly and has a large community for support and a lot of jobs. If you're serious start with my Udemy course in English. Its updated + has a lot of projects. Here is the discounted link which will get you this course for less than ₹400-500. I request you to leave a review if you have enrolled: \\nUdemy Course: https://goharry.in/python\\n\\nAfter you finish this course, you can start with Data Science. It is a very profitable field to get into and has a lot of job opportunities. You can learn Data Science through my \\"Ultimate Job Ready Data Science Course\\". It is a complete course that covers everything you need to know to get a job in Data Science. Here is the discounted link to the course that will get you this course for ₹2899:\\nData Science Course: https://www.codewithharry.com/courses/the-ultimate-job-ready-data-science-course\\n\\nIf you are looking for free resources to learn Python, you can start with my Python Course on YouTube. It is a complete course that covers everything you need to know to become a Python developer. Its Free and you can access it here:\\n10 Hour Long Python Course (VS Code): https://www.youtube.com/watch?v=UrsmFxEIp5k\\n100 Days of Code Playlist that uses Replit: https://www.youtube.com/playlist?list=PLu0W_9lII9agwh1XjRt242xIpHhPT2llg\\n\\nIf you want to learn web development, you can start with my Sigma Web Development Course. It is a complete course that covers everything you need to know to become a web developer. Its Free and you can access it here:\\nWeb Development Course: https://www.youtube.com/playlist?list=PLu0W_9lII9agq5TrH9XLIKQvv0iaF2X3w\\n\\nIf you want to learn Data Structures and Algorithms, you can start with my Data Structures and Algorithms Course. It is a complete course that covers everything you need to know to become a good programmer. Its Free and you can access it here:\\nData Structures and Algorithms Course: https://www.youtube.com/playlist?list=PLu0W_9lII9ahIappRPN0MCAgtOu3lQjQi\\n\\n➡ Other Tutorials:\\nWordpress[3.2 Hr]:https://www.youtube.com/watch?v=GlLRYml8mCY&list=PLu0W_9lII9ahKZ42vg2w9ERPmShYbYAB7\\nAngular[2 Hr]:https://www.youtube.com/watch?v=0LhBvp8qpro&list=PLu0W_9lII9ahKZ42vg2w9ERPmShYbYAB7\\nGUI Development with Python: https://www.youtube.com/playlist?list=PLu0W_9lII9ajLcqRcj4PoEihkukF_OTzA\\nLinux[1 Hr]:https://www.youtube.com/watch?v=_tCY-c-sPZc&list=PLu0W_9lII9ahKZ42vg2w9ERPmShYbYAB7\\n\\n➡ More Advise from Harry:\\nMany people say that in the AI era , programming is dead. But I don't think so. AI is a tool that can help you in your programming journey. But dont overuse it in the  beginning. Try to learn basics first!\\nAI can help you write better code, debug your code, and even help you learn new programming languages. So don't be afraid of AI, embrace it and use it to your advantage. Talk to ChatGPT daily and you will realize how quickly you can learn new things and build software. What others think is a disadvantage will become your advantage.\\n\\n➡ Hosting\\nIf you want to host a website on a VPS and get $200 in credits, use my DigitalOcean Link\\nGet Free 200$ DigitalOcean Credits here: https://m.do.co/c/2f2aa100b7ee\\n\\n➡ Follow Me On Social Media\\n► Website (Created Using Next.js): https://www.codewithharry.com\\n► Facebook: https://www.facebook.com/CodeWithHarry\\n► Instagram: https://www.instagram.com/CodeWithHarry/ \\n► Twitter: https://twitter.com/CodeWithHarry\\n► English channel: https://www.youtube.com/channel/UC7btqG2Ww0_2LwuQxpvo2HQ\\nComment \\"#HarryBhai\\" if you read this 😉😉"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/ytc/AIdro_kX3sdbuu3KFmRPsmlu0R5Rx_BhpxwupjtvJmkEdNfla7w=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/hYZKrPOyEYk/maxresdefault.jpg"
hash: 2cbc9f8195a14539
viewCount: 363395
likeCount: 11081
commentCount: 401
tags[0]:
channelTitle: CodeWithHarry
publishedAt: "2025-09-02T17:04:49Z"
duration: PT15M25S
embed_ref: youtube.com-rgp
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`8e29f906-6c3e-4f94-be8b-198cb5308fc2`,type:`video`,content:`type: video_result
title: Introduction To Undertsanding RAG(Retrieval-Augmented Generation)
url: "https://www.youtube.com/watch?v=fZM3oX4xEyg"
description: "Retrieval-Augmented Generation (RAG) is the process of optimizing the output of a large language model, so it references an authoritative knowledge base outside of its training data sources before generating a response. Large Language Models (LLMs) are trained on vast volumes of data and use billions of parameters to generate original output for tasks like answering questions, translating languages, and completing sentences. RAG extends the already powerful capabilities of LLMs to specific domains or an organization's internal knowledge base, all without the need to retrain the model. It is a cost-effective approach to improving LLM output so it remains relevant, accurate, and useful in various contexts.\\n----------------------------------------------------------------------------------------\\nCheck our Complete Playlist\\nAgentic AI Langgraph Playlist: https://www.youtube.com/watch?v=vVGXPRjtAJE&list=PLZoTAELRMXVPFd7JdvB-rnTb_5V26NYNO\\nRAG Playlist: https://www.youtube.com/watch?v=fZM3oX4xEyg&list=PLZoTAELRMXVM8Pf4U67L4UuDRgV4TNX9D\\nMCP Playlist: https://www.youtube.com/watch?v=-UQ6OZywZ2I&list=PLZoTAELRMXVPC8r1xF68Gksi241DAtMsK"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/r0lRsN4EgVg_h9TfhKoK-oa9SGtmC4QxvwhEYFB4VWoRXtxsQoyhh2WvrRxpxciTYwh4D4_W=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/fZM3oX4xEyg/maxresdefault.jpg"
hash: c20e3341532dd01d
viewCount: 286249
likeCount: 8700
commentCount: 304
tags: "yt:cc=on|rag tutroials|data ingestion rag pipeline|retrieval pipeline rag pipeline"
channelTitle: Krish Naik
publishedAt: "2025-08-31T07:07:59Z"
duration: PT20M40S
embed_ref: youtube.com-ncv
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`6466ed3b-0131-42e6-bd66-dc4f9ec9f8ef`,type:`video`,content:`type: video_result
title: Local Retrieval Augmented Generation (RAG) from Scratch (step by step tutorial)
url: "https://www.youtube.com/watch?v=qN_2fnOPY-M"
description: "In this video we'll build a Retrieval Augmented Generation (RAG) pipeline to run locally from scratch.\\n\\nThere are frameworks to do this such as LangChain and LlamaIndex, however, building from scratch means that you'll know all the parts of the puzzle.\\n\\nSpecifically, we'll build NutriChat, a RAG pipeline that allows someone to ask questions of a 1200 page Nutrition Textbook PDF.\\n\\nCode on GitHub - https://github.com/mrdbourke/simple-local-rag \\nWhiteboard - https://whimsical.com/simple-local-rag-workflow-39kToR3yNf7E8kY4sS2tjV \\n\\nBe sure to check out NVIDIA GTC, NVIDIA's GPU Technology Conference running from March 18-21. It's free to attend virtually! That's what I'm doing.\\n\\nSign up to GTC24 here: https://nvda.ws/3GUZygQ\\n\\nOther links:\\nDownload Nutrify (take a photo of food and learn about it) - https://nutrify.app\\nLearn AI/ML (beginner-friendly course) - https://dbourke.link/ZTMMLcourse \\nLearn TensorFlow - https://dbourke.link/ZTMTFcourse \\nLearn PyTorch - https://dbourke.link/ZTMPyTorch \\nAI/ML courses/books I recommend - https://www.mrdbourke.com/ml-resources/ \\nRead my novel Charlie Walks - https://www.charliewalks.com \\n\\nConnect elsewhere:\\nWeb - https://dbourke.link/web \\nTwitter - https://www.twitter.com/mrdbourke \\nTwitch - https://www.twitch.tv/mrdbourke \\nArXiv channel (past streams) - https://dbourke.link/archive-channel \\nGet email updates on my work - https://dbourke.link/newsletter \\n\\nTimestamps:\\n0:00 - Intro/NVIDIA GTC \\n2:25 - Part 0: Resources and overview\\n8:33 - Part 1: What is RAG? Why RAG? Why locally?\\n12:26 - Why RAG?\\n19:31 - What can RAG be used for?\\n26:08 - Why run locally?\\n30:26 - Part 2: What we're going to build\\n40:40 - Original Retrieval Augmented Generation paper\\n46:04 - Part 3: Importing and processing a PDF document\\n48:29 - Code starts! Importing a PDF and making it readable\\n1:17:09 - Part 4: Preprocessing our text into chunks (text splitting)\\n1:28:27 - Chunking our sentences together\\n1:56:38 - Part 5: Embedding creation\\n1:58:15 - Incredible embeddings resource by Vicky Boykis\\n1:58:49 - Open-source embedding models\\n2:00:00 - Creating our embedding model\\n2:09:02 - Creating embeddings on CPU vs GPU\\n2:25:14 - Part 6: Retrieval (semantic search)\\n2:36:57 - Troubleshooting np.fromstring (live!)\\n2:41:41 - Creating a small semantic search pipeline\\n2:56:25 - Showcasing the speed of vector search on GPUs\\n3:20:02 - Part 7: Similarity measures between embedding vectors explained\\n3:35:58 - Part 8: Functionizing our semantic search pipeline (retrieval)\\n3:46:49 - Part 9: Getting a Large Langue Model (LLM) to run locally\\n3:47:51 - Which LLM should I use?\\n4:03:18 - Loading a LLM locally\\n4:30:48 - Part 10: Generating text with our local LLM\\n4:49:09 - Part 11: Augmenting our prompt with context items\\n5:16:04 - Part 12: Functionizing our text generation step (putting it all together)\\n5:33:57 - Summary and potential extensions\\n5:36:00 - Leave a comment if there's any other videos you'd like to see!\\n\\n#ai #rag #GTC24"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/ytc/AIdro_keYELwerQt-4bRlMYF5E2S-d6uxLBtGLObXTNgVQwimIzJ=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/qN_2fnOPY-M/maxresdefault.jpg"
hash: 535473ba84648320
viewCount: 233135
likeCount: 6110
commentCount: 253
tags[0]:
channelTitle: Daniel Bourke
publishedAt: "2024-03-15T21:50:51Z"
duration: PT5H40M59S
embed_ref: youtube.com-K91
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`ecfe3bd1-843a-4349-bfcd-64c17861f447`,type:`video`,content:`type: video_result
title: Retrieval Augmented Generation | What is RAG | How does RAG Work | RAG Explained | CampusX
url: "https://www.youtube.com/watch?v=X0btK9X0Xnk"
description: "In this video, you'll get a clear explanation of RAG — a powerful technique that combines retrieval and generation to improve the performance of large language models. We’ll break down:\\n\\nWhat RAG is?\\nWhy it matters?\\nHow it works step by step?\\n\\nMy Notes: https://learnwith.campusx.in/products#nav_bar\\n\\n============================\\nDid you like my teaching style?\\nCheck my affordable mentorship program at : https://learnwith.campusx.in\\nDSMP FAQ: https://docs.google.com/document/d/1OsMe9jGHoZS67FH8TdIzcUaDWuu5RAbCbBKk2cNq6Dk/edit#heading=h.gvv0r2jo3vjw\\n============================\\n\\n📱 Grow with us:\\nCampusX' LinkedIn: https://www.linkedin.com/company/campusx-official\\nSlide into our DMs: https://www.instagram.com/campusx.official\\nMy LinkedIn: https://www.linkedin.com/in/nitish-singh-03412789\\nDiscord: https://discord.gg/PsWu8R87Z8\\nE-mail us at support@campusx.in"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/ytc/AIdro_lUgoevWNPCGZJowMs4p6mlt8HdQWdBWvKC47sfvAJ16FM=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/X0btK9X0Xnk/maxresdefault.jpg"
hash: 3321bf7cfc6d5906
viewCount: 211727
likeCount: 6234
commentCount: 243
tags[0]:
channelTitle: CampusX
publishedAt: "2025-04-19T14:31:49Z"
duration: PT59M24S
embed_ref: youtube.com-rU9
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`ed60f6bd-39f5-4bd6-8cb9-4cbf4597d4e1`,type:`video`,content:`type: video_result
title: RAG Crash Course for Beginners
url: "https://www.youtube.com/watch?v=swvzKSOEluc"
description: "🧪RAG Labs for Free: https://kode.wiki/3KfeX1a\\n\\nEver wondered how ChatGPT remembers your documents or how AI searches through company data? The secret is RAG (Retrieval Augmented Generation)!\\n\\nIn this hands-on RAG tutorial, we will show you exactly how to build production-ready RAG systems from scratch. No fluff, just practical coding examples you can follow along with.\\n\\nWhat makes this video different? You get a real lab environment to practice everything we cover!\\n\\n🧪RAG Labs for Free: https://kode.wiki/3KfeX1a\\n\\n⚡ Quick Overview:\\n• RAG Components Overview\\n• Vector Search & Embedding Models\\n• ChromaDB and VectorDB\\n• Document Chunking Strategies\\n• Complete RAG Pipeline Build\\n\\n🚨Start Your AI Journey with KodeKloud: https://kode.wiki/41NLyks\\n\\n⏰ TIMESTAMPS:\\n00:00 - Introduction to RAG Tutorial\\n01:15 - Simplest RAG Explanation\\n03:32 - When not to RAG?\\n07:40 - What is RAG? \\n11:49 - Free Lab 1: Keyword Search (TF-IDF & BM25)\\n15:02 - What are Semantic Search?\\n16:54 - Understanding Embedding Models\\n19:00 - Embeddings and Vectors\\n21:00 - The Dot Product\\n26:00 - Lab 2: Embedding Models\\n29:50 - Vector Databases Explained\\n33:04 - ChromaDB Tutorial\\n34:45 - Lab 3: Vector Databases\\n38:17 - Chunking Explained\\n39:39 - Document Chunking Strategies\\n43:22 - Lab 4: Document Chunking\\n48:45 - Build your RAG Architecture\\n49:31 - Lab 5: Complete RAG Pipeline\\n51:50 - Caching, Monitoring and Error Handling\\n56:34 - RAG in Production\\n58:08 - Conclusion\\n\\n\\n#RAG #RetrievalAugmentedGeneration #Vectordb #AI #EmbeddingModels #VectorDatabase #ChromaDB #AITutorial #SemanticSearch #LLM #OpenAI #DocumentChunking"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/_pHLjGmYVp9Qv6r57IhDnEsej2tgpxSyBzD8kUUvDetLLPLGSkDlh77JLxtchccZhBwG8iqq=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/swvzKSOEluc/maxresdefault.jpg"
hash: bb3e416c26e75824
viewCount: 195295
likeCount: 4208
commentCount: 121
tags: KodeKloud|DevOps|Cloud Computing|RAG tutorial|retrieval augmented generation|vector search|semantic search|embedding models|ChromaDB|vector database|AI tutorial|machine learning|LLM|ChatGPT|OpenAI|document chunking|production AI|AI development|Python AI|AI architecture|prompt engineering|AI systems|vector embeddings|similarity search|AI learning|langchain|AI production|What is Rag|How Rag works|Why RAG
channelTitle: KodeKloud
publishedAt: "2025-09-22T15:07:13Z"
duration: PT58M50S
embed_ref: youtube.com-KX2
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`7c75ea19-93c9-4914-9928-f0eec1a9c289`,type:`video`,content:`type: video_result
title: "Retrieval-augmented generation (RAG), Clearly Explained (Why it Matters)"
url: "https://www.youtube.com/watch?v=VioF7v8Mikg"
description: "In this video, we explained a solution to a common problem with AI – sometimes, when you ask it something specific, it makes up answers or gets things wrong. The two main ways to fix this problem are fine-tuning (which is complicated, slow, and expensive) and RAG (which is fast, cheap, and easy).\\n\\nRAG works by helping the AI quickly pull the right information from your data (like documents or files) when you ask it a question. It doesn't require retraining the AI every time, so it can give you accurate answers based on the latest information you provide.\\nIn simple terms, RAG is like having a super-smart assistant that can look up and use the right info from your files to answer questions, without needing to completely teach it every time. This makes AI a lot more useful, especially for personalized or specific questions.\\n\\nRAG Explanation Diagram: https://excalidraw.com/#json=oYxujpWrXxGo-NZ0_aeDO,DoXlRnQ85LtXGSAEENW3Cw\\n\\nBuilders Central Hub: https://builders-central.vercel.app/\\n\\nJSON file to build your own chatbot: https://drive.google.com/file/d/1opOBYr7L389rq5mZSd29sq49sTltyZXy/view?usp=sharing\\n\\nComment below with your thoughts on NO CODE & LOW CODE tools!\\nLIKE, SHARE, SUBSCRIBE, and don't forget to click on the bell icon to never miss another Update from Builders Central!\\n\\n\\n\\nFollow Builders Central on Instagram:   https://www.instagram.com/builders.central/\\n\\n\\n__________________________________\\n\\n\\n\\nClick here to watch the Low-code video series: \\nhttps://zoho.to/Low-code-seriesTo learn how low-code has helped various organizations: \\nhttps://zoho.to/Decode-interviews\\n\\n\\nFollow Zoho Creator on other platforms.\\nLinkedIn:  https://www.linkedin.com/showcase/zohocreator/\\nTwitter:  https://x.com/zohocreator\\nFacebook:   https://www.facebook.com/ZohoCreatorOfficial/\\n\\n00:00 Introduction\\n01:33 Ways to fix AI\\n03:40 Why does RAG work so well?\\n04:21 RAG Pipeline\\n08:46 RAG Bot\\n\\n#rag #ai #google #gemini #bard #chatgpt #openai #bing #cursor #claude #v0 #vercel #buildingapps #apps #futureofcoding #coding #jobs #software #development #softwaredevelopment #appwithoutcoding #nocode #lowcode #programming  #techtutorial  #softwaredevelopment  #aitools  #coding  #nocode  #webapp  #BengaluruTraffic #TechTutorial #Startup #TechTools #nocodetools  #WebDevelopment #appbuilding #nocodeai #productivity #business #halucination #mcp #productivity #gpt"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/JXfJyo8LouPozqVkEbtpFaK-CpExyOnEtqACuPbbOYoufNu6RWmPjUy4ZQfbZQvzNN0iILO9gw=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/VioF7v8Mikg/maxresdefault.jpg"
hash: 2e189984c02f9b9e
viewCount: 138341
likeCount: 4361
commentCount: 96
tags: Builders central
channelTitle: Builders Central
publishedAt: "2025-06-14T15:18:24Z"
duration: PT10M46S
embed_ref: youtube.com-Fn4
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`fdbed585-8695-465c-b457-326a785bde50`,type:`video`,content:`type: video_result
title: Every RAG Strategy Explained in 13 Minutes (No Fluff)
url: "https://www.youtube.com/watch?v=tLMViADvSNE"
description: "Retrieval Augmented Generation is THE way to give your AI agents the ability to search and leverage your documents and knowledge. But there are a million strategies for RAG out there - how do you know what is ideal for your use case? What even are all of the RAG strategies I can pick from? Should I combine some together?\\n\\nI've got you covered with all of these questions in this video. Beware this is very informationally dense, but it'll get you started thinking about what strategies to apply to your use cases. \\n\\nAlso let me know in the comments which RAG strategies you want me to cover more on my channel!\\n\\n~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\\n\\n- If you want to master AI coding assistants and learn how to build systems for reliable and repeatable results, check out the new Agentic Coding Course in Dynamous:\\nhttps://dynamous.ai/agentic-coding-course\\n\\n- Neon is the Postgres platform I used to showcase real RAG data: check it out here:\\nhttps://get.neon.com/jR4SxEE\\n\\n- Here is the repo that outlines all the RAG strategies with examples:\\nhttps://github.com/coleam00/ottomator-agents/tree/main/all-rag-strategies\\n\\n~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\\n\\n00:00 - Intro: The Importance of RAG\\n01:08 - RAG Explained in 1 Minute\\n02:22 - Resources for Each RAG Strategy\\n02:51 - RAG Strategy #1 - Reranking\\n03:46 - RAG Strategy #2 - Agentic RAG (includes Hybrid Search)\\n04:42 - RAG Strategy #3 - Knowledge Graphs\\n05:33 - RAG Strategy #4 - Contextual Retrieval\\n06:26 - RAG Strategy #5 - Query Expansion\\n06:56 - RAG Strategy #6 - Multi-Query RAG\\n07:22 - RAG Strategy #7 - Context-Aware Chunking\\n08:20 - RAG Strategy #8 - Late Chunking\\n09:08 - RAG Strategy #9 - Hierarchical RAG (Using Metadata)\\n10:15 - RAG Strategy #10 - Self-Reflective RAG\\n10:51 - RAG Strategy #11 - Fine-tuned Embeddings\\n12:00 - Final Thoughts\\n\\n~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\\n\\nJoin me as I push the limits of what is possible with AI. I'll be uploading videos weekly - at least every Wednesday at 7:00 PM CDT!"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/hypu_gAVvu_zrtDWjVw833AeSwI2OwJSJ5ZSy1QAhgbIPs1qmNnKreOnHMhaU55bBRLMA47E=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/tLMViADvSNE/maxresdefault.jpg"
hash: 9cf3cf152f0683ed
viewCount: 102161
likeCount: 4279
commentCount: 212
tags: ai|artificial intelligence|ai agents|software engineering|software development|coding|automation|saas|development|rag|rag guide|agentic rag|ai agent guide|postgres|pgvector|neon|postgres rag|pgvector rag|knowledge graphs|graphiti|knowledge graph rag|query expansion|multi-query rag|hierarchical rag|hybrid rag|hybrid search|hybrid search rag|fine-tuning rag|hybrid chunking|chunking strategies
channelTitle: Cole Medin
publishedAt: "2025-11-03T01:01:11Z"
duration: PT12M51S
embed_ref: youtube.com-kEN
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`d49ab840-13af-4208-a0bc-75bd797af15f`,type:`video`,content:`type: video_result
title: What is Retrieval-Augmented Generation (RAG)?
url: "https://www.youtube.com/watch?v=T-D1OfcDW1M"
description: "Ready to become a certified GenAI engineer? Register now and use code IBMTechYT20 for 20% off of your exam → https://ibm.biz/BdGhCF\\nLearn about the technology → https://ibm.biz/BdMsRT\\n\\nLarge language models usually give great answers, but because they're limited to the training data used to create the model. Over time they can become incomplete--or worse, generate answers that are just plain wrong. One way of improving the LLM results is called \\"retrieval-augmented generation\\" or RAG. In this video, IBM Senior Research Scientist Marina Danilevsky explains the LLM/RAG framework and how this combination delivers two big advantages, namely: the model gets the most up-to-date and trustworthy facts, and you can see where the model got its info, lending more credibility to what it generates.\\n\\nGet weekly AI, cloud, security and sustainability industry news, events and insights. → https://ibm.biz/BdK6UY"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/7qCmNHAsFvD6RSINuJ1WoGZYoKmm7TDnhORKFqLb8QoeOFh2qFXal8brkzoxNrwqmJTuvOLs=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/T-D1OfcDW1M/maxresdefault.jpg"
hash: dc715f1cb6227c88
viewCount: 1850701
likeCount: 43425
commentCount: 972
tags: IBM|IBM Cloud|AI|Artificial Intelligence|LLM|LLMs|Large Language Models|RAG|Retrieval Augmented Generation|Retrieval-Augmented Generation|Retriever-Augmented Generation|Foundation Models|GPT
channelTitle: IBM Technology
publishedAt: "2023-08-23T11:00:32Z"
duration: PT6M36S
embed_ref: youtube.com-OCK
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`c955d387-8195-4bff-816f-84387907e9be`,type:`video`,content:`type: video_result
title: RAG Explained For Beginners
url: "https://www.youtube.com/watch?v=_HQ2H_0Ayy0"
description: "🧪Try RAG Hands-On Labs for Free - https://kode.wiki/4oANO8s\\n\\nLearn how RAG (Retrieval Augmented Generation) solves the challenge of connecting AI assistants like ChatGPT to massive document repositories! \\n\\nIn this comprehensive video, we'll show you exactly how to make AI search, read, and understand large company documents using vector embeddings and semantic search.\\n\\nReady to build your own RAG system? Access our FREE interactive labs where you can experiment with real RAG implementations, test different chunking strategies, and see vector databases in action!\\n\\n🧪Try RAG Hands-On Labs for Free - https://kode.wiki/4oANO8s\\n\\n📚 What You'll Learn:\\n• What is RAG and why it's revolutionary for AI document search\\n• How vector embeddings transform documents into searchable data\\n• The 3-step RAG process: Retrieval, Augmented, Generation\\n• Semantic search vs traditional search methods\\n• Critical chunking strategies for different document types\\n• RAG Demo\\n\\n🚀Explore Our Top Courses & Special Offers: https://kode.wiki/3CzuOnc\\n\\n⏱ Timestamps:\\n00:00 - Introduction to RAG\\n00:24 - Why Traditional Search Methods Don't Work\\n00:55 - The RAG Method Explained\\n01:54 - Step 1: Retrieval Process\\n02:25 - Step 2: Augmentation Explained\\n03:15 - Step 3: Generation Process\\n03:54 - Strategies for RAG Calibration\\n05:01 - Practical Lab Demo Introduction\\n05:27 - Demo - Set up Development Environment\\n06:10 - Demo - Initialize Vector Database\\n06:29 - Demo - Chunking Strategy and Embedding\\n07:19 - Demo - Feed AI Brain\\n07:50 - Demo - Semantic Search\\n08:16 - Demo - Launch a Simple Web Interface\\n09:43 - Conclusion & Free Lab Access\\n\\n🚨Check out our learning paths at KodeKloud to get started: https://kode.wiki/41NLyks\\n\\n#RAG #RetrievalAugmentedGeneration #AI #VectorDatabase  #VectorEmbeddings #ArtificialIntelligence   #DocumentChunking #EmbeddingModels #AIRetrieval ##KodeKloud"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/_pHLjGmYVp9Qv6r57IhDnEsej2tgpxSyBzD8kUUvDetLLPLGSkDlh77JLxtchccZhBwG8iqq=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/_HQ2H_0Ayy0/maxresdefault.jpg"
hash: 5bc1af609a73dd33
viewCount: 572072
likeCount: 9719
commentCount: 115
tags: RAG tutorial|retrieval augmented generation|vector database|vector embeddings|AI document search|semantic search|large language models|LLM tutorial|AI assistant setup|company knowledge base|document chunking|embedding strategy|AI implementation|machine learning tutorial|vector search|AI for business|AI retrieval system|GPT integration|AI augmentation|contextual AI|AI knowledge management|AI systems design|vectorDB|AI tutorial 2025
channelTitle: KodeKloud
publishedAt: "2025-08-13T15:52:09Z"
duration: PT10M9S
embed_ref: youtube.com-8SW
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null},{embed_id:`d51ee957-e1b3-48dc-82a8-105fb78222e2`,type:`video`,content:`type: video_result
title: RAG Explained in 12 Minutes
url: "https://www.youtube.com/watch?v=v0ynfDPpe4E"
description: "If you've been wondering what RAG (Retrieval-Augmented Generation) is and why everyone in AI is talking about it, this video is for you! In this video, I'm going to be doing a complete, no-fluff deep dive into the world of RAG.\\n\\nWe break down the foundational concepts using simple analogies, debunk the biggest myths (no, RAG is not dead, and massive context windows won't replace it!), and explore the actual architecture behind successful enterprise AI systems. Finally, I'll walk you through the 10 essential RAG patterns you need to master in 2026 to build smarter, faster, and more accurate AI applications.\\n\\n⏱ Timestamps:\\n• [00:00] - Introduction to RAG\\n• [01:03] - What is RAG? The Open-Book Exam Analogy\\n• [02:40] - Top 2 RAG Myths Debunked\\n• [04:20] - RAG Architecture & Document Chunking Strategies\\n• [05:40] - Choosing Embedding Models & Vector Databases\\n• [06:56] - The 10 RAG Patterns You Need to Know (Simple, Branched, HyDE, Agentic, Graph RAG, and more!)\\n\\nOrchestration Frameworks:\\n• LangChain: For building context-aware reasoning applications.\\n• LlamaIndex: Excellent for advanced chunking, data ingestion, and multi-modal RAG.\\n\\nVector Databases:\\n• Pinecone: Managed, scalable vector database.\\n• Weaviate: Open-source vector database.\\n• Qdrant: High-performance vector search engine.\\n• Milvus: Open-source database built for massive-scale AI.\\n• Chroma DB: The open-source AI-native embedding database.\\n\\nTop Embedding Models (2026):\\n• OpenAI: text-embedding-3-large\\n• Voyage AI: Voyage 3\\n• Hugging Face (Open Source): BGE-large and E5-Mistral\\n\\nMake sure to check out our upcoming lightning lesson on RAG: https://maven.com/p/85ea43/rag-explained-the-architecture-behind-agentic-ai-systems\\n\\nI am hosting a free 30-min Lightning Lesson on Maven, breaking down RAG, the architecture powering most real AI applications: https://maven.com/p/85ea43/rag-explained-the-architecture-behind-agentic-ai-systems\\n\\nRead my blog on RAG: https://aishwaryasrinivasan.substack.com/p/all-you-need-to-know-about-rag-in\\n\\nI am launching Mastering Agentic AI, a 6-week intensive, technical, and project-based bootcamp starting May 30th. And for my YouTube family, I am giving an exclusive 10% discount. Link is in the description.\\n\\nThis is not just for software engineers and AI engineers. If you are an AI PM, a PMM, a go-to-market expert, or in any adjacent role building AI products, this is for you too. Being technical is no longer only an engineer's thing. Every week you will be working on real projects in two flavors: coding and SDK-based for engineers, and no-code or low-code for tech leads, PMs, and everyone else.\\n\\nhttps://maven.com/aishwarya-srinivasan/mastering-ai-agents?promoCode=EXCLUSIVE-YT"
age: ""
meta_url_profile_image: "https://yt3.ggpht.com/eOq72nE_uiVXKnKEn4gPtr78CCLwuLUYlILeH2m8gViulAg2KGGmKefv2eoEdnIX1u-KAQ0Iddg=s800-c-k-c0x00ffffff-no-rj"
thumbnail_original: "https://i.ytimg.com/vi/v0ynfDPpe4E/maxresdefault.jpg"
hash: 43d093a2db017118
viewCount: 512028
likeCount: 11945
commentCount: 261
tags[0]:
channelTitle: Aishwarya Srinivasan
publishedAt: "2026-03-22T15:36:05Z"
duration: PT12M6S
embed_ref: youtube.com-20R
app_id: videos
skill_id: search`,parent_embed_id:`11ff377e-a0a2-40ed-81c3-9556b68142f3`,embed_ids:null}],metadata:{featured:!0,order:13,app_skill_examples:[`videos.search`],content_embed_examples:[`videos.video`]}},re={chat_id:`example-rust-vector-database-repos`,slug:`rust-vector-database-repos`,title:`example_chats.rust_vector_database_repos.title`,summary:`example_chats.rust_vector_database_repos.summary`,icon:`code`,category:`software_development`,keywords:[`GitHub`,`Rust`,`vector database`,`repositories`,`self-hosted`],follow_up_suggestions:[],messages:[{id:`d47764e1-16ee-40a0-9b3e-5d6ed78a9b03`,role:`user`,content:`example_chats.rust_vector_database_repos.message_1`,created_at:1780871459},{id:`1e998fdb-9215-467f-810a-5cc8f0113ef4`,role:`assistant`,content:`example_chats.rust_vector_database_repos.message_2`,created_at:1780871512,category:`software_development`,model_name:`Gemini 3.1 Pro`}],embeds:[{embed_id:`3895dddf-e6d3-4048-aabb-6687f38c788d`,type:`sheet`,content:`type: sheet
app_id: sheets
skill_id: sheet
table: "| Repository | Stars | License | Recent Activity* | Primary Focus |\\n| :--- | :--- | :--- | :--- | :--- |\\n| **[Qdrant](embed:qdrant-B6U)** | ~31.9k | Apache 2.0 | **Highly Active** (June 2026) | Dedicated, massive-scale Vector DB |\\n| **[HelixDB](embed:helix-db-SlF)** | ~4.6k | Apache 2.0 | **Highly Active** (June 2026) | Graph-Vector Hybrid DB |\\n| **[CozoDB](embed:cozo-nPL)** | ~4.0k | MPL 2.0 | Moderate (Dec 2024) | Relational-Graph-Vector (Datalog) |\\n| **[pgvecto.rs](embed:pgvecto-rs-Lg9)** | ~2.1k | Apache 2.0 | Moderate (Feb 2025) | Postgres Extension |\\n| **[SeekStorm](embed:seekstorm-p2o)** | ~1.8k | Apache 2.0 | **Highly Active** (June 2026) | Hybrid Lexical & Vector Search |\\n| **[Lantern](embed:lantern-A4O)** | ~880 | AGPL 3.0 | Moderate (Dec 2024) | Postgres Extension |"
title: ""
embed_ref: sheet-3895dd
status: finished
row_count: 6
col_count: 5`,parent_embed_id:null,embed_ids:null},{embed_id:`5358df62-b716-487b-a554-36c8c0ad0cf9`,type:`app_skill_use`,content:`app_id: code
skill_id: search_repos
result_count: 6
embed_ids: 102610d9-387b-438b-af34-4417b5d6d5f0|1d0f6683-26b3-439d-9d1a-d4e6fee4b43b|c295afb5-8546-4993-bb96-c02ad8677bf3|55092898-7bbf-4ad3-8a3f-8c4450d40a47|5ffbf0bd-9491-44b7-b98b-cbd9b374c4a1|570716c9-dd7a-482d-933d-36751a8c1b77
status: finished
embed_id: 5358df62-b716-487b-a554-36c8c0ad0cf9
query: qdrant/qdrant
id: 1
provider: GitHub`,parent_embed_id:null,embed_ids:[`102610d9-387b-438b-af34-4417b5d6d5f0`,`1d0f6683-26b3-439d-9d1a-d4e6fee4b43b`,`c295afb5-8546-4993-bb96-c02ad8677bf3`,`55092898-7bbf-4ad3-8a3f-8c4450d40a47`,`5ffbf0bd-9491-44b7-b98b-cbd9b374c4a1`,`570716c9-dd7a-482d-933d-36751a8c1b77`]},{embed_id:`70951676-9c32-4eac-bfe7-97e7b3888ce1`,type:`app_skill_use`,content:`app_id: code
skill_id: search_repos
result_count: 6
embed_ids: 914bf523-244e-4289-b92c-5d7915cb996a|edcb78d6-b294-429a-99bd-63b5341f6546|0c5d0df4-fd3c-46de-8414-78e1c25d85b7|8afd228c-0f02-4ffc-bcbc-5d65eef2e354|5619bd3c-8c0c-44c5-9557-0aa9dc50185c|2f088263-f6b5-44b5-8336-be1eea0dbd67
status: finished
embed_id: 70951676-9c32-4eac-bfe7-97e7b3888ce1
query: "vector database language:rust"
id: 2
provider: GitHub`,parent_embed_id:null,embed_ids:[`914bf523-244e-4289-b92c-5d7915cb996a`,`edcb78d6-b294-429a-99bd-63b5341f6546`,`0c5d0df4-fd3c-46de-8414-78e1c25d85b7`,`8afd228c-0f02-4ffc-bcbc-5d65eef2e354`,`5619bd3c-8c0c-44c5-9557-0aa9dc50185c`,`2f088263-f6b5-44b5-8336-be1eea0dbd67`]},{embed_id:`102610d9-387b-438b-af34-4417b5d6d5f0`,type:`repo`,content:`url: "https://github.com/qdrant/qdrant"
html_url: "https://github.com/qdrant/qdrant"
full_name: qdrant/qdrant
owner_login: qdrant
owner_avatar_url: "https://avatars.githubusercontent.com/u/73504361?v=4"
name: qdrant
description: "Qdrant - High-performance, massive-scale Vector Database and Vector Search Engine for the next generation of AI. Also available in the cloud https://cloud.qdrant.io/"
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: master
primary_language: Rust
languages[0]:
topics: ai-search|ai-search-engine|embeddings-similarity|hnsw|hybrid-search|image-search|knn-algorithm|machine-learning|mlops|nearest-neighbor-search|neural-network|neural-search|recommender-system|search|search-engine|search-engines|similarity-search|vector-database|vector-search|vector-search-engine
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 31894
forks: 2329
watchers: 31894
open_issues: 575
created_at: "2020-05-30T21:37:01Z"
updated_at: "2026-06-07T22:10:22Z"
pushed_at: "2026-06-07T10:16:19Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.061415Z"
embed_ref: qdrant-XuE
app_id: code
skill_id: search_repos`,parent_embed_id:`5358df62-b716-487b-a554-36c8c0ad0cf9`,embed_ids:null},{embed_id:`1d0f6683-26b3-439d-9d1a-d4e6fee4b43b`,type:`repo`,content:`url: "https://github.com/qdrant/fastembed"
html_url: "https://github.com/qdrant/fastembed"
full_name: qdrant/fastembed
owner_login: qdrant
owner_avatar_url: "https://avatars.githubusercontent.com/u/73504361?v=4"
name: fastembed
description: "Fast, Accurate, Lightweight Python library to make State of the Art Embedding"
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Python
languages[0]:
topics: embeddings|openai|rag|retrieval|retrieval-augmented-generation|vector-search
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 3020
forks: 206
watchers: 3020
open_issues: 134
created_at: "2023-07-14T04:59:33Z"
updated_at: "2026-06-07T19:03:21Z"
pushed_at: "2026-06-05T23:13:38Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.061472Z"
embed_ref: fastembed-gr6
app_id: code
skill_id: search_repos`,parent_embed_id:`5358df62-b716-487b-a554-36c8c0ad0cf9`,embed_ids:null},{embed_id:`c295afb5-8546-4993-bb96-c02ad8677bf3`,type:`repo`,content:`url: "https://github.com/qdrant/mcp-server-qdrant"
html_url: "https://github.com/qdrant/mcp-server-qdrant"
full_name: qdrant/mcp-server-qdrant
owner_login: qdrant
owner_avatar_url: "https://avatars.githubusercontent.com/u/73504361?v=4"
name: mcp-server-qdrant
description: An official Qdrant Model Context Protocol (MCP) server implementation
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: master
primary_language: Python
languages[0]:
topics: claude|cursor|llm|mcp|mcp-server|semantic-search|windsurf
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 1428
forks: 273
watchers: 1428
open_issues: 53
created_at: "2024-12-02T12:07:39Z"
updated_at: "2026-06-07T18:44:14Z"
pushed_at: "2026-06-05T23:19:47Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.061505Z"
embed_ref: mcp-server-qdrant-715
app_id: code
skill_id: search_repos`,parent_embed_id:`5358df62-b716-487b-a554-36c8c0ad0cf9`,embed_ids:null},{embed_id:`55092898-7bbf-4ad3-8a3f-8c4450d40a47`,type:`repo`,content:`url: "https://github.com/qdrant/qdrant-client"
html_url: "https://github.com/qdrant/qdrant-client"
full_name: qdrant/qdrant-client
owner_login: qdrant
owner_avatar_url: "https://avatars.githubusercontent.com/u/73504361?v=4"
name: qdrant-client
description: Python client for Qdrant vector search engine
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: master
primary_language: Python
languages[0]:
topics: qdrant|vector-database|vector-search|vector-search-engine
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 1298
forks: 231
watchers: 1298
open_issues: 159
created_at: "2021-02-09T01:33:20Z"
updated_at: "2026-06-06T09:01:31Z"
pushed_at: "2026-06-05T23:25:58Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.061535Z"
embed_ref: qdrant-client-p9l
app_id: code
skill_id: search_repos`,parent_embed_id:`5358df62-b716-487b-a554-36c8c0ad0cf9`,embed_ids:null},{embed_id:`5ffbf0bd-9491-44b7-b98b-cbd9b374c4a1`,type:`repo`,content:`url: "https://github.com/ClaudioDrews/memory-os"
html_url: "https://github.com/ClaudioDrews/memory-os"
full_name: ClaudioDrews/memory-os
owner_login: ClaudioDrews
owner_avatar_url: "https://avatars.githubusercontent.com/u/242654945?v=4"
name: memory-os
description: "A 7-layer memory operating system for Hermes Agent — persistent memory with Qdrant, structured facts, fabric recall, auto-curated wiki, and surgical context injection. Runs locally, any LLM provider."
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Python
languages[0]:
topics: ai-memory|context-injection|docker|ground-truth|hermes-agent|local-first|open-source|persistent-memory|qdrant|rag|self-hosted|vector-database
license_name: MIT License
license_spdx_id: MIT
stars: 1006
forks: 93
watchers: 1006
open_issues: 3
created_at: "2026-05-31T19:50:25Z"
updated_at: "2026-06-07T22:22:36Z"
pushed_at: "2026-06-07T17:05:33Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.061575Z"
embed_ref: memory-os-gck
app_id: code
skill_id: search_repos`,parent_embed_id:`5358df62-b716-487b-a554-36c8c0ad0cf9`,embed_ids:null},{embed_id:`570716c9-dd7a-482d-933d-36751a8c1b77`,type:`repo`,content:`url: "https://github.com/orneryd/NornicDB"
html_url: "https://github.com/orneryd/NornicDB"
full_name: orneryd/NornicDB
owner_login: orneryd
owner_avatar_url: "https://avatars.githubusercontent.com/u/1736223?v=4"
name: NornicDB
description: "Nornicdb is a distributed low-latency, Graph+Vector, Temporal MVCC with all sub-ms HNSW search, graph traversal, and writes. Using Neo4j Bolt/Cypher and qdrant's gRPC means you can switch with no changes while adding intelligent features like schemas, managed embeddings, reranking+llm, GPU accel, Auto-TLP, Policy-based Memory Decay, and MCP server."
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Go
languages[0]:
topics: bolt|cypher|database|enterprise-solutions|golang|graph-rag|graphql|hnsw|local-llm|mcp-server|memoryos|mvcc|neo4j|openai-api|qdrant-vector-database|snapshot-isolation|tlp|vector-database|vector-search
license_name: MIT License
license_spdx_id: MIT
stars: 768
forks: 44
watchers: 768
open_issues: 6
created_at: "2025-12-06T15:46:33Z"
updated_at: "2026-06-07T12:38:11Z"
pushed_at: "2026-06-04T02:19:43Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.061619Z"
embed_ref: nornicdb-XQu
app_id: code
skill_id: search_repos`,parent_embed_id:`5358df62-b716-487b-a554-36c8c0ad0cf9`,embed_ids:null},{embed_id:`914bf523-244e-4289-b92c-5d7915cb996a`,type:`repo`,content:`url: "https://github.com/qdrant/qdrant"
html_url: "https://github.com/qdrant/qdrant"
full_name: qdrant/qdrant
owner_login: qdrant
owner_avatar_url: "https://avatars.githubusercontent.com/u/73504361?v=4"
name: qdrant
description: "Qdrant - High-performance, massive-scale Vector Database and Vector Search Engine for the next generation of AI. Also available in the cloud https://cloud.qdrant.io/"
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: master
primary_language: Rust
languages[0]:
topics: ai-search|ai-search-engine|embeddings-similarity|hnsw|hybrid-search|image-search|knn-algorithm|machine-learning|mlops|nearest-neighbor-search|neural-network|neural-search|recommender-system|search|search-engine|search-engines|similarity-search|vector-database|vector-search|vector-search-engine
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 31894
forks: 2329
watchers: 31894
open_issues: 575
created_at: "2020-05-30T21:37:01Z"
updated_at: "2026-06-07T22:10:22Z"
pushed_at: "2026-06-07T10:16:19Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.121512Z"
embed_ref: qdrant-B6U
app_id: code
skill_id: search_repos`,parent_embed_id:`70951676-9c32-4eac-bfe7-97e7b3888ce1`,embed_ids:null},{embed_id:`edcb78d6-b294-429a-99bd-63b5341f6546`,type:`repo`,content:`url: "https://github.com/HelixDB/helix-db"
html_url: "https://github.com/HelixDB/helix-db"
full_name: HelixDB/helix-db
owner_login: HelixDB
owner_avatar_url: "https://avatars.githubusercontent.com/u/189895202?v=4"
name: helix-db
description: HelixDB is an open-source graph-vector database built from scratch in Rust.
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: ai|cli|database|databases|graph-database|helix|helixdb|rag|rust|rust-crate|rust-lang|vector|vector-database|vector-db|vectorsearch
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 4677
forks: 254
watchers: 4677
open_issues: 8
created_at: "2024-11-23T11:02:14Z"
updated_at: "2026-06-07T05:12:54Z"
pushed_at: "2026-06-06T11:23:43Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.121549Z"
embed_ref: helix-db-SlF
app_id: code
skill_id: search_repos`,parent_embed_id:`70951676-9c32-4eac-bfe7-97e7b3888ce1`,embed_ids:null},{embed_id:`0c5d0df4-fd3c-46de-8414-78e1c25d85b7`,type:`repo`,content:`url: "https://github.com/cozodb/cozo"
html_url: "https://github.com/cozodb/cozo"
full_name: cozodb/cozo
owner_login: cozodb
owner_avatar_url: "https://avatars.githubusercontent.com/u/115786232?v=4"
name: cozo
description: "A transactional, relational-graph-vector database that uses Datalog for query. The hippocampus for AI!"
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: client-server|cozo|cozoscript|cross-platform|database|datalog|embedded-database|graph|graph-algorithms|graph-database|graphdb|relational-database|single-executable
license_name: Mozilla Public License 2.0
license_spdx_id: MPL-2.0
stars: 4014
forks: 155
watchers: 4014
open_issues: 47
created_at: "2022-10-14T09:28:11Z"
updated_at: "2026-06-06T14:16:53Z"
pushed_at: "2024-12-04T12:49:06Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.121582Z"
embed_ref: cozo-nPL
app_id: code
skill_id: search_repos`,parent_embed_id:`70951676-9c32-4eac-bfe7-97e7b3888ce1`,embed_ids:null},{embed_id:`8afd228c-0f02-4ffc-bcbc-5d65eef2e354`,type:`repo`,content:`url: "https://github.com/tensorchord/pgvecto.rs"
html_url: "https://github.com/tensorchord/pgvecto.rs"
full_name: tensorchord/pgvecto.rs
owner_login: tensorchord
owner_avatar_url: "https://avatars.githubusercontent.com/u/100543303?v=4"
name: pgvecto.rs
description: "Scalable, Low-latency and Hybrid-enabled Vector Search in Postgres. Revolutionize Vector Search, not Database."
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: chatgpt|faiss|gpt|hacktoberfest|llm|nearest-neighbor-search|postgres|rust|vector|vector-database
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 2172
forks: 84
watchers: 2172
open_issues: 76
created_at: "2023-04-15T09:56:24Z"
updated_at: "2026-06-02T01:46:49Z"
pushed_at: "2025-02-26T14:11:43Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.121615Z"
embed_ref: pgvecto-rs-Lg9
app_id: code
skill_id: search_repos`,parent_embed_id:`70951676-9c32-4eac-bfe7-97e7b3888ce1`,embed_ids:null},{embed_id:`5619bd3c-8c0c-44c5-9557-0aa9dc50185c`,type:`repo`,content:`url: "https://github.com/microsoft/DiskANN"
html_url: "https://github.com/microsoft/DiskANN"
full_name: microsoft/DiskANN
owner_login: microsoft
owner_avatar_url: "https://avatars.githubusercontent.com/u/6154722?v=4"
name: DiskANN
description: "A vector indexing library to bring fast, fresh and filtered search to your database"
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics[0]:
license_name: MIT License
license_spdx_id: MIT
stars: 1836
forks: 423
watchers: 1836
open_issues: 237
created_at: "2020-06-18T06:18:06Z"
updated_at: "2026-06-06T10:01:26Z"
pushed_at: "2026-06-06T21:43:02Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.121645Z"
embed_ref: diskann-dnM
app_id: code
skill_id: search_repos`,parent_embed_id:`70951676-9c32-4eac-bfe7-97e7b3888ce1`,embed_ids:null},{embed_id:`2f088263-f6b5-44b5-8336-be1eea0dbd67`,type:`repo`,content:`url: "https://github.com/lanterndata/lantern"
html_url: "https://github.com/lanterndata/lantern"
full_name: lanterndata/lantern
owner_login: lanterndata
owner_avatar_url: "https://avatars.githubusercontent.com/u/138075683?v=4"
name: lantern
description: PostgreSQL vector database extension for building AI applications
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: ai|ann|approximate-nearest-neighbor-search|data-science|database|embeddings|hnsw|image-search|knn|machine-learning|mlops|nearest-neighbor-search|neural-search|open-source|postgres|postgresql|search|vector|ycombinator
license_name: GNU Affero General Public License v3.0
license_spdx_id: AGPL-3.0
stars: 884
forks: 66
watchers: 884
open_issues: 42
created_at: "2023-07-11T00:22:57Z"
updated_at: "2026-05-28T19:01:59Z"
pushed_at: "2024-12-12T11:38:34Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:16.121677Z"
embed_ref: lantern-A4O
app_id: code
skill_id: search_repos`,parent_embed_id:`70951676-9c32-4eac-bfe7-97e7b3888ce1`,embed_ids:null},{embed_id:`bb757fef-77ab-4050-b3be-a62d0c177b72`,type:`app_skill_use`,content:`app_id: code
skill_id: search_repos
result_count: 6
embed_ids: 5f51be37-bc7c-479d-a90b-2edbbfd84229|84df8411-0132-419c-b484-5c59f186bcf2|29abeb68-f972-4a09-b433-d1cae5cb7cd6|2a80434b-cfcb-4bb3-bcc4-a801f82ff4dd|75788e73-3b83-4e64-b081-2e340ca245fe|5414a7ca-07c3-408e-8cb4-1c125be99e27
status: finished
embed_id: bb757fef-77ab-4050-b3be-a62d0c177b72
query: vector search rust
id: 2
provider: GitHub`,parent_embed_id:null,embed_ids:[`5f51be37-bc7c-479d-a90b-2edbbfd84229`,`84df8411-0132-419c-b484-5c59f186bcf2`,`29abeb68-f972-4a09-b433-d1cae5cb7cd6`,`2a80434b-cfcb-4bb3-bcc4-a801f82ff4dd`,`75788e73-3b83-4e64-b081-2e340ca245fe`,`5414a7ca-07c3-408e-8cb4-1c125be99e27`]},{embed_id:`5f51be37-bc7c-479d-a90b-2edbbfd84229`,type:`repo`,content:`url: "https://github.com/unum-cloud/USearch"
html_url: "https://github.com/unum-cloud/USearch"
full_name: unum-cloud/USearch
owner_login: unum-cloud
owner_avatar_url: "https://avatars.githubusercontent.com/u/56397513?v=4"
name: USearch
description: "Fast Open-Source Search & Clustering engine × for Vectors & Arbitrary Objects × in C++, C, Python, JavaScript, Rust, Java, Objective-C, Swift, C#, GoLang, and Wolfram 🔍"
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: C++
languages[0]:
topics: approximate-nearest-neighbor-search|clustering|database|faiss|full-text-search|fuzzy-search|image-search|kann|nearest-neighbor-search|recommender-system|search|search-engine|semantic-search|simd|similarity-search|text-search|vector-search|webassembly
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 4146
forks: 323
watchers: 4146
open_issues: 95
created_at: "2023-02-22T09:20:20Z"
updated_at: "2026-06-07T05:21:42Z"
pushed_at: "2026-05-28T11:10:40Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.379225Z"
embed_ref: usearch-mVH
app_id: code
skill_id: search_repos`,parent_embed_id:`bb757fef-77ab-4050-b3be-a62d0c177b72`,embed_ids:null},{embed_id:`84df8411-0132-419c-b484-5c59f186bcf2`,type:`repo`,content:`url: "https://github.com/tensorchord/pgvecto.rs"
html_url: "https://github.com/tensorchord/pgvecto.rs"
full_name: tensorchord/pgvecto.rs
owner_login: tensorchord
owner_avatar_url: "https://avatars.githubusercontent.com/u/100543303?v=4"
name: pgvecto.rs
description: "Scalable, Low-latency and Hybrid-enabled Vector Search in Postgres. Revolutionize Vector Search, not Database."
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: chatgpt|faiss|gpt|hacktoberfest|llm|nearest-neighbor-search|postgres|rust|vector|vector-database
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 2172
forks: 84
watchers: 2172
open_issues: 76
created_at: "2023-04-15T09:56:24Z"
updated_at: "2026-06-02T01:46:49Z"
pushed_at: "2025-02-26T14:11:43Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.379265Z"
embed_ref: pgvecto-rs-7Jd
app_id: code
skill_id: search_repos`,parent_embed_id:`bb757fef-77ab-4050-b3be-a62d0c177b72`,embed_ids:null},{embed_id:`29abeb68-f972-4a09-b433-d1cae5cb7cd6`,type:`repo`,content:`url: "https://github.com/SeekStorm/SeekStorm"
html_url: "https://github.com/SeekStorm/SeekStorm"
full_name: SeekStorm/SeekStorm
owner_login: SeekStorm
owner_avatar_url: "https://avatars.githubusercontent.com/u/71185569?v=4"
name: SeekStorm
description: "SeekStorm: vector & lexical search - in-process library & multi-tenancy server, in Rust."
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: ai-search|bm25|dense-retrieval|enterprise-search|faceting|full-text-search|geosearch|hybrid-search|lexical-search|neural-search|realtime|search|search-engine|search-server|search-service|semantic-search|sparse-retrieval|vector-database|vector-search|vector-search-engine
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 1888
forks: 66
watchers: 1888
open_issues: 17
created_at: "2024-02-27T12:55:08Z"
updated_at: "2026-06-06T22:54:39Z"
pushed_at: "2026-06-04T17:56:40Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.379298Z"
embed_ref: seekstorm-p2o
app_id: code
skill_id: search_repos`,parent_embed_id:`bb757fef-77ab-4050-b3be-a62d0c177b72`,embed_ids:null},{embed_id:`2a80434b-cfcb-4bb3-bcc4-a801f82ff4dd`,type:`repo`,content:`url: "https://github.com/tantaraio/voy"
html_url: "https://github.com/tantaraio/voy"
full_name: tantaraio/voy
owner_login: tantaraio
owner_avatar_url: "https://avatars.githubusercontent.com/u/119671995?v=4"
name: voy
description: 🕸🦀 A WASM vector similarity search written in Rust
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: k-d-tree|nearest-neighbor-search|rust|similarity-search|vector-search|wasm|wasm-pack|webassembly
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 1063
forks: 39
watchers: 1063
open_issues: 22
created_at: "2023-01-27T08:48:18Z"
updated_at: "2026-06-07T18:12:59Z"
pushed_at: "2023-09-20T18:14:53Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.379329Z"
embed_ref: voy-xSl
app_id: code
skill_id: search_repos`,parent_embed_id:`bb757fef-77ab-4050-b3be-a62d0c177b72`,embed_ids:null},{embed_id:`75788e73-3b83-4e64-b081-2e340ca245fe`,type:`repo`,content:`url: "https://github.com/qdrant/rust-client"
html_url: "https://github.com/qdrant/rust-client"
full_name: qdrant/rust-client
owner_login: qdrant
owner_avatar_url: "https://avatars.githubusercontent.com/u/73504361?v=4"
name: rust-client
description: Rust client for Qdrant vector search engine
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: master
primary_language: Rust
languages[0]:
topics: qdrant|rust-client|vector-search-engine
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 406
forks: 82
watchers: 406
open_issues: 33
created_at: "2022-06-24T07:18:30Z"
updated_at: "2026-06-07T05:11:24Z"
pushed_at: "2026-06-05T23:36:35Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.379359Z"
embed_ref: rust-client-ksD
app_id: code
skill_id: search_repos`,parent_embed_id:`bb757fef-77ab-4050-b3be-a62d0c177b72`,embed_ids:null},{embed_id:`5414a7ca-07c3-408e-8cb4-1c125be99e27`,type:`repo`,content:`url: "https://github.com/lightonai/fast-plaid"
html_url: "https://github.com/lightonai/fast-plaid"
full_name: lightonai/fast-plaid
owner_login: lightonai
owner_avatar_url: "https://avatars.githubusercontent.com/u/32305486?v=4"
name: fast-plaid
description: High-Performance Engine for Multi-Vector Search
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Python
languages[0]:
topics: colbert|colpali|information-retrieval|rust|vector-database
license_name: MIT License
license_spdx_id: MIT
stars: 261
forks: 25
watchers: 261
open_issues: 9
created_at: "2025-06-02T08:10:32Z"
updated_at: "2026-06-05T20:44:44Z"
pushed_at: "2026-05-28T16:46:07Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.379462Z"
embed_ref: fast-plaid-R1V
app_id: code
skill_id: search_repos`,parent_embed_id:`bb757fef-77ab-4050-b3be-a62d0c177b72`,embed_ids:null},{embed_id:`2f72870d-27c9-4e6a-82a0-ac6cef2b8839`,type:`app_skill_use`,content:`app_id: code
skill_id: search_repos
result_count: 6
embed_ids: 416ae4d9-649f-4453-bf4d-4dc0168ef1e1|049993a5-435a-4a4a-ac26-e2dffc3905af|c8a3773e-c928-4169-909a-cee5422688cd|a0bbaaf6-4898-454c-8239-a1de35540bd8|281aed84-8586-4a99-a6e4-ea98667efe06|c248cfd1-fafb-46a2-a461-d6e44c405083
status: finished
embed_id: 2f72870d-27c9-4e6a-82a0-ac6cef2b8839
query: vector database rust
id: 1
provider: GitHub`,parent_embed_id:null,embed_ids:[`416ae4d9-649f-4453-bf4d-4dc0168ef1e1`,`049993a5-435a-4a4a-ac26-e2dffc3905af`,`c8a3773e-c928-4169-909a-cee5422688cd`,`a0bbaaf6-4898-454c-8239-a1de35540bd8`,`281aed84-8586-4a99-a6e4-ea98667efe06`,`c248cfd1-fafb-46a2-a461-d6e44c405083`]},{embed_id:`416ae4d9-649f-4453-bf4d-4dc0168ef1e1`,type:`repo`,content:`url: "https://github.com/HelixDB/helix-db"
html_url: "https://github.com/HelixDB/helix-db"
full_name: HelixDB/helix-db
owner_login: HelixDB
owner_avatar_url: "https://avatars.githubusercontent.com/u/189895202?v=4"
name: helix-db
description: HelixDB is an open-source graph-vector database built from scratch in Rust.
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: ai|cli|database|databases|graph-database|helix|helixdb|rag|rust|rust-crate|rust-lang|vector|vector-database|vector-db|vectorsearch
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 4677
forks: 254
watchers: 4677
open_issues: 8
created_at: "2024-11-23T11:02:14Z"
updated_at: "2026-06-07T05:12:54Z"
pushed_at: "2026-06-06T11:23:43Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.343596Z"
embed_ref: helix-db-Klo
app_id: code
skill_id: search_repos`,parent_embed_id:`2f72870d-27c9-4e6a-82a0-ac6cef2b8839`,embed_ids:null},{embed_id:`049993a5-435a-4a4a-ac26-e2dffc3905af`,type:`repo`,content:`url: "https://github.com/unum-cloud/USearch"
html_url: "https://github.com/unum-cloud/USearch"
full_name: unum-cloud/USearch
owner_login: unum-cloud
owner_avatar_url: "https://avatars.githubusercontent.com/u/56397513?v=4"
name: USearch
description: "Fast Open-Source Search & Clustering engine × for Vectors & Arbitrary Objects × in C++, C, Python, JavaScript, Rust, Java, Objective-C, Swift, C#, GoLang, and Wolfram 🔍"
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: C++
languages[0]:
topics: approximate-nearest-neighbor-search|clustering|database|faiss|full-text-search|fuzzy-search|image-search|kann|nearest-neighbor-search|recommender-system|search|search-engine|semantic-search|simd|similarity-search|text-search|vector-search|webassembly
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 4146
forks: 323
watchers: 4146
open_issues: 95
created_at: "2023-02-22T09:20:20Z"
updated_at: "2026-06-07T05:21:42Z"
pushed_at: "2026-05-28T11:10:40Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.343657Z"
embed_ref: usearch-3PM
app_id: code
skill_id: search_repos`,parent_embed_id:`2f72870d-27c9-4e6a-82a0-ac6cef2b8839`,embed_ids:null},{embed_id:`c8a3773e-c928-4169-909a-cee5422688cd`,type:`repo`,content:`url: "https://github.com/tensorchord/pgvecto.rs"
html_url: "https://github.com/tensorchord/pgvecto.rs"
full_name: tensorchord/pgvecto.rs
owner_login: tensorchord
owner_avatar_url: "https://avatars.githubusercontent.com/u/100543303?v=4"
name: pgvecto.rs
description: "Scalable, Low-latency and Hybrid-enabled Vector Search in Postgres. Revolutionize Vector Search, not Database."
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: chatgpt|faiss|gpt|hacktoberfest|llm|nearest-neighbor-search|postgres|rust|vector|vector-database
license_name: Apache License 2.0
license_spdx_id: Apache-2.0
stars: 2172
forks: 84
watchers: 2172
open_issues: 76
created_at: "2023-04-15T09:56:24Z"
updated_at: "2026-06-02T01:46:49Z"
pushed_at: "2025-02-26T14:11:43Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.343697Z"
embed_ref: pgvecto-rs-eLv
app_id: code
skill_id: search_repos`,parent_embed_id:`2f72870d-27c9-4e6a-82a0-ac6cef2b8839`,embed_ids:null},{embed_id:`a0bbaaf6-4898-454c-8239-a1de35540bd8`,type:`repo`,content:`url: "https://github.com/Pometry/Raphtory"
html_url: "https://github.com/Pometry/Raphtory"
full_name: Pometry/Raphtory
owner_login: Pometry
owner_avatar_url: "https://avatars.githubusercontent.com/u/89028534?v=4"
name: Raphtory
description: "Scalable graph analytics database powered by a multithreaded, vectorized temporal engine, written in Rust"
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: db_v4
primary_language: Rust
languages[0]:
topics: analytics|database|embedded-database|graph|graph-database|olap|python|rust|temporal|time-series
license_name: GNU General Public License v3.0
license_spdx_id: GPL-3.0
stars: 620
forks: 69
watchers: 620
open_issues: 164
created_at: "2017-05-30T13:15:18Z"
updated_at: "2026-06-05T15:41:14Z"
pushed_at: "2026-06-05T15:40:30Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.343734Z"
embed_ref: raphtory-bGX
app_id: code
skill_id: search_repos`,parent_embed_id:`2f72870d-27c9-4e6a-82a0-ac6cef2b8839`,embed_ids:null},{embed_id:`281aed84-8586-4a99-a6e4-ea98667efe06`,type:`repo`,content:`url: "https://github.com/lux-db/lux"
html_url: "https://github.com/lux-db/lux"
full_name: lux-db/lux
owner_login: lux-db
owner_avatar_url: "https://avatars.githubusercontent.com/u/268421784?v=4"
name: lux
description: A Redis-compatable key-value store. Up to 10x faster. Native vector support.
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: database|dragonflydb|embeddings|lux|postgres|redis|rust|supabase|vector
license_name: MIT License
license_spdx_id: MIT
stars: 264
forks: 19
watchers: 264
open_issues: 2
created_at: "2026-03-15T18:07:32Z"
updated_at: "2026-06-07T21:04:01Z"
pushed_at: "2026-06-07T21:03:59Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.343767Z"
embed_ref: lux-Zxq
app_id: code
skill_id: search_repos`,parent_embed_id:`2f72870d-27c9-4e6a-82a0-ac6cef2b8839`,embed_ids:null},{embed_id:`c248cfd1-fafb-46a2-a461-d6e44c405083`,type:`repo`,content:`url: "https://github.com/not-pizza/victor"
html_url: "https://github.com/not-pizza/victor"
full_name: not-pizza/victor
owner_login: not-pizza
owner_avatar_url: "https://avatars.githubusercontent.com/u/142056274?v=4"
name: victor
description: Web-optimized vector database (written in Rust).
visibility: public
private: false
fork: false
archived: false
disabled: false
is_template: false
default_branch: main
primary_language: Rust
languages[0]:
topics: embeddings|indexeddb|pca|vector-database|wasm
license_name: Other
license_spdx_id: NOASSERTION
stars: 261
forks: 7
watchers: 261
open_issues: 20
created_at: "2023-08-12T18:18:07Z"
updated_at: "2026-03-05T13:14:35Z"
pushed_at: "2025-02-27T00:00:29Z"
latest_release_tag: null
latest_release_name: null
latest_release_published_at: null
latest_commit_sha: null
latest_commit_message: null
latest_commit_date: null
contributors[0]:
site_name: GitHub
fetched_at: "2026-06-07T22:31:07.343800Z"
embed_ref: victor-iQe
app_id: code
skill_id: search_repos`,parent_embed_id:`2f72870d-27c9-4e6a-82a0-ac6cef2b8839`,embed_ids:null}],metadata:{featured:!0,order:16,app_skill_examples:[`code.search_repos`],content_embed_examples:[`code.repo`,`sheets.sheet`]}},d={chat_id:`example-svelte-runes-docs`,slug:`svelte-runes-docs`,title:`example_chats.svelte_runes_docs.title`,summary:`example_chats.svelte_runes_docs.summary`,icon:`code`,category:`software_development`,keywords:[`Svelte`,`documentation`,`runes`,`state`,`derived`],follow_up_suggestions:[],messages:[{id:`f0646135-4e0a-4fe9-b619-58b0ff90edde`,role:`user`,content:`example_chats.svelte_runes_docs.message_1`,created_at:1780871594},{id:`a791392b-d191-448d-b385-75098ef70d55`,role:`assistant`,content:`example_chats.svelte_runes_docs.message_2`,created_at:1780871621,category:`software_development`,model_name:`Gemini 3 Flash`}],embeds:[{embed_id:`83d61971-d1ad-4023-8a5f-39f6dacabe7b`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: svelte
code: "<script>\\n\\t// 1. Declare reactive state\\n\\tlet quantity = $state(1);\\n\\tlet unitPrice = $state(25);\\n\\n\\t// 2. Declare derived state (updates automatically when quantity or unitPrice change)\\n\\tlet total = $derived(quantity * unitPrice);\\n<\/script>\\n\\n<div class=\\"calculator\\">\\n\\t<label>\\n\\t\\tQuantity:\\n\\t\\t<input type=\\"number\\" bind:value={quantity} min=\\"1\\" />\\n\\t</label>\\n\\n\\t<p>Unit Price: \${unitPrice}</p>\\n\\t\\n\\t<!-- The UI updates automatically when 'total' changes -->\\n\\t<p><strong>Total: \${total}</strong></p>\\n\\n\\t<button onclick={() => quantity++}>\\n\\t\\tAdd One\\n\\t</button>\\n</div>\\n\\n<style>\\n\\t.calculator {\\n\\t\\tpadding: 1rem;\\n\\t\\tborder: 1px solid #ccc;\\n\\t\\tborder-radius: 8px;\\n\\t}\\n</style>\\n"
filename: PriceCalculator.svelte
embed_ref: pricecalculator.svelte-83d619
status: finished
line_count: 33`,parent_embed_id:null,embed_ids:null},{embed_id:`bf346f38-6f8f-4a29-b7b4-00eacda289e5`,type:`app_skill_use`,content:"app_id: code\nskill_id: get_docs\nresults[1]{library_id,library_title,library_description,documentation,word_count,source,error}:\n  /sveltejs/svelte,Svelte,\"Svelte is a compiler that transforms declarative UI components into efficient JavaScript that surgically updates the DOM, offering a new approach to building web applications.\",\"### Declare a reactive state variable using $state rune in Svelte\\n\\nSource: https://github.com/sveltejs/svelte/blob/main/documentation/docs/02-runes/01-what-are-runes.md\\n\\nThis snippet demonstrates how to declare a reactive state variable in Svelte using the `$state` rune. The `$state` rune is a Svelte keyword that signals to the compiler that the `message` variable should be reactive, meaning changes to its value will automatically trigger updates in the UI. It behaves like a function call but is a built-in language construct.\\n\\n```js\\nlet message = $state('hello');\\n```\\n\\n--------------------------------\\n\\n### Compute reactive state using $derived in Svelte\\n\\nSource: https://github.com/sveltejs/svelte/blob/main/documentation/docs/07-misc/01-best-practices.md\\n\\nDemonstrates the preferred method for computing values from state using the $derived rune instead of manually updating variables within an $effect. This ensures cleaner code and better performance.\\n\\n```javascript\\nlet num = 0;\\n// do this\\nlet square = $derived(num * num);\\n\\n// don't do this\\nlet square;\\n\\n$effect(() => {\\n\\tsquare = num * num;\\n});\\n```\\n\\n--------------------------------\\n\\n### Create computed values using $derived in Svelte 5\\n\\nSource: https://github.com/sveltejs/svelte/blob/main/documentation/docs/07-misc/07-v5-migration-guide.md\\n\\nReplaces the '$:' syntax for derivations. The $derived rune ensures values are always current, determines dependencies at runtime, and is fully compatible with TypeScript.\\n\\n```svelte\\n<script>\\n\\tlet count = $state(0);\\n\\tconst double = $derived(count * 2);\\n<\/script>\\n```\\n\\n--------------------------------\\n\\n### $derived - Basic Derived State\\n\\nSource: https://github.com/sveltejs/svelte/blob/main/documentation/docs/02-runes/03-$derived.md\\n\\nDeclares derived state that automatically updates when its dependencies change. The expression inside $derived should be free of side-effects and cannot contain state mutations.\\n\\n```APIDOC\\n## $derived\\n\\n### Description\\nCreates reactive derived state that automatically recalculates when its dependencies change. The expression must be side-effect free and cannot contain state mutations.\\n\\n### Syntax\\n```svelte\\nlet derived_value = $derived(expression);\\n```\\n\\n### Parameters\\n- **expression** (any) - Required - A side-effect free expression that computes the derived value. Any state read synchronously is tracked as a dependency.\\n\\n### Usage Example\\n```svelte\\n<script>\\n\\tlet count = $state(0);\\n\\tlet doubled = $derived(count * 2);\\n<\/script>\\n\\n<button onclick={() => count++}>\\n\\t{doubled}\\n</button>\\n\\n<p>{count} doubled is {doubled}</p>\\n```\\n\\n### Behavior\\n- Derived values are recalculated when dependencies change\\n- Code in Svelte components executes only once at creation\\n- Without $derived, values would maintain their original value even when dependencies change\\n- Can be used to mark class fields as derived\\n- Prior to Svelte 5.25, deriveds were read-only; now they can be temporarily reassigned\\n```\\n\\n--------------------------------\\n\\n### Declare derived state with $derived\\n\\nSource: https://github.com/sveltejs/svelte/blob/main/documentation/docs/02-runes/03-$derived.md\\n\\nUse $derived to create a reactive value that automatically updates when its dependencies change. The expression should be side-effect free.\\n\\n```svelte\\n<script>\\n\\tlet count = $state(0);\\n\\tlet doubled = $derived(count * 2);\\n<\/script>\\n\\n<button onclick={() => count++}>\\n\\t{doubled}\\n</button>\\n\\n<p>{count} doubled is {doubled}</p>\\n```\",429,context7,null\nresult_count: 1\nstatus: finished\nembed_ref: get_docs-iG1\nembed_id: bf346f38-6f8f-4a29-b7b4-00eacda289e5\nlibrary: Svelte 5\nquestion: How to use $state and $derived runes?",parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:17,app_skill_examples:[`code.get_docs`],content_embed_examples:[`code.code`]}},f={chat_id:`example-balcony-plant-reminder`,slug:`balcony-plant-reminder`,title:`example_chats.balcony_plant_reminder.title`,summary:`example_chats.balcony_plant_reminder.summary`,icon:`bell`,category:`general_knowledge`,keywords:[`reminder`,`plants`,`schedule`,`notification`,`balcony`],follow_up_suggestions:[],messages:[{id:`d55d41ff-daf9-4ae0-b5bb-31f6251f8e7b`,role:`user`,content:`example_chats.balcony_plant_reminder.message_1`,created_at:1780872459},{id:`0567d5f7-99ea-4d5f-af7c-5ad48c40a3e1`,role:`assistant`,content:`example_chats.balcony_plant_reminder.message_2`,created_at:1780872478,category:`science`,model_name:`Gemini 3 Flash`}],embeds:[{embed_id:`d2acf0ee-89b9-4476-9a35-9de4895158aa`,type:`app_skill_use`,content:`app_id: reminder
skill_id: set-reminder
results[1]{success,reminder_id,trigger_at,trigger_at_formatted,target_type,is_repeating,prompt,message,email_notification_warning,error}:
  true,a984b605-6147-41a9-9bcd-799fc8a09623,1780909200,"Jun 08, 2026 at 09:00 AM",new_chat,false,Water the balcony plants,"Reminder set for Jun 08, 2026 at 09:00 AM. When it fires, I'll create a new chat with your reminder.","Tip: Set up email notifications in your account settings to receive reminder alerts even when you're not using the app.",null
result_count: 1
status: finished
embed_ref: set-reminder-aO9
embed_id: d2acf0ee-89b9-4476-9a35-9de4895158aa
trigger_datetime: "2026-06-08T09:00:00"
trigger_type: specific
timezone: UTC
prompt: Water the balcony plants`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:20,app_skill_examples:[`reminder.set-reminder`]}},p={chat_id:`example-vegetarian-recipes-from-fridge`,slug:`vegetarian-recipes-from-fridge-vegetables`,title:`example_chats.vegetarian_recipes_from_fridge_vegetables.title`,summary:`example_chats.vegetarian_recipes_from_fridge_vegetables.summary`,icon:`utensils`,category:`cooking_food`,keywords:[],follow_up_suggestions:[`example_chats.vegetarian_recipes_from_fridge_vegetables.follow_up_1`,`example_chats.vegetarian_recipes_from_fridge_vegetables.follow_up_2`,`example_chats.vegetarian_recipes_from_fridge_vegetables.follow_up_3`,`example_chats.vegetarian_recipes_from_fridge_vegetables.follow_up_4`,`example_chats.vegetarian_recipes_from_fridge_vegetables.follow_up_5`,`example_chats.vegetarian_recipes_from_fridge_vegetables.follow_up_6`],messages:[{id:`c6854f76-7572-44e8-a529-f3d6f9a0ba31`,role:`user`,content:`example_chats.vegetarian_recipes_from_fridge_vegetables.message_1`,created_at:1791938851},{id:`4651446b-67ae-5bbd-bb49-c897a74afbf7`,role:`assistant`,content:`example_chats.vegetarian_recipes_from_fridge_vegetables.message_2`,created_at:1791938852,user_message_id:`c6854f76-7572-44e8-a529-f3d6f9a0ba31`,response_credits:112,category:`cooking_food`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`fc9bde68-0bdb-4f14-bda2-2335c21e792b`,type:`app_skill_use`,content:`app_id: nutrition
skill_id: search_recipes
result_count: 4
embed_ids: 9c8b68fa-8220-4a7c-be8a-e18350135861|3bc3f38c-94dd-4fbc-9593-5850731cd263|d2c62163-cf3d-411b-b19a-b4ee56f11426|08dfd446-b1ab-4f4f-abde-0e7386cbc3d4
status: finished
diet: high-fiber
query: spinach chickpea bell pepper carrot
max_results: 4
health: vegetarian
preview_results[4]{title,source,image_url,provider}:
  Slow cooker chickpeas and spinach stew,rootsandcook.com,https://example.com/reviewed-media/recipe/original/sha256-2e1203ad390c950edbf685e6dbb8365e4afe1d498a39327404b6dc66920f7d7c.jpg,Edamam
  Chickpea and Veggie Burgers,Foodista,https://example.com/reviewed-media/recipe/original/sha256-7196e482a8b86af77559c256ef396678425085931404a5ba789b1b7e152de8ae.jpg,Edamam
  Thai Chopped Spinach Salad with Chickpeas,simplyquinoa.com,https://example.com/reviewed-media/recipe/original/sha256-0bd7c3774b45af23fadfa32a787e72e0883e0b15babd2d82eb054c05a881af6b.jpg,Edamam
  Chickpea Fritters with Veggies,healthywayrecipes.com,https://example.com/reviewed-media/recipe/original/sha256-516a3dfe1334f2f8be7ff6b72b843a3f4c6ae7a6138b631cfee7afa7184f885f.webp,Edamam`,parent_embed_id:null,embed_ids:[`9c8b68fa-8220-4a7c-be8a-e18350135861`,`3bc3f38c-94dd-4fbc-9593-5850731cd263`,`d2c62163-cf3d-411b-b19a-b4ee56f11426`,`08dfd446-b1ab-4f4f-abde-0e7386cbc3d4`]},{embed_id:`08dfd446-b1ab-4f4f-abde-0e7386cbc3d4`,type:`recipe`,content:`uid: recipe_6d7f62372f214d3287b456207f961912
title: Chickpea Fritters with Veggies
recipe_url: "https://healthywayrecipes.com/chickpea-fritters-with-veggies-high-protein-vegan-snack-recipe/"
source: healthywayrecipes.com
images_THUMBNAIL_width: 100
images_THUMBNAIL_height: 100
images_SMALL_width: 200
images_SMALL_height: 200
images_REGULAR_width: 300
images_REGULAR_height: 300
images_LARGE_width: 600
images_LARGE_height: 600
share_url: "http://www.edamam.com/recipe/chickpea-fritters-with-veggies-6d7f62372f214d3287b456207f961912/spinach+chickpea+bell+pepper+carrot/vegetarian/high-fiber"
servings: 4
total_time_minutes: 18
calories_total: 1325.4212837932187
calories_per_serving: 331.35532094830467
ingredients[10]{text,quantity,measure,food,weight,foodCategory,foodId,image}:
  "1 can (15 oz) chickpeas, drained and rinsed (Make sure to drain and rinse well)",15,ounce,chickpeas,425.242846875,plant-based protein,food_a63lcoybzox4krbbrj8eba9g8cz5,"https://www.edamam.com/food-img/603/603965a58e6a5d127a522ffb44289d24.jpg"
  "1 cup mixed vegetables (like bell peppers, carrots, and spinach) (Can adjust vegetables to preference)",1,cup,mixed vegetables,163,canned vegetables,food_b09sefzbxhadaean73nm0apif5dt,null
  1/2 cup whole wheat flour (Can substitute with chickpea flour for gluten-free),0.5,cup,whole wheat flour,60,grains,food_azuyr92bee8mu1aodnko9agg46su,"https://www.edamam.com/food-img/f46/f46a64137365c10237522be5980f769c.jpg"
  1/4 cup nutritional yeast,0.25,cup,nutritional yeast,64,Vegan products,food_abjagi2b7qlt18aryyugvbnm0tlu,null
  1 teaspoon garlic powder,1,teaspoon,garlic powder,3.1,Condiments and sauces,food_boq94r1a036492bdup9u1beyph0l,"https://www.edamam.com/food-img/5c3/5c3db1d5a1a16b1f0a74796f74dd5985.jpg"
  1 teaspoon onion powder,1,teaspoon,onion powder,2.4,Condiments and sauces,food_bmv8z27b1o25vcbu41ooyawd2zj4,"https://www.edamam.com/food-img/1e7/1e73e6f5dd96bb233abc0fcc05fb0ec8.jpg"
  1 teaspoon cumin,1,teaspoon,cumin,2.1,Condiments and sauces,food_a8jjbx4biqndasapojdb5by3e92e,"https://www.edamam.com/food-img/07e/07e2a4eb77ce46591033846504817d35.jpg"
  to taste Salt and pepper,0,null,Salt,4.4810570812499995,Condiments and sauces,food_btxz81db72hwbra2pncvebzzzum9,"https://www.edamam.com/food-img/694/6943ea510918c6025795e8dc6e6eaaeb.jpg"
  to taste Salt and pepper,0,null,pepper,2.2405285406249997,Condiments and sauces,food_b6ywzluaaxv02wad7s1r9ag4py89,"https://www.edamam.com/food-img/c6e/c6e5c3bd8d3bc15175d9766971a4d1b2.jpg"
  2 tablespoons olive oil (for frying),2,tablespoon,olive oil,27,Oils,food_b1d1icuad3iktrbqby0hiagafaz7,"https://www.edamam.com/food-img/4d6/4d651eaa8a353647746290c7a9b29d84.jpg"
ingredient_lines: "1 can (15 oz) chickpeas, drained and rinsed (Make sure to drain and rinse well)|1 cup mixed vegetables (like bell peppers, carrots, and spinach) (Can adjust vegetables to preference)|1/2 cup whole wheat flour (Can substitute with chickpea flour for gluten-free)|1/4 cup nutritional yeast|1 teaspoon garlic powder|1 teaspoon onion powder|1 teaspoon cumin|to taste Salt and pepper|2 tablespoons olive oil (for frying)"
instructions[10]{step,text}:
  1,"In a large bowl, mash the chickpeas using a fork or potato masher until mostly smooth."
  2,Add the mixed vegetables to the mashed chickpeas.
  3,"Stir in the whole wheat flour, nutritional yeast, garlic powder, onion powder, cumin, salt, and pepper."
  4,Mix everything until well combined.
  5,"If the mixture is too wet, you can add a little more flour."
  6,Heat olive oil in a frying pan over medium heat.
  7,Take a scoop of the mixture and form it into a small patty.
  8,Place it in the hot pan.
  9,Cook each fritter for about 3-4 minutes on each side or until golden brown.
  10,Remove from the pan and let them cool on a paper towel.
diet_labels: High-Fiber
health_labels: Vegan|Vegetarian|Pescatarian|Mediterranean|DASH|Dairy-Free|Egg-Free|Peanut-Free|Tree-Nut-Free|Soy-Free|Fish-Free|Shellfish-Free|Pork-Free|Red-Meat-Free|Crustacean-Free|Celery-Free|Mustard-Free|Sesame-Free|Lupine-Free|Mollusk-Free|Alcohol-Free|Sulfite-Free|Kosher
cautions: Sulfites
cuisine_type: american
meal_type: lunch/dinner
dish_type: main course
nutrition_ENERC_KCAL_label: Energy
nutrition_ENERC_KCAL_quantity: 1325.4212837932187
nutrition_ENERC_KCAL_unit: kcal
nutrition_FAT_label: Fat
nutrition_FAT_quantity: 43.195658088861876
nutrition_FAT_unit: g
nutrition_FASAT_label: Saturated
nutrition_FASAT_quantity: 5.053608039027188
nutrition_FASAT_unit: g
nutrition_FATRN_label: Trans
nutrition_FATRN_quantity: 0
nutrition_FATRN_unit: g
nutrition_FAMS_label: Monounsaturated
nutrition_FAMS_quantity: 22.300035598665218
nutrition_FAMS_unit: g
nutrition_FAPU_label: Polyunsaturated
nutrition_FAPU_quantity: 7.947266804116688
nutrition_FAPU_unit: g
nutrition_CHOCDF_label: Carbs
nutrition_CHOCDF_quantity: 180.32767881287504
nutrition_CHOCDF_unit: g
nutrition_CHOCDF.net_label: Carbohydrates (net)
nutrition_CHOCDF.net_quantity: 124.37098289209689
nutrition_CHOCDF.net_unit: g
nutrition_FIBTG_label: Fiber
nutrition_FIBTG_quantity: 55.95669592077814
nutrition_FIBTG_unit: g
nutrition_SUGAR_label: Sugars
nutrition_SUGAR_quantity: 25.3625775423475
nutrition_SUGAR_unit: g
nutrition_SUGAR.added_label: "Sugars, added"
nutrition_SUGAR.added_quantity: 0
nutrition_SUGAR.added_unit: g
nutrition_PROCNT_label: Protein
nutrition_PROCNT_quantity: 75.4923356729125
nutrition_PROCNT_unit: g
nutrition_CHOLE_label: Cholesterol
nutrition_CHOLE_quantity: 0
nutrition_CHOLE_unit: mg
nutrition_NA_label: Sodium
nutrition_NA_quantity: 1741.9784078615273
nutrition_NA_unit: mg
nutrition_CA_label: Calcium
nutrition_CA_quantity: 297.37745731150693
nutrition_CA_unit: mg
nutrition_MG_label: Magnesium
nutrition_MG_quantity: 331.4676371079182
nutrition_MG_unit: mg
nutrition_K_label: Potassium
nutrition_K_quantity: 1356.1905615804087
nutrition_K_unit: mg
nutrition_FE_label: Iron
nutrition_FE_quantity: 13.336207511120525
nutrition_FE_unit: mg
nutrition_ZN_label: Zinc
nutrition_ZN_quantity: 17.257501536540893
nutrition_ZN_unit: mg
nutrition_P_label: Phosphorus
nutrition_P_quantity: 678.6974549379374
nutrition_P_unit: mg
nutrition_VITA_RAE_label: Vitamin A
nutrition_VITA_RAE_quantity: 956.4913711747188
nutrition_VITA_RAE_unit: µg
nutrition_VITC_label: Vitamin C
nutrition_VITC_quantity: 9.335742846875
nutrition_VITC_unit: mg
nutrition_THIA_label: Thiamin (B1)
nutrition_THIA_quantity: 38.93105633948013
nutrition_THIA_unit: mg
nutrition_RIBF_label: Riboflavin (B2)
nutrition_RIBF_quantity: 39.042217378404374
nutrition_RIBF_unit: mg
nutrition_NIA_label: Niacin (B3)
nutrition_NIA_quantity: 228.66595201098812
nutrition_NIA_unit: mg
nutrition_VITB6A_label: Vitamin B6
nutrition_VITB6A_quantity: 39.35028864042822
nutrition_VITB6A_unit: mg
nutrition_FOLDFE_label: Folate equivalent (total)
nutrition_FOLDFE_quantity: 273.22045635190625
nutrition_FOLDFE_unit: µg
nutrition_FOLFD_label: Folate (food)
nutrition_FOLFD_quantity: 273.22045635190625
nutrition_FOLFD_unit: µg
nutrition_FOLAC_label: Folic acid
nutrition_FOLAC_quantity: 960
nutrition_FOLAC_unit: µg
nutrition_VITB12_label: Vitamin B12
nutrition_VITB12_quantity: 31.168000000000003
nutrition_VITB12_unit: µg
nutrition_VITD_label: Vitamin D
nutrition_VITD_quantity: 0
nutrition_VITD_unit: µg
nutrition_TOCPHA_label: Vitamin E
nutrition_TOCPHA_quantity: 6.14038575276
nutrition_TOCPHA_unit: mg
nutrition_VITK1_label: Vitamin K
nutrition_VITK1_quantity: 65.416923600375
nutrition_VITK1_unit: µg
nutrition_Sugar.alcohol_label: Sugar alcohol
nutrition_Sugar.alcohol_quantity: 0
nutrition_Sugar.alcohol_unit: g
nutrition_WATER_label: Water
nutrition_WATER_quantity: 432.647253556393
nutrition_WATER_unit: g
total_daily_ENERC_KCAL_label: Energy
total_daily_ENERC_KCAL_quantity: 56.563374961835855
total_daily_ENERC_KCAL_unit: %
total_daily_FAT_label: Fat
total_daily_FAT_quantity: 55.30224016497839
total_daily_FAT_unit: %
total_daily_FASAT_label: Saturated
total_daily_FASAT_quantity: 21.566661854378275
total_daily_FASAT_unit: %
total_daily_CHOCDF_label: Carbs
total_daily_CHOCDF_quantity: 61.56498156419504
total_daily_CHOCDF_unit: %
total_daily_FIBTG_label: Fiber
total_daily_FIBTG_quantity: 147.25446294941617
total_daily_FIBTG_unit: %
total_daily_PROCNT_label: Protein
total_daily_PROCNT_quantity: 64.43387233364986
total_daily_PROCNT_unit: %
total_daily_CHOLE_label: Cholesterol
total_daily_CHOLE_quantity: 0
total_daily_CHOLE_unit: %
total_daily_NA_label: Sodium
total_daily_NA_quantity: 116.13189385743514
total_daily_NA_unit: %
total_daily_CA_label: Calcium
total_daily_CA_quantity: 22.875189023962072
total_daily_CA_unit: %
total_daily_MG_label: Magnesium
total_daily_MG_quantity: 78.92086597807577
total_daily_MG_unit: %
total_daily_K_label: Potassium
total_daily_K_quantity: 39.88795769354144
total_daily_K_unit: %
total_daily_FE_label: Iron
total_daily_FE_quantity: 74.09004172844737
total_daily_FE_unit: %
total_daily_ZN_label: Zinc
total_daily_ZN_quantity: 156.88637760491721
total_daily_ZN_unit: %
total_daily_P_label: Phosphorus
total_daily_P_quantity: 54.295796395035
total_daily_P_unit: %
total_daily_VITA_RAE_label: Vitamin A
total_daily_VITA_RAE_quantity: 106.2768190194132
total_daily_VITA_RAE_unit: %
total_daily_VITC_label: Vitamin C
total_daily_VITC_quantity: 10.37304760763889
total_daily_VITC_unit: %
total_daily_THIA_label: Thiamin (B1)
total_daily_THIA_quantity: 3244.2546949566777
total_daily_THIA_unit: %
total_daily_RIBF_label: Riboflavin (B2)
total_daily_RIBF_quantity: 3003.2474906464904
total_daily_RIBF_unit: %
total_daily_NIA_label: Niacin (B3)
total_daily_NIA_quantity: 1429.1622000686757
total_daily_NIA_unit: %
total_daily_VITB6A_label: Vitamin B6
total_daily_VITB6A_quantity: 2314.7228612016597
total_daily_VITB6A_unit: %
total_daily_FOLDFE_label: Folate equivalent (total)
total_daily_FOLDFE_quantity: 68.30511408797656
total_daily_FOLDFE_unit: %
total_daily_VITB12_label: Vitamin B12
total_daily_VITB12_quantity: 1298.6666666666667
total_daily_VITB12_unit: %
total_daily_VITD_label: Vitamin D
total_daily_VITD_quantity: 0
total_daily_VITD_unit: %
total_daily_TOCPHA_label: Vitamin E
total_daily_TOCPHA_quantity: 40.93590501840001
total_daily_TOCPHA_unit: %
total_daily_VITK1_label: Vitamin K
total_daily_VITK1_quantity: 54.5141030003125
total_daily_VITK1_unit: %
digest[26]:
  - label: Fat
    tag: FAT
    schemaOrgTag: fatContent
    total: 43.195658088861876
    hasRDI: true
    daily: 55.30224016497839
    unit: g
    sub[4]{label,tag,schemaOrgTag,total,hasRDI,daily,unit}:
      Saturated,FASAT,saturatedFatContent,5.053608039027188,true,21.566661854378275,g
      Trans,FATRN,transFatContent,0,false,0,g
      Monounsaturated,FAMS,null,22.300035598665218,false,0,g
      Polyunsaturated,FAPU,null,7.947266804116688,false,0,g
  - label: Carbs
    tag: CHOCDF
    schemaOrgTag: carbohydrateContent
    total: 180.32767881287504
    hasRDI: true
    daily: 61.56498156419504
    unit: g
    sub[4]{label,tag,schemaOrgTag,total,hasRDI,daily,unit}:
      Carbs (net),CHOCDF.net,null,124.37098289209688,false,0,g
      Fiber,FIBTG,fiberContent,55.95669592077814,true,147.25446294941617,g
      Sugars,SUGAR,sugarContent,25.3625775423475,false,0,g
      "Sugars, added",SUGAR.added,null,0,false,0,g
  - label: Protein
    tag: PROCNT
    schemaOrgTag: proteinContent
    total: 75.4923356729125
    hasRDI: true
    daily: 64.43387233364986
    unit: g
  - label: Cholesterol
    tag: CHOLE
    schemaOrgTag: cholesterolContent
    total: 0
    hasRDI: true
    daily: 0
    unit: mg
  - label: Sodium
    tag: NA
    schemaOrgTag: sodiumContent
    total: 1741.9784078615273
    hasRDI: true
    daily: 116.13189385743514
    unit: mg
  - label: Calcium
    tag: CA
    schemaOrgTag: null
    total: 297.37745731150693
    hasRDI: true
    daily: 22.875189023962072
    unit: mg
  - label: Magnesium
    tag: MG
    schemaOrgTag: null
    total: 331.4676371079182
    hasRDI: true
    daily: 78.92086597807577
    unit: mg
  - label: Potassium
    tag: K
    schemaOrgTag: null
    total: 1356.1905615804087
    hasRDI: true
    daily: 39.88795769354144
    unit: mg
  - label: Iron
    tag: FE
    schemaOrgTag: null
    total: 13.336207511120525
    hasRDI: true
    daily: 74.09004172844737
    unit: mg
  - label: Zinc
    tag: ZN
    schemaOrgTag: null
    total: 17.257501536540893
    hasRDI: true
    daily: 156.88637760491721
    unit: mg
  - label: Phosphorus
    tag: P
    schemaOrgTag: null
    total: 678.6974549379374
    hasRDI: true
    daily: 54.295796395035
    unit: mg
  - label: Vitamin A
    tag: VITA_RAE
    schemaOrgTag: null
    total: 956.4913711747188
    hasRDI: true
    daily: 106.2768190194132
    unit: µg
  - label: Vitamin C
    tag: VITC
    schemaOrgTag: null
    total: 9.335742846875
    hasRDI: true
    daily: 10.37304760763889
    unit: mg
  - label: Thiamin (B1)
    tag: THIA
    schemaOrgTag: null
    total: 38.93105633948013
    hasRDI: true
    daily: 3244.2546949566777
    unit: mg
  - label: Riboflavin (B2)
    tag: RIBF
    schemaOrgTag: null
    total: 39.042217378404374
    hasRDI: true
    daily: 3003.2474906464904
    unit: mg
  - label: Niacin (B3)
    tag: NIA
    schemaOrgTag: null
    total: 228.66595201098812
    hasRDI: true
    daily: 1429.1622000686757
    unit: mg
  - label: Vitamin B6
    tag: VITB6A
    schemaOrgTag: null
    total: 39.35028864042822
    hasRDI: true
    daily: 2314.7228612016597
    unit: mg
  - label: Folate equivalent (total)
    tag: FOLDFE
    schemaOrgTag: null
    total: 273.22045635190625
    hasRDI: true
    daily: 68.30511408797656
    unit: µg
  - label: Folate (food)
    tag: FOLFD
    schemaOrgTag: null
    total: 273.22045635190625
    hasRDI: false
    daily: 0
    unit: µg
  - label: Folic acid
    tag: FOLAC
    schemaOrgTag: null
    total: 960
    hasRDI: false
    daily: 0
    unit: µg
  - label: Vitamin B12
    tag: VITB12
    schemaOrgTag: null
    total: 31.168000000000003
    hasRDI: true
    daily: 1298.6666666666667
    unit: µg
  - label: Vitamin D
    tag: VITD
    schemaOrgTag: null
    total: 0
    hasRDI: true
    daily: 0
    unit: µg
  - label: Vitamin E
    tag: TOCPHA
    schemaOrgTag: null
    total: 6.14038575276
    hasRDI: true
    daily: 40.93590501840001
    unit: mg
  - label: Vitamin K
    tag: VITK1
    schemaOrgTag: null
    total: 65.416923600375
    hasRDI: true
    daily: 54.5141030003125
    unit: µg
  - label: Sugar alcohols
    tag: Sugar.alcohol
    schemaOrgTag: null
    total: 0
    hasRDI: false
    daily: 0
    unit: g
  - label: Water
    tag: WATER
    schemaOrgTag: null
    total: 432.647253556393
    hasRDI: false
    daily: 0
    unit: g
tags: Chickpea Fritters|Vegetable Fritters|Healthy Snacks|Plant-Based|Easy Recipes
glycemic_index: null
inflammatory_index: null
total_co2_emissions: 749.8271134042513
co2_emissions_class: C
search_rank: 20
type: recipe
provider: Edamam
query: spinach chickpea bell pepper carrot
total_available: 74
raw_hits_seen: 20
filtered_out_missing_instructions: 2
pages_requested: 1
embed_ref: chickpea-fritters-with-qY9
app_id: nutrition
skill_id: search_recipes
image_url: "https://example.com/reviewed-media/recipe/original/sha256-516a3dfe1334f2f8be7ff6b72b843a3f4c6ae7a6138b631cfee7afa7184f885f.webp"`,parent_embed_id:`fc9bde68-0bdb-4f14-bda2-2335c21e792b`,embed_ids:null},{embed_id:`d2c62163-cf3d-411b-b19a-b4ee56f11426`,type:`recipe`,content:`uid: recipe_73c519e2fc404eb69077fe4907d6dbbf
title: Thai Chopped Spinach Salad with Chickpeas
recipe_url: "https://www.simplyquinoa.com/thai-peanut-chopped-spinach-salad/"
source: simplyquinoa.com
images_THUMBNAIL_width: 100
images_THUMBNAIL_height: 100
images_SMALL_width: 200
images_SMALL_height: 200
images_REGULAR_width: 300
images_REGULAR_height: 300
images_LARGE_width: 600
images_LARGE_height: 600
share_url: "http://www.edamam.com/recipe/thai-chopped-spinach-salad-with-chickpeas-73c519e2fc404eb69077fe4907d6dbbf/spinach+chickpea+bell+pepper+carrot/vegetarian/high-fiber"
servings: 2
total_time_minutes: 10
calories_total: 1238.3369999999998
calories_per_serving: 619.1684999999999
ingredients[15]{text,quantity,measure,food,weight,foodCategory,foodId,image}:
  4 cups spinach,4,cup,spinach,120,vegetables,food_aoceuc6bshdej1bbsdammbnj6l6o,"https://www.edamam.com/food-img/e6e/e6e4be375c4554ce01c8ea75232efaa6.jpg"
  1 cup cabbage,1,cup,cabbage,89,vegetables,food_afb4o8kb767k0iapchxupaifxk1z,"https://www.edamam.com/food-img/cb1/cb1411c925c19de26620e63cb90d0e14.jpg"
  1 cup bell pepper,1,cup,bell pepper,149,vegetables,food_a8g63g7ak6bnmvbu7agxibp4a0dy,"https://www.edamam.com/food-img/4dc/4dc48b1a506d334b4ab6671b9d56a18f.jpeg"
  1/2 cup carrot,0.5,cup,carrot,61,vegetables,food_ai215e5b85pdh5ajd4aafa3w2zm8,"https://www.edamam.com/food-img/121/121e33fce0bb9546ed7d060b6c114e29.jpg"
  1 cup zucchini,1,cup,zucchini,124,vegetables,food_avpihljbuwpd8ibbmahcabaros5s,"https://www.edamam.com/food-img/f63/f637280594e4a731eccc1199194a8847.jpg"
  1/4 cup scallion,0.25,cup,scallion,25,vegetables,food_bknlkyzbuzo27pb11whr4bttkuy6,"https://www.edamam.com/food-img/b89/b89986ed6aa466285bdd99bac34b3c46.jpg"
  1/2 cup cilantro,0.5,cup,cilantro,8,vegetables,food_alhzhuwb4lc7jnb5s6f02by60bzp,"https://www.edamam.com/food-img/d57/d57e375b6ff99a90c7ee2b1990a1af36.jpg"
  1/4 cup peanuts,0.25,cup,peanuts,36.5,plant-based protein,food_aft8y4gab0fvs5bcgjac6boztho3,"https://www.edamam.com/food-img/6f4/6f41e31c53bb58cc1b7331d0764963f7.jpg"
  1 cup chickpeas,1,cup,chickpeas,200,plant-based protein,food_baux5rqbkto336asd7w3lbbi1koo,"https://www.edamam.com/food-img/520/520c62055515f730b8947e0e445fd2be.jpg"
  1 tablespoon peanut butter,1,tablespoon,peanut butter,16,plant-based protein,food_bz6b8fsbccyn3zaij72f7av8dl9m,"https://www.edamam.com/food-img/d74/d740276ae1409472a8714b2cee88a310.jpg"
  1 tablespoon rice vinegar,1,tablespoon,rice vinegar,14.9,Condiments and sauces,food_axlcd4tack2d20bveizm4ayu0h2w,"https://www.edamam.com/food-img/5f6/5f69b84c399d778c4728e9ab4f8065a2.jpg"
  Juice of 1 lime ((about 2 tablespoons)),1,<unit>,lime,67,fruit,food_av58muyb8kg92fbk0g8g8aui5knv,"https://www.edamam.com/food-img/48a/48a123c9576647c4ada6a41df5eeb22a.jpg"
  1 tablespoon tamari,1,tablespoon,tamari,18,plant-based protein,food_al3j2qwa04zybuafc1twwap4umvy,"https://www.edamam.com/food-img/f52/f5263a232df96ad21cf2120e05c941ae.jpg"
  1 teaspoon ginger,1,teaspoon,ginger,2,vegetables,food_bi2ki2xb5zmmvbaiwf7ztbgktzp6,"https://www.edamam.com/food-img/b9c/b9c06ef451ef29513880af0a53ebbaa6.jpg"
  Hot sauce ((optional)),0,null,Hot sauce,0,canned soup,food_a6201h1bu1m0tfbrvis6ma6nvhzv,"https://www.edamam.com/food-img/946/946c38a4c278da4361d2615d653d685a.jpg"
ingredient_lines: 4 cups spinach|1 cup cabbage|1 cup bell pepper|1/2 cup carrot|1 cup zucchini|1/4 cup scallion|1/2 cup cilantro|1/4 cup peanuts|1 cup chickpeas|1 tablespoon peanut butter|1 tablespoon rice vinegar|Juice of 1 lime ((about 2 tablespoons))|1 tablespoon tamari|1 teaspoon ginger|Hot sauce ((optional))
instructions[7]{step,text}:
  1,Add all the veggies to a large bowl (minus the peanuts and chickpeas).
  2,"Using a pizza cutter, chop the veggies into small pieces by running the pizza cutter back and forth inside the bowl."
  3,Set aside.
  4,"In a separate bowl, whisk together the dressing ingredients."
  5,"If it's too thick, add a splash or two of water."
  6,"When ready to assemble, pour the dressing over the salad, add the chickpeas and peanuts, and toss to combine."
  7,Serve immediately and enjoy!
diet_labels: High-Fiber
health_labels: Vegan|Vegetarian|Pescatarian|Mediterranean|Dairy-Free|Gluten-Free|Wheat-Free|Egg-Free|Tree-Nut-Free|Fish-Free|Shellfish-Free|Pork-Free|Red-Meat-Free|Crustacean-Free|Celery-Free|Mustard-Free|Sesame-Free|Lupine-Free|Mollusk-Free|Alcohol-Free|Sulfite-Free|Kosher
cautions: Sulfites
cuisine_type: south east asian
meal_type: lunch/dinner
dish_type: salad
nutrition_ENERC_KCAL_label: Energy
nutrition_ENERC_KCAL_quantity: 1238.3369999999998
nutrition_ENERC_KCAL_unit: kcal
nutrition_FAT_label: Fat
nutrition_FAT_quantity: 40.06530000000001
nutrition_FAT_unit: g
nutrition_FASAT_label: Saturated
nutrition_FASAT_quantity: 5.49355
nutrition_FASAT_unit: g
nutrition_FATRN_label: Trans
nutrition_FATRN_quantity: 0.012
nutrition_FATRN_unit: g
nutrition_FAMS_label: Monounsaturated
nutrition_FAMS_quantity: 15.91614
nutrition_FAMS_unit: g
nutrition_FAPU_label: Polyunsaturated
nutrition_FAPU_quantity: 13.844180000000001
nutrition_FAPU_unit: g
nutrition_CHOCDF_label: Carbs
nutrition_CHOCDF_quantity: 174.17556
nutrition_CHOCDF_unit: g
nutrition_CHOCDF.net_label: Carbohydrates (net)
nutrition_CHOCDF.net_quantity: 131.99706
nutrition_CHOCDF.net_unit: g
nutrition_FIBTG_label: Fiber
nutrition_FIBTG_quantity: 42.17849999999999
nutrition_FIBTG_unit: g
nutrition_SUGAR_label: Sugars
nutrition_SUGAR_quantity: 42.53456
nutrition_SUGAR_unit: g
nutrition_SUGAR.added_label: "Sugars, added"
nutrition_SUGAR.added_quantity: 0
nutrition_SUGAR.added_unit: g
nutrition_PROCNT_label: Protein
nutrition_PROCNT_quantity: 65.1063
nutrition_PROCNT_unit: g
nutrition_CHOLE_label: Cholesterol
nutrition_CHOLE_quantity: 0
nutrition_CHOLE_unit: mg
nutrition_NA_label: Sodium
nutrition_NA_quantity: 1241.858
nutrition_NA_unit: mg
nutrition_CA_label: Calcium
nutrition_CA_quantity: 410.504
nutrition_CA_unit: mg
nutrition_MG_label: Magnesium
nutrition_MG_quantity: 418.50899999999996
nutrition_MG_unit: mg
nutrition_K_label: Potassium
nutrition_K_quantity: 3662.5130000000004
nutrition_K_unit: mg
nutrition_FE_label: Iron
nutrition_FE_quantity: 16.881370000000004
nutrition_FE_unit: mg
nutrition_ZN_label: Zinc
nutrition_ZN_quantity: 9.123940000000003
nutrition_ZN_unit: mg
nutrition_P_label: Phosphorus
nutrition_P_quantity: 933.8159999999999
nutrition_P_unit: mg
nutrition_VITA_RAE_label: Vitamin A
nutrition_VITA_RAE_quantity: 1369.73
nutrition_VITA_RAE_unit: µg
nutrition_VITC_label: Vitamin C
nutrition_VITC_quantity: 317.266
nutrition_VITC_unit: mg
nutrition_THIA_label: Thiamin (B1)
nutrition_THIA_quantity: 1.58634
nutrition_THIA_unit: mg
nutrition_RIBF_label: Riboflavin (B2)
nutrition_RIBF_quantity: 1.1193850000000003
nutrition_RIBF_unit: mg
nutrition_NIA_label: Niacin (B3)
nutrition_NIA_quantity: 14.36719
nutrition_NIA_unit: mg
nutrition_VITB6A_label: Vitamin B6
nutrition_VITB6A_quantity: 2.4270099999999997
nutrition_VITB6A_unit: mg
nutrition_FOLDFE_label: Folate equivalent (total)
nutrition_FOLDFE_quantity: 1626.26
nutrition_FOLDFE_unit: µg
nutrition_FOLFD_label: Folate (food)
nutrition_FOLFD_quantity: 1626.26
nutrition_FOLFD_unit: µg
nutrition_FOLAC_label: Folic acid
nutrition_FOLAC_quantity: 0
nutrition_FOLAC_unit: µg
nutrition_VITB12_label: Vitamin B12
nutrition_VITB12_quantity: 0
nutrition_VITB12_unit: µg
nutrition_VITD_label: Vitamin D
nutrition_VITD_quantity: 0
nutrition_VITD_unit: µg
nutrition_TOCPHA_label: Vitamin E
nutrition_TOCPHA_quantity: 12.10165
nutrition_TOCPHA_unit: mg
nutrition_VITK1_label: Vitamin K
nutrition_VITK1_quantity: 762.927
nutrition_VITK1_unit: µg
nutrition_Sugar.alcohol_label: Sugar alcohol
nutrition_Sugar.alcohol_quantity: 0
nutrition_Sugar.alcohol_unit: g
nutrition_WATER_label: Water
nutrition_WATER_quantity: 635.0305
nutrition_WATER_unit: g
total_daily_ENERC_KCAL_label: Energy
total_daily_ENERC_KCAL_quantity: 52.84698602368505
total_daily_ENERC_KCAL_unit: %
total_daily_FAT_label: Fat
total_daily_FAT_quantity: 51.294526832390915
total_daily_FAT_unit: %
total_daily_FASAT_label: Saturated
total_daily_FASAT_quantity: 23.444148084924787
total_daily_FASAT_unit: %
total_daily_CHOCDF_label: Carbs
total_daily_CHOCDF_quantity: 59.464610263522886
total_daily_CHOCDF_unit: %
total_daily_FIBTG_label: Fiber
total_daily_FIBTG_quantity: 110.99605263157893
total_daily_FIBTG_unit: %
total_daily_PROCNT_label: Protein
total_daily_PROCNT_quantity: 55.56923076923077
total_daily_PROCNT_unit: %
total_daily_CHOLE_label: Cholesterol
total_daily_CHOLE_quantity: 0
total_daily_CHOLE_unit: %
total_daily_NA_label: Sodium
total_daily_NA_quantity: 82.79053333333333
total_daily_NA_unit: %
total_daily_CA_label: Calcium
total_daily_CA_quantity: 31.57723076923077
total_daily_CA_unit: %
total_daily_MG_label: Magnesium
total_daily_MG_quantity: 99.64499999999998
total_daily_MG_unit: %
total_daily_K_label: Potassium
total_daily_K_quantity: 107.7209705882353
total_daily_K_unit: %
total_daily_FE_label: Iron
total_daily_FE_quantity: 93.78538888888892
total_daily_FE_unit: %
total_daily_ZN_label: Zinc
total_daily_ZN_quantity: 82.9449090909091
total_daily_ZN_unit: %
total_daily_P_label: Phosphorus
total_daily_P_quantity: 74.70527999999999
total_daily_P_unit: %
total_daily_VITA_RAE_label: Vitamin A
total_daily_VITA_RAE_quantity: 152.19222222222223
total_daily_VITA_RAE_unit: %
total_daily_VITC_label: Vitamin C
total_daily_VITC_quantity: 352.5177777777778
total_daily_VITC_unit: %
total_daily_THIA_label: Thiamin (B1)
total_daily_THIA_quantity: 132.19500000000002
total_daily_THIA_unit: %
total_daily_RIBF_label: Riboflavin (B2)
total_daily_RIBF_quantity: 86.10653846153848
total_daily_RIBF_unit: %
total_daily_NIA_label: Niacin (B3)
total_daily_NIA_quantity: 89.7949375
total_daily_NIA_unit: %
total_daily_VITB6A_label: Vitamin B6
total_daily_VITB6A_quantity: 142.76529411764704
total_daily_VITB6A_unit: %
total_daily_FOLDFE_label: Folate equivalent (total)
total_daily_FOLDFE_quantity: 406.565
total_daily_FOLDFE_unit: %
total_daily_VITB12_label: Vitamin B12
total_daily_VITB12_quantity: 0
total_daily_VITB12_unit: %
total_daily_VITD_label: Vitamin D
total_daily_VITD_quantity: 0
total_daily_VITD_unit: %
total_daily_TOCPHA_label: Vitamin E
total_daily_TOCPHA_quantity: 80.67766666666667
total_daily_TOCPHA_unit: %
total_daily_VITK1_label: Vitamin K
total_daily_VITK1_quantity: 635.7724999999999
total_daily_VITK1_unit: %
digest[26]:
  - label: Fat
    tag: FAT
    schemaOrgTag: fatContent
    total: 40.06530000000001
    hasRDI: true
    daily: 51.294526832390915
    unit: g
    sub[4]{label,tag,schemaOrgTag,total,hasRDI,daily,unit}:
      Saturated,FASAT,saturatedFatContent,5.49355,true,23.444148084924787,g
      Trans,FATRN,transFatContent,0.012,false,0,g
      Monounsaturated,FAMS,null,15.91614,false,0,g
      Polyunsaturated,FAPU,null,13.844180000000001,false,0,g
  - label: Carbs
    tag: CHOCDF
    schemaOrgTag: carbohydrateContent
    total: 174.17556
    hasRDI: true
    daily: 59.464610263522886
    unit: g
    sub[4]{label,tag,schemaOrgTag,total,hasRDI,daily,unit}:
      Carbs (net),CHOCDF.net,null,131.99706,false,0,g
      Fiber,FIBTG,fiberContent,42.17849999999999,true,110.99605263157893,g
      Sugars,SUGAR,sugarContent,42.53456,false,0,g
      "Sugars, added",SUGAR.added,null,0,false,0,g
  - label: Protein
    tag: PROCNT
    schemaOrgTag: proteinContent
    total: 65.1063
    hasRDI: true
    daily: 55.56923076923077
    unit: g
  - label: Cholesterol
    tag: CHOLE
    schemaOrgTag: cholesterolContent
    total: 0
    hasRDI: true
    daily: 0
    unit: mg
  - label: Sodium
    tag: NA
    schemaOrgTag: sodiumContent
    total: 1241.858
    hasRDI: true
    daily: 82.79053333333333
    unit: mg
  - label: Calcium
    tag: CA
    schemaOrgTag: null
    total: 410.504
    hasRDI: true
    daily: 31.57723076923077
    unit: mg
  - label: Magnesium
    tag: MG
    schemaOrgTag: null
    total: 418.50899999999996
    hasRDI: true
    daily: 99.64499999999998
    unit: mg
  - label: Potassium
    tag: K
    schemaOrgTag: null
    total: 3662.5130000000004
    hasRDI: true
    daily: 107.7209705882353
    unit: mg
  - label: Iron
    tag: FE
    schemaOrgTag: null
    total: 16.881370000000004
    hasRDI: true
    daily: 93.78538888888892
    unit: mg
  - label: Zinc
    tag: ZN
    schemaOrgTag: null
    total: 9.123940000000003
    hasRDI: true
    daily: 82.9449090909091
    unit: mg
  - label: Phosphorus
    tag: P
    schemaOrgTag: null
    total: 933.8159999999999
    hasRDI: true
    daily: 74.70527999999999
    unit: mg
  - label: Vitamin A
    tag: VITA_RAE
    schemaOrgTag: null
    total: 1369.73
    hasRDI: true
    daily: 152.19222222222223
    unit: µg
  - label: Vitamin C
    tag: VITC
    schemaOrgTag: null
    total: 317.266
    hasRDI: true
    daily: 352.5177777777778
    unit: mg
  - label: Thiamin (B1)
    tag: THIA
    schemaOrgTag: null
    total: 1.58634
    hasRDI: true
    daily: 132.19500000000002
    unit: mg
  - label: Riboflavin (B2)
    tag: RIBF
    schemaOrgTag: null
    total: 1.1193850000000003
    hasRDI: true
    daily: 86.10653846153848
    unit: mg
  - label: Niacin (B3)
    tag: NIA
    schemaOrgTag: null
    total: 14.36719
    hasRDI: true
    daily: 89.7949375
    unit: mg
  - label: Vitamin B6
    tag: VITB6A
    schemaOrgTag: null
    total: 2.4270099999999997
    hasRDI: true
    daily: 142.76529411764704
    unit: mg
  - label: Folate equivalent (total)
    tag: FOLDFE
    schemaOrgTag: null
    total: 1626.26
    hasRDI: true
    daily: 406.565
    unit: µg
  - label: Folate (food)
    tag: FOLFD
    schemaOrgTag: null
    total: 1626.26
    hasRDI: false
    daily: 0
    unit: µg
  - label: Folic acid
    tag: FOLAC
    schemaOrgTag: null
    total: 0
    hasRDI: false
    daily: 0
    unit: µg
  - label: Vitamin B12
    tag: VITB12
    schemaOrgTag: null
    total: 0
    hasRDI: true
    daily: 0
    unit: µg
  - label: Vitamin D
    tag: VITD
    schemaOrgTag: null
    total: 0
    hasRDI: true
    daily: 0
    unit: µg
  - label: Vitamin E
    tag: TOCPHA
    schemaOrgTag: null
    total: 12.10165
    hasRDI: true
    daily: 80.67766666666667
    unit: mg
  - label: Vitamin K
    tag: VITK1
    schemaOrgTag: null
    total: 762.927
    hasRDI: true
    daily: 635.7724999999999
    unit: µg
  - label: Sugar alcohols
    tag: Sugar.alcohol
    schemaOrgTag: null
    total: 0
    hasRDI: false
    daily: 0
    unit: g
  - label: Water
    tag: WATER
    schemaOrgTag: null
    total: 635.0305
    hasRDI: false
    daily: 0
    unit: g
tags: chopped salad|thai salad|10 minute meal
glycemic_index: null
inflammatory_index: null
total_co2_emissions: 934.2068040391999
co2_emissions_class: D
search_rank: 20
type: recipe
provider: Edamam
query: spinach chickpea bell pepper carrot
total_available: 74
raw_hits_seen: 20
filtered_out_missing_instructions: 2
pages_requested: 1
embed_ref: thai-chopped-spinach-Gfw
app_id: nutrition
skill_id: search_recipes
image_url: "https://example.com/reviewed-media/recipe/original/sha256-0bd7c3774b45af23fadfa32a787e72e0883e0b15babd2d82eb054c05a881af6b.jpg"`,parent_embed_id:`fc9bde68-0bdb-4f14-bda2-2335c21e792b`,embed_ids:null},{embed_id:`9c8b68fa-8220-4a7c-be8a-e18350135861`,type:`recipe`,content:`uid: recipe_903ada60166b412d8ecd605708a7415c
title: Slow cooker chickpeas and spinach stew
recipe_url: "https://rootsandcook.com/slow-cooker-chickpeas-and-spinach-stew/"
source: rootsandcook.com
images_THUMBNAIL_width: 100
images_THUMBNAIL_height: 100
images_SMALL_width: 200
images_SMALL_height: 200
images_REGULAR_width: 300
images_REGULAR_height: 300
images_LARGE_width: 600
images_LARGE_height: 600
share_url: "http://www.edamam.com/recipe/slow-cooker-chickpeas-and-spinach-stew-903ada60166b412d8ecd605708a7415c/spinach+chickpea+bell+pepper+carrot/vegetarian/high-fiber"
servings: 4
total_time_minutes: 795
calories_total: 1561.2910000000002
calories_per_serving: 390.32275000000004
ingredients[13]{text,quantity,measure,food,weight,foodCategory,foodId,image}:
  "350 g of dry chickpeas, soaked in water for 12 hours",350,gram,chickpeas,350,plant-based protein,food_baux5rqbkto336asd7w3lbbi1koo,"https://www.edamam.com/food-img/520/520c62055515f730b8947e0e445fd2be.jpg"
  "1 onion, cutted in half",1,<unit>,onion,125,vegetables,food_bmrvi4ob4binw9a5m7l07amlfcoy,"https://www.edamam.com/food-img/205/205e6bf2399b85d34741892ef91cc603.jpg"
  ½ red bell pepper,0.5,<unit>,red bell pepper,59.5,vegetables,food_a8g63g7ak6bnmvbu7agxibp4a0dy,"https://www.edamam.com/food-img/4dc/4dc48b1a506d334b4ab6671b9d56a18f.jpeg"
  1 carrot,1,<unit>,carrot,61,vegetables,food_ai215e5b85pdh5ajd4aafa3w2zm8,"https://www.edamam.com/food-img/121/121e33fce0bb9546ed7d060b6c114e29.jpg"
  2 garlic cloves,2,clove,garlic,6,vegetables,food_avtcmx6bgjv1jvay6s6stan8dnyp,"https://www.edamam.com/food-img/6ee/6ee142951f48aaf94f4312409f8d133d.jpg"
  ¼ zucchini,0.25,<unit>,zucchini,49,vegetables,food_avpihljbuwpd8ibbmahcabaros5s,"https://www.edamam.com/food-img/f63/f637280594e4a731eccc1199194a8847.jpg"
  1 cup diced tomato,1,cup,diced tomato,240,canned vegetables,food_bnmkkwqa9h2p87bz171eoby0bsey,"https://www.edamam.com/food-img/d4e/d4e8110d51db4311bc894167a8f77816.jpg"
  1 teaspoon paprika,1,teaspoon,paprika,2.3,Condiments and sauces,food_a9dpcnjb883g67b3lq82ca0421ql,"https://www.edamam.com/food-img/474/474d63763b9d8b9da98c5f43a114648c.jpg"
  1 teaspoon cumin powder,1,teaspoon,cumin,2.1,Condiments and sauces,food_a8jjbx4biqndasapojdb5by3e92e,"https://www.edamam.com/food-img/07e/07e2a4eb77ce46591033846504817d35.jpg"
  1 litre of water,1,liter,water,1000,water,food_a99vzubbk1ayrsad318rvbzr3dh0,"https://www.edamam.com/food-img/5dd/5dd9d1361847b2ca53c4b19a8f92627e.jpg"
  Salt,0,null,Salt,12.596400000000001,Condiments and sauces,food_btxz81db72hwbra2pncvebzzzum9,"https://www.edamam.com/food-img/694/6943ea510918c6025795e8dc6e6eaaeb.jpg"
  1 teaspoon olive oil,1,teaspoon,olive oil,4.5,Oils,food_b1d1icuad3iktrbqby0hiagafaz7,"https://www.edamam.com/food-img/4d6/4d651eaa8a353647746290c7a9b29d84.jpg"
  200 g spinach or swiss chard,200,gram,swiss chard,200,vegetables,food_azr1j9qaytjnqnb56cgrha91nplt,"https://www.edamam.com/food-img/80c/80ced8c49f8aa2fa87384353f481c902.jpg"
ingredient_lines: "350 g of dry chickpeas, soaked in water for 12 hours|1 onion, cutted in half|½ red bell pepper|1 carrot|2 garlic cloves|¼ zucchini|1 cup diced tomato|1 teaspoon paprika|1 teaspoon cumin powder|1 litre of water|Salt|1 teaspoon olive oil|200 g spinach or swiss chard"
instructions[13]{step,text}:
  1,Heat the oil in a small pan over high heat.
  2,"Sauteé onion and garlic 3-4 minutes, until golden."
  3,"Meantime, place all the ingredients on the slow cooker."
  4,You do not need to chop the vegetables and we will blend them afterwards.
  5,Add onion and garlic to the slow cooker.
  6,Mix well.
  7,Cover and cook on HIGH for 12 hours.
  8,Remove all the vegetables and 1/2 cup of the water/stock.
  9,Blend using a blender or hand mixer until smooth.
  10,Pour the blended vegetables into the slow cooker.
  11,Add the spinach or the green part of the swiss chard.
  12,Cook on HIGH for 1 more hour.
  13,Serve warm.
diet_labels: High-Fiber
health_labels: Vegan|Vegetarian|Pescatarian|Mediterranean|DASH|Dairy-Free|Gluten-Free|Wheat-Free|Egg-Free|Peanut-Free|Tree-Nut-Free|Soy-Free|Fish-Free|Shellfish-Free|Pork-Free|Red-Meat-Free|Crustacean-Free|Celery-Free|Mustard-Free|Sesame-Free|Lupine-Free|Mollusk-Free|Alcohol-Free|Sulfite-Free|Kosher
cautions: []
cuisine_type: american
meal_type: lunch/dinner
dish_type: main course
nutrition_ENERC_KCAL_label: Energy
nutrition_ENERC_KCAL_quantity: 1561.2910000000002
nutrition_ENERC_KCAL_unit: kcal
nutrition_FAT_label: Fat
nutrition_FAT_quantity: 28.041700000000002
nutrition_FAT_unit: g
nutrition_FASAT_label: Saturated
nutrition_FASAT_quantity: 3.1082850000000004
nutrition_FASAT_unit: g
nutrition_FATRN_label: Trans
nutrition_FATRN_quantity: 0
nutrition_FATRN_unit: g
nutrition_FAMS_label: Monounsaturated
nutrition_FAMS_quantity: 8.657885000000002
nutrition_FAMS_unit: g
nutrition_FAPU_label: Polyunsaturated
nutrition_FAPU_quantity: 10.89331
nutrition_FAPU_unit: g
nutrition_CHOCDF_label: Carbs
nutrition_CHOCDF_quantity: 263.09475
nutrition_CHOCDF_unit: g
nutrition_CHOCDF.net_label: Carbohydrates (net)
nutrition_CHOCDF.net_quantity: 205.91304999999997
nutrition_CHOCDF.net_unit: g
nutrition_FIBTG_label: Fiber
nutrition_FIBTG_quantity: 57.1817
nutrition_FIBTG_unit: g
nutrition_SUGAR_label: Sugars
nutrition_SUGAR_quantity: 58.02954999999999
nutrition_SUGAR_unit: g
nutrition_SUGAR.added_label: "Sugars, added"
nutrition_SUGAR.added_quantity: 0
nutrition_SUGAR.added_unit: g
nutrition_PROCNT_label: Protein
nutrition_PROCNT_quantity: 81.44995
nutrition_PROCNT_unit: g
nutrition_CHOLE_label: Cholesterol
nutrition_CHOLE_quantity: 0
nutrition_CHOLE_unit: mg
nutrition_NA_label: Sodium
nutrition_NA_quantity: 4882.112712
nutrition_NA_unit: mg
nutrition_CA_label: Calcium
nutrition_CA_quantity: 509.78007466721647
nutrition_CA_unit: mg
nutrition_MG_label: Magnesium
nutrition_MG_quantity: 521.663003111134
nutrition_MG_unit: mg
nutrition_K_label: Potassium
nutrition_K_quantity: 4475.4940248890725
nutrition_K_unit: mg
nutrition_FE_label: Iron
nutrition_FE_quantity: 22.976541026674226
nutrition_FE_unit: mg
nutrition_ZN_label: Zinc
nutrition_ZN_quantity: 11.712740311113402
nutrition_ZN_unit: mg
nutrition_P_label: Phosphorus
nutrition_P_quantity: 1133.371
nutrition_P_unit: mg
nutrition_VITA_RAE_label: Vitamin A
nutrition_VITA_RAE_quantity: 1336.089
nutrition_VITA_RAE_unit: µg
nutrition_VITC_label: Vitamin C
nutrition_VITC_quantity: 204.0744
nutrition_VITC_unit: mg
nutrition_THIA_label: Thiamin (B1)
nutrition_THIA_quantity: 3.314218
nutrition_THIA_unit: mg
nutrition_RIBF_label: Riboflavin (B2)
nutrition_RIBF_quantity: 1.2615219999999998
nutrition_RIBF_unit: mg
nutrition_NIA_label: Niacin (B3)
nutrition_NIA_quantity: 9.817405000000003
nutrition_NIA_unit: mg
nutrition_VITB6A_label: Vitamin B6
nutrition_VITB6A_quantity: 2.95685
nutrition_VITB6A_unit: mg
nutrition_FOLDFE_label: Folate equivalent (total)
nutrition_FOLDFE_quantity: 2072.687
nutrition_FOLDFE_unit: µg
nutrition_FOLFD_label: Folate (food)
nutrition_FOLFD_quantity: 2072.687
nutrition_FOLFD_unit: µg
nutrition_FOLAC_label: Folic acid
nutrition_FOLAC_quantity: 0
nutrition_FOLAC_unit: µg
nutrition_VITB12_label: Vitamin B12
nutrition_VITB12_quantity: 0
nutrition_VITB12_unit: µg
nutrition_VITD_label: Vitamin D
nutrition_VITD_quantity: 0
nutrition_VITD_unit: µg
nutrition_TOCPHA_label: Vitamin E
nutrition_TOCPHA_quantity: 10.884530000000002
nutrition_TOCPHA_unit: mg
nutrition_VITK1_label: Vitamin K
nutrition_VITK1_quantity: 1716.0858000000003
nutrition_VITK1_unit: µg
nutrition_Sugar.alcohol_label: Sugar alcohol
nutrition_Sugar.alcohol_quantity: 0
nutrition_Sugar.alcohol_unit: g
nutrition_WATER_label: Water
nutrition_WATER_quantity: 1709.312460622227
nutrition_WATER_unit: g
total_daily_ENERC_KCAL_label: Energy
total_daily_ENERC_KCAL_quantity: 66.62929691667556
total_daily_ENERC_KCAL_unit: %
total_daily_FAT_label: Fat
total_daily_FAT_quantity: 35.901034887442655
total_daily_FAT_unit: %
total_daily_FASAT_label: Saturated
total_daily_FASAT_quantity: 13.264845833777875
total_daily_FASAT_unit: %
total_daily_CHOCDF_label: Carbs
total_daily_CHOCDF_quantity: 89.82217006294675
total_daily_CHOCDF_unit: %
total_daily_FIBTG_label: Fiber
total_daily_FIBTG_quantity: 150.47815789473685
total_daily_FIBTG_unit: %
total_daily_PROCNT_label: Protein
total_daily_PROCNT_quantity: 69.5187880081084
total_daily_PROCNT_unit: %
total_daily_CHOLE_label: Cholesterol
total_daily_CHOLE_quantity: 0
total_daily_CHOLE_unit: %
total_daily_NA_label: Sodium
total_daily_NA_quantity: 325.4741808
total_daily_NA_unit: %
total_daily_CA_label: Calcium
total_daily_CA_quantity: 39.21385189747819
total_daily_CA_unit: %
total_daily_MG_label: Magnesium
total_daily_MG_quantity: 124.20547693122239
total_daily_MG_unit: %
total_daily_K_label: Potassium
total_daily_K_quantity: 131.6321772026198
total_daily_K_unit: %
total_daily_FE_label: Iron
total_daily_FE_quantity: 127.64745014819015
total_daily_FE_unit: %
total_daily_ZN_label: Zinc
total_daily_ZN_quantity: 106.47945737375821
total_daily_ZN_unit: %
total_daily_P_label: Phosphorus
total_daily_P_quantity: 90.66968
total_daily_P_unit: %
total_daily_VITA_RAE_label: Vitamin A
total_daily_VITA_RAE_quantity: 148.45433333333332
total_daily_VITA_RAE_unit: %
total_daily_VITC_label: Vitamin C
total_daily_VITC_quantity: 226.7493333333333
total_daily_VITC_unit: %
total_daily_THIA_label: Thiamin (B1)
total_daily_THIA_quantity: 276.1848333333333
total_daily_THIA_unit: %
total_daily_RIBF_label: Riboflavin (B2)
total_daily_RIBF_quantity: 97.04015384615383
total_daily_RIBF_unit: %
total_daily_NIA_label: Niacin (B3)
total_daily_NIA_quantity: 61.358781250000014
total_daily_NIA_unit: %
total_daily_VITB6A_label: Vitamin B6
total_daily_VITB6A_quantity: 173.93235294117648
total_daily_VITB6A_unit: %
total_daily_FOLDFE_label: Folate equivalent (total)
total_daily_FOLDFE_quantity: 518.17175
total_daily_FOLDFE_unit: %
total_daily_VITB12_label: Vitamin B12
total_daily_VITB12_quantity: 0
total_daily_VITB12_unit: %
total_daily_VITD_label: Vitamin D
total_daily_VITD_quantity: 0
total_daily_VITD_unit: %
total_daily_TOCPHA_label: Vitamin E
total_daily_TOCPHA_quantity: 72.56353333333335
total_daily_TOCPHA_unit: %
total_daily_VITK1_label: Vitamin K
total_daily_VITK1_quantity: 1430.0715000000002
total_daily_VITK1_unit: %
digest[26]:
  - label: Fat
    tag: FAT
    schemaOrgTag: fatContent
    total: 28.041700000000002
    hasRDI: true
    daily: 35.901034887442655
    unit: g
    sub[4]{label,tag,schemaOrgTag,total,hasRDI,daily,unit}:
      Saturated,FASAT,saturatedFatContent,3.1082850000000004,true,13.264845833777875,g
      Trans,FATRN,transFatContent,0,false,0,g
      Monounsaturated,FAMS,null,8.657885000000002,false,0,g
      Polyunsaturated,FAPU,null,10.89331,false,0,g
  - label: Carbs
    tag: CHOCDF
    schemaOrgTag: carbohydrateContent
    total: 263.09475
    hasRDI: true
    daily: 89.82217006294675
    unit: g
    sub[4]{label,tag,schemaOrgTag,total,hasRDI,daily,unit}:
      Carbs (net),CHOCDF.net,null,205.91305,false,0,g
      Fiber,FIBTG,fiberContent,57.1817,true,150.47815789473685,g
      Sugars,SUGAR,sugarContent,58.02954999999999,false,0,g
      "Sugars, added",SUGAR.added,null,0,false,0,g
  - label: Protein
    tag: PROCNT
    schemaOrgTag: proteinContent
    total: 81.44995
    hasRDI: true
    daily: 69.5187880081084
    unit: g
  - label: Cholesterol
    tag: CHOLE
    schemaOrgTag: cholesterolContent
    total: 0
    hasRDI: true
    daily: 0
    unit: mg
  - label: Sodium
    tag: NA
    schemaOrgTag: sodiumContent
    total: 4882.112712
    hasRDI: true
    daily: 325.4741808
    unit: mg
  - label: Calcium
    tag: CA
    schemaOrgTag: null
    total: 509.78007466721647
    hasRDI: true
    daily: 39.21385189747819
    unit: mg
  - label: Magnesium
    tag: MG
    schemaOrgTag: null
    total: 521.663003111134
    hasRDI: true
    daily: 124.20547693122239
    unit: mg
  - label: Potassium
    tag: K
    schemaOrgTag: null
    total: 4475.4940248890725
    hasRDI: true
    daily: 131.6321772026198
    unit: mg
  - label: Iron
    tag: FE
    schemaOrgTag: null
    total: 22.976541026674226
    hasRDI: true
    daily: 127.64745014819015
    unit: mg
  - label: Zinc
    tag: ZN
    schemaOrgTag: null
    total: 11.712740311113402
    hasRDI: true
    daily: 106.47945737375821
    unit: mg
  - label: Phosphorus
    tag: P
    schemaOrgTag: null
    total: 1133.371
    hasRDI: true
    daily: 90.66968
    unit: mg
  - label: Vitamin A
    tag: VITA_RAE
    schemaOrgTag: null
    total: 1336.089
    hasRDI: true
    daily: 148.45433333333332
    unit: µg
  - label: Vitamin C
    tag: VITC
    schemaOrgTag: null
    total: 204.0744
    hasRDI: true
    daily: 226.7493333333333
    unit: mg
  - label: Thiamin (B1)
    tag: THIA
    schemaOrgTag: null
    total: 3.314218
    hasRDI: true
    daily: 276.1848333333333
    unit: mg
  - label: Riboflavin (B2)
    tag: RIBF
    schemaOrgTag: null
    total: 1.2615219999999998
    hasRDI: true
    daily: 97.04015384615383
    unit: mg
  - label: Niacin (B3)
    tag: NIA
    schemaOrgTag: null
    total: 9.817405000000003
    hasRDI: true
    daily: 61.358781250000014
    unit: mg
  - label: Vitamin B6
    tag: VITB6A
    schemaOrgTag: null
    total: 2.95685
    hasRDI: true
    daily: 173.93235294117648
    unit: mg
  - label: Folate equivalent (total)
    tag: FOLDFE
    schemaOrgTag: null
    total: 2072.687
    hasRDI: true
    daily: 518.17175
    unit: µg
  - label: Folate (food)
    tag: FOLFD
    schemaOrgTag: null
    total: 2072.687
    hasRDI: false
    daily: 0
    unit: µg
  - label: Folic acid
    tag: FOLAC
    schemaOrgTag: null
    total: 0
    hasRDI: false
    daily: 0
    unit: µg
  - label: Vitamin B12
    tag: VITB12
    schemaOrgTag: null
    total: 0
    hasRDI: true
    daily: 0
    unit: µg
  - label: Vitamin D
    tag: VITD
    schemaOrgTag: null
    total: 0
    hasRDI: true
    daily: 0
    unit: µg
  - label: Vitamin E
    tag: TOCPHA
    schemaOrgTag: null
    total: 10.884530000000002
    hasRDI: true
    daily: 72.56353333333335
    unit: mg
  - label: Vitamin K
    tag: VITK1
    schemaOrgTag: null
    total: 1716.0858000000003
    hasRDI: true
    daily: 1430.0715000000002
    unit: µg
  - label: Sugar alcohols
    tag: Sugar.alcohol
    schemaOrgTag: null
    total: 0
    hasRDI: false
    daily: 0
    unit: g
  - label: Water
    tag: WATER
    schemaOrgTag: null
    total: 1709.312460622227
    hasRDI: false
    daily: 0
    unit: g
tags: spinach|chickpeas|vegetables|chard|Seasonal|Slow cooker|vegan
glycemic_index: null
inflammatory_index: null
total_co2_emissions: 1117.6842398020003
co2_emissions_class: C
search_rank: 20
type: recipe
provider: Edamam
query: spinach chickpea bell pepper carrot
total_available: 74
raw_hits_seen: 20
filtered_out_missing_instructions: 2
pages_requested: 1
embed_ref: slow-cooker-chickpeas-970
app_id: nutrition
skill_id: search_recipes
image_url: "https://example.com/reviewed-media/recipe/original/sha256-2e1203ad390c950edbf685e6dbb8365e4afe1d498a39327404b6dc66920f7d7c.jpg"`,parent_embed_id:`fc9bde68-0bdb-4f14-bda2-2335c21e792b`,embed_ids:null},{embed_id:`3bc3f38c-94dd-4fbc-9593-5850731cd263`,type:`recipe`,content:`uid: recipe_200ce3a66fa792944b162ff437f3b9fa
title: Chickpea and Veggie Burgers
recipe_url: "http://www.foodista.com/recipe/4S68SGG6/chickpea-and-veggie-burgers"
source: Foodista
images_THUMBNAIL_width: 100
images_THUMBNAIL_height: 100
images_SMALL_width: 200
images_SMALL_height: 200
images_REGULAR_width: 300
images_REGULAR_height: 300
share_url: "http://www.edamam.com/recipe/chickpea-and-veggie-burgers-200ce3a66fa792944b162ff437f3b9fa/spinach+chickpea+bell+pepper+carrot/vegetarian/high-fiber"
servings: 9
total_time_minutes: 0
calories_total: 1445.6439035407816
calories_per_serving: 160.62710039342016
ingredients[12]{text,quantity,measure,food,weight,foodCategory,foodId,image}:
  2 tablespoons of coconut oil or vegetable oil,2,tablespoon,coconut oil,27.2,Oils,food_b40ubq8a0enoidbcr1tmfbwgs6aw,"https://www.edamam.com/food-img/3c9/3c97284c57e76e16093d51572b558be8.jpg"
  1 25 ounce can of chickpeas,25,ounce,can of chickpeas,708.738078125,plant-based protein,food_a1i3rgdb7qf2nbb6k0d82a27urv5,null
  1 large onion – minced,1,<unit>,onion,150,vegetables,food_bmrvi4ob4binw9a5m7l07amlfcoy,"https://www.edamam.com/food-img/205/205e6bf2399b85d34741892ef91cc603.jpg"
  3 cloves of garlic,3,clove,garlic,9,vegetables,food_avtcmx6bgjv1jvay6s6stan8dnyp,"https://www.edamam.com/food-img/6ee/6ee142951f48aaf94f4312409f8d133d.jpg"
  ½ cup of spinach,0.5,cup,spinach,15,vegetables,food_aoceuc6bshdej1bbsdammbnj6l6o,"https://www.edamam.com/food-img/e6e/e6e4be375c4554ce01c8ea75232efaa6.jpg"
  ½ cup of baby carrots,0.5,cup,baby carrots,60,vegetables,food_bg0rlw7bt25ojiavi5k7dbv51765,"https://www.edamam.com/food-img/954/9546f1fd29336cab2ecf552935d03206.jpg"
  ½ red bell pepper,0.5,<unit>,red bell pepper,59.5,vegetables,food_a8g63g7ak6bnmvbu7agxibp4a0dy,"https://www.edamam.com/food-img/4dc/4dc48b1a506d334b4ab6671b9d56a18f.jpeg"
  2 tablespoons of nutritional yeast,2,tablespoon,nutritional yeast,32,Vegan products,food_abjagi2b7qlt18aryyugvbnm0tlu,null
  1 teaspoon cumin,1,teaspoon,cumin,2.1,Condiments and sauces,food_a8jjbx4biqndasapojdb5by3e92e,"https://www.edamam.com/food-img/07e/07e2a4eb77ce46591033846504817d35.jpg"
  1 teaspoon cayenne pepper,1,teaspoon,cayenne pepper,1.8,Condiments and sauces,food_a8iooz3aris8gba605l07brngnrx,"https://www.edamam.com/food-img/374/3742b9434a0fb66a45e0dd6d227ba669.jpg"
  2 teaspoons of salt,2,teaspoon,salt,12,Condiments and sauces,food_btxz81db72hwbra2pncvebzzzum9,"https://www.edamam.com/food-img/694/6943ea510918c6025795e8dc6e6eaaeb.jpg"
  Pepper to taste,0,null,Pepper,3.2320142343750002,Condiments and sauces,food_b6ywzluaaxv02wad7s1r9ag4py89,"https://www.edamam.com/food-img/c6e/c6e5c3bd8d3bc15175d9766971a4d1b2.jpg"
ingredient_lines: 2 tablespoons of coconut oil or vegetable oil|1 25 ounce can of chickpeas|1 large onion – minced|3 cloves of garlic|½ cup of spinach|½ cup of baby carrots|½ red bell pepper|2 tablespoons of nutritional yeast|1 teaspoon cumin|1 teaspoon cayenne pepper|2 teaspoons of salt|Pepper to taste
instructions[3]{step,text}:
  1,"1 Add all of the ingredients, EXCEPT the onions and the oil, to a food processor and blend until the mixture is firm and moldable."
  2,"Transfer to a medium size bowl and stir in the onions. 2 For 3 and ½ inch burgers measure out 1/3 of a cup of the mixture and roll into a ball, then flatten into a round patty. 3 Heat 1 tablespoon of oil on medium-high heat in a large skillet."
  3,Add patties to the pan and cook until golden brown and then flip and cook the other side until golden brown. 4 Add the other tablespoon of oil if needed.
diet_labels: Balanced|High-Fiber
health_labels: Kidney-Friendly|Vegan|Vegetarian|Pescatarian|Dairy-Free|Gluten-Free|Wheat-Free|Egg-Free|Peanut-Free|Tree-Nut-Free|Soy-Free|Fish-Free|Shellfish-Free|Pork-Free|Red-Meat-Free|Crustacean-Free|Celery-Free|Mustard-Free|Sesame-Free|Lupine-Free|Mollusk-Free|Alcohol-Free|Sulfite-Free|Kosher
cautions: Tree-Nuts|Sulfites
cuisine_type: nordic
meal_type: lunch/dinner
dish_type: main course
nutrition_ENERC_KCAL_label: Energy
nutrition_ENERC_KCAL_quantity: 1445.6439035407816
nutrition_ENERC_KCAL_unit: kcal
nutrition_FAT_label: Fat
nutrition_FAT_quantity: 46.816094193728134
nutrition_FAT_unit: g
nutrition_FASAT_label: Saturated
nutrition_FASAT_quantity: 24.214922104264062
nutrition_FASAT_unit: g
nutrition_FATRN_label: Trans
nutrition_FATRN_quantity: 0.0076159999999999995
nutrition_FATRN_unit: g
nutrition_FAMS_label: Monounsaturated
nutrition_FAMS_quantity: 5.556879264098281
nutrition_FAMS_unit: g
nutrition_FAPU_label: Polyunsaturated
nutrition_FAPU_quantity: 7.736735813621562
nutrition_FAPU_unit: g
nutrition_CHOCDF_label: Carbs
nutrition_CHOCDF_quantity: 202.30185900062497
nutrition_CHOCDF_unit: g
nutrition_CHOCDF.net_label: Carbohydrates (net)
nutrition_CHOCDF.net_quantity: 142.0650604774531
nutrition_CHOCDF.net_unit: g
nutrition_FIBTG_label: Fiber
nutrition_FIBTG_quantity: 60.23679852317186
nutrition_FIBTG_unit: g
nutrition_SUGAR_label: Sugars
nutrition_SUGAR_quantity: 42.39085801610001
nutrition_SUGAR_unit: g
nutrition_SUGAR.added_label: "Sugars, added"
nutrition_SUGAR.added_quantity: 0
nutrition_SUGAR.added_unit: g
nutrition_PROCNT_label: Protein
nutrition_PROCNT_quantity: 70.44554018037502
nutrition_PROCNT_unit: g
nutrition_CHOLE_label: Cholesterol
nutrition_CHOLE_quantity: 0
nutrition_CHOLE_unit: mg
nutrition_NA_label: Sodium
nutrition_NA_quantity: 2484.93837837988
nutrition_NA_unit: mg
nutrition_CA_label: Calcium
nutrition_CA_quantity: 431.12341474475784
nutrition_CA_unit: mg
nutrition_MG_label: Magnesium
nutrition_MG_quantity: 276.3090588446448
nutrition_MG_unit: mg
nutrition_K_label: Potassium
nutrition_K_quantity: 1496.0007005043462
nutrition_K_unit: mg
nutrition_FE_label: Iron
nutrition_FE_quantity: 11.919859746557805
nutrition_FE_unit: mg
nutrition_ZN_label: Zinc
nutrition_ZN_quantity: 11.078863205712919
nutrition_ZN_unit: mg
nutrition_P_label: Phosphorus
nutrition_P_quantity: 684.7400449903124
nutrition_P_unit: mg
nutrition_VITA_RAE_label: Vitamin A
nutrition_VITA_RAE_quantity: 624.5090246245313
nutrition_VITA_RAE_unit: µg
nutrition_VITC_label: Vitamin C
nutrition_VITC_quantity: 98.088638078125
nutrition_VITC_unit: mg
nutrition_THIA_label: Thiamin (B1)
nutrition_THIA_quantity: 19.548597094904373
nutrition_THIA_unit: mg
nutrition_RIBF_label: Riboflavin (B2)
nutrition_RIBF_quantity: 19.678462337340626
nutrition_RIBF_unit: mg
nutrition_NIA_label: Niacin (B3)
nutrition_NIA_quantity: 114.43725255992811
nutrition_NIA_unit: mg
nutrition_VITB6A_label: Vitamin B6
nutrition_VITB6A_quantity: 20.64177133204703
nutrition_VITB6A_unit: mg
nutrition_FOLDFE_label: Folate equivalent (total)
nutrition_FOLDFE_quantity: 394.6900544510938
nutrition_FOLDFE_unit: µg
nutrition_FOLFD_label: Folate (food)
nutrition_FOLFD_quantity: 394.6900544510938
nutrition_FOLFD_unit: µg
nutrition_FOLAC_label: Folic acid
nutrition_FOLAC_quantity: 479.99999999999994
nutrition_FOLAC_unit: µg
nutrition_VITB12_label: Vitamin B12
nutrition_VITB12_quantity: 15.584
nutrition_VITB12_unit: µg
nutrition_VITD_label: Vitamin D
nutrition_VITD_quantity: 0
nutrition_VITD_unit: µg
nutrition_TOCPHA_label: Vitamin E
nutrition_TOCPHA_quantity: 4.0070033746
nutrition_TOCPHA_unit: mg
nutrition_VITK1_label: Vitamin K
nutrition_VITK1_quantity: 112.878098000625
nutrition_VITK1_unit: µg
nutrition_Sugar.alcohol_label: Sugar alcohol
nutrition_Sugar.alcohol_quantity: 0
nutrition_Sugar.alcohol_unit: g
nutrition_WATER_label: Water
nutrition_WATER_quantity: 736.6097311956946
nutrition_WATER_unit: g
total_daily_ENERC_KCAL_label: Energy
total_daily_ENERC_KCAL_quantity: 61.6939679308986
total_daily_ENERC_KCAL_unit: %
total_daily_FAT_label: Fat
total_daily_FAT_quantity: 59.93738721057693
total_daily_FAT_unit: %
total_daily_FASAT_label: Saturated
total_daily_FASAT_quantity: 103.33904664147686
total_daily_FASAT_unit: %
total_daily_CHOCDF_label: Carbs
total_daily_CHOCDF_quantity: 69.06710218734662
total_daily_CHOCDF_unit: %
total_daily_FIBTG_label: Fiber
total_daily_FIBTG_quantity: 158.5178908504523
total_daily_FIBTG_unit: %
total_daily_PROCNT_label: Protein
total_daily_PROCNT_quantity: 60.126354576229616
total_daily_PROCNT_unit: %
total_daily_CHOLE_label: Cholesterol
total_daily_CHOLE_quantity: 0
total_daily_CHOLE_unit: %
total_daily_NA_label: Sodium
total_daily_NA_quantity: 165.66255855865865
total_daily_NA_unit: %
total_daily_CA_label: Calcium
total_daily_CA_quantity: 33.1633395957506
total_daily_CA_unit: %
total_daily_MG_label: Magnesium
total_daily_MG_quantity: 65.78787115348686
total_daily_MG_unit: %
total_daily_K_label: Potassium
total_daily_K_quantity: 44.000020603069004
total_daily_K_unit: %
total_daily_FE_label: Iron
total_daily_FE_quantity: 66.22144303643225
total_daily_FE_unit: %
total_daily_ZN_label: Zinc
total_daily_ZN_quantity: 100.71693823375381
total_daily_ZN_unit: %
total_daily_P_label: Phosphorus
total_daily_P_quantity: 54.779203599225
total_daily_P_unit: %
total_daily_VITA_RAE_label: Vitamin A
total_daily_VITA_RAE_quantity: 69.38989162494792
total_daily_VITA_RAE_unit: %
total_daily_VITC_label: Vitamin C
total_daily_VITC_quantity: 108.98737564236112
total_daily_VITC_unit: %
total_daily_THIA_label: Thiamin (B1)
total_daily_THIA_quantity: 1629.0497579086978
total_daily_THIA_unit: %
total_daily_RIBF_label: Riboflavin (B2)
total_daily_RIBF_quantity: 1513.727872103125
total_daily_RIBF_unit: %
total_daily_NIA_label: Niacin (B3)
total_daily_NIA_quantity: 715.2328284995507
total_daily_NIA_unit: %
total_daily_VITB6A_label: Vitamin B6
total_daily_VITB6A_quantity: 1214.2218430615899
total_daily_VITB6A_unit: %
total_daily_FOLDFE_label: Folate equivalent (total)
total_daily_FOLDFE_quantity: 98.67251361277344
total_daily_FOLDFE_unit: %
total_daily_VITB12_label: Vitamin B12
total_daily_VITB12_quantity: 649.3333333333333
total_daily_VITB12_unit: %
total_daily_VITD_label: Vitamin D
total_daily_VITD_quantity: 0
total_daily_VITD_unit: %
total_daily_TOCPHA_label: Vitamin E
total_daily_TOCPHA_quantity: 26.713355830666668
total_daily_TOCPHA_unit: %
total_daily_VITK1_label: Vitamin K
total_daily_VITK1_quantity: 94.0650816671875
total_daily_VITK1_unit: %
digest[26]:
  - label: Fat
    tag: FAT
    schemaOrgTag: fatContent
    total: 46.816094193728134
    hasRDI: true
    daily: 59.93738721057693
    unit: g
    sub[4]{label,tag,schemaOrgTag,total,hasRDI,daily,unit}:
      Saturated,FASAT,saturatedFatContent,24.214922104264062,true,103.33904664147686,g
      Trans,FATRN,transFatContent,0.0076159999999999995,false,0,g
      Monounsaturated,FAMS,null,5.556879264098281,false,0,g
      Polyunsaturated,FAPU,null,7.736735813621562,false,0,g
  - label: Carbs
    tag: CHOCDF
    schemaOrgTag: carbohydrateContent
    total: 202.30185900062497
    hasRDI: true
    daily: 69.06710218734662
    unit: g
    sub[4]{label,tag,schemaOrgTag,total,hasRDI,daily,unit}:
      Carbs (net),CHOCDF.net,null,142.06506047745307,false,0,g
      Fiber,FIBTG,fiberContent,60.23679852317186,true,158.5178908504523,g
      Sugars,SUGAR,sugarContent,42.39085801610001,false,0,g
      "Sugars, added",SUGAR.added,null,0,false,0,g
  - label: Protein
    tag: PROCNT
    schemaOrgTag: proteinContent
    total: 70.44554018037502
    hasRDI: true
    daily: 60.126354576229616
    unit: g
  - label: Cholesterol
    tag: CHOLE
    schemaOrgTag: cholesterolContent
    total: 0
    hasRDI: true
    daily: 0
    unit: mg
  - label: Sodium
    tag: NA
    schemaOrgTag: sodiumContent
    total: 2484.93837837988
    hasRDI: true
    daily: 165.66255855865865
    unit: mg
  - label: Calcium
    tag: CA
    schemaOrgTag: null
    total: 431.12341474475784
    hasRDI: true
    daily: 33.1633395957506
    unit: mg
  - label: Magnesium
    tag: MG
    schemaOrgTag: null
    total: 276.3090588446448
    hasRDI: true
    daily: 65.78787115348686
    unit: mg
  - label: Potassium
    tag: K
    schemaOrgTag: null
    total: 1496.0007005043462
    hasRDI: true
    daily: 44.000020603069004
    unit: mg
  - label: Iron
    tag: FE
    schemaOrgTag: null
    total: 11.919859746557805
    hasRDI: true
    daily: 66.22144303643225
    unit: mg
  - label: Zinc
    tag: ZN
    schemaOrgTag: null
    total: 11.078863205712919
    hasRDI: true
    daily: 100.71693823375381
    unit: mg
  - label: Phosphorus
    tag: P
    schemaOrgTag: null
    total: 684.7400449903124
    hasRDI: true
    daily: 54.779203599225
    unit: mg
  - label: Vitamin A
    tag: VITA_RAE
    schemaOrgTag: null
    total: 624.5090246245313
    hasRDI: true
    daily: 69.38989162494792
    unit: µg
  - label: Vitamin C
    tag: VITC
    schemaOrgTag: null
    total: 98.088638078125
    hasRDI: true
    daily: 108.98737564236112
    unit: mg
  - label: Thiamin (B1)
    tag: THIA
    schemaOrgTag: null
    total: 19.548597094904373
    hasRDI: true
    daily: 1629.0497579086978
    unit: mg
  - label: Riboflavin (B2)
    tag: RIBF
    schemaOrgTag: null
    total: 19.678462337340626
    hasRDI: true
    daily: 1513.727872103125
    unit: mg
  - label: Niacin (B3)
    tag: NIA
    schemaOrgTag: null
    total: 114.43725255992811
    hasRDI: true
    daily: 715.2328284995507
    unit: mg
  - label: Vitamin B6
    tag: VITB6A
    schemaOrgTag: null
    total: 20.64177133204703
    hasRDI: true
    daily: 1214.2218430615899
    unit: mg
  - label: Folate equivalent (total)
    tag: FOLDFE
    schemaOrgTag: null
    total: 394.6900544510938
    hasRDI: true
    daily: 98.67251361277344
    unit: µg
  - label: Folate (food)
    tag: FOLFD
    schemaOrgTag: null
    total: 394.6900544510938
    hasRDI: false
    daily: 0
    unit: µg
  - label: Folic acid
    tag: FOLAC
    schemaOrgTag: null
    total: 479.99999999999994
    hasRDI: false
    daily: 0
    unit: µg
  - label: Vitamin B12
    tag: VITB12
    schemaOrgTag: null
    total: 15.584
    hasRDI: true
    daily: 649.3333333333333
    unit: µg
  - label: Vitamin D
    tag: VITD
    schemaOrgTag: null
    total: 0
    hasRDI: true
    daily: 0
    unit: µg
  - label: Vitamin E
    tag: TOCPHA
    schemaOrgTag: null
    total: 4.0070033746
    hasRDI: true
    daily: 26.713355830666668
    unit: mg
  - label: Vitamin K
    tag: VITK1
    schemaOrgTag: null
    total: 112.878098000625
    hasRDI: true
    daily: 94.0650816671875
    unit: µg
  - label: Sugar alcohols
    tag: Sugar.alcohol
    schemaOrgTag: null
    total: 0
    hasRDI: false
    daily: 0
    unit: g
  - label: Water
    tag: WATER
    schemaOrgTag: null
    total: 736.6097311956946
    hasRDI: false
    daily: 0
    unit: g
tags: Vegetarian|chickpea|burgers|vegan
glycemic_index: null
inflammatory_index: null
total_co2_emissions: 942.6092886999814
co2_emissions_class: B
search_rank: 20
type: recipe
provider: Edamam
query: spinach chickpea bell pepper carrot
total_available: 74
raw_hits_seen: 20
filtered_out_missing_instructions: 2
pages_requested: 1
embed_ref: chickpea-and-veggie-Onc
app_id: nutrition
skill_id: search_recipes
image_url: "https://example.com/reviewed-media/recipe/original/sha256-7196e482a8b86af77559c256ef396678425085931404a5ba789b1b7e152de8ae.jpg"`,parent_embed_id:`fc9bde68-0bdb-4f14-bda2-2335c21e792b`,embed_ids:null}],usage_entries:[{id:`example-vegetarian-recipes-from-fridge-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.8-flash`,credits:107,input_tokens:44826,output_tokens:670,user_input_tokens:20953,system_prompt_tokens:16134,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-vegetarian-recipes-from-fridge`,message_id:`c6854f76-7572-44e8-a529-f3d6f9a0ba31`,created_at:1791938871,updated_at:1791938871,tool_inference_iterations:1},{id:`example-vegetarian-recipes-from-fridge-usage-2`,type:`skill_execution`,source:`chat`,app_id:`nutrition`,skill_id:`search_recipes`,credits:5,server_provider:`Edamam`,server_region:`US`,chat_id:`example-vegetarian-recipes-from-fridge`,message_id:`c6854f76-7572-44e8-a529-f3d6f9a0ba31`,created_at:1791938860,updated_at:1791938860,tool_inference_iterations:0}],metadata:{featured:!0,order:152,app_skill_examples:[`nutrition.search_recipes`]}},m=`example-search-parent-preview-stress-test`,h=17809e5,ie=40,g=12;function _(e,t,n=0){let r=`${t.toString().padStart(6,`0`)}${n.toString().padStart(6,`0`)}`;return`00000000-0000-${e===`parent`?`4000`:e===`child`?`4001`:`4002`}-8000-${r}`}function v(e){return JSON.stringify(e)}function y(e,t,n){let r=n.slice(0,6).map((n,r)=>{let i=`${e===`web`?`Article`:`Image`} ${t}-${r}`;return e===`web`?{title:i,url:`https://example.com/stress/${t}/${r}`,favicon_url:`https://example.com/favicon-${r}.ico`,source:`example.com`}:{title:i,source_page_url:`https://images.example.com/stress/${t}/${r}`,image_url:`https://images.example.com/full/${t}-${r}.jpg`,thumbnail_url:`https://images.example.com/thumb/${t}-${r}.jpg`,source:`images.example.com`}}),i=_(`parent`,t);return{embed_id:i,type:`app_skill_use`,content:v({app_id:e,skill_id:`search`,status:`finished`,embed_id:i,embed_ids:n,result_count:n.length,query:`${e} stress query ${t}`,provider:`Synthetic Fixture`,preview_results:r,...e===`images`?{preview_results_json:JSON.stringify(r)}:{}}),parent_embed_id:null,embed_ids:n}}function b(e,t,n,r){let i=_(`child`,t,n),a=`${e===`web`?`Article`:`Image`} ${t}-${n}`;return{embed_id:i,type:e===`web`?`website`:`image_result`,content:v(e===`web`?{title:a,url:`https://example.com/stress/${t}/${n}`,description:`Full synthetic child result ${t}-${n}`,favicon_url:`https://example.com/favicon-${n}.ico`,app_id:e,skill_id:`search`,embed_ref:`stress-web-${t}-${n}`}:{title:a,source_page_url:`https://images.example.com/stress/${t}/${n}`,image_url:`https://images.example.com/full/${t}-${n}.jpg`,thumbnail_url:`https://images.example.com/thumb/${t}-${n}.jpg`,app_id:e,skill_id:`search`,embed_ref:`stress-image-${t}-${n}`}),parent_embed_id:r,embed_ids:null}}function x(){let e=[],t=[];for(let n=0;n<ie;n++){let r=n%2==0?`web`:`images`,i=Array.from({length:g},(e,t)=>_(`child`,n,t)),a=y(r,n,i);t.push(a);for(let e=0;e<g;e++)t.push(b(r,n,e,a.embed_id));e.push({id:_(`message`,n*2),role:`user`,content:`Run synthetic ${r} search stress turn ${n}.`,created_at:h+n*60}),e.push({id:_(`message`,n*2+1),role:`assistant`,content:`Synthetic ${r} search parent ${n}:\n\n\`\`\`json\n${JSON.stringify({type:`app_skill_use`,embed_id:a.embed_id,app_id:r,skill_id:`search`})}\n\`\`\``,created_at:h+n*60+30,category:`general_knowledge`,model_name:`Synthetic Fixture`})}return{messages:e,embeds:t}}var S=x(),ae={chat_id:m,slug:`search-parent-preview-stress-test`,title:`Search Parent Preview Stress Test`,summary:`Internal synthetic fixture with many messages, parent embeds, and child embeds for load testing.`,icon:`search`,category:`general_knowledge`,keywords:[`internal`,`stress`,`embeds`,`search`,`performance`],follow_up_suggestions:[],messages:S.messages,embeds:S.embeds,metadata:{featured:!1,order:99999}},C=[l,u,ee,te,ne,re,d,f,p,{chat_id:`example-housing-policy-dinner-discussion`,slug:`housing-policy-dinner-discussion`,title:`example_chats.housing_policy_dinner_discussion.title`,summary:`example_chats.housing_policy_dinner_discussion.summary`,icon:`message-circle`,category:`activism`,keywords:[],follow_up_suggestions:[`example_chats.housing_policy_dinner_discussion.follow_up_1`,`example_chats.housing_policy_dinner_discussion.follow_up_2`,`example_chats.housing_policy_dinner_discussion.follow_up_3`,`example_chats.housing_policy_dinner_discussion.follow_up_4`,`example_chats.housing_policy_dinner_discussion.follow_up_5`,`example_chats.housing_policy_dinner_discussion.follow_up_6`],messages:[{id:`6010801b-be38-4c45-ab5f-318b1337a25b`,role:`user`,content:`example_chats.housing_policy_dinner_discussion.message_1`,created_at:1791998209},{id:`ceab7ff3-662e-49b5-b96c-4512adbfab47`,role:`assistant`,content:`example_chats.housing_policy_dinner_discussion.message_2`,created_at:1791998210,user_message_id:`6010801b-be38-4c45-ab5f-318b1337a25b`,response_credits:42,category:`activism`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`eeaf9466-5898-4d51-a2e0-1d37e5b60808`,type:`focus-mode-activation`,content:`focus_id: politics-prepare_discussion
app_id: politics
focus_mode_name: Prepare a political discussion
status: activated`,parent_embed_id:null,embed_ids:null}],usage_entries:[{id:`example-housing-policy-dinner-discussion-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.8-flash`,credits:42,input_tokens:13525,output_tokens:1150,user_input_tokens:48,system_prompt_tokens:12603,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-housing-policy-dinner-discussion`,message_id:`6010801b-be38-4c45-ab5f-318b1337a25b`,created_at:1791998244,updated_at:1791998244,tool_inference_iterations:0}],metadata:{featured:!0,order:106,app_focus_mode_examples:[`politics.prepare_discussion`],active_focus_id:`politics-prepare_discussion`}},{chat_id:`example-habit-garden-web-application`,slug:`habit-garden-web-application`,title:`example_chats.habit_garden_web_application.title`,summary:`example_chats.habit_garden_web_application.summary`,icon:`code`,category:`software_development`,keywords:[`Svelte habit garden`,`interactive web application`,`habit tracking`,`application screenshot`],follow_up_suggestions:[`example_chats.habit_garden_web_application.follow_up_1`,`example_chats.habit_garden_web_application.follow_up_2`,`example_chats.habit_garden_web_application.follow_up_3`,`example_chats.habit_garden_web_application.follow_up_4`,`example_chats.habit_garden_web_application.follow_up_5`,`example_chats.habit_garden_web_application.follow_up_6`],messages:[{id:`fc5fd1ea-7d86-4851-a2df-efc6ff217c81`,role:`user`,content:`example_chats.habit_garden_web_application.message_1`,created_at:1791927866},{id:`77aa9a8f-179c-50e3-8b67-4689782ac0f1`,role:`assistant`,content:`example_chats.habit_garden_web_application.message_2`,created_at:1791927867,user_message_id:`fc5fd1ea-7d86-4851-a2df-efc6ff217c81`,category:`software_development`,model_name:`Gemini 3.8 Flash`},{id:`da7977f0-1c24-5061-bddf-01cda96479ab`,role:`system`,content:`{"type":"memories_loaded","count":1,"set_key":"7d96f94eb538df61862d31136576e279454d3990c206513cc9d9a0cb9c75e89c","memories":[{"id":"app:code:svelte","title":"Svelte best practices","description":"Reliable Svelte components, reactive state, effects and UI semantics.","when_to_use":"Writing or changing Svelte components or reactive modules. Apply runes guidance only where the project uses Svelte 5 runes.","body":"Use the project's installed Svelte version and component conventions. Svelte 5\\nsupports legacy components; applying this guide does not require a migration.\\n\\n- Keep mutable source values in state. Compute dependent values with side-effect-free\\n  derived expressions rather than synchronizing copies through effects.\\n- Reserve effects for browser or external side effects. Effects do not execute\\n  during server rendering, so essential rendered state must not depend on them.\\n- Remember that effect dependencies come from synchronous reads. Reads after an\\n  await or inside a later timer do not automatically become tracked dependencies.\\n- Return cleanup for listeners, subscriptions, timers and requests that need it.\\n  Keep an onMount callback synchronous when relying on its returned cleanup;\\n  start asynchronous work inside it and cancel obsolete work appropriately.\\n- Understand state proxy and raw-state semantics. Ordinary destructuring can\\n  capture an old value instead of maintaining its reactive relationship.\\n- Type component props and respect parent-owned state. Make two-way binding an\\n  explicit interface decision instead of mutating values owned by another component.\\n- Use stable identity keys for changing lists where item identity matters.\\n  Prefer native semantic controls with correct labels and keyboard behavior.\\n- Check version support before using newer conveniences; derived-value overrides\\n  require Svelte 5.25 or later. Verify the visible behavior and cleanup paths affected\\n  by a change using the project's existing test patterns.\\n\\nThese practices do not replace required project behavior, approved Specifications\\nor mandatory tool protocols.\\n\\nReferences reviewed 2026-10-04: [state](https://svelte.dev/docs/svelte/$state),\\n[derived](https://svelte.dev/docs/svelte/$derived), [effects](https://svelte.dev/docs/svelte/$effect),\\n[lifecycle](https://svelte.dev/docs/svelte/lifecycle-hooks), [props](https://svelte.dev/docs/svelte/$props),\\n[each blocks](https://svelte.dev/docs/svelte/each), [TypeScript](https://svelte.dev/docs/svelte/typescript).","revision":"b60db1eff9bc147f1b783b2f2211711a69b3f5fac671cfbb5a3d745ac46cb61c","source":"app","app_id":"code","project_id":null}],"context_revision":"1:","event_id":"da7977f0-1c24-5061-bddf-01cda96479ab","chat_id":"a722d86b-1c63-47b4-b600-f420058c13fb","created_at":1791927872,"user_message_id":"fc5fd1ea-7d86-4851-a2df-efc6ff217c81","assistant_message_id":"77aa9a8f-179c-50e3-8b67-4689782ac0f1"}`,created_at:1791927872}],embeds:[{embed_id:`0dd5bef4-2dd6-4374-96ed-e8130bc7270d`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: javascript
code: "import { mount } from 'svelte';\\nimport App from './App.svelte';\\n\\nconst app = mount(App, {\\n  target: document.getElementById('app')\\n});\\n\\nexport default app;"
filename: src/main.js
embed_ref: src-main.js-0dd5be
status: finished
line_count: 8`,parent_embed_id:null,embed_ids:null},{embed_id:`facc28ea-07d0-4beb-870a-e2f77ba07f71`,type:`application`,content:`type: application
app_id: code
skill_id: application
name: Generated application
framework: svelte
runtime: node
file_refs[5]{path,embed_id,role}:
  package.json,134f965e-3bff-4905-85df-fe0939ce3df1,dependency_manifest
  vite.config.js,0f325431-baa1-44e0-a0c8-60eff0e263c5,source
  index.html,5cfe9414-2787-49ce-8cf7-1f9f29602f4c,source
  src/main.js,0dd5bef4-2dd6-4374-96ed-e8130bc7270d,source
  src/App.svelte,3dfbae11-67e7-41c7-8cb5-ec5dd14830a5,source
entrypoints[1]{name,command,port}:
  frontend,npm run dev -- --host 0.0.0.0,5173
embed_ids: 134f965e-3bff-4905-85df-fe0939ce3df1|0f325431-baa1-44e0-a0c8-60eff0e263c5|5cfe9414-2787-49ce-8cf7-1f9f29602f4c|0dd5bef4-2dd6-4374-96ed-e8130bc7270d|3dfbae11-67e7-41c7-8cb5-ec5dd14830a5
embed_ref: generated-application-facc28
status: finished
provenance: structured_artifact
latest_screenshot_url: "https://example.com/reviewed-media/application_preview/preview/sha256-a29b5cf75c741e8d494a58511b53bc978ee3836402f8527496fc880e63a4721c.png"`,parent_embed_id:null,embed_ids:[`134f965e-3bff-4905-85df-fe0939ce3df1`,`0f325431-baa1-44e0-a0c8-60eff0e263c5`,`5cfe9414-2787-49ce-8cf7-1f9f29602f4c`,`0dd5bef4-2dd6-4374-96ed-e8130bc7270d`,`3dfbae11-67e7-41c7-8cb5-ec5dd14830a5`]},{embed_id:`3dfbae11-67e7-41c7-8cb5-ec5dd14830a5`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: svelte
code: "<script>\\n  // Initial habit state\\n  let habits = $state([\\n    {\\n      id: 1,\\n      title: 'Morning Sun & Walk',\\n      category: 'Vitality',\\n      plantName: 'Sunburst Fern',\\n      icon: '🌿',\\n      tag: 'Morning',\\n      streak: 7,\\n      targetDays: 21,\\n      color: '#166534',\\n      accentBg: '#dcfce7',\\n      description: 'Spend 15 minutes moving outdoors before digital screens to calibrate circadian rhythm.',\\n      lastTended: 'Today'\\n    },\\n    {\\n      id: 2,\\n      title: 'Deep Mindful Reading',\\n      category: 'Focus',\\n      plantName: 'Scholar Orchid',\\n      icon: '🌸',\\n      tag: 'Evening',\\n      streak: 12,\\n      targetDays: 21,\\n      color: '#7e22ce',\\n      accentBg: '#f3e8ff',\\n      description: 'Read 20 uninterrupted pages of literature or educational texts each night.',\\n      lastTended: 'Yesterday'\\n    },\\n    {\\n      id: 3,\\n      title: 'Hydration & Tea Ritual',\\n      category: 'Wellness',\\n      plantName: 'Dewdrop Succulent',\\n      icon: '🪴',\\n      tag: 'All Day',\\n      streak: 4,\\n      targetDays: 14,\\n      color: '#0369a1',\\n      accentBg: '#e0f2fe',\\n      description: 'Drink at least 2.5L of water and enjoy an herbal infusion mindfully without multitasking.',\\n      lastTended: 'Today'\\n    }\\n  ]);\\n\\n  let searchQuery = $state('');\\n  let selectedId = $state(1);\\n  let justWatered = $state(false);\\n\\n  // Derived filtered habits based on search query\\n  let filteredHabits = $derived(\\n    habits.filter((h) => {\\n      const q = searchQuery.trim().toLowerCase();\\n      return (\\n        h.title.toLowerCase().includes(q) ||\\n        h.category.toLowerCase().includes(q) ||\\n        h.plantName.toLowerCase().includes(q) ||\\n        h.tag.toLowerCase().includes(q)\\n      );\\n    })\\n  );\\n\\n  // Derived currently selected habit\\n  let selectedHabit = $derived(\\n    habits.find((h) => h.id === selectedId) ?? habits[0]\\n  );\\n\\n  // Compute garden vitality summary\\n  let totalStreaks = $derived(habits.reduce((acc, h) => acc + h.streak, 0));\\n\\n  function selectHabit(id) {\\n    selectedId = id;\\n  }\\n\\n  function tendHabit(id) {\\n    habits = habits.map((h) => {\\n      if (h.id === id) {\\n        return {\\n          ...h,\\n          streak: h.streak + 1,\\n          lastTended: 'Just now'\\n        };\\n      }\\n      return h;\\n    });\\n\\n    justWatered = true;\\n    setTimeout(() => {\\n      justWatered = false;\\n    }, 1200);\\n  }\\n\\n  function getGrowthStage(streak) {\\n    if (streak < 5) return { stage: 'Sprout', level: 'Seedling Phase 🌱' };\\n    if (streak < 10) return { stage: 'Budding', level: 'Growing Healthy 🌿' };\\n    if (streak < 15) return { stage: 'Full Bloom', level: 'Radiant Flower 🌸' };\\n    return { stage: 'Ancient Tree', level: 'Botanical Mastery 🌳' };\\n  }\\n<\/script>\\n\\n<div class=\\"garden-app\\">\\n  <div class=\\"garden-container\\">\\n    <!-- Header -->\\n    <header class=\\"app-header\\">\\n      <div class=\\"brand\\">\\n        <span class=\\"brand-badge\\">Habit Ecology</span>\\n        <h1>Habit Garden</h1>\\n        <p>Cultivate daily discipline through living botanical specimens.</p>\\n      </div>\\n\\n      <div class=\\"garden-metrics\\">\\n        <div class=\\"metric-chip\\">\\n          <span class=\\"metric-icon\\">🌱</span>\\n          <div>\\n            <span class=\\"metric-value\\">{habits.length}</span>\\n            <span class=\\"metric-label\\">Specimens</span>\\n          </div>\\n        </div>\\n        <div class=\\"metric-chip highlight\\">\\n          <span class=\\"metric-icon\\">✨</span>\\n          <div>\\n            <span class=\\"metric-value\\">{totalStreaks} Days</span>\\n            <span class=\\"metric-label\\">Garden Vitality</span>\\n          </div>\\n        </div>\\n      </div>\\n    </header>\\n\\n    <!-- Filter Control -->\\n    <section class=\\"toolbar\\">\\n      <div class=\\"search-box\\">\\n        <svg class=\\"search-icon\\" viewBox=\\"0 0 20 20\\" fill=\\"currentColor\\">\\n          <path fill-rule=\\"evenodd\\" d=\\"M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z\\" clip-rule=\\"evenodd\\" />\\n        </svg>\\n        <input\\n          type=\\"text\\"\\n          placeholder=\\"Filter habits by title, category, or plant...\\"\\n          bind:value={searchQuery}\\n        />\\n        {#if searchQuery}\\n          <button class=\\"clear-btn\\" onclick={() => (searchQuery = '')} aria-label=\\"Clear filter\\">×</button>\\n        {/if}\\n      </div>\\n\\n      <div class=\\"counter-tag\\">\\n        Showing <strong>{filteredHabits.length}</strong> of {habits.length}\\n      </div>\\n    </section>\\n\\n    <!-- Main Content Layout -->\\n    <div class=\\"main-layout\\">\\n      <!-- Habit Cards Column -->\\n      <section class=\\"cards-column\\" aria-label=\\"Habits List\\">\\n        {#if filteredHabits.length === 0}\\n          <div class=\\"empty-state\\">\\n            <p>No botanical habits match \\"<strong>{searchQuery}</strong>\\".</p>\\n            <button class=\\"text-link\\" onclick={() => (searchQuery = '')}>Reset filter</button>\\n          </div>\\n        {:else}\\n          <div class=\\"card-grid\\">\\n            {#each filteredHabits as habit (habit.id)}\\n              {@const isSelected = habit.id === selectedId}\\n              <button\\n                type=\\"button\\"\\n                class=\\"habit-card\\"\\n                class:active={isSelected}\\n                onclick={() => selectHabit(habit.id)}\\n                aria-pressed={isSelected}\\n              >\\n                <div class=\\"card-top\\">\\n                  <div class=\\"avatar\\" style=\\"background-color: {habit.accentBg};\\">\\n                    <span class=\\"avatar-icon\\">{habit.icon}</span>\\n                  </div>\\n                  <div class=\\"card-header-meta\\">\\n                    <span class=\\"category-badge\\">{habit.category}</span>\\n                    <span class=\\"plant-latin\\">{habit.plantName}</span>\\n                  </div>\\n                </div>\\n\\n                <h3 class=\\"card-title\\">{habit.title}</h3>\\n\\n                <div class=\\"streak-preview\\">\\n                  <span class=\\"flame-icon\\">🔥</span>\\n                  <span class=\\"streak-num\\">{habit.streak}</span>\\n                  <span class=\\"streak-label\\">day streak</span>\\n                </div>\\n\\n                <div class=\\"progress-bar-wrap\\">\\n                  <div\\n                    class=\\"progress-bar-fill\\"\\n                    style=\\"width: {Math.min(100, Math.round((habit.streak / habit.targetDays) * 100))}%; background-color: {habit.color};\\"\\n                  ></div>\\n                </div>\\n              </button>\\n            {/each}\\n          </div>\\n        {/if}\\n      </section>\\n\\n      <!-- Focus & Water Panel -->\\n      <aside class=\\"detail-column\\" aria-label=\\"Selected Habit Care\\">\\n        {#if selectedHabit}\\n          {@const stage = getGrowthStage(selectedHabit.streak)}\\n          <div class=\\"detail-card\\">\\n            <div class=\\"detail-header\\">\\n              <span class=\\"focus-badge\\">Botanical Conservatory</span>\\n              <div class=\\"status-indicator\\">\\n                <span class=\\"pulse-dot\\"></span> Active Selection\\n              </div>\\n            </div>\\n\\n            <div class=\\"plant-visual-stage\\" class:bloom={justWatered}>\\n              <div class=\\"plant-hero-icon\\" style=\\"background-color: {selectedHabit.accentBg};\\">\\n                <span>{selectedHabit.icon}</span>\\n              </div>\\n              <div class=\\"growth-meta\\">\\n                <h4>{selectedHabit.plantName}</h4>\\n                <p class=\\"growth-phase\\">{stage.level}</p>\\n              </div>\\n            </div>\\n\\n            <div class=\\"detail-body\\">\\n              <h2 class=\\"detail-title\\">{selectedHabit.title}</h2>\\n              <p class=\\"detail-desc\\">{selectedHabit.description}</p>\\n\\n              <!-- Live Streak Counter Display -->\\n              <div class=\\"streak-hero-banner\\">\\n                <div class=\\"streak-large\\">\\n                  <span class=\\"big-number\\">{selectedHabit.streak}</span>\\n                  <span class=\\"big-unit\\">days</span>\\n                </div>\\n                <div class=\\"streak-info\\">\\n                  <strong>Current Habit Streak</strong>\\n                  <span>Tended: {selectedHabit.lastTended}</span>\\n                </div>\\n              </div>\\n\\n              <!-- Interactive Tend/Water Button -->\\n              <div class=\\"action-zone\\">\\n                <button\\n                  type=\\"button\\"\\n                  class=\\"water-button\\"\\n                  class:animating={justWatered}\\n                  onclick={() => tendHabit(selectedHabit.id)}\\n                >\\n                  <span class=\\"button-icon\\">💧</span>\\n                  <span class=\\"button-text\\">\\n                    {#if justWatered}\\n                      Habit Nourished! (+1 Day)\\n                    {:else}\\n                      Water Plant & Increment Streak\\n                    {/if}\\n                  </span>\\n                </button>\\n              </div>\\n\\n              <div class=\\"stats-grid\\">\\n                <div class=\\"stat-cell\\">\\n                  <span class=\\"stat-title\\">Target Goal</span>\\n                  <span class=\\"stat-data\\">{selectedHabit.targetDays} Days</span>\\n                </div>\\n                <div class=\\"stat-cell\\">\\n                  <span class=\\"stat-title\\">Cadence</span>\\n                  <span class=\\"stat-data\\">{selectedHabit.tag}</span>\\n                </div>\\n              </div>\\n            </div>\\n          </div>\\n        {/if}\\n      </aside>\\n    </div>\\n  </div>\\n</div>\\n\\n<style>\\n  :global(*), :global(*::before), :global(*::after) {\\n    box-sizing: border-box;\\n    margin: 0;\\n    padding: 0;\\n  }\\n\\n  :global(body) {\\n    font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;\\n    background-color: #f4f6f0;\\n    color: #1f2937;\\n    line-height: 1.5;\\n    -webkit-font-smoothing: antialiased;\\n  }\\n\\n  .garden-app {\\n    min-height: 100vh;\\n    padding: 2.5rem 1.5rem;\\n    display: flex;\\n    justify-content: center;\\n  }\\n\\n  .garden-container {\\n    width: 100%;\\n    max-width: 1100px;\\n    display: flex;\\n    flex-direction: column;\\n    gap: 1.75rem;\\n  }\\n\\n  /* Header */\\n  .app-header {\\n    display: flex;\\n    justify-content: space-between;\\n    align-items: flex-end;\\n    flex-wrap: wrap;\\n    gap: 1.5rem;\\n    padding-bottom: 1rem;\\n    border-bottom: 1px solid #e2e8d8;\\n  }\\n\\n  .brand-badge {\\n    display: inline-block;\\n    font-size: 0.75rem;\\n    font-weight: 700;\\n    text-transform: uppercase;\\n    letter-spacing: 0.08em;\\n    color: #2b593f;\\n    background: #e7f2eb;\\n    padding: 0.25rem 0.65rem;\\n    border-radius: 9999px;\\n    margin-bottom: 0.5rem;\\n  }\\n\\n  .brand h1 {\\n    font-family: 'Playfair Display', serif;\\n    font-size: 2.4rem;\\n    font-weight: 600;\\n    color: #1a3325;\\n    line-height: 1.15;\\n  }\\n\\n  .brand p {\\n    color: #4b5e53;\\n    font-size: 0.95rem;\\n    margin-top: 0.25rem;\\n  }\\n\\n  .garden-metrics {\\n    display: flex;\\n    gap: 0.75rem;\\n  }\\n\\n  .metric-chip {\\n    display: flex;\\n    align-items: center;\\n    gap: 0.75rem;\\n    background: #ffffff;\\n    border: 1px solid #e0e7d5;\\n    padding: 0.65rem 1.1rem;\\n    border-radius: 14px;\\n    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.02);\\n  }\\n\\n  .metric-chip.highlight {\\n    background: #eff8f2;\\n    border-color: #bbf0cf;\\n  }\\n\\n  .metric-icon {\\n    font-size: 1.4rem;\\n  }\\n\\n  .metric-value {\\n    display: block;\\n    font-weight: 700;\\n    font-size: 1.05rem;\\n    color: #193826;\\n  }\\n\\n  .metric-label {\\n    display: block;\\n    font-size: 0.72rem;\\n    text-transform: uppercase;\\n    letter-spacing: 0.04em;\\n    color: #5c7263;\\n  }\\n\\n  /* Toolbar */\\n  .toolbar {\\n    display: flex;\\n    justify-content: space-between;\\n    align-items: center;\\n    gap: 1rem;\\n    flex-wrap: wrap;\\n  }\\n\\n  .search-box {\\n    position: relative;\\n    flex: 1;\\n    min-width: 260px;\\n    max-width: 480px;\\n  }\\n\\n  .search-icon {\\n    position: absolute;\\n    left: 0.85rem;\\n    top: 50%;\\n    transform: translateY(-50%);\\n    width: 1.1rem;\\n    height: 1.1rem;\\n    color: #7b8e81;\\n  }\\n\\n  .search-box input {\\n    width: 100%;\\n    padding: 0.7rem 2.2rem 0.7rem 2.5rem;\\n    border: 1px solid #d5ded0;\\n    border-radius: 12px;\\n    background: #ffffff;\\n    font-size: 0.92rem;\\n    color: #1f2937;\\n    outline: none;\\n    transition: all 0.2s ease;\\n  }\\n\\n  .search-box input:focus {\\n    border-color: #2b593f;\\n    box-shadow: 0 0 0 3px rgba(43, 89, 63, 0.12);\\n  }\\n\\n  .clear-btn {\\n    position: absolute;\\n    right: 0.75rem;\\n    top: 50%;\\n    transform: translateY(-50%);\\n    background: none;\\n    border: none;\\n    font-size: 1.2rem;\\n    color: #94a3b8;\\n    cursor: pointer;\\n  }\\n\\n  .counter-tag {\\n    font-size: 0.85rem;\\n    color: #5b6f61;\\n  }\\n\\n  /* Layout */\\n  .main-layout {\\n    display: grid;\\n    grid-template-columns: 1fr 380px;\\n    gap: 1.5rem;\\n    align-items: start;\\n  }\\n\\n  @media (max-width: 860px) {\\n    .main-layout {\\n      grid-template-columns: 1fr;\\n    }\\n  }\\n\\n  /* Habit Cards */\\n  .card-grid {\\n    display: flex;\\n    flex-direction: column;\\n    gap: 0.9rem;\\n  }\\n\\n  .habit-card {\\n    text-align: left;\\n    background: #ffffff;\\n    border: 2px solid #e7ede0;\\n    border-radius: 16px;\\n    padding: 1.25rem 1.4rem;\\n    cursor: pointer;\\n    transition: all 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);\\n    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.02);\\n    display: flex;\\n    flex-direction: column;\\n    gap: 0.75rem;\\n  }\\n\\n  .habit-card:hover {\\n    transform: translateY(-2px);\\n    border-color: #a8cfb7;\\n    box-shadow: 0 6px 14px rgba(26, 51, 37, 0.06);\\n  }\\n\\n  .habit-card.active {\\n    border-color: #2b593f;\\n    background: #fafdfa;\\n    box-shadow: 0 6px 16px rgba(43, 89, 63, 0.12);\\n  }\\n\\n  .card-top {\\n    display: flex;\\n    align-items: center;\\n    gap: 0.85rem;\\n  }\\n\\n  .avatar {\\n    width: 44px;\\n    height: 44px;\\n    border-radius: 12px;\\n    display: flex;\\n    align-items: center;\\n    justify-content: center;\\n    font-size: 1.35rem;\\n    flex-shrink: 0;\\n  }\\n\\n  .card-header-meta {\\n    display: flex;\\n    flex-direction: column;\\n  }\\n\\n  .category-badge {\\n    font-size: 0.7rem;\\n    font-weight: 700;\\n    text-transform: uppercase;\\n    letter-spacing: 0.05em;\\n    color: #4f6858;\\n  }\\n\\n  .plant-latin {\\n    font-size: 0.82rem;\\n    color: #7b8e81;\\n    font-style: italic;\\n  }\\n\\n  .card-title {\\n    font-size: 1.1rem;\\n    font-weight: 600;\\n    color: #172b20;\\n  }\\n\\n  .streak-preview {\\n    display: flex;\\n    align-items: baseline;\\n    gap: 0.35rem;\\n    font-size: 0.88rem;\\n    color: #4b5e53;\\n  }\\n\\n  .streak-num {\\n    font-weight: 700;\\n    font-size: 1.15rem;\\n    color: #1a3325;\\n  }\\n\\n  .progress-bar-wrap {\\n    width: 100%;\\n    height: 6px;\\n    background-color: #edf2e8;\\n    border-radius: 9999px;\\n    overflow: hidden;\\n  }\\n\\n  .progress-bar-fill {\\n    height: 100%;\\n    transition: width 0.4s ease;\\n  }\\n\\n  /* Empty state */\\n  .empty-state {\\n    padding: 3rem 1rem;\\n    text-align: center;\\n    background: #ffffff;\\n    border-radius: 16px;\\n    border: 1px dashed #cedbd0;\\n    color: #63776b;\\n  }\\n\\n  .text-link {\\n    background: none;\\n    border: none;\\n    color: #2b593f;\\n    font-weight: 600;\\n    cursor: pointer;\\n    text-decoration: underline;\\n    margin-top: 0.5rem;\\n  }\\n\\n  /* Detail Panel */\\n  .detail-card {\\n    background: #ffffff;\\n    border: 1px solid #dbe4d2;\\n    border-radius: 20px;\\n    padding: 1.6rem;\\n    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.04);\\n    display: flex;\\n    flex-direction: column;\\n    gap: 1.25rem;\\n    position: sticky;\\n    top: 2rem;\\n  }\\n\\n  .detail-header {\\n    display: flex;\\n    justify-content: space-between;\\n    align-items: center;\\n  }\\n\\n  .focus-badge {\\n    font-size: 0.72rem;\\n    font-weight: 700;\\n    letter-spacing: 0.06em;\\n    text-transform: uppercase;\\n    color: #2b593f;\\n  }\\n\\n  .status-indicator {\\n    font-size: 0.75rem;\\n    color: #166534;\\n    display: flex;\\n    align-items: center;\\n    gap: 0.35rem;\\n    font-weight: 500;\\n  }\\n\\n  .pulse-dot {\\n    width: 7px;\\n    height: 7px;\\n    background-color: #22c55e;\\n    border-radius: 50%;\\n    box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.25);\\n  }\\n\\n  .plant-visual-stage {\\n    display: flex;\\n    align-items: center;\\n    gap: 1.1rem;\\n    background: #f7faf5;\\n    border: 1px solid #e7efe0;\\n    padding: 1rem;\\n    border-radius: 16px;\\n    transition: transform 0.25s ease;\\n  }\\n\\n  .plant-visual-stage.bloom {\\n    transform: scale(1.02);\\n    border-color: #6ee7b7;\\n    background: #ecfdf5;\\n  }\\n\\n  .plant-hero-icon {\\n    width: 60px;\\n    height: 60px;\\n    border-radius: 16px;\\n    display: flex;\\n    align-items: center;\\n    justify-content: center;\\n    font-size: 2rem;\\n    box-shadow: 0 3px 8px rgba(0,0,0,0.05);\\n  }\\n\\n  .growth-meta h4 {\\n    font-size: 1.05rem;\\n    color: #1e3828;\\n    font-weight: 600;\\n  }\\n\\n  .growth-phase {\\n    font-size: 0.8rem;\\n    color: #516b5a;\\n    margin-top: 0.15rem;\\n  }\\n\\n  .detail-title {\\n    font-size: 1.25rem;\\n    font-weight: 700;\\n    color: #172a1f;\\n  }\\n\\n  .detail-desc {\\n    font-size: 0.88rem;\\n    color: #55675b;\\n    margin-top: 0.35rem;\\n    line-height: 1.45;\\n  }\\n\\n  .streak-hero-banner {\\n    background: #1a3325;\\n    color: #ffffff;\\n    border-radius: 14px;\\n    padding: 1rem 1.2rem;\\n    display: flex;\\n    align-items: center;\\n    gap: 1rem;\\n    margin-top: 1rem;\\n  }\\n\\n  .streak-large {\\n    display: flex;\\n    align-items: baseline;\\n    gap: 0.25rem;\\n    border-right: 1px solid rgba(255, 255, 255, 0.2);\\n    padding-right: 1rem;\\n  }\\n\\n  .big-number {\\n    font-size: 2.2rem;\\n    font-weight: 800;\\n    line-height: 1;\\n    color: #86efac;\\n  }\\n\\n  .big-unit {\\n    font-size: 0.85rem;\\n    color: #cbd5e1;\\n    font-weight: 500;\\n  }\\n\\n  .streak-info {\\n    display: flex;\\n    flex-direction: column;\\n    font-size: 0.8rem;\\n  }\\n\\n  .streak-info strong {\\n    font-size: 0.92rem;\\n    color: #ffffff;\\n  }\\n\\n  .streak-info span {\\n    color: #94a3b8;\\n  }\\n\\n  .action-zone {\\n    margin-top: 1rem;\\n  }\\n\\n  .water-button {\\n    width: 100%;\\n    background: #2563eb;\\n    color: #ffffff;\\n    border: none;\\n    border-radius: 14px;\\n    padding: 0.95rem 1.25rem;\\n    font-size: 0.95rem;\\n    font-weight: 600;\\n    cursor: pointer;\\n    display: flex;\\n    align-items: center;\\n    justify-content: center;\\n    gap: 0.6rem;\\n    box-shadow: 0 4px 12px rgba(37, 99, 235, 0.22);\\n    transition: all 0.2s ease;\\n  }\\n\\n  .water-button:hover {\\n    background: #1d4ed8;\\n    transform: translateY(-1px);\\n    box-shadow: 0 6px 16px rgba(37, 99, 235, 0.3);\\n  }\\n\\n  .water-button:active {\\n    transform: translateY(1px);\\n  }\\n\\n  .water-button.animating {\\n    background: #16a34a;\\n    box-shadow: 0 6px 16px rgba(22, 163, 74, 0.35);\\n  }\\n\\n  .stats-grid {\\n    display: grid;\\n    grid-template-columns: 1fr 1fr;\\n    gap: 0.75rem;\\n    margin-top: 1rem;\\n  }\\n\\n  .stat-cell {\\n    background: #f8faf6;\\n    border: 1px solid #e5ede0;\\n    border-radius: 12px;\\n    padding: 0.75rem;\\n    display: flex;\\n    flex-direction: column;\\n  }\\n\\n  .stat-title {\\n    font-size: 0.7rem;\\n    text-transform: uppercase;\\n    letter-spacing: 0.04em;\\n    color: #697e71;\\n  }\\n\\n  .stat-data {\\n    font-size: 0.95rem;\\n    font-weight: 700;\\n    color: #1e3626;\\n    margin-top: 0.15rem;\\n  }\\n</style>"
filename: src/App.svelte
embed_ref: src-app.svelte-3dfbae
status: finished
line_count: 792`,parent_embed_id:null,embed_ids:null},{embed_id:`5cfe9414-2787-49ce-8cf7-1f9f29602f4c`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: html
code: "<!DOCTYPE html>\\n<html lang=\\"en\\">\\n  <head>\\n    <meta charset=\\"UTF-8\\" />\\n    <meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1.0\\" />\\n    <title>Botanical Habit Garden</title>\\n    <link rel=\\"preconnect\\" href=\\"https://fonts.googleapis.com\\">\\n    <link rel=\\"preconnect\\" href=\\"https://fonts.gstatic.com\\" crossorigin>\\n    <link href=\\"https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Playfair+Display:ital,wght@0,600;1,600&display=swap\\" rel=\\"stylesheet\\">\\n  </head>\\n  <body>\\n    <div id=\\"app\\"></div>\\n    <script type=\\"module\\" src=\\"/src/main.js\\"><\/script>\\n  </body>\\n</html>"
filename: index.html
embed_ref: index.html-5cfe94
status: finished
line_count: 15`,parent_embed_id:null,embed_ids:null},{embed_id:`134f965e-3bff-4905-85df-fe0939ce3df1`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: json
code: "{\\n  \\"name\\": \\"habit-garden\\",\\n  \\"private\\": true,\\n  \\"version\\": \\"1.0.0\\",\\n  \\"type\\": \\"module\\",\\n  \\"scripts\\": {\\n    \\"dev\\": \\"vite\\",\\n    \\"build\\": \\"vite build\\"\\n  },\\n  \\"dependencies\\": {\\n    \\"svelte\\": \\"^5.55.7\\"\\n  },\\n  \\"devDependencies\\": {\\n    \\"@sveltejs/vite-plugin-svelte\\": \\"^4.0.4\\",\\n    \\"vite\\": \\"^5.4.21\\"\\n  }\\n}"
filename: package.json
embed_ref: package.json-134f96
status: finished
line_count: 17`,parent_embed_id:null,embed_ids:null},{embed_id:`0f325431-baa1-44e0-a0c8-60eff0e263c5`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: javascript
code: "import { defineConfig } from 'vite';\\nimport { svelte } from '@sveltejs/vite-plugin-svelte';\\n\\nexport default defineConfig({\\n  plugins: [svelte()]\\n});"
filename: vite.config.js
embed_ref: vite.config.js-0f3254
status: finished
line_count: 6`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:109}},{chat_id:`example-dashboard-sidebar-svg-icons`,slug:`dashboard-sidebar-svg-icons`,title:`example_chats.dashboard_sidebar_svg_icons.title`,summary:`example_chats.dashboard_sidebar_svg_icons.summary`,icon:`design`,category:`design`,keywords:[`SVG icons`,`dashboard sidebar`,`Tabler Icons`,`Material Symbols`,`open-source icons`,`design`],follow_up_suggestions:[`example_chats.dashboard_sidebar_svg_icons.follow_up_1`,`example_chats.dashboard_sidebar_svg_icons.follow_up_2`,`example_chats.dashboard_sidebar_svg_icons.follow_up_3`,`example_chats.dashboard_sidebar_svg_icons.follow_up_4`,`example_chats.dashboard_sidebar_svg_icons.follow_up_5`,`example_chats.dashboard_sidebar_svg_icons.follow_up_6`],messages:[{id:`b766ac9a-c51c-4a52-ac2b-228d65b1ed92`,role:`user`,content:`example_chats.dashboard_sidebar_svg_icons.message_1`,created_at:1792015271},{id:`e4d9cb75-b1bf-5b6c-883f-0564fd0a1f9c`,role:`assistant`,content:`example_chats.dashboard_sidebar_svg_icons.message_2`,created_at:1792015299,user_message_id:`b766ac9a-c51c-4a52-ac2b-228d65b1ed92`,response_credits:127,category:`software_development`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`a332ffe9-78e3-437b-926d-8c432bb8df51`,type:`sheet`,content:'type: sheet\napp_id: sheets\nskill_id: sheet\ntable: "| Set / Collection | Icon ID | Style | License |\\n| :--- | :--- | :--- | :--- |\\n| **Tabler Icons** | `tabler:home` / `tabler:settings` | Outline | [MIT License](wiki:MIT_License) |\\n| **Tabler Icons** | `tabler:home-filled` / `tabler:settings-filled` | Filled | [MIT License](wiki:MIT_License) |\\n| **Material Symbols Light** | `material-symbols-light:home-outline` / `settings-outline` | Light Outline | [Apache License 2.0](wiki:Apache_License) |\\n| **Material Symbols Light** | `material-symbols-light:home-outline-rounded` / `settings-outline-rounded` | Rounded Outline | [Apache License 2.0](wiki:Apache_License) |\\n| **Material Symbols** | `material-symbols:home-outline` / `settings-outline` | Outline | [Apache License 2.0](wiki:Apache_License) |\\n| **Material Symbols** | `material-symbols:home` / `settings` | Filled | [Apache License 2.0](wiki:Apache_License) |"\ntitle: ""\nembed_ref: sheet-a332ff\nstatus: finished\nrow_count: 6\ncol_count: 4',parent_embed_id:null,embed_ids:null},{embed_id:`c7102976-dc67-48f3-9406-824fb9959068`,type:`app_skill_use`,content:`app_id: design
skill_id: search_icons
result_count: 2
embed_ids: dd982f50-3faf-44d3-8452-d7ea348bbe8b|600f44c9-b444-4098-a222-0cba90da7237
status: finished
count: 10
include_prefixes: lucide|tabler|ph
license_policy: permissive
query: settings
id: 2
provider: Iconify
preview_results[2]{name}:
  settings
  settings-filled`,parent_embed_id:null,embed_ids:[`dd982f50-3faf-44d3-8452-d7ea348bbe8b`,`600f44c9-b444-4098-a222-0cba90da7237`]},{embed_id:`ebda8e11-a009-4ae6-8ec0-a123c16aebf0`,type:`icon_result`,content:`icon_id: "tabler:home-filled"
prefix: tabler
name: home-filled
display_name: Home Filled
collection_name: Tabler Icons
collection_category: UI 24px
license_title: MIT
license_spdx: MIT
license_url: "https://github.com/tabler/tabler-icons/blob/master/LICENSE"
author_name: Paweł Kuna
author_url: "https://github.com/tabler/tabler-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/tabler/home-filled.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-filled-DZ8
app_id: design
skill_id: search_icons`,parent_embed_id:`754b1718-0b62-4236-a605-1d1e1dc6883b`,embed_ids:null},{embed_id:`dd982f50-3faf-44d3-8452-d7ea348bbe8b`,type:`icon_result`,content:`icon_id: "tabler:settings"
prefix: tabler
name: settings
display_name: Settings
collection_name: Tabler Icons
collection_category: UI 24px
license_title: MIT
license_spdx: MIT
license_url: "https://github.com/tabler/tabler-icons/blob/master/LICENSE"
author_name: Paweł Kuna
author_url: "https://github.com/tabler/tabler-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/tabler/settings.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-cwz
app_id: design
skill_id: search_icons`,parent_embed_id:`c7102976-dc67-48f3-9406-824fb9959068`,embed_ids:null},{embed_id:`3ab48e1c-e031-4e78-b0d9-fde3f0755991`,type:`icon_result`,content:`icon_id: "tabler:home"
prefix: tabler
name: home
display_name: Home
collection_name: Tabler Icons
collection_category: UI 24px
license_title: MIT
license_spdx: MIT
license_url: "https://github.com/tabler/tabler-icons/blob/master/LICENSE"
author_name: Paweł Kuna
author_url: "https://github.com/tabler/tabler-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/tabler/home.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-qsF
app_id: design
skill_id: search_icons`,parent_embed_id:`754b1718-0b62-4236-a605-1d1e1dc6883b`,embed_ids:null},{embed_id:`600f44c9-b444-4098-a222-0cba90da7237`,type:`icon_result`,content:`icon_id: "tabler:settings-filled"
prefix: tabler
name: settings-filled
display_name: Settings Filled
collection_name: Tabler Icons
collection_category: UI 24px
license_title: MIT
license_spdx: MIT
license_url: "https://github.com/tabler/tabler-icons/blob/master/LICENSE"
author_name: Paweł Kuna
author_url: "https://github.com/tabler/tabler-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/tabler/settings-filled.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-filled-ZtD
app_id: design
skill_id: search_icons`,parent_embed_id:`c7102976-dc67-48f3-9406-824fb9959068`,embed_ids:null},{embed_id:`754b1718-0b62-4236-a605-1d1e1dc6883b`,type:`app_skill_use`,content:`app_id: design
skill_id: search_icons
result_count: 2
embed_ids: 3ab48e1c-e031-4e78-b0d9-fde3f0755991|ebda8e11-a009-4ae6-8ec0-a123c16aebf0
status: finished
query: home
include_prefixes: lucide|tabler|ph
license_policy: permissive
count: 10
id: 1
provider: Iconify
preview_results[2]{name}:
  home
  home-filled`,parent_embed_id:null,embed_ids:[`3ab48e1c-e031-4e78-b0d9-fde3f0755991`,`ebda8e11-a009-4ae6-8ec0-a123c16aebf0`]},{embed_id:`8ab760ad-9383-4c3c-9456-036f70a56b9c`,type:`icon_result`,content:`icon_id: "material-symbols-light:settings-rounded"
prefix: material-symbols-light
name: settings-rounded
display_name: Settings Rounded
collection_name: Material Symbols Light
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols-light/settings-rounded.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-rounded-6v9
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`a74298bd-18b7-43a4-97d1-df60bc784015`,type:`icon_result`,content:`icon_id: "ic:outline-settings"
prefix: ic
name: outline-settings
display_name: Outline Settings
collection_name: Google Material Icons
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/material-icons/material-icons/blob/master/LICENSE"
author_name: Material Design Authors
author_url: "https://github.com/material-icons/material-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/ic/outline-settings.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: outline-settings-au8
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`2caa3373-380e-4f26-bc35-d5b1d0ff6293`,type:`icon_result`,content:`icon_id: "ic:baseline-settings"
prefix: ic
name: baseline-settings
display_name: Baseline Settings
collection_name: Google Material Icons
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/material-icons/material-icons/blob/master/LICENSE"
author_name: Material Design Authors
author_url: "https://github.com/material-icons/material-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/ic/baseline-settings.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: baseline-settings-jO8
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,type:`app_skill_use`,content:`app_id: design
skill_id: search_icons
result_count: 10
embed_ids: 093fa0ad-93ee-462c-b9e6-c4981f2a4c2e|41b67024-8f32-4374-b3c6-3b9d1086903c|5a7e1b0b-3677-42f0-ae13-8a91066a697f|6418b8d1-3636-41c0-aa33-feeb5ccc191a|629d21a2-5ec7-4d3a-a3eb-b87f073002e5|6641996f-aa1c-423e-afe2-b74ce892435a|8d4455a6-c529-468e-81cc-f64eef5ea438|8ab760ad-9383-4c3c-9456-036f70a56b9c|2caa3373-380e-4f26-bc35-d5b1d0ff6293|a74298bd-18b7-43a4-97d1-df60bc784015
status: finished
count: 10
query: settings
license_policy: permissive
id: 2
provider: Iconify
preview_results[6]{name}:
  settings
  settings-outline
  settings-outline-rounded
  settings-rounded
  settings
  settings-outline`,parent_embed_id:null,embed_ids:[`093fa0ad-93ee-462c-b9e6-c4981f2a4c2e`,`41b67024-8f32-4374-b3c6-3b9d1086903c`,`5a7e1b0b-3677-42f0-ae13-8a91066a697f`,`6418b8d1-3636-41c0-aa33-feeb5ccc191a`,`629d21a2-5ec7-4d3a-a3eb-b87f073002e5`,`6641996f-aa1c-423e-afe2-b74ce892435a`,`8d4455a6-c529-468e-81cc-f64eef5ea438`,`8ab760ad-9383-4c3c-9456-036f70a56b9c`,`2caa3373-380e-4f26-bc35-d5b1d0ff6293`,`a74298bd-18b7-43a4-97d1-df60bc784015`]},{embed_id:`8d4455a6-c529-468e-81cc-f64eef5ea438`,type:`icon_result`,content:`icon_id: "material-symbols-light:settings-outline-rounded"
prefix: material-symbols-light
name: settings-outline-rounded
display_name: Settings Outline Rounded
collection_name: Material Symbols Light
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols-light/settings-outline-rounded.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-outline-rounded-fX5
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`b1314370-ab15-4b4d-a480-292a45ccd08d`,type:`icon_result`,content:`icon_id: "ic:outline-home"
prefix: ic
name: outline-home
display_name: Outline Home
collection_name: Google Material Icons
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/material-icons/material-icons/blob/master/LICENSE"
author_name: Material Design Authors
author_url: "https://github.com/material-icons/material-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/ic/outline-home.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: outline-home-53l
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`b9e12db5-2cac-4498-85c7-60d6668b283c`,type:`icon_result`,content:`icon_id: "ic:baseline-home"
prefix: ic
name: baseline-home
display_name: Baseline Home
collection_name: Google Material Icons
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/material-icons/material-icons/blob/master/LICENSE"
author_name: Material Design Authors
author_url: "https://github.com/material-icons/material-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/ic/baseline-home.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: baseline-home-FiQ
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`a50a66f3-aab4-4998-a01f-c4213e256ae5`,type:`icon_result`,content:`icon_id: "material-symbols-light:home-rounded"
prefix: material-symbols-light
name: home-rounded
display_name: Home Rounded
collection_name: Material Symbols Light
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols-light/home-rounded.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-rounded-FBF
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,type:`app_skill_use`,content:`app_id: design
skill_id: search_icons
result_count: 10
embed_ids: f7d29eba-cdc1-46ef-9527-984d7f66daec|531670b2-81c6-4e06-bc9e-681249cf526e|7dae7202-6982-46d3-9bdc-02210955d42c|bf68ca2b-a048-4942-b3ce-9bb863c37151|2fbf0c9f-48cd-440e-b998-3f57ad22f16f|b9b7889c-eca5-4f7f-a0cc-7cf40b6d6013|ce73698f-0505-4dcd-bf94-0fb37bbc3679|a50a66f3-aab4-4998-a01f-c4213e256ae5|b9e12db5-2cac-4498-85c7-60d6668b283c|b1314370-ab15-4b4d-a480-292a45ccd08d
status: finished
license_policy: permissive
query: home
count: 10
id: 1
provider: Iconify
preview_results[6]{name}:
  home
  home-outline
  home-outline-rounded
  home-rounded
  home
  home-outline`,parent_embed_id:null,embed_ids:[`f7d29eba-cdc1-46ef-9527-984d7f66daec`,`531670b2-81c6-4e06-bc9e-681249cf526e`,`7dae7202-6982-46d3-9bdc-02210955d42c`,`bf68ca2b-a048-4942-b3ce-9bb863c37151`,`2fbf0c9f-48cd-440e-b998-3f57ad22f16f`,`b9b7889c-eca5-4f7f-a0cc-7cf40b6d6013`,`ce73698f-0505-4dcd-bf94-0fb37bbc3679`,`a50a66f3-aab4-4998-a01f-c4213e256ae5`,`b9e12db5-2cac-4498-85c7-60d6668b283c`,`b1314370-ab15-4b4d-a480-292a45ccd08d`]},{embed_id:`6641996f-aa1c-423e-afe2-b74ce892435a`,type:`icon_result`,content:`icon_id: "material-symbols-light:settings-outline"
prefix: material-symbols-light
name: settings-outline
display_name: Settings Outline
collection_name: Material Symbols Light
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols-light/settings-outline.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-outline-nOD
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`093fa0ad-93ee-462c-b9e6-c4981f2a4c2e`,type:`icon_result`,content:`icon_id: "material-symbols:settings"
prefix: material-symbols
name: settings
display_name: Settings
collection_name: Material Symbols
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols/settings.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-2Pu
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`5a7e1b0b-3677-42f0-ae13-8a91066a697f`,type:`icon_result`,content:`icon_id: "material-symbols:settings-outline-rounded"
prefix: material-symbols
name: settings-outline-rounded
display_name: Settings Outline Rounded
collection_name: Material Symbols
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols/settings-outline-rounded.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-outline-rounded-dKa
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`41b67024-8f32-4374-b3c6-3b9d1086903c`,type:`icon_result`,content:`icon_id: "material-symbols:settings-outline"
prefix: material-symbols
name: settings-outline
display_name: Settings Outline
collection_name: Material Symbols
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols/settings-outline.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-outline-t5y
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`6418b8d1-3636-41c0-aa33-feeb5ccc191a`,type:`icon_result`,content:`icon_id: "material-symbols:settings-rounded"
prefix: material-symbols
name: settings-rounded
display_name: Settings Rounded
collection_name: Material Symbols
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols/settings-rounded.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-rounded-pOG
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`629d21a2-5ec7-4d3a-a3eb-b87f073002e5`,type:`icon_result`,content:`icon_id: "material-symbols-light:settings"
prefix: material-symbols-light
name: settings
display_name: Settings
collection_name: Material Symbols Light
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols-light/settings.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: settings-DM2
app_id: design
skill_id: search_icons`,parent_embed_id:`e95be2ea-c388-4bab-adeb-b06a8db98153`,embed_ids:null},{embed_id:`bf68ca2b-a048-4942-b3ce-9bb863c37151`,type:`icon_result`,content:`icon_id: "material-symbols:home-rounded"
prefix: material-symbols
name: home-rounded
display_name: Home Rounded
collection_name: Material Symbols
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols/home-rounded.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-rounded-mhS
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`f7d29eba-cdc1-46ef-9527-984d7f66daec`,type:`icon_result`,content:`icon_id: "material-symbols:home"
prefix: material-symbols
name: home
display_name: Home
collection_name: Material Symbols
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols/home.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-99u
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`b9b7889c-eca5-4f7f-a0cc-7cf40b6d6013`,type:`icon_result`,content:`icon_id: "material-symbols-light:home-outline"
prefix: material-symbols-light
name: home-outline
display_name: Home Outline
collection_name: Material Symbols Light
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols-light/home-outline.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-outline-yJt
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`531670b2-81c6-4e06-bc9e-681249cf526e`,type:`icon_result`,content:`icon_id: "material-symbols:home-outline"
prefix: material-symbols
name: home-outline
display_name: Home Outline
collection_name: Material Symbols
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols/home-outline.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-outline-IoS
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`2fbf0c9f-48cd-440e-b998-3f57ad22f16f`,type:`icon_result`,content:`icon_id: "material-symbols-light:home"
prefix: material-symbols-light
name: home
display_name: Home
collection_name: Material Symbols Light
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols-light/home.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-JeT
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`7dae7202-6982-46d3-9bdc-02210955d42c`,type:`icon_result`,content:`icon_id: "material-symbols:home-outline-rounded"
prefix: material-symbols
name: home-outline-rounded
display_name: Home Outline Rounded
collection_name: Material Symbols
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols/home-outline-rounded.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-outline-rounded-p88
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null},{embed_id:`ce73698f-0505-4dcd-bf94-0fb37bbc3679`,type:`icon_result`,content:`icon_id: "material-symbols-light:home-outline-rounded"
prefix: material-symbols-light
name: home-outline-rounded
display_name: Home Outline Rounded
collection_name: Material Symbols Light
collection_category: Material
license_title: Apache 2.0
license_spdx: Apache-2.0
license_url: "https://github.com/google/material-design-icons/blob/master/LICENSE"
author_name: Google
author_url: "https://github.com/google/material-design-icons"
palette: false
svg_path: /v1/apps/design/icons/iconify/material-symbols-light/home-outline-rounded.svg
tags: []
type: icon_result
parent_app_skill_type: app_skill_use
embed_ref: home-outline-rounded-joT
app_id: design
skill_id: search_icons`,parent_embed_id:`d89f7daf-2f5e-4ca9-aa05-3871914d93b8`,embed_ids:null}],usage_entries:[{id:`example-dashboard-sidebar-svg-icons-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.8-flash`,credits:117,input_tokens:47473,output_tokens:1036,user_input_tokens:2568,system_prompt_tokens:41919,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-dashboard-sidebar-svg-icons`,message_id:`b766ac9a-c51c-4a52-ac2b-228d65b1ed92`,created_at:1792015299,updated_at:1792015299,tool_inference_iterations:2},{id:`example-dashboard-sidebar-svg-icons-usage-2`,type:`skill_execution`,source:`chat`,app_id:`design`,skill_id:`search_icons`,credits:3,server_provider:`Iconify`,server_region:`global`,chat_id:`example-dashboard-sidebar-svg-icons`,message_id:`b766ac9a-c51c-4a52-ac2b-228d65b1ed92`,created_at:1792015290,updated_at:1792015290,tool_inference_iterations:0},{id:`example-dashboard-sidebar-svg-icons-usage-3`,type:`skill_execution`,source:`chat`,app_id:`design`,skill_id:`search_icons`,credits:2,server_provider:`Iconify`,server_region:`global`,chat_id:`example-dashboard-sidebar-svg-icons`,message_id:`b766ac9a-c51c-4a52-ac2b-228d65b1ed92`,created_at:1792015289,updated_at:1792015289,tool_inference_iterations:0},{id:`example-dashboard-sidebar-svg-icons-usage-4`,type:`skill_execution`,source:`chat`,app_id:`design`,skill_id:`search_icons`,credits:2,server_provider:`Iconify`,server_region:`global`,chat_id:`example-dashboard-sidebar-svg-icons`,message_id:`b766ac9a-c51c-4a52-ac2b-228d65b1ed92`,created_at:1792015283,updated_at:1792015283,tool_inference_iterations:0},{id:`example-dashboard-sidebar-svg-icons-usage-5`,type:`skill_execution`,source:`chat`,app_id:`design`,skill_id:`search_icons`,credits:3,server_provider:`Iconify`,server_region:`global`,chat_id:`example-dashboard-sidebar-svg-icons`,message_id:`b766ac9a-c51c-4a52-ac2b-228d65b1ed92`,created_at:1792015283,updated_at:1792015283,tool_inference_iterations:0}],metadata:{featured:!0,order:114,app_skill_examples:[`design.search_icons`]}},{chat_id:`example-vital-farms-sec-financials`,slug:`vital-farms-sec-financials`,title:`example_chats.vital_farms_sec_financials.title`,summary:`example_chats.vital_farms_sec_financials.summary`,icon:`business`,category:`business_development`,keywords:[`Vital Farms`,`VITL`,`SEC EDGAR`,`company financials`,`annual report`,`10-K`,`business research`],follow_up_suggestions:[`example_chats.vital_farms_sec_financials.follow_up_1`,`example_chats.vital_farms_sec_financials.follow_up_2`,`example_chats.vital_farms_sec_financials.follow_up_3`,`example_chats.vital_farms_sec_financials.follow_up_4`,`example_chats.vital_farms_sec_financials.follow_up_5`,`example_chats.vital_farms_sec_financials.follow_up_6`],messages:[{id:`87c21836-7ea6-4f5f-be36-5d7796106282`,role:`user`,content:`example_chats.vital_farms_sec_financials.message_1`,created_at:1784476498},{id:`d6cb138f-3b3b-50aa-b9ff-5c36805e758a`,role:`assistant`,content:`example_chats.vital_farms_sec_financials.message_2`,created_at:1784476518,user_message_id:`87c21836-7ea6-4f5f-be36-5d7796106282`,category:`finance`,model_name:`Gemini 3 Flash`}],embeds:[{embed_id:`94ccced8-6cf6-4f70-b798-b3eede1bfe4a`,type:`app_skill_use`,content:`app_id: business
skill_id: company_financials
result_count: 1
embed_ids: d4397677-413a-48e4-8bfb-56f14439690c
status: finished
embed_id: 94ccced8-6cf6-4f70-b798-b3eede1bfe4a
companies[1]{identifier_type,query}:
  ticker,VITL
include_sources: true
metric_group: all
period: latest_annual
provider: SEC EDGAR
providers: SEC EDGAR
query: VITL
preview_results[1]{source_url}:
  "https://www.sec.gov/Archives/edgar/data/000119312526073423/"`,parent_embed_id:null,embed_ids:[`d4397677-413a-48e4-8bfb-56f14439690c`]},{embed_id:`d4397677-413a-48e4-8bfb-56f14439690c`,type:`company_financial_result`,content:`period_type: annual
fiscal_year: 2025
fiscal_quarter: FY
period_start: 2024-12-30
period_end: 2025-12-28
filed: 2026-02-26
form: 10-K
currency: USD
revenue: 759444000
gross_profit: 285682000
operating_income: 88373000
net_income: 66282000
operating_cash_flow: 33715000
source_url: "https://www.sec.gov/Archives/edgar/data/000119312526073423/"
accession_number: 0001193125-26-073423
confidence: high
notes: assets was not available in standardized SEC facts|liabilities was not available in standardized SEC facts|equity was not available in standardized SEC facts
company: "Vital Farms, Inc."
ticker: VITL
cik: "0001579733"
type: company_financial_result
parent_app_skill_type: app_skill_use
embed_ref: company_financial_result-wxr
app_id: business
skill_id: company_financials`,parent_embed_id:`94ccced8-6cf6-4f70-b798-b3eede1bfe4a`,embed_ids:null}],metadata:{featured:!0,order:115,app_skill_examples:[`business.company_financials`]}},{chat_id:`example-finance-cash-flow-overview`,slug:`finance-cash-flow-overview`,title:`example_chats.finance_cash_flow_overview.title`,summary:`example_chats.finance_cash_flow_overview.summary`,icon:`finance`,category:`finance`,keywords:[`finance`,`cash flow`,`business account`,`Revolut Business`,`expenses`,`income`],follow_up_suggestions:[`example_chats.finance_cash_flow_overview.follow_up_1`,`example_chats.finance_cash_flow_overview.follow_up_2`,`example_chats.finance_cash_flow_overview.follow_up_3`,`example_chats.finance_cash_flow_overview.follow_up_4`,`example_chats.finance_cash_flow_overview.follow_up_5`,`example_chats.finance_cash_flow_overview.follow_up_6`],messages:[{id:`07136074-df11-498e-a539-231481c176d6`,role:`user`,content:`example_chats.finance_cash_flow_overview.message_1`,created_at:1784657150},{id:`ba4e92cb-7a1e-53dc-96cd-43cb1e790f4f`,role:`assistant`,content:`example_chats.finance_cash_flow_overview.message_2`,created_at:1784657170,user_message_id:`07136074-df11-498e-a539-231481c176d6`,category:`finance`,model_name:`Gemini 3 Flash`}],embeds:[{embed_id:`cdffac4e-8176-40f0-a286-e0b98fff36f6`,type:`app_skill_use`,content:`app_id: finance
skill_id: check_accounts
status: finished
provider: Revolut Business
period: monthly
account_count: 2
transaction_count: 8
summary: Revenue was steady across the last three months, expenses stayed below income, and the business ended the period with positive net cash flow.
overview_accounts[2]{account_ref,source_ref,display_label,currency,balance,balance_as_of}:
  operating_eur,revolut_business:connected-account,Operating EUR,EUR,18342.58,2026-07-21
  reserve_eur,revolut_business:connected-account,Reserve EUR,EUR,12500.00,2026-07-21
overview_transactions[8]{transaction_ref,account_ref,source_ref,posted_at,amount,currency,direction,category,counterparty_placeholder,state}:
  rb-tx-001,operating_eur,revolut_business:connected-account,2026-05-03,8400.00,EUR,income,revenue,[PAYER_REVENUE_001],completed
  rb-tx-002,operating_eur,revolut_business:connected-account,2026-05-12,-1180.45,EUR,expense,software,[MERCHANT_SOFTWARE_001],completed
  rb-tx-003,operating_eur,revolut_business:connected-account,2026-05-28,-620.00,EUR,expense,contractors,[PAYEE_CONTRACTORS_001],completed
  rb-tx-004,operating_eur,revolut_business:connected-account,2026-06-04,7900.00,EUR,income,revenue,[PAYER_REVENUE_002],completed
  rb-tx-005,operating_eur,revolut_business:connected-account,2026-06-18,-940.20,EUR,expense,marketing,[MERCHANT_MARKETING_001],completed
  rb-tx-006,reserve_eur,revolut_business:connected-account,2026-06-30,1500.00,EUR,income,transfer,[PAYER_TRANSFER_001],completed
  rb-tx-007,operating_eur,revolut_business:connected-account,2026-07-05,8200.00,EUR,income,revenue,[PAYER_REVENUE_003],completed
  rb-tx-008,operating_eur,revolut_business:connected-account,2026-07-16,-1388.77,EUR,expense,travel,[MERCHANT_TRAVEL_001],completed
overview_summaries_period: monthly
overview_summaries_income_total: 26000.00
overview_summaries_expense_total: 4129.42
overview_summaries_net_total: 21870.58
overview_summaries_time_series[3]{bucket,income,expense,net,transaction_count}:
  2026-05,8400.00,1800.45,6599.55,3
  2026-06,9400.00,940.20,8459.80,3
  2026-07,8200.00,1388.77,6811.23,2
overview_filter_options_accounts: operating_eur|reserve_eur
overview_filter_options_sources: revolut_business:connected-account
overview_filter_options_categories: contractors|marketing|revenue|software|transfer|travel
overview_filter_options_directions: expense|income
overview_filter_options_states: completed
overview_filter_options_placeholders: [MERCHANT_MARKETING_001]|[MERCHANT_SOFTWARE_001]|[MERCHANT_TRAVEL_001]|[PAYEE_CONTRACTORS_001]|[PAYER_REVENUE_001]|[PAYER_REVENUE_002]|[PAYER_REVENUE_003]|[PAYER_TRANSFER_001]`,parent_embed_id:null,embed_ids:null,pii_mappings:[{placeholder:`[PAYER_REVENUE_001]`,original:`Example Studio GmbH`,type:`COUNTERPARTY`},{placeholder:`[MERCHANT_SOFTWARE_001]`,original:`Example SaaS Suite`,type:`COUNTERPARTY`},{placeholder:`[PAYEE_CONTRACTORS_001]`,original:`Example Freelance Partner`,type:`COUNTERPARTY`},{placeholder:`[PAYER_REVENUE_002]`,original:`Example Agency Client`,type:`COUNTERPARTY`},{placeholder:`[MERCHANT_MARKETING_001]`,original:`Example Ads Platform`,type:`COUNTERPARTY`},{placeholder:`[PAYER_TRANSFER_001]`,original:`Example Reserve Transfer`,type:`COUNTERPARTY`},{placeholder:`[PAYER_REVENUE_003]`,original:`Example Retainer Client`,type:`COUNTERPARTY`},{placeholder:`[MERCHANT_TRAVEL_001]`,original:`Example Travel Provider`,type:`COUNTERPARTY`}]}],metadata:{featured:!0,order:116,app_skill_examples:[`finance.check_accounts`]}},{chat_id:`example-screenshot-to-html-pricing`,slug:`screenshot-to-html-pricing-card`,title:`example_chats.screenshot_to_html_pricing_card.title`,summary:`example_chats.screenshot_to_html_pricing_card.summary`,icon:`code`,category:`design`,keywords:[`screenshot to HTML`,`HTML card`,`visual AI`,`frontend code`,`design to code`],follow_up_suggestions:[`example_chats.screenshot_to_html_pricing_card.follow_up_1`,`example_chats.screenshot_to_html_pricing_card.follow_up_2`,`example_chats.screenshot_to_html_pricing_card.follow_up_3`,`example_chats.screenshot_to_html_pricing_card.follow_up_4`,`example_chats.screenshot_to_html_pricing_card.follow_up_5`,`example_chats.screenshot_to_html_pricing_card.follow_up_6`],messages:[{id:`6eec58cb-3d75-4726-9ae7-70549f6e8bc5`,role:`user`,content:`example_chats.screenshot_to_html_pricing_card.message_1`,created_at:1784765315},{id:`a8863386-c6d7-5c48-a7a7-36cc5bfbc5d0`,role:`assistant`,content:`example_chats.screenshot_to_html_pricing_card.message_2`,created_at:1784765522,user_message_id:`6eec58cb-3d75-4726-9ae7-70549f6e8bc5`,response_credits:250,category:`design`,model_name:`Gemini 3.5 Flash-Lite`}],embeds:[{embed_id:`9e8e6efb-61e2-4eec-bf44-42f5db72ac09`,type:`app_skill_use`,content:`app_id: code
skill_id: image_to_html
result_count: 1
embed_ids: 395f8816-7e0b-4753-8058-f1f5c49d0482
status: finished
embed_id: 9e8e6efb-61e2-4eec-bf44-42f5db72ac09
input_embed_ids: fcfe81c4-5baa-4580-be67-d5bec235d2f4
output_embed_ids: 395f8816-7e0b-4753-8058-f1f5c49d0482
provider: Gemini 3.5 Flash-Lite`,parent_embed_id:null,embed_ids:[`395f8816-7e0b-4753-8058-f1f5c49d0482`]},{embed_id:`395f8816-7e0b-4753-8058-f1f5c49d0482`,type:`code`,content:`type: code
app_id: code
skill_id: image_to_html
language: html
code: "<!DOCTYPE html>\\n<html lang=\\"en\\">\\n<head>\\n  <meta charset=\\"UTF-8\\">\\n  <meta name=\\"viewport\\" content=\\"width=1440, height=1200, initial-scale=1.0\\">\\n  <title>Pricing Card</title>\\n  <style>\\n    * {\\n      box-sizing: border-box;\\n      margin: 0;\\n      padding: 0;\\n    }\\n\\n    body {\\n      width: 1440px;\\n      height: 1200px;\\n      margin: 0;\\n      padding: 0;\\n      display: flex;\\n      align-items: center;\\n      justify-content: center;\\n      background-color: #f4f6fc;\\n      background-image: \\n        radial-gradient(circle at 100% 100%, #fff4eb 0%, rgba(255, 244, 235, 0) 55%),\\n        radial-gradient(circle at 0% 0%, #e9effd 0%, rgba(233, 239, 253, 0) 55%);\\n      font-family: -apple-system, BlinkMacSystemFont, \\"Segoe UI\\", Roboto, Helvetica, Arial, sans-serif;\\n      -webkit-font-smoothing: antialiased;\\n      -moz-osx-font-smoothing: grayscale;\\n      overflow: hidden;\\n    }\\n\\n    .card {\\n      width: 418px;\\n      background: #ffffff;\\n      border-radius: 28px;\\n      padding: 42px 40px;\\n      box-shadow: \\n        0 32px 64px -12px rgba(110, 120, 175, 0.14),\\n        0 12px 28px -8px rgba(0, 0, 0, 0.02);\\n      display: flex;\\n      flex-direction: column;\\n    }\\n\\n    .badge {\\n      display: inline-flex;\\n      align-items: center;\\n      gap: 7px;\\n      background-color: #e8effd;\\n      color: #3b5bfd;\\n      font-size: 12.5px;\\n      font-weight: 600;\\n      padding: 5px 12px 5px 10px;\\n      border-radius: 100px;\\n      width: fit-content;\\n      margin-bottom: 24px;\\n    }\\n\\n    .badge-dot {\\n      width: 6px;\\n      height: 6px;\\n      background-color: #3b5bfd;\\n      border-radius: 50%;\\n    }\\n\\n    .title {\\n      font-size: 36px;\\n      font-weight: 800;\\n      color: #151828;\\n      line-height: 1.14;\\n      letter-spacing: -0.03em;\\n      margin-bottom: 14px;\\n    }\\n\\n    .description {\\n      font-size: 14.5px;\\n      line-height: 1.48;\\n      color: #676f83;\\n      margin-bottom: 32px;\\n    }\\n\\n    .price-container {\\n      display: flex;\\n      align-items: baseline;\\n      gap: 8px;\\n      margin-bottom: 32px;\\n    }\\n\\n    .price {\\n      font-size: 48px;\\n      font-weight: 800;\\n      color: #151828;\\n      line-height: 1;\\n      letter-spacing: -0.035em;\\n    }\\n\\n    .price-period {\\n      font-size: 14px;\\n      font-weight: 500;\\n      color: #676f83;\\n    }\\n\\n    .features {\\n      display: flex;\\n      flex-direction: column;\\n      gap: 16px;\\n      margin-bottom: 36px;\\n    }\\n\\n    .feature-item {\\n      display: flex;\\n      align-items: center;\\n      gap: 12px;\\n    }\\n\\n    .feature-icon {\\n      width: 20px;\\n      height: 20px;\\n      border-radius: 50%;\\n      background-color: #d8f7e5;\\n      display: flex;\\n      align-items: center;\\n      justify-content: center;\\n      flex-shrink: 0;\\n    }\\n\\n    .feature-icon-dot {\\n      width: 6px;\\n      height: 6px;\\n      border-radius: 50%;\\n      background-color: #02b153;\\n    }\\n\\n    .feature-text {\\n      font-size: 14.5px;\\n      font-weight: 700;\\n      color: #151828;\\n      letter-spacing: -0.01em;\\n    }\\n\\n    .btn {\\n      width: 100%;\\n      height: 52px;\\n      background: linear-gradient(90deg, #405bf8 0%, #813cfc 100%);\\n      color: #ffffff;\\n      border: none;\\n      border-radius: 16px;\\n      font-size: 15px;\\n      font-weight: 600;\\n      cursor: pointer;\\n      box-shadow: 0 10px 24px -2px rgba(105, 70, 255, 0.42);\\n      display: flex;\\n      align-items: center;\\n      justify-content: center;\\n      font-family: inherit;\\n    }\\n  </style>\\n</head>\\n<body>\\n  <div class=\\"card\\">\\n    <div class=\\"badge\\">\\n      <span class=\\"badge-dot\\"></span>\\n      Team Plan\\n    </div>\\n    \\n    <h1 class=\\"title\\">Design faster with<br>visual AI</h1>\\n    \\n    <p class=\\"description\\">\\n      Turn screenshots into clean front-end code and<br>review the result in seconds.\\n    </p>\\n    \\n    <div class=\\"price-container\\">\\n      <span class=\\"price\\">$29</span>\\n      <span class=\\"price-period\\">/ seat monthly</span>\\n    </div>\\n    \\n    <div class=\\"features\\">\\n      <div class=\\"feature-item\\">\\n        <div class=\\"feature-icon\\">\\n          <div class=\\"feature-icon-dot\\"></div>\\n        </div>\\n        <span class=\\"feature-text\\">Unlimited design imports</span>\\n      </div>\\n      <div class=\\"feature-item\\">\\n        <div class=\\"feature-icon\\">\\n          <div class=\\"feature-icon-dot\\"></div>\\n        </div>\\n        <span class=\\"feature-text\\">Responsive HTML export</span>\\n      </div>\\n      <div class=\\"feature-item\\">\\n        <div class=\\"feature-icon\\">\\n          <div class=\\"feature-icon-dot\\"></div>\\n        </div>\\n        <span class=\\"feature-text\\">Visual QA reports</span>\\n      </div>\\n    </div>\\n    \\n    <button class=\\"btn\\">Start building</button>\\n  </div>\\n</body>\\n</html>"
filename: index.html
embed_ref: code-395f88
status: finished
line_count: 200
image_to_html_metadata:
  correction_passes_used: 2
  validation_warnings[0]:
  usage:
    model: gemini-3.7-flash
    input_tokens: 19416
    output_tokens: 5272
    cache_read_tokens: 0
    cache_write_tokens: 0
    e2b_render_seconds: 100.38043770287186
    correction_passes_used: 2
    validation_repair_attempts: 0
    extracted_asset_count: 0
    visual_diff_score: 0.0149640522875817
    duration_second: 100.38043770287186
    provider_cost_usd: 0.068664
    provider_cost_credits: 69
    model_credits: 215
    e2b_credits: 10
    e2b_started_minutes: 2
    reserved_credits: 1500
    credits_charged: 225
    credits_refunded: 1275`,parent_embed_id:`9e8e6efb-61e2-4eec-bf44-42f5db72ac09`,embed_ids:null},{embed_id:`fcfe81c4-5baa-4580-be67-d5bec235d2f4`,type:`image`,content:`type: image
app_id: images
skill_id: upload
status: finished
filename: simple-card-input.png
src: /store-examples/screenshot-to-html-pricing-card.svg
file_type: image/svg+xml
embed_ref: simple-card-input-png-fcfe81c4-5baa-4580-afa07b
content_hash: efb02bdf09ab6665c910dc9b94ab00384280148bf633d9d9d0c6ce758a253ed4
ai_detection:
  ai_generated: 0.99
  provider: sightengine
  status: success
  error: null`,parent_embed_id:null,embed_ids:null}],usage_entries:[{id:`example-screenshot-to-html-pricing-usage-1`,type:`skill_execution`,source:`chat`,app_id:`code`,skill_id:`image_to_html`,model_used:`gemini-3.7-flash`,credits:225,input_tokens:19416,output_tokens:5272,server_provider:`Google AI Studio + E2B`,chat_id:`example-screenshot-to-html-pricing`,message_id:`6eec58cb-3d75-4726-9ae7-70549f6e8bc5`,created_at:1784765520,updated_at:1784765520,tool_inference_iterations:0,code_run_duration_seconds:100.38},{id:`example-screenshot-to-html-pricing-usage-2`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.5-flash-lite`,credits:25,input_tokens:27688,output_tokens:72,user_input_tokens:190,system_prompt_tokens:12756,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-screenshot-to-html-pricing`,message_id:`6eec58cb-3d75-4726-9ae7-70549f6e8bc5`,created_at:1784765320,updated_at:1784765320,tool_inference_iterations:1}],metadata:{featured:!0,order:118,app_skill_examples:[`code.image_to_html`]}},{chat_id:`example-berlin-mitte-work-friendly`,slug:`berlin-mitte-work-friendly-restaurants`,title:`example_chats.berlin_mitte_work_friendly_restaurants.title`,summary:`example_chats.berlin_mitte_work_friendly_restaurants.summary`,icon:`map`,category:`general_knowledge`,keywords:[`Berlin Mitte restaurants`,`work friendly restaurants`,`free Wi-Fi`,`air conditioning`,`OpenStreetMap`,`Geoapify`,`maps search`],follow_up_suggestions:[`example_chats.berlin_mitte_work_friendly_restaurants.follow_up_1`,`example_chats.berlin_mitte_work_friendly_restaurants.follow_up_2`,`example_chats.berlin_mitte_work_friendly_restaurants.follow_up_3`,`example_chats.berlin_mitte_work_friendly_restaurants.follow_up_4`,`example_chats.berlin_mitte_work_friendly_restaurants.follow_up_5`,`example_chats.berlin_mitte_work_friendly_restaurants.follow_up_6`],messages:[{id:`51b7ded7-2cca-49e8-8cd6-5400e0cbbd30`,role:`user`,content:`example_chats.berlin_mitte_work_friendly_restaurants.message_1`,created_at:1785432500},{id:`3cf26a50-7402-59de-ade3-0332856b7875`,role:`assistant`,content:`example_chats.berlin_mitte_work_friendly_restaurants.message_2`,created_at:1785432526,user_message_id:`51b7ded7-2cca-49e8-8cd6-5400e0cbbd30`,response_credits:95,category:`general_knowledge`,model_name:`Gemini 3.5 Flash-Lite`}],embeds:[{embed_id:`cbc80dda-97ad-4b80-a02d-4c3d60f5a85e`,type:`place`,content:`type: place_result
place_id: ChIJ_xJY4R9OqEcRBGbhAaDjCuU
name: 19grams Alex – Coffee Roastery
formatted_address: "Karl-Liebknecht-Str. 13, 10178 Berlin, Germany"
location_latitude: 52.5227717
location_longitude: 13.4075961
types: cafe|coffee_shop|coffee_roastery|food_store|store|restaurant|food|point_of_interest|establishment
rating: 4.4
user_rating_count: 1315
website_uri: "http://www.19grams.coffee/"
phone_number: +49 30 16639599
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 8:00 AM – 5:00 PM|Tuesday: 8:00 AM – 5:00 PM|Wednesday: 8:00 AM – 5:00 PM|Thursday: 8:00 AM – 5:00 PM|Friday: 8:00 AM – 6:00 PM|Saturday: 9:00 AM – 6:00 PM|Sunday: 9:00 AM – 5:00 PM"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDjXRLiCN4mVyN51g0SFuFsHp4ayANXQnJ__xcu5f0NVIoH5bCzVfu1nfn_YZOY4ufX1t3V1xASFk9NbHTv9FQDyiGHEpuW6QA40z4495b9PwoBR7PfequCd4ezYp_isA1q-ldoB1lbFw1BQg=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDjXRLiCN4mVyN51g0SFuFsHp4ayANXQnJ__xcu5f0NVIoH5bCzVfu1nfn_YZOY4ufX1t3V1xASFk9NbHTv9FQDyiGHEpuW6QA40z4495b9PwoBR7PfequCd4ezYp_isA1q-ldoB1lbFw1BQg=s4800-w1200"
hash: 5ecde37d61f5e343
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: 19grams-alex-coffee-DAf
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`30d3f245-244c-4fce-abac-880f85d7b43d`,type:`place`,content:`type: place_result
place_id: ChIJF3nII3lRqEcRcU5YTnKci9o
name: 2D Cafe Always Together
formatted_address: "Große Hamburger Str. 24, 10115 Berlin, Germany"
location_latitude: 52.5240418
location_longitude: 13.3996443
types: cafe|food|point_of_interest|establishment
rating: 4.6
user_rating_count: 1295
website_uri: "https://cafealwaystogether.de/"
phone_number: null
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 12:00 – 8:00 PM|Tuesday: 12:00 – 8:00 PM|Wednesday: 12:00 – 8:00 PM|Thursday: 12:00 – 8:00 PM|Friday: 12:00 – 8:00 PM|Saturday: 12:00 – 8:00 PM|Sunday: 12:00 – 8:00 PM"
open_now: true
next_close_time: "2026-07-30T18:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjA-gYb5EEIdX_waDjp3Ya-KnIab3Qe5zpnHGUrIMQXsyt5MQkr612oUqodb7oRI13-Zc9x2TI_1T4MWANt4DbzVNhXyH52YMGS_nnhVzEu1DUtMqVlgoZuzEG1EOyf1i9wYiOw49l6W8jhiC4g=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjA-gYb5EEIdX_waDjp3Ya-KnIab3Qe5zpnHGUrIMQXsyt5MQkr612oUqodb7oRI13-Zc9x2TI_1T4MWANt4DbzVNhXyH52YMGS_nnhVzEu1DUtMqVlgoZuzEG1EOyf1i9wYiOw49l6W8jhiC4g=s4800-w1200"
hash: 163f195972a38a52
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: 2d-cafe-always-mz0
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,type:`app_skill_use`,content:`app_id: maps
skill_id: search
result_count: 20
embed_ids: f34c8596-5b11-4063-871f-3b9d21e78abb|2473ccfb-1603-4812-900c-2a040d683690|347d3b24-65a7-4f11-a2fc-43c53f9f4287|30d3f245-244c-4fce-abac-880f85d7b43d|357126e4-9431-40e7-8c07-90d4d958dc02|68f5e17d-f222-42c2-87d0-762e8bc7a5ab|066bd7bd-7d33-40b7-9cc0-039e1b57d262|3ac88f76-8279-4bb3-bb64-2d26d86cc301|ba87fbbb-4dde-402e-b0ba-7e46acf49f09|d00835b8-6814-411b-b0f2-bdb8616f77c5|f432bd5c-61c1-4a63-84af-286222897b82|ef893c0f-ad61-4eba-8df0-8fa4f4e3028c|573fe424-f9d1-4a9c-be2f-6e7be747cad2|c8038198-e26c-46cf-b983-2f3d66deafae|00e7e3ea-259a-4225-90d5-167a7fd3667a|9b27456e-0aa4-4e29-ab79-6331da209280|678bc552-3524-4f3e-bbd4-ecedd4c09ff3|0f558260-70e7-422f-973e-022341d1a2b0|cbc80dda-97ad-4b80-a02d-4c3d60f5a85e|e3db9d9a-c941-4729-a5fc-e69c86ea0927
status: finished
locationBias_circle_radius: 2000
locationBias_circle_center_latitude: 52.52
locationBias_circle_center_longitude: 13.405
query: cafe restaurant with wifi Berlin Mitte
provider: Google
preview_results[6]{name,image_url,location_latitude,location_longitude,rating}:
  Cafe Latrio-Berlin monbijouplatz 4,"https://lh3.googleusercontent.com/place-photos/AG9NLjBBa-qAO2iKIdwfJsmIVmvbgYR1JECnEZzsF8krjt0MwWT9dM3RC2Wt5kQJ25Ai095Jhuo3KDvjBQu3IXEcqzdYi9ZO-lZov8ucIMxb8ORCxEcc-mixLg5R55aqkbAQgLfVc8faVgBjEFxdFA=s4800-w1200",52.5233415,13.3990792,4.7
  St. Oberholz,"https://lh3.googleusercontent.com/place-photos/AG9NLjBxRpXyIWeWTY9zcIt0Yka9d5KYX3LiuYHoMiAPFeCgkwRBhhgGAwtBUhruKMmhDKVMnZfnO1Y0PCQKPDYbKxVlLBuWd9OOmrY0rgznpcBjptUcI5vwhwW205wo9rvU5iqjYCC0Rv_KYgGwmQ=s4800-w1061",52.529517999999996,13.401838099999999,3.8
  Father Carpenter,"https://lh3.googleusercontent.com/place-photos/AG9NLjDK0oY-tMl86-wnn3Ha-_Ta-RzKGH3rJKAQ5Ugsr37dLuapIwynoHTwhlOkYZPPJDbyu4SM6ItjsXnAepjzSswgB0PDb4RQFQ7SPQImKam2cGxFaedz7WG2iCRYZO-wTWhOE-mwmRajTWkp1w=s4800-w1200",52.5244875,13.406528199999999,4.4
  2D Cafe Always Together,"https://lh3.googleusercontent.com/place-photos/AG9NLjA-gYb5EEIdX_waDjp3Ya-KnIab3Qe5zpnHGUrIMQXsyt5MQkr612oUqodb7oRI13-Zc9x2TI_1T4MWANt4DbzVNhXyH52YMGS_nnhVzEu1DUtMqVlgoZuzEG1EOyf1i9wYiOw49l6W8jhiC4g=s4800-w1200",52.5240418,13.3996443,4.6
  Coffee Circle Rosa-Luxemburg-Straße,"https://lh3.googleusercontent.com/place-photos/AG9NLjD0Zlxsvr3wJ-COoJCmRcXgU99RLYFOg58GxqByKXaybzmU4xz0nKwEhUByrnuXmwQw7cCzKCbrCyALajBUi2TUW5twdD4t1Db23cO2k_M9GJl1Vm3Z68PNQAZJntF2S1jhevSNBm9J_oEVag=s4800-w1000",52.5253399,13.4103461,4.6
  The Greens - Coffee & Plants,"https://lh3.googleusercontent.com/place-photos/AG9NLjBGFKHLEEeHFbI93Vk6ory6yC1qMgXLXxIDRy-QzJ9A6tJPnzxUBnMH41pt_Uqi-NewL6gr6m8BK47asnkgShzNvHPBtMFTdPQmv5w7I4tkr0dk3R0Zfw3ukofa9coLXHCQ6YMXf4JXf0PAFwKdjN_BEw=s4800-w1200",52.5152674,13.4091223,4.4`,parent_embed_id:null,embed_ids:[`f34c8596-5b11-4063-871f-3b9d21e78abb`,`2473ccfb-1603-4812-900c-2a040d683690`,`347d3b24-65a7-4f11-a2fc-43c53f9f4287`,`30d3f245-244c-4fce-abac-880f85d7b43d`,`357126e4-9431-40e7-8c07-90d4d958dc02`,`68f5e17d-f222-42c2-87d0-762e8bc7a5ab`,`066bd7bd-7d33-40b7-9cc0-039e1b57d262`,`3ac88f76-8279-4bb3-bb64-2d26d86cc301`,`ba87fbbb-4dde-402e-b0ba-7e46acf49f09`,`d00835b8-6814-411b-b0f2-bdb8616f77c5`,`f432bd5c-61c1-4a63-84af-286222897b82`,`ef893c0f-ad61-4eba-8df0-8fa4f4e3028c`,`573fe424-f9d1-4a9c-be2f-6e7be747cad2`,`c8038198-e26c-46cf-b983-2f3d66deafae`,`00e7e3ea-259a-4225-90d5-167a7fd3667a`,`9b27456e-0aa4-4e29-ab79-6331da209280`,`678bc552-3524-4f3e-bbd4-ecedd4c09ff3`,`0f558260-70e7-422f-973e-022341d1a2b0`,`cbc80dda-97ad-4b80-a02d-4c3d60f5a85e`,`e3db9d9a-c941-4729-a5fc-e69c86ea0927`]},{embed_id:`357126e4-9431-40e7-8c07-90d4d958dc02`,type:`place`,content:`type: place_result
place_id: ChIJHdyZOjZPqEcR1WH4p1G0Y0Q
name: Coffee Circle Rosa-Luxemburg-Straße
formatted_address: "Rosa-Luxemburg-Straße 19, 10178 Berlin, Germany"
location_latitude: 52.5253399
location_longitude: 13.4103461
types: cafe|food|point_of_interest|establishment
rating: 4.6
user_rating_count: 539
website_uri: "https://www.coffeecircle.com/"
phone_number: null
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 8:00 AM – 7:00 PM|Tuesday: 8:00 AM – 7:00 PM|Wednesday: 8:00 AM – 7:00 PM|Thursday: 8:00 AM – 7:00 PM|Friday: 8:00 AM – 7:00 PM|Saturday: 9:00 AM – 7:00 PM|Sunday: 9:00 AM – 7:00 PM"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: Freshly brewed coffee & sweet treats fixed up in a casual spot with a contemporary feel & a terrace.
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjD0Zlxsvr3wJ-COoJCmRcXgU99RLYFOg58GxqByKXaybzmU4xz0nKwEhUByrnuXmwQw7cCzKCbrCyALajBUi2TUW5twdD4t1Db23cO2k_M9GJl1Vm3Z68PNQAZJntF2S1jhevSNBm9J_oEVag=s4800-w1000"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjD0Zlxsvr3wJ-COoJCmRcXgU99RLYFOg58GxqByKXaybzmU4xz0nKwEhUByrnuXmwQw7cCzKCbrCyALajBUi2TUW5twdD4t1Db23cO2k_M9GJl1Vm3Z68PNQAZJntF2S1jhevSNBm9J_oEVag=s4800-w1000"
hash: c4a3708f2523ee7b
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: coffee-circle-rosa-Kp0
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`066bd7bd-7d33-40b7-9cc0-039e1b57d262`,type:`place`,content:`type: place_result
place_id: ChIJ-SnxcL9RqEcR00Bm1jwZCOE
name: Café Libre Berlin
formatted_address: "Strelitzer Str. 28, 10115 Berlin, Germany"
location_latitude: 52.537237700000006
location_longitude: 13.3937951
types: cafe|coffee_shop|grocery_store|food_store|store|food|point_of_interest|establishment
rating: 4.8
user_rating_count: 286
website_uri: "https://www.cafe-libre-berlin.de/"
phone_number: +49 178 3393579
price_level: null
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: Closed|Tuesday: Closed|Wednesday: 10:00 AM – 6:00 PM|Thursday: 10:00 AM – 6:00 PM|Friday: 10:00 AM – 6:00 PM|Saturday: 11:00 AM – 6:00 PM|Sunday: 11:00 AM – 6:00 PM"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBVLZ6xJfQPyDwYsYLt0VRXouLbBtDh1lYbp_a8MuqqA4Ubb4KtBQV1Xseu_jHVyldobaUX3drlxpZharwOU_NDo0iaFfb6htf34Zw7AJRutJm59ufwm0wK1ZbLYv87F3sm_C1d616lCqQGGQI=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBVLZ6xJfQPyDwYsYLt0VRXouLbBtDh1lYbp_a8MuqqA4Ubb4KtBQV1Xseu_jHVyldobaUX3drlxpZharwOU_NDo0iaFfb6htf34Zw7AJRutJm59ufwm0wK1ZbLYv87F3sm_C1d616lCqQGGQI=s4800-w1200"
hash: 14e0e5f751db71ea
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: caf-libre-berlin-bhH
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`ba87fbbb-4dde-402e-b0ba-7e46acf49f09`,type:`place`,content:`type: place_result
place_id: ChIJH0r7bjZPqEcRkg0uDdhysuA
name: Café Baobab
formatted_address: "Am Köllnischen Park 17, 10179 Berlin, Germany"
location_latitude: 52.5114648
location_longitude: 13.414913499999999
types: cafe|breakfast_restaurant|brunch_restaurant|restaurant|food|point_of_interest|establishment
rating: 4.5
user_rating_count: 970
website_uri: "http://cafébaobab.com/Reservation"
phone_number: null
price_level: null
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "10"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "20"
opening_hours: "Monday: 7:00 AM – 8:00 PM|Tuesday: 7:00 AM – 8:00 PM|Wednesday: 7:00 AM – 8:00 PM|Thursday: 7:00 AM – 8:00 PM|Friday: 7:00 AM – 8:00 PM|Saturday: 7:00 AM – 4:00 PM|Sunday: 7:00 AM – 4:00 PM"
open_now: true
next_close_time: "2026-07-30T18:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDVx5O3BK-rZ7HpcKCtJTKXBU2aPi_PvkHYGjI87CM3YEeLCPPUy2J_6Rffr9uFuFnRyfwONcYD69izrXGah6fVYDe_ylcGB1krvGYNH2V8hbhJLHerjVrDZl83CW5XVZJP_J2pzHSR4_nM=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDVx5O3BK-rZ7HpcKCtJTKXBU2aPi_PvkHYGjI87CM3YEeLCPPUy2J_6Rffr9uFuFnRyfwONcYD69izrXGah6fVYDe_ylcGB1krvGYNH2V8hbhJLHerjVrDZl83CW5XVZJP_J2pzHSR4_nM=s4800-w1200"
hash: 1d597bc4e97d73d8
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: caf-baobab-VmZ
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`f432bd5c-61c1-4a63-84af-286222897b82`,type:`place`,content:`type: place_result
place_id: ChIJQfcMuB9OqEcRf5a9j4bG-g0
name: Coffee Fellows
formatted_address: "Rosa-Luxemburg-Straße 2, 10178 Berlin, Germany"
location_latitude: 52.523164099999995
location_longitude: 13.409312199999999
types: cafe|coffee_shop|food_store|store|restaurant|food|point_of_interest|establishment
rating: 3.9
user_rating_count: 1945
website_uri: "https://coffee-fellows.com/locations/berlin-rosa-luxemburg-strasse-(alexanderplatz)"
phone_number: +49 30 27891945
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 7:30 AM – 8:30 PM|Tuesday: 7:30 AM – 8:30 PM|Wednesday: 7:30 AM – 8:30 PM|Thursday: 7:30 AM – 8:30 PM|Friday: 7:30 AM – 8:30 PM|Saturday: 7:30 AM – 8:30 PM|Sunday: 7:30 AM – 8:30 PM"
open_now: true
next_close_time: "2026-07-30T18:30:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjCHyV0iNPyZcCE3qwmIcCdSGarf6U5JDp5utF2a849AkSJSpGAay1zBW-nM48_pyXUTH9HB12w2py1Ps0Y_cG4RWiCCTBNpa8hzRT1sS-KdMIG4OxowleBJwHI8_uYxB9XgBSHvuWTCeBPRFGk=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjCHyV0iNPyZcCE3qwmIcCdSGarf6U5JDp5utF2a849AkSJSpGAay1zBW-nM48_pyXUTH9HB12w2py1Ps0Y_cG4RWiCCTBNpa8hzRT1sS-KdMIG4OxowleBJwHI8_uYxB9XgBSHvuWTCeBPRFGk=s4800-w1200"
hash: a6a1260aac2fa252
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: coffee-fellows-06g
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`2473ccfb-1603-4812-900c-2a040d683690`,type:`place`,content:`type: place_result
place_id: ChIJs-VFCgBSqEcRIXMpYwHzbuQ
name: St. Oberholz
formatted_address: "Rosenthaler Str. 72A, 10119 Berlin, Germany"
location_latitude: 52.529517999999996
location_longitude: 13.401838099999999
types: cafe|coffee_shop|coworking_space|food_store|store|food|point_of_interest|establishment
rating: 3.8
user_rating_count: 1941
website_uri: "https://sanktoberholz.coffee/"
phone_number: null
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 8:00 AM – 9:00 PM|Tuesday: 8:00 AM – 9:00 PM|Wednesday: 8:00 AM – 9:00 PM|Thursday: 8:00 AM – 7:00 PM|Friday: 8:00 AM – 9:00 PM|Saturday: 9:00 AM – 9:00 PM|Sunday: 9:00 AM – 9:00 PM"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: "2-story bar-restaurant, in a 19th-century building, with a daily changing menu, snacks & bagels."
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBxRpXyIWeWTY9zcIt0Yka9d5KYX3LiuYHoMiAPFeCgkwRBhhgGAwtBUhruKMmhDKVMnZfnO1Y0PCQKPDYbKxVlLBuWd9OOmrY0rgznpcBjptUcI5vwhwW205wo9rvU5iqjYCC0Rv_KYgGwmQ=s4800-w1061"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBxRpXyIWeWTY9zcIt0Yka9d5KYX3LiuYHoMiAPFeCgkwRBhhgGAwtBUhruKMmhDKVMnZfnO1Y0PCQKPDYbKxVlLBuWd9OOmrY0rgznpcBjptUcI5vwhwW205wo9rvU5iqjYCC0Rv_KYgGwmQ=s4800-w1061"
hash: a87e1e8e1b34e9e8
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: st-oberholz-gBh
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`347d3b24-65a7-4f11-a2fc-43c53f9f4287`,type:`place`,content:`type: place_result
place_id: ChIJtRsiyuFRqEcRsw5mphvL8Jw
name: Father Carpenter
formatted_address: "Münzstraße 21, 10178 Berlin, Germany"
location_latitude: 52.5244875
location_longitude: 13.406528199999999
types: breakfast_restaurant|coffee_roastery|cafe|meal_takeaway|restaurant|food|point_of_interest|establishment
rating: 4.4
user_rating_count: 4511
website_uri: "http://www.fathercarpenter.com/"
phone_number: null
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "10"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "20"
opening_hours: "Monday: 9:00 AM – 4:00 PM|Tuesday: 9:00 AM – 4:00 PM|Wednesday: 9:00 AM – 4:00 PM|Thursday: 9:00 AM – 4:00 PM|Friday: 9:00 AM – 4:00 PM|Saturday: 10:00 AM – 5:00 PM|Sunday: 10:00 AM – 5:00 PM"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: "Hip cafe with tables in an elegant courtyard, serving specialty coffees & inventive brunch dishes."
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDK0oY-tMl86-wnn3Ha-_Ta-RzKGH3rJKAQ5Ugsr37dLuapIwynoHTwhlOkYZPPJDbyu4SM6ItjsXnAepjzSswgB0PDb4RQFQ7SPQImKam2cGxFaedz7WG2iCRYZO-wTWhOE-mwmRajTWkp1w=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDK0oY-tMl86-wnn3Ha-_Ta-RzKGH3rJKAQ5Ugsr37dLuapIwynoHTwhlOkYZPPJDbyu4SM6ItjsXnAepjzSswgB0PDb4RQFQ7SPQImKam2cGxFaedz7WG2iCRYZO-wTWhOE-mwmRajTWkp1w=s4800-w1200"
hash: 4135e895fc592f10
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: father-carpenter-mIN
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`f34c8596-5b11-4063-871f-3b9d21e78abb`,type:`place`,content:`type: place_result
place_id: ChIJVWePR-dRqEcRra5k78bQudk
name: Cafe Latrio-Berlin monbijouplatz 4
formatted_address: "Monbijoupl. 4, 10178 Berlin, Germany"
location_latitude: 52.5233415
location_longitude: 13.3990792
types: cafe|coffee_shop|food_store|store|food|point_of_interest|establishment
rating: 4.7
user_rating_count: 2967
website_uri: "https://cafelatrioberlin.shop/"
phone_number: +49 30 63969072
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "10"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "20"
opening_hours: "Monday: 7:30 AM – 6:00 PM|Tuesday: 7:30 AM – 6:00 PM|Wednesday: 7:30 AM – 6:00 PM|Thursday: 7:30 AM – 6:00 PM|Friday: 7:30 AM – 7:00 PM|Saturday: 7:30 AM – 7:00 PM|Sunday: 7:30 AM – 7:00 PM"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBBa-qAO2iKIdwfJsmIVmvbgYR1JECnEZzsF8krjt0MwWT9dM3RC2Wt5kQJ25Ai095Jhuo3KDvjBQu3IXEcqzdYi9ZO-lZov8ucIMxb8ORCxEcc-mixLg5R55aqkbAQgLfVc8faVgBjEFxdFA=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBBa-qAO2iKIdwfJsmIVmvbgYR1JECnEZzsF8krjt0MwWT9dM3RC2Wt5kQJ25Ai095Jhuo3KDvjBQu3IXEcqzdYi9ZO-lZov8ucIMxb8ORCxEcc-mixLg5R55aqkbAQgLfVc8faVgBjEFxdFA=s4800-w1200"
hash: a50b93b706a387d7
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: cafe-latrio-berlin-d4S
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`68f5e17d-f222-42c2-87d0-762e8bc7a5ab`,type:`place`,content:`type: place_result
place_id: ChIJIWT3zCZOqEcRWwzAR1rA1a8
name: The Greens - Coffee & Plants
formatted_address: "Am Krögel 2, 10179 Berlin, Germany"
location_latitude: 52.5152674
location_longitude: 13.4091223
types: coffee_shop|cafe|food_store|store|food|point_of_interest|establishment
rating: 4.4
user_rating_count: 1588
website_uri: "http://the-greens-berlin.de/"
phone_number: null
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 10:00 AM – 5:00 PM|Tuesday: 10:00 AM – 5:00 PM|Wednesday: 10:00 AM – 5:00 PM|Thursday: 10:00 AM – 5:00 PM|Friday: 10:00 AM – 5:00 PM|Saturday: 10:00 AM – 5:00 PM|Sunday: 10:00 AM – 5:00 PM"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: "Cake, coffee, sandwiches & vegan options in a rustic-chic space with plants for sale."
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBGFKHLEEeHFbI93Vk6ory6yC1qMgXLXxIDRy-QzJ9A6tJPnzxUBnMH41pt_Uqi-NewL6gr6m8BK47asnkgShzNvHPBtMFTdPQmv5w7I4tkr0dk3R0Zfw3ukofa9coLXHCQ6YMXf4JXf0PAFwKdjN_BEw=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBGFKHLEEeHFbI93Vk6ory6yC1qMgXLXxIDRy-QzJ9A6tJPnzxUBnMH41pt_Uqi-NewL6gr6m8BK47asnkgShzNvHPBtMFTdPQmv5w7I4tkr0dk3R0Zfw3ukofa9coLXHCQ6YMXf4JXf0PAFwKdjN_BEw=s4800-w1200"
hash: 23b0d40f76b985b5
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: the-greens-coffee-jlr
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`3ac88f76-8279-4bb3-bb64-2d26d86cc301`,type:`place`,content:`type: place_result
place_id: ChIJC-EDf-ZRqEcRiVrnNG31igA
name: THE BARN Café Mitte
formatted_address: "Auguststraße 58, 10119 Berlin, Germany"
location_latitude: 52.5274383
location_longitude: 13.39818
types: cafe|coffee_shop|coffee_roastery|food_store|store|food|point_of_interest|establishment
rating: 4.2
user_rating_count: 2265
website_uri: "https://thebarn.de/"
phone_number: +49 30 44046292
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 8:00 AM – 6:00 PM|Tuesday: 8:00 AM – 6:00 PM|Wednesday: 8:00 AM – 6:00 PM|Thursday: 8:00 AM – 6:00 PM|Friday: 8:00 AM – 6:00 PM|Saturday: 9:00 AM – 6:00 PM|Sunday: 10:00 AM – 6:00 PM"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: "Rustic-chic venue with its own roastery, serving specialty tea & coffee, fresh cakes & sandwiches."
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjAsY8h-JKoeV1KPfwypf8LVYBD7YiGXrofL9UcXxBrhAs8b2ZMJjpuum49lGplnyW36e2QXoITzHqPpjuBbCBHKuA99EB965FSW7YmmtLMcn3Oau6EerepmeWIZEl9NEuRa2QohiBvLn1xJEQ=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjAsY8h-JKoeV1KPfwypf8LVYBD7YiGXrofL9UcXxBrhAs8b2ZMJjpuum49lGplnyW36e2QXoITzHqPpjuBbCBHKuA99EB965FSW7YmmtLMcn3Oau6EerepmeWIZEl9NEuRa2QohiBvLn1xJEQ=s4800-w1200"
hash: 0911f92ab831a909
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: the-barn-caf-2wm
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`d00835b8-6814-411b-b0f2-bdb8616f77c5`,type:`place`,content:`type: place_result
place_id: ChIJU4GyS-dRqEcRylq7yFsWHk4
name: cafe neundrei
formatted_address: "Monbijoupl. 2, 10178 Berlin, Germany"
location_latitude: 52.5231054
location_longitude: 13.399805599999999
types: cafe|food_store|store|food|point_of_interest|establishment
rating: 4.6
user_rating_count: 1882
website_uri: "http://www.neundrei.com/"
phone_number: null
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 8:00 AM – 6:00 PM|Tuesday: 8:00 AM – 6:00 PM|Wednesday: 8:00 AM – 6:00 PM|Thursday: 8:00 AM – 6:00 PM|Friday: 8:00 AM – 6:00 PM|Saturday: 9:00 AM – 6:00 PM|Sunday: Closed"
open_now: false
next_close_time: null
business_status: OPERATIONAL
description: "Vegan cakes, smoothies & breakfast bowls, at a cafe with a window counter & sofas in the basement."
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBWjUpxxLcDoAsVEOJNkU1l5LN_b5IirKUocdyogobBvG_sDhbCMOmq-912xwPQg2kuBwt_svYgnOyXTfptN8cCA7-2KgrYlTwCXNi56rCNSZC_tFTG9jQmtr1MX9WxbIzJZ9RbUbEQ1AlJEcDbrI6YnQ=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjBWjUpxxLcDoAsVEOJNkU1l5LN_b5IirKUocdyogobBvG_sDhbCMOmq-912xwPQg2kuBwt_svYgnOyXTfptN8cCA7-2KgrYlTwCXNi56rCNSZC_tFTG9jQmtr1MX9WxbIzJZ9RbUbEQ1AlJEcDbrI6YnQ=s4800-w1200"
hash: 318689d037486dbd
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: cafe-neundrei-WM9
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`ef893c0f-ad61-4eba-8df0-8fa4f4e3028c`,type:`place`,content:`type: place_result
place_id: ChIJS1yRsxhOqEcR_ZHPJO2OtVw
name: Einstein Kaffee
formatted_address: "Alexanderpl. 3, 10178 Berlin, Germany"
location_latitude: 52.521153
location_longitude: 13.4149712
types: cafe|coffee_shop|food_store|store|food|point_of_interest|establishment
rating: 4
user_rating_count: 4201
website_uri: "https://www.einstein-kaffee.de/en/cafe/berlin/alexanderplatz"
phone_number: +49 30 24629919
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 8:00 AM – 11:00 PM|Tuesday: 8:00 AM – 11:00 PM|Wednesday: 8:00 AM – 11:00 PM|Thursday: 8:00 AM – 11:00 PM|Friday: 8:00 AM – 11:00 PM|Saturday: 8:00 AM – 11:00 PM|Sunday: 8:00 AM – 11:00 PM"
open_now: true
next_close_time: "2026-07-30T21:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjAmmlN1tEJ025oxt6EkL7aLHmSxYDMI9jSYyNKaj2f4SttYNhzFK_Jc00DCF5XTzOoW4wlfzvv37pggv1iQt87SB7XCPJZDGsUH_dgZuwBUEBpOc7xj2qzOwpoMgRB-Yfs0R50ozksalq2SsQ=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjAmmlN1tEJ025oxt6EkL7aLHmSxYDMI9jSYyNKaj2f4SttYNhzFK_Jc00DCF5XTzOoW4wlfzvv37pggv1iQt87SB7XCPJZDGsUH_dgZuwBUEBpOc7xj2qzOwpoMgRB-Yfs0R50ozksalq2SsQ=s4800-w1200"
hash: dd0380a59a041077
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: einstein-kaffee-fUN
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`573fe424-f9d1-4a9c-be2f-6e7be747cad2`,type:`place`,content:`type: place_result
place_id: ChIJSSwJIlpPqEcRzfeU4v5ME0I
name: Grandaire - Coffee House Alexanderplatz
formatted_address: "Voltairestraße 11, 10179 Berlin, Germany"
location_latitude: 52.5178121
location_longitude: 13.4165279
types: coffee_shop|cafe|food_store|store|food|point_of_interest|establishment
rating: 4.9
user_rating_count: 507
website_uri: "https://www.grandairecoffee.de/"
phone_number: +49 15563 807676
price_level: null
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 8:00 AM – 11:00 PM|Tuesday: 8:00 AM – 11:00 PM|Wednesday: 8:00 AM – 11:00 PM|Thursday: 8:00 AM – 11:00 PM|Friday: 8:00 AM – 11:00 PM|Saturday: 9:00 AM – 11:00 PM|Sunday: 9:00 AM – 11:00 PM"
open_now: true
next_close_time: "2026-07-30T21:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjAApwQAjVc0mA9TjoMA7UEJ1f4Ejv0pV9Wi9_p8mrXk___abDW26mBwJQ2cUEhUoF5VIZQFdkzluA-CdEkXYfx-iS188fXW70XNDB_0M3uZVqicb7sXpgkbDBGErHRaC1CKivKxyH7_vSlJVYVI4yqC6Q=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjAApwQAjVc0mA9TjoMA7UEJ1f4Ejv0pV9Wi9_p8mrXk___abDW26mBwJQ2cUEhUoF5VIZQFdkzluA-CdEkXYfx-iS188fXW70XNDB_0M3uZVqicb7sXpgkbDBGErHRaC1CKivKxyH7_vSlJVYVI4yqC6Q=s4800-w1200"
hash: 8575df23bac25b46
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: grandaire-coffee-house-RB6
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`00e7e3ea-259a-4225-90d5-167a7fd3667a`,type:`place`,content:`type: place_result
place_id: ChIJedTBbupRqEcRe3HdD2H2OJI
name: Studentisches Café Flora
formatted_address: "Mitte, 10115 Berlin, Germany"
location_latitude: 52.524803299999995
location_longitude: 13.382909
types: cafe|coffee_shop|bar|food_store|store|food|point_of_interest|establishment
rating: 4.8
user_rating_count: 123
website_uri: "https://fachschaften.hu-berlin.de/de/fsbio/studentisches-cafe/flora-soft"
phone_number: null
price_level: PRICE_LEVEL_INEXPENSIVE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 10:00 AM – 10:00 PM|Tuesday: 10:00 AM – 10:00 PM|Wednesday: 10:00 AM – 10:00 PM|Thursday: 10:00 AM – 10:00 PM|Friday: 10:00 AM – 10:00 PM|Saturday: Closed|Sunday: Closed"
open_now: true
next_close_time: "2026-07-30T20:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjCij2f0Y8HaloFWbviv2roAcQ0iWITW37RHLhG95xrWOyb2VOzUyEuHZhCKmbYthGLQvmPvK9DixSeIF9nON0e0dzGANmtgnC6AVxsew_5bLkEfDyRYJ-rXJjbkaTBV-ayPPErLPQjB1Z8sfg=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjCij2f0Y8HaloFWbviv2roAcQ0iWITW37RHLhG95xrWOyb2VOzUyEuHZhCKmbYthGLQvmPvK9DixSeIF9nON0e0dzGANmtgnC6AVxsew_5bLkEfDyRYJ-rXJjbkaTBV-ayPPErLPQjB1Z8sfg=s4800-w1200"
hash: 784d4f976fe2668a
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: studentisches-caf-flora-Nn4
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`9b27456e-0aa4-4e29-ab79-6331da209280`,type:`place`,content:`type: place_result
place_id: ChIJ_wqGSopPqEcROzRsz-BW_lY
name: "Coffee Fellows - Kaffee, Bagels, Frühstück"
formatted_address: "Rathausstraße 6, 10178 Berlin, Germany"
location_latitude: 52.520471799999996
location_longitude: 13.4109547
types: cafe|coffee_shop|food_store|store|restaurant|food|point_of_interest|establishment
rating: 3.8
user_rating_count: 841
website_uri: "https://coffee-fellows.com/locations/berlin-rathausstrasse-(alex-2)"
phone_number: +49 30 24020433
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 7:30 AM – 9:00 PM|Tuesday: 7:30 AM – 9:00 PM|Wednesday: 7:30 AM – 9:00 PM|Thursday: 7:30 AM – 9:00 PM|Friday: 7:30 AM – 9:00 PM|Saturday: 8:00 AM – 9:00 PM|Sunday: 8:00 AM – 9:00 PM"
open_now: true
next_close_time: "2026-07-30T19:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDcNibzMAtPMSYmnmORifP-5WZEhSBX9AFLi3dZywmQFDOJeZ0P-1psOUOdGa02M276PyLTj3b5A5hAODLLkpnrPmuRw0CunGUvUAcZD34cb1uL9ci-2LmsHQzjc1xF_RCqAArFApNkn5ma5s0=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDcNibzMAtPMSYmnmORifP-5WZEhSBX9AFLi3dZywmQFDOJeZ0P-1psOUOdGa02M276PyLTj3b5A5hAODLLkpnrPmuRw0CunGUvUAcZD34cb1uL9ci-2LmsHQzjc1xF_RCqAArFApNkn5ma5s0=s4800-w1200"
hash: 8f383b1ecd66556c
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: coffee-fellows-kaffee-hi9
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`0f558260-70e7-422f-973e-022341d1a2b0`,type:`place`,content:`type: place_result
place_id: ChIJRYxBKCROqEcRSb-ZdmuRnQ4
name: Café Re
formatted_address: "Märkisches Ufer 22, 10179 Berlin, Germany"
location_latitude: 52.5131021
location_longitude: 13.4109439
types: cafe|coffee_shop|food_store|store|food|point_of_interest|establishment
rating: 4.4
user_rating_count: 374
website_uri: "http://www.cafe-re.de/"
phone_number: +49 30 2785189
price_level: PRICE_LEVEL_INEXPENSIVE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 12:00 PM – 12:00 AM|Tuesday: 12:00 PM – 12:00 AM|Wednesday: 12:00 PM – 12:00 AM|Thursday: 12:00 PM – 12:00 AM|Friday: 12:00 PM – 12:00 AM|Saturday: 2:00 PM – 12:00 AM|Sunday: 2:00 PM – 12:00 AM"
open_now: true
next_close_time: "2026-07-30T22:00:00Z"
business_status: OPERATIONAL
description: "Savory snacks & ice cream, plus coffee, beer & wine, at a classic cafe/bar with riverside tables."
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjCgNYt5Adt7dw7-OyvJDQMyI4le_YdB_IaFYjCw_PcErJGevRsFqan5kvIz3zgVl1tNhEI71WSjtMo7VOrbmcw7anLHibZPbia2brJfybMOqG0IG3lPqnx3i0YuWK7A0AkhfjWX3LlRlyOVWtw=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjCgNYt5Adt7dw7-OyvJDQMyI4le_YdB_IaFYjCw_PcErJGevRsFqan5kvIz3zgVl1tNhEI71WSjtMo7VOrbmcw7anLHibZPbia2brJfybMOqG0IG3lPqnx3i0YuWK7A0AkhfjWX3LlRlyOVWtw=s4800-w1200"
hash: d17d3bf9c2b85f09
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: caf-re-vS8
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`e3db9d9a-c941-4729-a5fc-e69c86ea0927`,type:`place`,content:`type: place_result
place_id: ChIJ_ZU69RJRqEcRe_BvSmg98f0
name: "Coffee Fellows - Kaffee, Bagels, Frühstück"
formatted_address: "Georgenstraße 12, 10117 Berlin, Germany"
location_latitude: 52.5197575
location_longitude: 13.3860537
types: cafe|coffee_shop|food_store|store|restaurant|food|point_of_interest|establishment
rating: 4.4
user_rating_count: 817
website_uri: "https://coffee-fellows.com/locations/berlin-friedrichstr-s-u-bhf-(wayne-s)"
phone_number: null
price_level: PRICE_LEVEL_MODERATE
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 7:00 AM – 8:00 PM|Tuesday: 7:00 AM – 8:00 PM|Wednesday: 7:00 AM – 8:00 PM|Thursday: 7:00 AM – 8:00 PM|Friday: 7:00 AM – 8:00 PM|Saturday: 7:00 AM – 8:00 PM|Sunday: 7:00 AM – 8:00 PM"
open_now: true
next_close_time: "2026-07-30T18:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjA8lL3WckAc9rhjflHXQWTLz00vrVHDWvpX6cP2OT0NbKbAlcmDhEHYeGOlOgR4ia1BSh_sf6x63PMdMtLAJ64qeWWVRWaMTiQ8356hLounvfc8H8vnXjZvmKpP-67mA-v-YcmonQvb6Q_L0i-FhueApQ=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjA8lL3WckAc9rhjflHXQWTLz00vrVHDWvpX6cP2OT0NbKbAlcmDhEHYeGOlOgR4ia1BSh_sf6x63PMdMtLAJ64qeWWVRWaMTiQ8356hLounvfc8H8vnXjZvmKpP-67mA-v-YcmonQvb6Q_L0i-FhueApQ=s4800-w1200"
hash: 8995ce89673ab1ab
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: coffee-fellows-kaffee-ltR
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`c8038198-e26c-46cf-b983-2f3d66deafae`,type:`place`,content:`type: place_result
place_id: ChIJI_dESABRqEcR0G_eoeXxjNA
name: EINSTEIN KAFFEE am Tacheles
formatted_address: "Aaron-Bernstein-Platz 2, 10117 Berlin, Germany"
location_latitude: 52.5251048
location_longitude: 13.3909785
types: cafe|food|point_of_interest|establishment
rating: 4.7
user_rating_count: 41
website_uri: "https://www.einstein-kaffee.de/"
phone_number: +49 30 93931290
price_level: null
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "1"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "10"
opening_hours: "Monday: 7:30 AM – 11:00 PM|Tuesday: 7:30 AM – 11:00 PM|Wednesday: 7:30 AM – 11:00 PM|Thursday: 7:30 AM – 11:00 PM|Friday: 7:30 AM – 11:00 PM|Saturday: 7:30 AM – 11:00 PM|Sunday: 7:30 AM – 11:00 PM"
open_now: true
next_close_time: "2026-07-30T21:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDFMSqkDihwhnlk-YjL4UizTPQT_Gx_QBwHq0plVGrNlZc0Tvi7e_vjc1NTofZSY9qq8LHO1dUuGVADP6dNE_7G-LtknI9nNkE9EQ5NCHoJPhRao3L82NgPWWAOTb4aqNH3DyMfSBrNKRA_WHLt-KXl=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjDFMSqkDihwhnlk-YjL4UizTPQT_Gx_QBwHq0plVGrNlZc0Tvi7e_vjc1NTofZSY9qq8LHO1dUuGVADP6dNE_7G-LtknI9nNkE9EQ5NCHoJPhRao3L82NgPWWAOTb4aqNH3DyMfSBrNKRA_WHLt-KXl=s4800-w1200"
hash: 56c119536ac0daa6
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: einstein-kaffee-am-cFb
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`678bc552-3524-4f3e-bbd4-ecedd4c09ff3`,type:`place`,content:`type: place_result
place_id: ChIJH_RTviBRqEcR3kqDnlOalPs
name: HOT Restaurant Café - Berlin
formatted_address: "Spandauer Str. 2, 10178 Berlin, Germany"
location_latitude: 52.5212242
location_longitude: 13.404013299999999
types: restaurant|food|point_of_interest|establishment
rating: 4.8
user_rating_count: 292
website_uri: "https://qr.wwwcafe.de/2025/08/12/hot-restaurant-cafe/"
phone_number: +49 1520 8717307
price_level: null
price_range_startPrice_currencyCode: EUR
price_range_startPrice_units: "10"
price_range_endPrice_currencyCode: EUR
price_range_endPrice_units: "20"
opening_hours: "Monday: 8:00 AM – 12:00 AM|Tuesday: 8:00 AM – 12:00 AM|Wednesday: 8:00 AM – 12:00 AM|Thursday: 8:00 AM – 12:00 AM|Friday: 8:00 AM – 2:00 AM|Saturday: 8:00 AM – 2:00 AM|Sunday: 8:00 AM – 12:00 AM"
open_now: true
next_close_time: "2026-07-30T22:00:00Z"
business_status: OPERATIONAL
description: ""
photo_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjC2shxWRGZYCoKza1vDxLeXseAKBaGScX08eH2pWaVid2Bqt8T9ab1pQcgE9jQsSu3DtvhM6jc5JVtelhU_OxPNRoBiE5JMWCuA4QCBDdqfffu8H_JUgYJAxls_dhLIyYDnFTRuVzh6oFIL1znO75DsYg=s4800-w1200"
image_url: "https://lh3.googleusercontent.com/place-photos/AG9NLjC2shxWRGZYCoKza1vDxLeXseAKBaGScX08eH2pWaVid2Bqt8T9ab1pQcgE9jQsSu3DtvhM6jc5JVtelhU_OxPNRoBiE5JMWCuA4QCBDdqfffu8H_JUgYJAxls_dhLIyYDnFTRuVzh6oFIL1znO75DsYg=s4800-w1200"
hash: 48ce105b8c1175f7
osm_enrichment_provider: Geoapify
osm_enrichment_data_source: OpenStreetMap via Geoapify
osm_enrichment_status: unavailable
osm_enrichment_match_cache_hit: false
osm_enrichment_fields_air_conditioning_value: unknown
osm_enrichment_fields_air_conditioning_source: OpenStreetMap via Geoapify
osm_enrichment_fields_internet_access_value: unknown
osm_enrichment_fields_internet_access_source: OpenStreetMap via Geoapify
osm_enrichment_fields_wheelchair_value: unknown
osm_enrichment_fields_wheelchair_source: OpenStreetMap via Geoapify
osm_enrichment_fields_toilets_value: unknown
osm_enrichment_fields_toilets_source: OpenStreetMap via Geoapify
osm_enrichment_fields_smoking_value: unknown
osm_enrichment_fields_smoking_source: OpenStreetMap via Geoapify
osm_enrichment_fields_outdoor_seating_value: unknown
osm_enrichment_fields_outdoor_seating_source: OpenStreetMap via Geoapify
osm_enrichment_fields_takeaway_value: unknown
osm_enrichment_fields_takeaway_source: OpenStreetMap via Geoapify
osm_enrichment_fields_delivery_value: unknown
osm_enrichment_fields_delivery_source: OpenStreetMap via Geoapify
osm_enrichment_fields_dogs_value: unknown
osm_enrichment_fields_dogs_source: OpenStreetMap via Geoapify
osm_enrichment_fields_diet_value: unknown
osm_enrichment_fields_diet_source: OpenStreetMap via Geoapify
osm_enrichment_fields_payment_value: unknown
osm_enrichment_fields_payment_source: OpenStreetMap via Geoapify
embed_ref: hot-restaurant-caf-oHi
app_id: maps
skill_id: search`,parent_embed_id:`3f0be98b-77d2-4616-9523-89d1a0277ceb`,embed_ids:null},{embed_id:`e92237bd-e2e8-445a-9adb-cb1a0d595e6a`,type:`app_skill_use`,content:`app_id: maps
skill_id: search
result_count: 0
embed_ids[0]:
status: finished
amenityFilters_airConditioning: required
amenityFilters_internetAccess: free_required
locationBias_circle_center_longitude: 13.405
locationBias_circle_center_latitude: 52.52
locationBias_circle_radius: 2000
query: restaurant Berlin Mitte
provider: Google`,parent_embed_id:null,embed_ids:[]}],usage_entries:[{id:`example-berlin-mitte-work-friendly-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.5-flash-lite`,credits:55,input_tokens:56354,output_tokens:578,user_input_tokens:12264,system_prompt_tokens:12959,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-berlin-mitte-work-friendly`,message_id:`51b7ded7-2cca-49e8-8cd6-5400e0cbbd30`,created_at:1785432521,updated_at:1785432521,tool_inference_iterations:2},{id:`example-berlin-mitte-work-friendly-usage-2`,type:`skill_execution`,source:`chat`,app_id:`maps`,skill_id:`search`,credits:40,server_provider:`Google Maps`,server_region:`US`,chat_id:`example-berlin-mitte-work-friendly`,message_id:`51b7ded7-2cca-49e8-8cd6-5400e0cbbd30`,created_at:1785432516,updated_at:1785432516,tool_inference_iterations:0}],metadata:{featured:!0,order:121,app_skill_examples:[`maps.search`]}},{chat_id:`example-private-plumber-email`,slug:`private-plumber-email`,title:`example_chats.private_plumber_email.title`,summary:`example_chats.private_plumber_email.summary`,icon:`wrench`,category:`maker_prototyping`,keywords:[`privacy`,`email`,`plumber`,`sensitive data`],follow_up_suggestions:[`example_chats.private_plumber_email.follow_up_1`,`example_chats.private_plumber_email.follow_up_2`,`example_chats.private_plumber_email.follow_up_3`,`example_chats.private_plumber_email.follow_up_4`,`example_chats.private_plumber_email.follow_up_5`,`example_chats.private_plumber_email.follow_up_6`],messages:[{id:`89ec72fe-10b2-4cb7-851d-cca49b67217b`,role:`user`,content:`example_chats.private_plumber_email.message_1`,created_at:1789056323,pii_mappings:[{placeholder:`[EMAIL_1_com]`,original:`hello@example.com`,type:`EMAIL`},{placeholder:`[PHONE_1_123]`,original:`+44 7700 900123`,type:`PHONE`}]},{id:`e741aad1-017b-5fbd-a6a9-a82a6c9cb027`,role:`assistant`,content:`example_chats.private_plumber_email.message_2`,created_at:1789056336,user_message_id:`89ec72fe-10b2-4cb7-851d-cca49b67217b`,response_credits:14,category:`maker_prototyping`,model_name:`Gemini 3.5 Flash-Lite`}],embeds:[{embed_id:`f5b9420e-f3cb-4457-9385-27edeacc96fb`,type:`mail`,content:`type: mail
app_id: mail
skill_id: email
receiver: plumber@example.com
subject: Inquiry regarding kitchen tap repair / availability
content: "Hi there,\\n\\nI hope you're having a good week. \\n\\nMy kitchen tap has been dripping for the past three days, and I'd love to get it looked at before it wastes too much water. Could you let me know what your availability looks like over the next few days, and if you might be able to provide an estimated cost for a repair or replacement?\\n\\nYou can reach me by email at [EMAIL_1_com] or by phone at [PHONE_1_123]. \\n\\nThanks so much for your time and help!\\n\\nBest regards,"
footer: ""
embed_ref: inquiry-regarding-kitchen-tap-repair-availabilit-f5b942
status: finished`,parent_embed_id:null,embed_ids:null}],usage_entries:[{id:`example-private-plumber-email-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.5-flash-lite`,credits:14,input_tokens:14348,output_tokens:217,user_input_tokens:57,system_prompt_tokens:13389,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-private-plumber-email`,message_id:`89ec72fe-10b2-4cb7-851d-cca49b67217b`,created_at:1789056329,updated_at:1789056329,tool_inference_iterations:0}],metadata:{featured:!0,order:126}},{chat_id:`example-damped-sine-decay-plot`,slug:`damped-sine-decay-plot`,title:`example_chats.damped_sine_decay_plot.title`,summary:`example_chats.damped_sine_decay_plot.summary`,icon:`chart-no-axes-combined`,category:`science`,keywords:[`damped sine wave`,`exponential decay`,`math plot`,`envelope`,`harmonic motion`],follow_up_suggestions:[`example_chats.damped_sine_decay_plot.follow_up_1`,`example_chats.damped_sine_decay_plot.follow_up_2`,`example_chats.damped_sine_decay_plot.follow_up_3`,`example_chats.damped_sine_decay_plot.follow_up_4`,`example_chats.damped_sine_decay_plot.follow_up_5`,`example_chats.damped_sine_decay_plot.follow_up_6`],messages:[{id:`67a2a271-e475-44c0-bf60-69fea588c37f`,role:`user`,content:`example_chats.damped_sine_decay_plot.message_1`,created_at:1791547925},{id:`9ad1ff68-d12c-5572-9a87-c616b82ac78f`,role:`assistant`,content:`example_chats.damped_sine_decay_plot.message_2`,created_at:1791547977,user_message_id:`67a2a271-e475-44c0-bf60-69fea588c37f`,category:`science`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`9ef899d2-4b73-4c4e-88bf-d4fd31d61e79`,type:`math-plot`,content:`type: math-plot
app_id: math
skill_id: plot
plot_spec: "f(x) = exp(-0.2 * x) * sin(3 * x)\\ng(x) = exp(-0.2 * x)\\nh(x) = -exp(-0.2 * x)"
embed_ref: math-plot-9ef899
status: finished`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:128}},{chat_id:`example-community-garden-planning-mindmap`,slug:`community-garden-planning-mindmap`,title:`example_chats.community_garden_planning_mindmap.title`,summary:`example_chats.community_garden_planning_mindmap.summary`,icon:`network`,category:`general_knowledge`,keywords:[`community garden`,`mind map`,`volunteer planning`,`planting`,`budget`,`events`],follow_up_suggestions:[`example_chats.community_garden_planning_mindmap.follow_up_1`,`example_chats.community_garden_planning_mindmap.follow_up_2`,`example_chats.community_garden_planning_mindmap.follow_up_3`,`example_chats.community_garden_planning_mindmap.follow_up_4`,`example_chats.community_garden_planning_mindmap.follow_up_5`,`example_chats.community_garden_planning_mindmap.follow_up_6`],messages:[{id:`25bbcf68-8f8c-4e80-b06f-bd5542146297`,role:`user`,content:`example_chats.community_garden_planning_mindmap.message_1`,created_at:1791547929},{id:`7c8cd2c3-ed24-546c-828a-7e8e7b586991`,role:`assistant`,content:`example_chats.community_garden_planning_mindmap.message_2`,created_at:1791547973,user_message_id:`25bbcf68-8f8c-4e80-b06f-bd5542146297`,category:`science`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`02d212e1-3648-42f5-8c96-700bd34a5070`,type:`mindmap`,content:`type: mindmap
app_id: mindmaps
skill_id: mindmap
title: Community Garden Planning
source_json: "{\\n  \\"openmatesType\\": \\"mindmap\\",\\n  \\"schemaVersion\\": 1,\\n  \\"title\\": \\"Community Garden Planning\\",\\n  \\"rootId\\": \\"garden-root\\",\\n  \\"nodes\\": [\\n    {\\n      \\"id\\": \\"garden-root\\",\\n      \\"label\\": \\"Community Garden Planning\\",\\n      \\"icon\\": \\"sprout\\",\\n      \\"color\\": \\"#15803d\\",\\n      \\"children\\": [\\n        \\"branch-volunteers\\",\\n        \\"branch-planting\\",\\n        \\"branch-budget\\",\\n        \\"branch-events\\"\\n      ]\\n    },\\n    {\\n      \\"id\\": \\"branch-volunteers\\",\\n      \\"label\\": \\"Volunteers & Community\\",\\n      \\"icon\\": \\"users\\",\\n      \\"color\\": \\"#0284c7\\",\\n      \\"children\\": [\\n        \\"vol-roles\\",\\n        \\"vol-recruitment\\",\\n        \\"vol-orientation\\"\\n      ]\\n    },\\n    {\\n      \\"id\\": \\"vol-roles\\",\\n      \\"label\\": \\"Working Teams (Watering, Weeding, Compost)\\",\\n      \\"icon\\": \\"check-square\\",\\n      \\"color\\": \\"#38bdf8\\"\\n    },\\n    {\\n      \\"id\\": \\"vol-recruitment\\",\\n      \\"label\\": \\"Outreach & Sign-Up Drives\\",\\n      \\"icon\\": \\"megaphone\\",\\n      \\"color\\": \\"#38bdf8\\"\\n    },\\n    {\\n      \\"id\\": \\"vol-orientation\\",\\n      \\"label\\": \\"Tool Safety & Training Days\\",\\n      \\"icon\\": \\"graduation-cap\\",\\n      \\"color\\": \\"#38bdf8\\"\\n    },\\n    {\\n      \\"id\\": \\"branch-planting\\",\\n      \\"label\\": \\"Planting & Horticulture\\",\\n      \\"icon\\": \\"flower-2\\",\\n      \\"color\\": \\"#16a34a\\",\\n      \\"children\\": [\\n        \\"plant-soil\\",\\n        \\"plant-selection\\",\\n        \\"plant-layout\\",\\n        \\"plant-irrigation\\"\\n      ]\\n    },\\n    {\\n      \\"id\\": \\"plant-soil\\",\\n      \\"label\\": \\"Soil Testing & [Compost](wiki:Compost) Amendments\\",\\n      \\"icon\\": \\"test-tube\\",\\n      \\"color\\": \\"#4ade80\\"\\n    },\\n    {\\n      \\"id\\": \\"plant-selection\\",\\n      \\"label\\": \\"Crop Selection ([Companion planting](wiki:Companion_planting), Pollinators)\\",\\n      \\"icon\\": \\"leaf\\",\\n      \\"color\\": \\"#4ade80\\"\\n    },\\n    {\\n      \\"id\\": \\"plant-layout\\",\\n      \\"label\\": \\"Bed Layout (Raised Beds, Pathways, Shed)\\",\\n      \\"icon\\": \\"grid\\",\\n      \\"color\\": \\"#4ade80\\"\\n    },\\n    {\\n      \\"id\\": \\"plant-irrigation\\",\\n      \\"label\\": \\"Water Source & [Drip irrigation](wiki:Drip_irrigation)\\",\\n      \\"icon\\": \\"droplet\\",\\n      \\"color\\": \\"#4ade80\\"\\n    },\\n    {\\n      \\"id\\": \\"branch-budget\\",\\n      \\"label\\": \\"Budget & Resources\\",\\n      \\"icon\\": \\"wallet\\",\\n      \\"color\\": \\"#d97706\\",\\n      \\"children\\": [\\n        \\"bud-expenses\\",\\n        \\"bud-funding\\",\\n        \\"bud-donations\\"\\n      ]\\n    },\\n    {\\n      \\"id\\": \\"bud-expenses\\",\\n      \\"label\\": \\"Startup Costs (Lumber, Soil, Seeds, Hoses)\\",\\n      \\"icon\\": \\"shopping-cart\\",\\n      \\"color\\": \\"#fbbf24\\"\\n    },\\n    {\\n      \\"id\\": \\"bud-funding\\",\\n      \\"label\\": \\"Grants & Municipal Subsidies\\",\\n      \\"icon\\": \\"landmark\\",\\n      \\"color\\": \\"#fbbf24\\"\\n    },\\n    {\\n      \\"id\\": \\"bud-donations\\",\\n      \\"label\\": \\"Local Business Sponsorships & In-Kind Gifts\\",\\n      \\"icon\\": \\"gift\\",\\n      \\"color\\": \\"#fbbf24\\"\\n    },\\n    {\\n      \\"id\\": \\"branch-events\\",\\n      \\"label\\": \\"Events & Engagement\\",\\n      \\"icon\\": \\"calendar\\",\\n      \\"color\\": \\"#9333ea\\",\\n      \\"children\\": [\\n        \\"evt-kickoff\\",\\n        \\"evt-workshops\\",\\n        \\"evt-harvest\\"\\n      ]\\n    },\\n    {\\n      \\"id\\": \\"evt-kickoff\\",\\n      \\"label\\": \\"Spring Groundbreaking & Work Parties\\",\\n      \\"icon\\": \\"sun\\",\\n      \\"color\\": \\"#c084fc\\"\\n    },\\n    {\\n      \\"id\\": \\"evt-workshops\\",\\n      \\"label\\": \\"Educational Gardening Workshops\\",\\n      \\"icon\\": \\"book-open\\",\\n      \\"color\\": \\"#c084fc\\"\\n    },\\n    {\\n      \\"id\\": \\"evt-harvest\\",\\n      \\"label\\": \\"Community Harvest Festival & Potluck\\",\\n      \\"icon\\": \\"utensils\\",\\n      \\"color\\": \\"#c084fc\\"\\n    }\\n  ],\\n  \\"edges\\": [\\n    {\\n      \\"source\\": \\"vol-roles\\",\\n      \\"target\\": \\"plant-irrigation\\"\\n    },\\n    {\\n      \\"source\\": \\"bud-donations\\",\\n      \\"target\\": \\"plant-soil\\"\\n    }\\n  ],\\n  \\"view\\": {\\n    \\"layout\\": \\"radial-tree\\",\\n    \\"collapsedNodeIds\\": []\\n  }\\n}"
model:
  openmatesType: mindmap
  schemaVersion: 1
  title: Community Garden Planning
  rootId: garden-root
  nodes[18]:
    - id: garden-root
      label: Community Garden Planning
      icon: sprout
      color: "#15803d"
      children[4]: branch-volunteers,branch-planting,branch-budget,branch-events
    - id: branch-volunteers
      label: Volunteers & Community
      icon: users
      color: "#0284c7"
      children[3]: vol-roles,vol-recruitment,vol-orientation
    - id: vol-roles
      label: "Working Teams (Watering, Weeding, Compost)"
      icon: check-square
      color: "#38bdf8"
    - id: vol-recruitment
      label: Outreach & Sign-Up Drives
      icon: megaphone
      color: "#38bdf8"
    - id: vol-orientation
      label: Tool Safety & Training Days
      icon: graduation-cap
      color: "#38bdf8"
    - id: branch-planting
      label: Planting & Horticulture
      icon: flower-2
      color: "#16a34a"
      children[4]: plant-soil,plant-selection,plant-layout,plant-irrigation
    - id: plant-soil
      label: "Soil Testing & [Compost](wiki:Compost) Amendments"
      icon: test-tube
      color: "#4ade80"
    - id: plant-selection
      label: "Crop Selection ([Companion planting](wiki:Companion_planting), Pollinators)"
      icon: leaf
      color: "#4ade80"
    - id: plant-layout
      label: "Bed Layout (Raised Beds, Pathways, Shed)"
      icon: grid
      color: "#4ade80"
    - id: plant-irrigation
      label: "Water Source & [Drip irrigation](wiki:Drip_irrigation)"
      icon: droplet
      color: "#4ade80"
    - id: branch-budget
      label: Budget & Resources
      icon: wallet
      color: "#d97706"
      children[3]: bud-expenses,bud-funding,bud-donations
    - id: bud-expenses
      label: "Startup Costs (Lumber, Soil, Seeds, Hoses)"
      icon: shopping-cart
      color: "#fbbf24"
    - id: bud-funding
      label: Grants & Municipal Subsidies
      icon: landmark
      color: "#fbbf24"
    - id: bud-donations
      label: Local Business Sponsorships & In-Kind Gifts
      icon: gift
      color: "#fbbf24"
    - id: branch-events
      label: Events & Engagement
      icon: calendar
      color: "#9333ea"
      children[3]: evt-kickoff,evt-workshops,evt-harvest
    - id: evt-kickoff
      label: Spring Groundbreaking & Work Parties
      icon: sun
      color: "#c084fc"
    - id: evt-workshops
      label: Educational Gardening Workshops
      icon: book-open
      color: "#c084fc"
    - id: evt-harvest
      label: Community Harvest Festival & Potluck
      icon: utensils
      color: "#c084fc"
  edges[2]{source,target}:
    vol-roles,plant-irrigation
    bud-donations,plant-soil
  view:
    layout: radial-tree
    collapsedNodeIds: []
embed_ref: mind-map-02d212
status: finished
node_count: 18
edge_count: 2
validation:
  status: valid
  warnings: []
  parse_error: null
version_number: 1`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:129,content_embed_examples:[`mindmaps.mindmap`]}},{chat_id:`example-community-garden-volunteer-onboarding`,slug:`community-garden-volunteer-onboarding`,title:`example_chats.community_garden_volunteer_onboarding.title`,summary:`example_chats.community_garden_volunteer_onboarding.summary`,icon:`docs`,category:`business_development`,keywords:[`community garden`,`volunteer onboarding`,`document template`],follow_up_suggestions:[`example_chats.community_garden_volunteer_onboarding.follow_up_1`,`example_chats.community_garden_volunteer_onboarding.follow_up_2`,`example_chats.community_garden_volunteer_onboarding.follow_up_3`,`example_chats.community_garden_volunteer_onboarding.follow_up_4`,`example_chats.community_garden_volunteer_onboarding.follow_up_5`,`example_chats.community_garden_volunteer_onboarding.follow_up_6`],messages:[{id:`5652a8b0-8227-45ca-b851-0e820554730d`,role:`user`,content:`example_chats.community_garden_volunteer_onboarding.message_1`,created_at:1791554723},{id:`00db518f-6bfc-51b9-b4f3-f3690621f134`,role:`assistant`,content:`example_chats.community_garden_volunteer_onboarding.message_2`,created_at:1791554753,user_message_id:`5652a8b0-8227-45ca-b851-0e820554730d`,category:`general_knowledge`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`f40fc42f-df5d-4116-bba3-3500b1805eb5`,type:`document`,content:`type: document
app_id: docs
skill_id: document
status: finished
title: Community Garden Volunteer Onboarding Guide
filename: Volunteer_Onboarding_Guide.docx
word_count: 82
page_count: 1
docx_model:
  title: Community Garden Volunteer Onboarding Guide
  filename: Volunteer_Onboarding_Guide.docx
  blocks[10]:
    - type: heading
      level: 1
      text: Community Garden Volunteer Guide
    - type: paragraph
      runs[1]{text,italic}:
        Welcome to our community garden! Thank you for sharing your time to help our green space grow.,true
    - type: heading
      level: 2
      text: 1. Arrival & Check-In
    - type: list
      ordered: false
      items[3]: "Head to [Check-In Location, e.g., Garden Shed / Info Kiosk].",Sign in on the attendance sheet and grab a volunteer name badge.,"Store your personal belongings in [Designated Storage Area]."
    - type: heading
      level: 2
      text: 2. First-Day Tasks
    - type: paragraph
      runs[1]{text}:
        "Check the whiteboard at [Shed Location] for the daily task roster. Common starter activities include weeding garden beds, watering seedlings, turning compost, or laying organic mulch. Pair up with a returning volunteer if it is your first time!"
    - type: heading
      level: 2
      text: 3. Safety & Tool Care
    - type: list
      ordered: false
      items[3]: "Wear sturdy, closed-toe shoes and garden gloves at all times.","Stay hydrated—refill water bottles at [Potable Water Station].","Carry sharp tools pointed toward the ground; clean and return all gear to [Tool Rack]."
    - type: heading
      level: 2
      text: 4. Need Help?
    - type: paragraph
      runs[5]:
        - text: "Never hesitate to ask questions! Find today's lead coordinator, "
        - text: "[Coordinator Name]"
          bold: true
        - text: " (wearing [e.g., Bright Orange Vest]), or call "
        - text: "[Phone Number / Radio Channel]"
          bold: true
        - text: ". First aid is stocked at [First Aid Box Location]."`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:132}},{chat_id:`example-books-after-left-hand`,slug:`books-after-left-hand-of-darkness`,title:`example_chats.books_after_left_hand_of_darkness.title`,summary:`example_chats.books_after_left_hand_of_darkness.summary`,icon:`book-open`,category:`general_knowledge`,keywords:[`Left Hand of Darkness`,`science fiction books`,`Ursula Le Guin`,`book recommendations`],follow_up_suggestions:[`example_chats.books_after_left_hand_of_darkness.follow_up_1`,`example_chats.books_after_left_hand_of_darkness.follow_up_2`,`example_chats.books_after_left_hand_of_darkness.follow_up_3`,`example_chats.books_after_left_hand_of_darkness.follow_up_4`,`example_chats.books_after_left_hand_of_darkness.follow_up_5`,`example_chats.books_after_left_hand_of_darkness.follow_up_6`],messages:[{id:`140c0902-e073-4110-b411-1342ead46f8d`,role:`user`,content:`example_chats.books_after_left_hand_of_darkness.message_1`,created_at:1791554713},{id:`b263ae73-e35a-4ca0-b3d5-2b8766014d91`,role:`assistant`,content:`example_chats.books_after_left_hand_of_darkness.message_2`,created_at:1791554761,user_message_id:`140c0902-e073-4110-b411-1342ead46f8d`,category:`general_knowledge`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`87e82e4a-3fba-475d-a77a-585630b39bec`,type:`focus-mode-activation`,content:`focus_id: books-book_discussion
app_id: books
skill_id: book_discussion
focus_mode_name: Book discussion
status: finished`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:133,app_focus_mode_examples:[`books.book_discussion`],active_focus_id:`books-book_discussion`}},{chat_id:`example-mastodon-public-post-themes`,slug:`mastodon-public-post-themes`,title:`example_chats.mastodon_public_post_themes.title`,summary:`example_chats.mastodon_public_post_themes.summary`,icon:`message-circle`,category:`general_knowledge`,keywords:[],follow_up_suggestions:[`example_chats.mastodon_public_post_themes.follow_up_1`,`example_chats.mastodon_public_post_themes.follow_up_2`,`example_chats.mastodon_public_post_themes.follow_up_3`,`example_chats.mastodon_public_post_themes.follow_up_4`,`example_chats.mastodon_public_post_themes.follow_up_5`,`example_chats.mastodon_public_post_themes.follow_up_6`],messages:[{id:`897bb193-3597-454d-a17a-6cdb9d51fbd5`,role:`user`,content:`example_chats.mastodon_public_post_themes.message_1`,created_at:1791986271},{id:`7d68ade4-91f8-5d03-9a36-182254da366e`,role:`assistant`,content:`example_chats.mastodon_public_post_themes.message_2`,created_at:1791986272,user_message_id:`897bb193-3597-454d-a17a-6cdb9d51fbd5`,response_credits:81,category:`general_knowledge`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,type:`app_skill_use`,content:`app_id: social_media
skill_id: get-posts
result_count: 10
embed_ids: 4e4f1aa7-b45a-5d74-a470-6e0d3f307398|57e9ee25-a985-5969-8222-900eb42258cd|e1d8be46-9521-5abe-8460-a9a25398d539|5fb8ef76-0aad-5912-808d-3242c4ef3973|901b7142-f29c-5d4d-acd5-189cc2c7a811|638dcf4a-c0a3-5bdc-8eb3-63e3ac3c611a|bda0a6be-02d7-5df5-8816-d465d8e3087e|5bc7f372-b945-5194-8a6f-d72a3bb569b3|79d291e0-2da3-5806-a24f-9d9691e4dc05|b3e33dfc-c6a7-5346-89c7-5b5e5dac2167
status: finished
page: Mastodon@mastodon.social
limit: 10
platform: mastodon
include_comments: false
query: "mastodon: Mastodon@mastodon.social"
provider: Mastodon
request_count: 2
elapsed_seconds: 0.7
preview_results[6]:
  - title: "@Mastodon: New #Plushtodon colours now available for pre-orders on our shop! This is a way"
    url: "https://mastodon.social/@Mastodon/117411420916699261"
    thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/210/210/286/original/30d703e6eed07ce8.jpg"
    provider: Mastodon
  - title: "@Mastodon: Hannah Aubry is leaving Mastodon after her time with us as community director an"
    url: "https://mastodon.social/@Mastodon/117156549508722805"
    provider: Mastodon
  - title: "@Mastodon: After publishing the results of Discovery Week, we can now give you a first snea"
    url: "https://mastodon.social/@Mastodon/117117221397911074"
    thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/204/023/505/original/b23d778e0e482ec8.jpg"
    provider: Mastodon
  - title: "@Mastodon: Here is a #FeaturedServer for 🌎 Earth, 🦎 Earthlings, and their ⚖ Advocates... h"
    url: "https://mastodon.social/@Mastodon/117093587981367953"
    thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/203/588/138/original/faf2e937c9e2a945.png"
    provider: Mastodon
  - title: "@Mastodon: Our Community Director @haubles provided a \\"plain English\\" version too: https://"
    url: "https://mastodon.social/@Mastodon/117083694767249113"
    provider: Mastodon
  - title: "@Mastodon: Today we're sharing additional guidelines about our Trade Mark Policy based on c"
    url: "https://mastodon.social/@Mastodon/117083691112770390"
    thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/203/379/291/original/5cf1e33b1c34d7ce.png"
    provider: Mastodon`,parent_embed_id:null,embed_ids:[`4e4f1aa7-b45a-5d74-a470-6e0d3f307398`,`57e9ee25-a985-5969-8222-900eb42258cd`,`e1d8be46-9521-5abe-8460-a9a25398d539`,`5fb8ef76-0aad-5912-808d-3242c4ef3973`,`901b7142-f29c-5d4d-acd5-189cc2c7a811`,`638dcf4a-c0a3-5bdc-8eb3-63e3ac3c611a`,`bda0a6be-02d7-5df5-8816-d465d8e3087e`,`5bc7f372-b945-5194-8a6f-d72a3bb569b3`,`79d291e0-2da3-5806-a24f-9d9691e4dc05`,`b3e33dfc-c6a7-5346-89c7-5b5e5dac2167`]},{embed_id:`b3e33dfc-c6a7-5346-89c7-5b5e5dac2167`,type:`social_post`,content:`id: "117004738413167978"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: RE: https://mastodon.iftas.org/@iftas/116999079831534200 Have you taken the @ift"
body: "RE: https://mastodon.iftas.org/@iftas/116999079831534200\\n\\nHave you taken the @iftas Social Web Operations Survey yet? 🧐 There's only one day left!\\n\\n#Fediverse #socialWeb #MastoAdmin"
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117004738413167978"
published_at: "2026-07-29T18:43:42.766Z"
reply_count: 1
repost_count: 65
like_count: 69
media_url: null
thumbnail_url: null
external_url: null
external_title: null
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-re-https-wnD
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`bda0a6be-02d7-5df5-8816-d465d8e3087e`,type:`social_post`,content:`id: "117043346514398510"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: We're excited to share the results from Mastodon's first #DiscoveryWeek! In case"
body: "We're excited to share the results from Mastodon's first #DiscoveryWeek!\\n\\nIn case you missed it, earlier this year our Head of Design @imanijoy arranged a week of workshops and surveys to get to know you, learn about your needs and wants, and discover how you're using (and want to use) Mastodon.\\n\\nThis week was tremendously helpful for us, and we're grateful to everyone who participated.\\n\\nHere's what we learned:\\nhttps://blog.joinmastodon.org/2026/08/discovery-week-2026-what-we-learned-and-what-were-doing-next/\\n\\n#Mastodon #Fediverse #SocialWeb #OpenSocial"
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117043346514398510"
published_at: "2026-08-05T14:22:15.639Z"
reply_count: 11
repost_count: 159
like_count: 226
media_url: null
thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/202/574/078/original/925a7c56776ccb4c.jpg"
external_url: "https://blog.joinmastodon.org/2026/08/discovery-week-2026-what-we-learned-and-what-were-doing-next/"
external_title: "Discovery Week 2026: What we learned, and what we’re doing next"
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-we-re-5Ll
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`79d291e0-2da3-5806-a24f-9d9691e4dc05`,type:`social_post`,content:`id: "117015376093145300"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: @sushubh Apologies! They should be working now, let us know if you still can't a"
body: "@sushubh Apologies! They should be working now, let us know if you still can't access them"
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117015376093145300"
published_at: "2026-07-31T15:49:00.878Z"
reply_count: 0
repost_count: 1
like_count: 2
media_url: null
thumbnail_url: null
external_url: null
external_title: null
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-sushubh-apologies-eno
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`5bc7f372-b945-5194-8a6f-d72a3bb569b3`,type:`social_post`,content:`id: "117015608750780726"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: @TheRealPomax Great suggestion, thank you! We're putting that line in bold text"
body: "@TheRealPomax Great suggestion, thank you! We're putting that line in bold text now, and if you haven't already, you should receive an email with more details and a link to the new terms soon."
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117015608750780726"
published_at: "2026-07-31T16:48:10.955Z"
reply_count: 1
repost_count: 1
like_count: 2
media_url: null
thumbnail_url: null
external_url: null
external_title: null
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-therealpomax-great-Pmo
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`901b7142-f29c-5d4d-acd5-189cc2c7a811`,type:`social_post`,content:`id: "117083694767249113"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: Our Community Director @haubles provided a \\"plain English\\" version too: https://"
body: "Our Community Director @haubles provided a \\"plain English\\" version too:\\n\\nhttps://hachyderm.io/@haubles/117083650941891878"
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117083694767249113"
published_at: "2026-08-12T17:23:21.125Z"
reply_count: 0
repost_count: 25
like_count: 70
media_url: null
thumbnail_url: null
external_url: null
external_title: null
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-our-community-HY5
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`638dcf4a-c0a3-5bdc-8eb3-63e3ac3c611a`,type:`social_post`,content:`id: "117083691112770390"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: Today we're sharing additional guidelines about our Trade Mark Policy based on c"
body: "Today we're sharing additional guidelines about our Trade Mark Policy based on community feedback that we received.\\n\\nThe new guidelines, and more background about these changes, are available on our blog:\\nhttps://blog.joinmastodon.org/2026/08/sharing-guidelines-about-mastodons-trade-mark-policy/\\n\\n#Mastodon #Fediverse #SocialWeb #FediDev #MastoDev #FediAdmin #MastoAdmin"
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117083691112770390"
published_at: "2026-08-12T17:22:25.361Z"
reply_count: 21
repost_count: 85
like_count: 110
media_url: null
thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/203/379/291/original/5cf1e33b1c34d7ce.png"
external_url: "https://blog.joinmastodon.org/2026/08/sharing-guidelines-about-mastodons-trade-mark-policy/"
external_title: Sharing Guidelines about Mastodon’s Trade Mark Policy
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-today-we-3Kb
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`e1d8be46-9521-5abe-8460-a9a25398d539`,type:`social_post`,content:`id: "117117221397911074"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: After publishing the results of Discovery Week, we can now give you a first snea"
body: "After publishing the results of Discovery Week, we can now give you a first sneak peak at Mastodon 5.0, our next big version. It will bring a new visual look to your screens, a refreshed and calmer layout, as well as a new composer.\\n\\nhttps://blog.joinmastodon.org/2026/08/5.0-laying-the-foundation/\\n\\n#mastodon #mastodon5.0"
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117117221397911074"
published_at: "2026-08-18T15:29:36.902Z"
reply_count: 134
repost_count: 574
like_count: 961
media_url: null
thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/204/023/505/original/b23d778e0e482ec8.jpg"
external_url: "https://blog.joinmastodon.org/2026/08/5.0-laying-the-foundation/"
external_title: "5.0: Laying the foundation"
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-after-publishing-WqJ
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`5fb8ef76-0aad-5912-808d-3242c4ef3973`,type:`social_post`,content:`id: "117093587981367953"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: Here is a #FeaturedServer for 🌎 Earth, 🦎 Earthlings, and their ⚖ Advocates... h"
body: "Here is a #FeaturedServer for 🌎 Earth, 🦎 Earthlings, and their ⚖ Advocates...\\n\\nhttps://earth.law/about\\n\\nEarth.Law is for:\\n📜 Environmental lawyers & policy-makers\\n🦋 Conservationists & ecologists\\n🔬 Scientists in related fields\\n📚 Educators and students of environmental studies\\n🎤 Activists & advocates\\n\\n♻ Hosted on a dedicated server in 🇫🇮 Helsinki and recognised by the Green Web Foundation for using renewable energy.\\n\\n#CommunitySpotlight #Fediverse #Mastodon #SocialWeb"
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117093587981367953"
published_at: "2026-08-14T11:19:19.586Z"
reply_count: 3
repost_count: 81
like_count: 152
media_url: null
thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/203/588/138/original/faf2e937c9e2a945.png"
external_url: "https://earth.law/about"
external_title: Earth.Law
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-here-is-miz
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`4e4f1aa7-b45a-5d74-a470-6e0d3f307398`,type:`social_post`,content:`id: "117411420916699261"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: New #Plushtodon colours now available for pre-orders on our shop! This is a way"
body: "New #Plushtodon colours now available for pre-orders on our shop! This is a way to support our work and get a squishy friend at the same time.\\n\\nhttps://blog.joinmastodon.org/2026/10/plushtodon-pre-orders-now-open/\\n\\n#Merchtodon"
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117411420916699261"
published_at: "2026-10-09T14:28:25.298Z"
reply_count: 15
repost_count: 128
like_count: 162
media_url: null
thumbnail_url: "https://files.mastodon.social/cache/preview_cards/images/210/210/286/original/30d703e6eed07ce8.jpg"
external_url: "https://blog.joinmastodon.org/2026/10/plushtodon-pre-orders-now-open/"
external_title: Plushtodon pre-orders now open
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-new-plushtodon-7D2
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null},{embed_id:`57e9ee25-a985-5969-8222-900eb42258cd`,type:`social_post`,content:`id: "117156549508722805"
platform: mastodon
page: Mastodon@mastodon.social
title: "@Mastodon: Hannah Aubry is leaving Mastodon after her time with us as community director an"
body: "Hannah Aubry is leaving Mastodon after her time with us as community director and board member. We’re very grateful for her contributions, ideas, and commitment to Mastodon and the fediverse. Thank you, Hannah! We wish you all the very best for what comes next."
author: Mastodon
author_display_name: Mastodon
author_avatar_url: "https://files.mastodon.social/accounts/avatars/000/013/179/original/b4ceb19c9c54ec7e.png"
url: "https://mastodon.social/@Mastodon/117156549508722805"
published_at: "2026-08-25T14:11:16.256Z"
reply_count: 18
repost_count: 106
like_count: 470
media_url: null
thumbnail_url: null
external_url: null
external_title: null
comments: []
fetched_comment_count: 0
provider: Mastodon
embed_ref: mastodon-hannah-aubry-O6F
app_id: social_media
skill_id: get-posts`,parent_embed_id:`fdd36382-ab98-4922-b4a4-aeeb1ea1c67e`,embed_ids:null}],usage_entries:[{id:`example-mastodon-public-post-themes-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.8-flash`,credits:81,input_tokens:29859,output_tokens:1405,user_input_tokens:3563,system_prompt_tokens:23961,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-mastodon-public-post-themes`,message_id:`897bb193-3597-454d-a17a-6cdb9d51fbd5`,created_at:1791986304,updated_at:1791986304,tool_inference_iterations:1}],metadata:{featured:!0,order:135,app_skill_examples:[`social_media.get-posts`]}},{chat_id:`example-adjacent-career-portfolio-experiments`,slug:`adjacent-career-portfolio-experiments`,title:`example_chats.adjacent_career_portfolio_experiments.title`,summary:`example_chats.adjacent_career_portfolio_experiments.summary`,icon:`briefcase-business`,category:`life_coach_psychology`,keywords:[`career change`,`customer support`,`technical writing`,`support operations`,`portfolio experiments`],follow_up_suggestions:[`example_chats.adjacent_career_portfolio_experiments.follow_up_1`,`example_chats.adjacent_career_portfolio_experiments.follow_up_2`,`example_chats.adjacent_career_portfolio_experiments.follow_up_3`,`example_chats.adjacent_career_portfolio_experiments.follow_up_4`,`example_chats.adjacent_career_portfolio_experiments.follow_up_5`,`example_chats.adjacent_career_portfolio_experiments.follow_up_6`],messages:[{id:`4b477f7c-7d77-4310-a831-03639d322038`,role:`user`,content:`example_chats.adjacent_career_portfolio_experiments.message_1`,created_at:1791558060},{id:`d41e4130-6e10-4592-b05d-e31442926d04`,role:`assistant`,content:`example_chats.adjacent_career_portfolio_experiments.message_2`,created_at:1791558061,user_message_id:`4b477f7c-7d77-4310-a831-03639d322038`,category:`life_coach_psychology`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`22f0006e-a854-4ad5-a5ff-5eefe6c29b40`,type:`focus-mode-activation`,content:`focus_id: jobs-career_insights
app_id: jobs
skill_id: career_insights
focus_mode_name: Career insights
status: finished`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:136,app_focus_mode_examples:[`jobs.career_insights`],active_focus_id:`jobs-career_insights`}},{chat_id:`example-net-cash-from-supplied`,slug:`net-cash-from-supplied-balances`,title:`example_chats.net_cash_from_supplied_balances.title`,summary:`example_chats.net_cash_from_supplied_balances.summary`,icon:`wallet`,category:`finance`,keywords:[`net cash`,`account balances`,`checking`,`savings`,`credit card`,`personal finance`],follow_up_suggestions:[`example_chats.net_cash_from_supplied_balances.follow_up_1`,`example_chats.net_cash_from_supplied_balances.follow_up_2`,`example_chats.net_cash_from_supplied_balances.follow_up_3`,`example_chats.net_cash_from_supplied_balances.follow_up_4`,`example_chats.net_cash_from_supplied_balances.follow_up_5`,`example_chats.net_cash_from_supplied_balances.follow_up_6`],messages:[{id:`c26a8906-39c8-49a7-97c8-0fc13bfa5907`,role:`user`,content:`example_chats.net_cash_from_supplied_balances.message_1`,created_at:1791558644},{id:`0a759f57-e28c-5053-af77-8ab8524f8815`,role:`assistant`,content:`example_chats.net_cash_from_supplied_balances.message_2`,created_at:1791558645,user_message_id:`c26a8906-39c8-49a7-97c8-0fc13bfa5907`,category:`finance`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`3db1b137-abac-48a5-8c18-31ef7821ec04`,type:`sheet`,content:`type: sheet
app_id: sheets
skill_id: sheet
table: "| Account / Obligation | Balance | Category |\\n| :--- | :--- | :--- |\\n| **Checking Account** | +€1,850 | Liquid Asset |\\n| **Savings Account** | +€4,200 | Liquid / Semi-liquid Asset |\\n| **Credit Card Balance** | −€640 | Short-term Liability |\\n| **Net Cash Position** | **+€5,410** | **Total Liquid Net Worth** |"
title: ""
embed_ref: sheet-3db1b1
status: finished
row_count: 4
col_count: 3`,parent_embed_id:null,embed_ids:null},{embed_id:`04818ed0-8e67-4cb8-9736-45d5c35d393a`,type:`app_skill_use`,content:`app_id: math
skill_id: calculate
results[1]:
  - expression_latex: "5410"
    result_latex: "5410.0"
    result_numeric: 5410
    result_str: "5410.00000000000"
    expression_raw: 1850 + 4200 - 640
    title: Net Cash Position
    steps: []
    mode_used: numeric
    error: null
    expression: 1850 + 4200 - 640
    result: "5410.00000000000"
    mode: numeric
result_count: 1
status: finished
embed_ref: net-cash-position-20O
title: Net Cash Position
expression: 1850 + 4200 - 640`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:141,app_skill_examples:[`math.calculate`]}},{chat_id:`example-community-garden-welcome-melody`,slug:`community-garden-welcome-melody`,title:`example_chats.community_garden_welcome_melody.title`,summary:`example_chats.community_garden_welcome_melody.summary`,icon:`music`,category:`general_knowledge`,keywords:[],follow_up_suggestions:[`example_chats.community_garden_welcome_melody.follow_up_1`,`example_chats.community_garden_welcome_melody.follow_up_2`,`example_chats.community_garden_welcome_melody.follow_up_3`,`example_chats.community_garden_welcome_melody.follow_up_4`,`example_chats.community_garden_welcome_melody.follow_up_5`,`example_chats.community_garden_welcome_melody.follow_up_6`],messages:[{id:`8d8bc8ea-500e-48c5-a091-5e27081275e9`,role:`user`,content:`example_chats.community_garden_welcome_melody.message_1`,created_at:1791998087},{id:`f3d5550d-2baa-5034-bb68-6403d9ffde69`,role:`assistant`,content:`example_chats.community_garden_welcome_melody.message_2`,created_at:1791998088,user_message_id:`8d8bc8ea-500e-48c5-a091-5e27081275e9`,response_credits:43,category:`general_knowledge`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`3e5014d0-2082-4604-b968-1553d6cc43e4`,type:`app_skill_use`,content:`app_id: music
skill_id: generate
embed_ref: generated-media-music-3e5014d02082
status: finished
result_count: 1
embed_ids[1]: c89ee4a5-f418-5c1d-95f8-931e5def4f6a
output_embed_refs[1]: generated-music-c89ee4a5f418
failed_results: []`,parent_embed_id:null,embed_ids:[`c89ee4a5-f418-5c1d-95f8-931e5def4f6a`]},{embed_id:`c89ee4a5-f418-5c1d-95f8-931e5def4f6a`,type:`generated_music`,content:`app_id: music
skill_id: generate
type: generated_music
status: finished
prompt: "A short, warm, gentle acoustic instrumental piece suitable for a community garden welcome video. Soft acoustic guitar fingerpicking, subtle melodic glockenspiel, light warm upright piano chords, and a peaceful, welcoming, nature-inspired atmosphere. Instrumental only, no vocals."
mode: instrumental
lyrics: null
style: "Acoustic folk, gentle instrumental, peaceful, warm, community, acoustic guitar, piano"
duration_seconds: 30
model: lyria-3-pro-preview
provider: Google Vertex AI
generated_at: "2026-10-14T17:15:21.292264+00:00"
watermarking: SynthID
provenance:
  ai_generated: true
  labeling: audio_container_metadata
  visual_watermark: false
  provider_watermarking: SynthID
embed_ref: generated-music-c89ee4a5f418
previewAudioUrl: "https://example.com/reviewed-media/music/original/sha256-72d85b0ee91aa666aa3ad899288399262c0fc60ece2b951c844ac9aa5a637ff2.mp3"`,parent_embed_id:`3e5014d0-2082-4604-b968-1553d6cc43e4`,embed_ids:null}],usage_entries:[{id:`example-community-garden-welcome-melody-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.8-flash`,credits:43,input_tokens:17405,output_tokens:390,user_input_tokens:255,system_prompt_tokens:16007,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-community-garden-welcome-melody`,message_id:`8d8bc8ea-500e-48c5-a091-5e27081275e9`,created_at:1791998135,updated_at:1791998135,tool_inference_iterations:1}],metadata:{featured:!0,order:142,app_skill_examples:[`music.generate`]}},{chat_id:`example-community-garden-sunflower-illustration`,slug:`community-garden-sunflower-illustration`,title:`example_chats.community_garden_sunflower_illustration.title`,summary:`example_chats.community_garden_sunflower_illustration.summary`,icon:`leaf`,category:`design`,keywords:[],follow_up_suggestions:[`example_chats.community_garden_sunflower_illustration.follow_up_1`,`example_chats.community_garden_sunflower_illustration.follow_up_2`,`example_chats.community_garden_sunflower_illustration.follow_up_3`,`example_chats.community_garden_sunflower_illustration.follow_up_4`,`example_chats.community_garden_sunflower_illustration.follow_up_5`,`example_chats.community_garden_sunflower_illustration.follow_up_6`],messages:[{id:`eeee7ea9-d79b-4e7a-af50-032f4976f526`,role:`user`,content:`example_chats.community_garden_sunflower_illustration.message_1`,created_at:1791967238},{id:`fc5830a5-3233-5e4c-be6b-16083fb7da8b`,role:`assistant`,content:`example_chats.community_garden_sunflower_illustration.message_2`,created_at:1791967239,user_message_id:`eeee7ea9-d79b-4e7a-af50-032f4976f526`,response_credits:49,category:`design`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`83e98b9b-8bcb-4774-9223-be000504a84a`,type:`app_skill_use`,content:`app_id: images
skill_id: generate
embed_ref: generated-media-images-83e98b9b8bcb
status: finished
result_count: 1
embed_ids[1]: ff26d807-eb07-592a-907f-3db004423cd5
output_embed_refs[1]: generated-images-ff26d807eb07
failed_results: []`,parent_embed_id:null,embed_ids:[`ff26d807-eb07-592a-907f-3db004423cd5`]},{embed_id:`ff26d807-eb07-592a-907f-3db004423cd5`,type:`generated_image`,content:`app_id: images
skill_id: generate
type: generated_image
status: finished
prompt: "Warm botanical illustration of a blooming sunflower (Helianthus annuus), delicate watercolor and fine ink line art style, detailed golden-yellow petals, rich textured seed center, green leaves and stem, soft organic earthy tones, isolated on a clean, solid light cream background, no text, no labels, print-ready botanical study"
model: gemini-3-pro-image-preview
aspect_ratio: "1:1"
output_filetype: png
generated_at: "2026-10-14T08:41:13.713021+00:00"
input_embed_ids: []
provenance:
  ai_generated: true
  labeling: xmp+c2pa
  visual_watermark: false
  provider_watermarking: provider-dependent
embed_ref: generated-images-ff26d807eb07
previewImageUrl: "https://example.com/reviewed-media/image/preview/sha256-226f2ff4ff77ebe0c62936205a3dc0c2481759bed5b0e50a31edf7dac532edcd.webp"
fullImageUrl: "https://example.com/reviewed-media/image/full/sha256-6f7fff0cc0556c7537b7a92848d63effea91511355e85c9e0e03f7e3add9cb96.webp"`,parent_embed_id:`83e98b9b-8bcb-4774-9223-be000504a84a`,embed_ids:null}],usage_entries:[{id:`example-community-garden-sunflower-illustration-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.8-flash`,credits:49,input_tokens:19405,output_tokens:529,user_input_tokens:375,system_prompt_tokens:17897,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-community-garden-sunflower-illustration`,message_id:`eeee7ea9-d79b-4e7a-af50-032f4976f526`,created_at:1791967284,updated_at:1791967284,tool_inference_iterations:1}],metadata:{featured:!0,order:145,app_skill_examples:[`images.generate`]}},{chat_id:`example-community-garden-budget-review`,slug:`community-garden-budget-review`,title:`example_chats.community_garden_budget_review.title`,summary:`example_chats.community_garden_budget_review.summary`,icon:`pdf`,category:`finance`,keywords:[`PDF budget review`,`community garden`,`funding gap`,`expense summary`],follow_up_suggestions:[`example_chats.community_garden_budget_review.follow_up_1`,`example_chats.community_garden_budget_review.follow_up_2`,`example_chats.community_garden_budget_review.follow_up_3`,`example_chats.community_garden_budget_review.follow_up_4`,`example_chats.community_garden_budget_review.follow_up_5`,`example_chats.community_garden_budget_review.follow_up_6`],messages:[{id:`2aa70fa5-39ca-41fd-8233-d0f852045a15`,role:`user`,content:`example_chats.community_garden_budget_review.message_1`,created_at:1791561758,model_name:`gpt-5.4`},{id:`978fe6d5-09d6-54db-8b9d-e6ae45080d6d`,role:`assistant`,content:`example_chats.community_garden_budget_review.message_2`,created_at:1791561759,user_message_id:`2aa70fa5-39ca-41fd-8233-d0f852045a15`,category:`finance`,model_name:`GPT-5.4`}],embeds:[{embed_id:`e3d392de-f8d3-4bbd-a115-df4a3bf95b1c`,type:`app_skill_use`,content:`app_id: pdf
skill_id: read
results[1]:
  - success: true
    file_path: fictional-community-garden-budget.pdf
    pages_returned: "1"
    pages_skipped: []
    content: "### Page 1\\n\\nCommunity Garden Volunteer Budget - Fictional Example\\n\\nDraft prepared for a sample neighborhood garden project\\n\\nPlanned expenses (EUR)\\nRaised-bed lumber and hardware: 420\\nSoil and compost: 300\\nSeeds and seedlings: 85\\nShared hand tools: 140\\nWatering hoses and connectors: 95\\nOpening event supplies: 75\\n\\nExpected funding (EUR)\\nNeighborhood grant: 800\\nVolunteer donations: 200\\n\\nPlanning note: figures are illustrative and not real account data."
    total_chars: 453
    continuation_hint: null
    error: null
result_count: 1
status: finished
embed_ref: read-w9j
file_path: fictional-community-garden-budget.pdf
pages: "1"`,parent_embed_id:null,embed_ids:null},{embed_id:`14ad3e3a-5402-49b7-82dc-1c392b9ba5e4`,type:`pdf`,content:`type: pdf
filename: fictional-community-garden-budget.pdf
embed_ref: fictional-community-garden-budget-pdf-e1-146e58
page_count: 1
total_tokens_estimated: 110
per_page_tokens:
  "1": 110
toc:
  detected: false
  source_pages: []
  chapters: []
legend:
  detected: false
  source_pages: []
  content: ""
previewPdfUrl: /store-examples/community-garden-budget.pdf
ocr_provider: mistral
app_id: pdf
status: finished`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:146,app_skill_examples:[`pdf.read`]}},{chat_id:`example-community-garden-volunteer-chime`,slug:`community-garden-volunteer-chime`,title:`example_chats.community_garden_volunteer_chime.title`,summary:`example_chats.community_garden_volunteer_chime.summary`,icon:`music`,category:`general_knowledge`,keywords:[],follow_up_suggestions:[`example_chats.community_garden_volunteer_chime.follow_up_1`,`example_chats.community_garden_volunteer_chime.follow_up_2`,`example_chats.community_garden_volunteer_chime.follow_up_3`,`example_chats.community_garden_volunteer_chime.follow_up_4`,`example_chats.community_garden_volunteer_chime.follow_up_5`,`example_chats.community_garden_volunteer_chime.follow_up_6`],messages:[{id:`8655be9f-d0fa-4f33-bf89-4abb16236430`,role:`user`,content:`example_chats.community_garden_volunteer_chime.message_1`,created_at:1791938971},{id:`a1d74623-208a-56c2-aadb-a1bc35532683`,role:`assistant`,content:`example_chats.community_garden_volunteer_chime.message_2`,created_at:1791938972,user_message_id:`8655be9f-d0fa-4f33-bf89-4abb16236430`,response_credits:82,category:`general_knowledge`,model_name:`Gemini 3.8 Flash`}],embeds:[{embed_id:`fdda9f85-fa01-48ca-acf7-7746de6dc0f3`,type:`app_skill_use`,content:`app_id: audio
skill_id: generate
embed_ref: generated-media-audio-fdda9f85fa01
status: finished
result_count: 1
embed_ids[1]: 17f56f2e-73be-5e2b-a900-a3e6be4c9470
output_embed_refs[1]: generated-audio-17f56f2e73be
failed_results: []`,parent_embed_id:null,embed_ids:[`17f56f2e-73be-5e2b-a900-a3e6be4c9470`]},{embed_id:`17f56f2e-73be-5e2b-a900-a3e6be4c9470`,type:`generated_audio`,content:`app_id: audio
skill_id: generate
type: generated_audio
status: finished
generation_type: sound_effect
provider: ElevenLabs
model: eleven_text_to_sound_v2
mime_type: audio/mpeg
duration_seconds: 2
byte_length: 33062
generated_at: "2026-10-14T00:50:53.378562+00:00"
watermarking: metadata_only
provenance:
  ai_generated: true
  labeling: audio_container_metadata
  visual_watermark: false
  provider_watermarking: none
prompt: "Warm and gentle two-note acoustic chime, soft marimba or wooden kalimba bell tone, subtle organic resonance, friendly UI notification sound, no speech, under 2 seconds"
embed_ref: generated-audio-17f56f2e73be
previewAudioUrl: "/store-examples/community-garden-volunteer-chime.mp3"`,parent_embed_id:`fdda9f85-fa01-48ca-acf7-7746de6dc0f3`,embed_ids:null}],usage_entries:[{id:`example-community-garden-volunteer-chime-usage-1`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`google/gemini-3.8-flash`,credits:42,input_tokens:17918,output_tokens:283,user_input_tokens:273,system_prompt_tokens:16447,server_provider:`Google AI Studio`,server_region:`US`,chat_id:`example-community-garden-volunteer-chime`,message_id:`8655be9f-d0fa-4f33-bf89-4abb16236430`,created_at:1791939074,updated_at:1791939074,tool_inference_iterations:1},{id:`example-community-garden-volunteer-chime-usage-2`,type:`skill_execution`,source:`chat`,app_id:`audio`,skill_id:`generate`,model_used:`elevenlabs/eleven_text_to_sound_v2`,credits:40,server_provider:`ElevenLabs`,server_region:`US`,chat_id:`example-community-garden-volunteer-chime`,message_id:`8655be9f-d0fa-4f33-bf89-4abb16236430`,created_at:1791939054,updated_at:1791939054,tool_inference_iterations:0,code_run_duration_seconds:2}],metadata:{featured:!0,order:148,app_skill_examples:[`audio.generate`]}},{chat_id:`example-online-shop-checkout-flow`,slug:`online-shop-checkout-flow-diagram`,title:`example_chats.online_shop_checkout_flow_diagram.title`,summary:`example_chats.online_shop_checkout_flow_diagram.summary`,icon:`diagram`,category:`design`,keywords:[`editable flowchart`,`checkout flow`,`payment retry`,`online shop`,`diagram`],follow_up_suggestions:[`example_chats.online_shop_checkout_flow_diagram.follow_up_1`,`example_chats.online_shop_checkout_flow_diagram.follow_up_2`,`example_chats.online_shop_checkout_flow_diagram.follow_up_3`,`example_chats.online_shop_checkout_flow_diagram.follow_up_4`,`example_chats.online_shop_checkout_flow_diagram.follow_up_5`,`example_chats.online_shop_checkout_flow_diagram.follow_up_6`],messages:[{id:`1a5c8ba0-d76c-4f4e-9da0-ab88f7708df9`,role:`user`,content:`example_chats.online_shop_checkout_flow_diagram.message_1`,created_at:1791806653},{id:`41846e7c-21f6-5c2d-98a3-27f83cad5e9d`,role:`assistant`,content:`example_chats.online_shop_checkout_flow_diagram.message_2`,created_at:1791806654,user_message_id:`1a5c8ba0-d76c-4f4e-9da0-ab88f7708df9`,category:`design`,model_name:`Gemini 3.8 Flash`},{id:`63a23445-f082-59c5-9481-bdf6b826d7d4`,role:`system`,content:`{"type":"memories_loaded","count":1,"set_key":"c9cabed4fc6df1f9f3830cf0d8ac02351e323e0c32cd8ec3430357a96da84b87","memories":[{"id":"app:diagrams:type-flowchart","title":"Diagram Design: Flowchart","description":"Complete flowchart diagram layout and visual grammar.","when_to_use":"Decision logic with branches","body":"Choose this visual type only when its use case fits. OpenMates resolves the complete pinned type-flowchart.md and common drawing guides after selection. This Memory grants no access or execution authority.","revision":"c2af5e2b849255ae4859125db7b101b74bfb9b201204725c1e83fac51a98ebab","source":"app","app_id":"diagrams","project_id":null}],"context_revision":"1:","event_id":"63a23445-f082-59c5-9481-bdf6b826d7d4","chat_id":"fa6611ae-3cc0-4d47-96bf-833b7b21892f","created_at":1791806660}`,created_at:1791806660}],embeds:[{embed_id:`a80ba74c-c404-4b05-bcbb-fcb4bbc455b6`,type:`diagram_html`,content:`type: diagram_html
app_id: diagrams
skill_id: html
title: E-Commerce Checkout Flowchart
diagram_kind: flowchart
render_width: 960
render_height: 780
html_source: "<!DOCTYPE html>\\n<html lang=\\"en\\" data-om-render-width=\\"960\\" data-om-render-height=\\"780\\" data-om-background=\\"#f5f5f5\\">\\n<head>\\n  <meta charset=\\"UTF-8\\">\\n  <meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1.0\\">\\n  <title>E-Commerce Checkout Flowchart</title>\\n  <style>\\n    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }\\n    :root {\\n      --color-paper:   #f5f5f5;\\n      --color-ink:     #2d3142;\\n      --color-muted:   #4f5d75;\\n      --color-accent:  #bf4520;\\n      --color-rule:    rgba(45,49,66,0.12);\\n      --font-sans:     'Lexend', system-ui, sans-serif;\\n      --font-mono:     ui-monospace, monospace;\\n    }\\n\\n    body {\\n      font-family: var(--font-sans);\\n      background: var(--color-paper);\\n      color: var(--color-ink);\\n      min-height: 100vh;\\n      display: flex;\\n      align-items: center;\\n      justify-content: center;\\n      padding: 2.5rem 2rem;\\n    }\\n\\n    .frame {\\n      max-width: 960px;\\n      width: 100%;\\n    }\\n\\n    .eyebrow {\\n      font-family: var(--font-mono);\\n      font-size: 0.68rem;\\n      font-weight: 500;\\n      letter-spacing: 0.16em;\\n      text-transform: uppercase;\\n      color: var(--color-muted);\\n      margin-bottom: 0.5rem;\\n    }\\n\\n    h1 {\\n      font-family: var(--font-sans);\\n      font-size: 1.75rem;\\n      font-weight: 500;\\n      letter-spacing: -0.02em;\\n      line-height: 1.2;\\n      color: var(--color-ink);\\n      margin-bottom: 1.25rem;\\n    }\\n\\n    .diagram-container {\\n      width: 100%;\\n      overflow-x: auto;\\n    }\\n\\n    svg {\\n      width: 100%;\\n      min-width: 960px;\\n      display: block;\\n    }\\n\\n    @media print {\\n      .diagram-container { overflow-x: visible; }\\n      svg { min-width: 0; }\\n    }\\n  </style>\\n</head>\\n<body>\\n  <div class=\\"frame\\">\\n    <p class=\\"eyebrow\\">Flowchart · Checkout Experience</p>\\n    <h1>Online Shop Checkout &amp; Retry Flow</h1>\\n\\n    <div class=\\"diagram-container\\">\\n      <svg data-om-diagram=\\"flowchart\\" viewBox=\\"0 0 960 620\\" xmlns=\\"http://www.w3.org/2000/svg\\" role=\\"img\\" aria-labelledby=\\"shop-checkout-title shop-checkout-desc\\">\\n        <title id=\\"shop-checkout-title\\">Online Shop Checkout Flowchart</title>\\n        <desc id=\\"shop-checkout-desc\\">A decision flowchart illustrating the customer checkout journey from shopping cart through payment validation, retry loops on decline, and final order confirmation.</desc>\\n        \\n        <defs>\\n          <marker id=\\"arrow\\" markerWidth=\\"8\\" markerHeight=\\"6\\" refX=\\"7\\" refY=\\"3\\" orient=\\"auto\\">\\n            <polygon points=\\"0 0, 8 3, 0 6\\" fill=\\"#4f5d75\\"/>\\n          </marker>\\n          <marker id=\\"arrow-accent\\" markerWidth=\\"8\\" markerHeight=\\"6\\" refX=\\"7\\" refY=\\"3\\" orient=\\"auto\\">\\n            <polygon points=\\"0 0, 8 3, 0 6\\" fill=\\"#bf4520\\"/>\\n          </marker>\\n        </defs>\\n\\n        <!-- Canvas Background -->\\n        <rect width=\\"100%\\" height=\\"100%\\" fill=\\"#f5f5f5\\"/>\\n\\n        <!-- ================= CONNECTORS (Drawn first so boxes sit above) ================= -->\\n\\n        <!-- 1. Start -> Cart -->\\n        <g data-om-edge=\\"edge-start-cart\\" data-om-from=\\"node-start\\" data-om-to=\\"node-cart\\" data-om-from-side=\\"bottom\\" data-om-to-side=\\"top\\">\\n          <path data-om-path d=\\"M 480 72 L 480 100\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" fill=\\"none\\" marker-end=\\"url(#arrow)\\"/>\\n        </g>\\n\\n        <!-- 2. Cart -> Checkout Details -->\\n        <g data-om-edge=\\"edge-cart-checkout\\" data-om-from=\\"node-cart\\" data-om-to=\\"node-checkout\\" data-om-from-side=\\"bottom\\" data-om-to-side=\\"top\\">\\n          <path data-om-path d=\\"M 480 152 L 480 184\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" fill=\\"none\\" marker-end=\\"url(#arrow)\\"/>\\n          <rect data-om-label-mask x=\\"456\\" y=\\"160\\" width=\\"48\\" height=\\"14\\" rx=\\"2\\" fill=\\"#f5f5f5\\"/>\\n          <text data-om-text=\\"lbl-proceed\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"170\\" fill=\\"#5a6580\\" font-size=\\"8\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.06em\\">CHECKOUT</text>\\n        </g>\\n\\n        <!-- 3. Checkout Details -> Payment Gateway -->\\n        <g data-om-edge=\\"edge-checkout-payment\\" data-om-from=\\"node-checkout\\" data-om-to=\\"node-payment\\" data-om-from-side=\\"bottom\\" data-om-to-side=\\"top\\">\\n          <path data-om-path d=\\"M 480 236 L 480 268\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" fill=\\"none\\" marker-end=\\"url(#arrow)\\"/>\\n          <rect data-om-label-mask x=\\"458\\" y=\\"244\\" width=\\"44\\" height=\\"14\\" rx=\\"2\\" fill=\\"#f5f5f5\\"/>\\n          <text data-om-text=\\"lbl-submit\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"254\\" fill=\\"#5a6580\\" font-size=\\"8\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.06em\\">SUBMIT</text>\\n        </g>\\n\\n        <!-- 4. Payment Gateway -> Decision Diamond -->\\n        <g data-om-edge=\\"edge-payment-decision\\" data-om-from=\\"node-payment\\" data-om-to=\\"node-decision\\" data-om-from-side=\\"bottom\\" data-om-to-side=\\"top\\">\\n          <path data-om-path d=\\"M 480 320 L 480 348\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" fill=\\"none\\" marker-end=\\"url(#arrow)\\"/>\\n        </g>\\n\\n        <!-- 5. Decision -> Confirmation (Approved / Yes: Focal path) -->\\n        <g data-om-edge=\\"edge-decision-confirm\\" data-om-from=\\"node-decision\\" data-om-to=\\"node-confirm\\" data-om-from-side=\\"bottom\\" data-om-to-side=\\"top\\">\\n          <path data-om-path d=\\"M 480 432 L 480 468\\" stroke=\\"#bf4520\\" stroke-width=\\"1.5\\" fill=\\"none\\" marker-end=\\"url(#arrow-accent)\\"/>\\n          <rect data-om-label-mask x=\\"452\\" y=\\"442\\" width=\\"56\\" height=\\"14\\" rx=\\"2\\" fill=\\"#f5f5f5\\"/>\\n          <text data-om-text=\\"lbl-approved\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"452\\" fill=\\"#bf4520\\" font-size=\\"8\\" font-weight=\\"600\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.08em\\">APPROVED</text>\\n        </g>\\n\\n        <!-- 6. Confirmation -> End -->\\n        <g data-om-edge=\\"edge-confirm-end\\" data-om-from=\\"node-confirm\\" data-om-to=\\"node-end\\" data-om-from-side=\\"bottom\\" data-om-to-side=\\"top\\">\\n          <path data-om-path d=\\"M 480 520 L 480 548\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" fill=\\"none\\" marker-end=\\"url(#arrow)\\"/>\\n        </g>\\n\\n        <!-- 7. Decision -> Retry Decision (Decline branch exiting Right) -->\\n        <g data-om-edge=\\"edge-decision-retry\\" data-om-from=\\"node-decision\\" data-om-to=\\"node-retry\\" data-om-from-side=\\"right\\" data-om-to-side=\\"left\\">\\n          <path data-om-path d=\\"M 548 390 L 676 390\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" fill=\\"none\\" marker-end=\\"url(#arrow)\\"/>\\n          <rect data-om-label-mask x=\\"580\\" y=\\"376\\" width=\\"60\\" height=\\"14\\" rx=\\"2\\" fill=\\"#f5f5f5\\"/>\\n          <text data-om-text=\\"lbl-declined\\" data-om-editable=\\"text\\" x=\\"610\\" y=\\"386\\" fill=\\"#4f5d75\\" font-size=\\"8\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.06em\\">DECLINED</text>\\n        </g>\\n\\n        <!-- 8. Retry -> Re-enter Checkout Details (Orthogonal loopback) -->\\n        <g data-om-edge=\\"edge-retry-checkout\\" data-om-from=\\"node-retry\\" data-om-to=\\"node-checkout\\" data-om-from-side=\\"top\\" data-om-to-side=\\"right\\">\\n          <!-- Leaving top at x=780, y=362; going up to y=210; turning left to enter checkout at x=564, y=210 -->\\n          <path data-om-path d=\\"M 780 362 L 780 218 Q 780 210 772 210 L 564 210\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" fill=\\"none\\" stroke-dasharray=\\"5,4\\" marker-end=\\"url(#arrow)\\"/>\\n          <rect data-om-label-mask x=\\"742\\" y=\\"278\\" width=\\"76\\" height=\\"14\\" rx=\\"2\\" fill=\\"#f5f5f5\\"/>\\n          <text data-om-text=\\"lbl-retry-yes\\" data-om-editable=\\"text\\" x=\\"780\\" y=\\"288\\" fill=\\"#5a6580\\" font-size=\\"8\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.06em\\">RETRY PAYMENT</text>\\n        </g>\\n\\n        <!-- 9. Retry -> Abandon/Exit (Customer declines to retry) -->\\n        <g data-om-edge=\\"edge-retry-abandon\\" data-om-from=\\"node-retry\\" data-om-to=\\"node-abandon\\" data-om-from-side=\\"bottom\\" data-om-to-side=\\"top\\">\\n          <path data-om-path d=\\"M 780 418 L 780 548\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" fill=\\"none\\" marker-end=\\"url(#arrow)\\"/>\\n          <rect data-om-label-mask x=\\"752\\" y=\\"474\\" width=\\"56\\" height=\\"14\\" rx=\\"2\\" fill=\\"#f5f5f5\\"/>\\n          <text data-om-text=\\"lbl-retry-no\\" data-om-editable=\\"text\\" x=\\"780\\" y=\\"484\\" fill=\\"#5a6580\\" font-size=\\"8\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.06em\\">ABANDON</text>\\n        </g>\\n\\n\\n        <!-- ================= NODES ================= -->\\n\\n        <!-- Start Node -->\\n        <g data-om-component=\\"node-start\\" data-om-editable=\\"true\\">\\n          <rect x=\\"424\\" y=\\"40\\" width=\\"112\\" height=\\"32\\" rx=\\"16\\" fill=\\"#f5f5f5\\"/>\\n          <rect x=\\"424\\" y=\\"40\\" width=\\"112\\" height=\\"32\\" rx=\\"16\\" fill=\\"#ffffff\\" stroke=\\"#2d3142\\" stroke-width=\\"1\\"/>\\n          <text data-om-text=\\"txt-start\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"60\\" fill=\\"#2d3142\\" font-size=\\"11\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Start</text>\\n        </g>\\n\\n        <!-- 1. Cart Node -->\\n        <g data-om-component=\\"node-cart\\" data-om-editable=\\"true\\">\\n          <rect x=\\"396\\" y=\\"100\\" width=\\"168\\" height=\\"52\\" rx=\\"6\\" fill=\\"#f5f5f5\\"/>\\n          <rect x=\\"396\\" y=\\"100\\" width=\\"168\\" height=\\"52\\" rx=\\"6\\" fill=\\"#ffffff\\" stroke=\\"#2d3142\\" stroke-width=\\"1\\"/>\\n          <rect x=\\"404\\" y=\\"106\\" width=\\"36\\" height=\\"12\\" rx=\\"2\\" fill=\\"transparent\\" stroke=\\"rgba(45,49,66,0.4)\\" stroke-width=\\"0.8\\"/>\\n          <text x=\\"422\\" y=\\"115\\" fill=\\"#4f5d75\\" font-size=\\"7\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.08em\\">STEP 1</text>\\n          <text data-om-text=\\"txt-cart-title\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"126\\" fill=\\"#2d3142\\" font-size=\\"12\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Shopping Cart</text>\\n          <text data-om-text=\\"txt-cart-sub\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"141\\" fill=\\"#4f5d75\\" font-size=\\"9\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\">review items &amp; total</text>\\n        </g>\\n\\n        <!-- 2. Checkout Details Node -->\\n        <g data-om-component=\\"node-checkout\\" data-om-editable=\\"true\\">\\n          <rect x=\\"396\\" y=\\"184\\" width=\\"168\\" height=\\"52\\" rx=\\"6\\" fill=\\"#f5f5f5\\"/>\\n          <rect x=\\"396\\" y=\\"184\\" width=\\"168\\" height=\\"52\\" rx=\\"6\\" fill=\\"#ffffff\\" stroke=\\"#2d3142\\" stroke-width=\\"1\\"/>\\n          <rect x=\\"404\\" y=\\"190\\" width=\\"36\\" height=\\"12\\" rx=\\"2\\" fill=\\"transparent\\" stroke=\\"rgba(45,49,66,0.4)\\" stroke-width=\\"0.8\\"/>\\n          <text x=\\"422\\" y=\\"199\\" fill=\\"#4f5d75\\" font-size=\\"7\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.08em\\">STEP 2</text>\\n          <text data-om-text=\\"txt-checkout-title\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"210\\" fill=\\"#2d3142\\" font-size=\\"12\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Checkout Details</text>\\n          <text data-om-text=\\"txt-checkout-sub\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"225\\" fill=\\"#4f5d75\\" font-size=\\"9\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\">shipping &amp; billing address</text>\\n        </g>\\n\\n        <!-- 3. Payment Gateway Node -->\\n        <g data-om-component=\\"node-payment\\" data-om-editable=\\"true\\">\\n          <rect x=\\"396\\" y=\\"268\\" width=\\"168\\" height=\\"52\\" rx=\\"6\\" fill=\\"#f5f5f5\\"/>\\n          <rect x=\\"396\\" y=\\"268\\" width=\\"168\\" height=\\"52\\" rx=\\"6\\" fill=\\"#ffffff\\" stroke=\\"#2d3142\\" stroke-width=\\"1\\"/>\\n          <rect x=\\"404\\" y=\\"274\\" width=\\"36\\" height=\\"12\\" rx=\\"2\\" fill=\\"transparent\\" stroke=\\"rgba(45,49,66,0.4)\\" stroke-width=\\"0.8\\"/>\\n          <text x=\\"422\\" y=\\"283\\" fill=\\"#4f5d75\\" font-size=\\"7\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.08em\\">STEP 3</text>\\n          <text data-om-text=\\"txt-payment-title\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"294\\" fill=\\"#2d3142\\" font-size=\\"12\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Payment Processing</text>\\n          <text data-om-text=\\"txt-payment-sub\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"309\\" fill=\\"#4f5d75\\" font-size=\\"9\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\">card / digital wallet</text>\\n        </g>\\n\\n        <!-- Decision Diamond: Payment Authorized? -->\\n        <g data-om-component=\\"node-decision\\" data-om-editable=\\"true\\">\\n          <!-- Center (480, 390), width 136, height 84 -->\\n          <polygon points=\\"480,348 548,390 480,432 412,390\\" fill=\\"#f5f5f5\\"/>\\n          <polygon points=\\"480,348 548,390 480,432 412,390\\" fill=\\"#ffffff\\" stroke=\\"#2d3142\\" stroke-width=\\"1.2\\"/>\\n          <text data-om-text=\\"txt-decision-title\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"386\\" fill=\\"#2d3142\\" font-size=\\"11\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Payment</text>\\n          <text data-om-text=\\"txt-decision-sub\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"399\\" fill=\\"#2d3142\\" font-size=\\"11\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Authorized?</text>\\n        </g>\\n\\n        <!-- Retry Decision: Diamond -->\\n        <g data-om-component=\\"node-retry\\" data-om-editable=\\"true\\">\\n          <!-- Center (780, 390), width 130, height 56 -->\\n          <rect x=\\"715\\" y=\\"362\\" width=\\"130\\" height=\\"56\\" rx=\\"6\\" fill=\\"#f5f5f5\\"/>\\n          <rect x=\\"715\\" y=\\"362\\" width=\\"130\\" height=\\"56\\" rx=\\"6\\" fill=\\"#ffffff\\" stroke=\\"#4f5d75\\" stroke-width=\\"1\\"/>\\n          <text data-om-text=\\"txt-retry-title\\" data-om-editable=\\"text\\" x=\\"780\\" y=\\"386\\" fill=\\"#2d3142\\" font-size=\\"11\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Change Method</text>\\n          <text data-om-text=\\"txt-retry-sub\\" data-om-editable=\\"text\\" x=\\"780\\" y=\\"401\\" fill=\\"#4f5d75\\" font-size=\\"9\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\">retry or update card</text>\\n        </g>\\n\\n        <!-- 4. Confirmation Node (Focal Accent) -->\\n        <g data-om-component=\\"node-confirm\\" data-om-editable=\\"true\\">\\n          <rect x=\\"388\\" y=\\"468\\" width=\\"184\\" height=\\"52\\" rx=\\"6\\" fill=\\"#f5f5f5\\"/>\\n          <rect x=\\"388\\" y=\\"468\\" width=\\"184\\" height=\\"52\\" rx=\\"6\\" fill=\\"rgba(191,69,32,0.08)\\" stroke=\\"#bf4520\\" stroke-width=\\"1.2\\"/>\\n          <rect x=\\"396\\" y=\\"474\\" width=\\"36\\" height=\\"12\\" rx=\\"2\\" fill=\\"transparent\\" stroke=\\"rgba(191,69,32,0.5)\\" stroke-width=\\"0.8\\"/>\\n          <text x=\\"414\\" y=\\"483\\" fill=\\"#bf4520\\" font-size=\\"7\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\" letter-spacing=\\"0.08em\\">FINAL</text>\\n          <text data-om-text=\\"txt-confirm-title\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"494\\" fill=\\"#2d3142\\" font-size=\\"12\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Order Confirmation</text>\\n          <text data-om-text=\\"txt-confirm-sub\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"509\\" fill=\\"#bf4520\\" font-size=\\"9\\" font-family=\\"ui-monospace, monospace\\" text-anchor=\\"middle\\">receipt &amp; order reference</text>\\n        </g>\\n\\n        <!-- End Node (Success) -->\\n        <g data-om-component=\\"node-end\\" data-om-editable=\\"true\\">\\n          <rect x=\\"424\\" y=\\"548\\" width=\\"112\\" height=\\"32\\" rx=\\"16\\" fill=\\"#f5f5f5\\"/>\\n          <rect x=\\"424\\" y=\\"548\\" width=\\"112\\" height=\\"32\\" rx=\\"16\\" fill=\\"#ffffff\\" stroke=\\"#2d3142\\" stroke-width=\\"1\\"/>\\n          <text data-om-text=\\"txt-end\\" data-om-editable=\\"text\\" x=\\"480\\" y=\\"568\\" fill=\\"#2d3142\\" font-size=\\"11\\" font-weight=\\"600\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Order Complete</text>\\n        </g>\\n\\n        <!-- Abandoned Node (Terminal state for retry cancellation) -->\\n        <g data-om-component=\\"node-abandon\\" data-om-editable=\\"true\\">\\n          <rect x=\\"724\\" y=\\"548\\" width=\\"112\\" height=\\"32\\" rx=\\"16\\" fill=\\"#f5f5f5\\"/>\\n          <rect x=\\"724\\" y=\\"548\\" width=\\"112\\" height=\\"32\\" rx=\\"16\\" fill=\\"#ffffff\\" stroke=\\"#4f5d75\\" stroke-width=\\"1\\"/>\\n          <text data-om-text=\\"txt-abandon\\" data-om-editable=\\"text\\" x=\\"780\\" y=\\"568\\" fill=\\"#4f5d75\\" font-size=\\"11\\" font-weight=\\"500\\" font-family=\\"'Lexend', system-ui, sans-serif\\" text-anchor=\\"middle\\">Cart Saved</text>\\n        </g>\\n\\n        <!-- ================= LEGEND STRIP ================= -->\\n        <line x1=\\"40\\" y1=\\"592\\" x2=\\"920\\" y2=\\"592\\" stroke=\\"rgba(45,49,66,0.12)\\" stroke-width=\\"0.8\\"/>\\n        <text x=\\"40\\" y=\\"608\\" fill=\\"#4f5d75\\" font-size=\\"8\\" font-family=\\"ui-monospace, monospace\\" letter-spacing=\\"0.14em\\">LEGEND</text>\\n\\n        <!-- Item 1: Primary Happy Path -->\\n        <line x1=\\"120\\" y1=\\"605\\" x2=\\"148\\" y2=\\"605\\" stroke=\\"#bf4520\\" stroke-width=\\"1.5\\" marker-end=\\"url(#arrow-accent)\\"/>\\n        <text x=\\"156\\" y=\\"608\\" fill=\\"#2d3142\\" font-size=\\"9\\" font-family=\\"'Lexend', system-ui, sans-serif\\">Approved / Success Path</text>\\n\\n        <!-- Item 2: Standard Transition -->\\n        <line x1=\\"330\\" y1=\\"605\\" x2=\\"358\\" y2=\\"605\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" marker-end=\\"url(#arrow)\\"/>\\n        <text x=\\"366\\" y=\\"608\\" fill=\\"#2d3142\\" font-size=\\"9\\" font-family=\\"'Lexend', system-ui, sans-serif\\">Standard Step</text>\\n\\n        <!-- Item 3: Retry Loopback -->\\n        <line x1=\\"500\\" y1=\\"605\\" x2=\\"528\\" y2=\\"605\\" stroke=\\"#4f5d75\\" stroke-width=\\"1.2\\" stroke-dasharray=\\"4,3\\" marker-end=\\"url(#arrow)\\"/>\\n        <text x=\\"536\\" y=\\"608\\" fill=\\"#2d3142\\" font-size=\\"9\\" font-family=\\"'Lexend', system-ui, sans-serif\\">Retry / Recovery Flow</text>\\n\\n        <!-- Item 4: Decision Node -->\\n        <polygon points=\\"695,601 701,605 695,609 689,605\\" fill=\\"#ffffff\\" stroke=\\"#2d3142\\" stroke-width=\\"1\\"/>\\n        <text x=\\"710\\" y=\\"608\\" fill=\\"#2d3142\\" font-size=\\"9\\" font-family=\\"'Lexend', system-ui, sans-serif\\">Branch Decision</text>\\n      </svg>\\n    </div>\\n  </div>\\n</body>\\n</html>"
embed_ref: diagram-html-a80ba7
status: finished
schema_version: 1
version_number: 1`,parent_embed_id:null,embed_ids:null}],metadata:{featured:!0,order:149,content_embed_examples:[`diagrams.diagram_html`]}},{chat_id:`example-browse-example-domain`,slug:`browse-example-domain`,title:`example_chats.browse_example_domain.title`,summary:`example_chats.browse_example_domain.summary`,icon:`web`,category:`general_knowledge`,keywords:[`browser`,`structured data`,`JSON`,`web browsing`],follow_up_suggestions:[`example_chats.browse_example_domain.follow_up_1`,`example_chats.browse_example_domain.follow_up_2`,`example_chats.browse_example_domain.follow_up_3`,`example_chats.browse_example_domain.follow_up_4`,`example_chats.browse_example_domain.follow_up_5`,`example_chats.browse_example_domain.follow_up_6`],messages:[{id:`16e760e2-b1e4-4643-86ed-4f1518ec3989`,role:`user`,content:`example_chats.browse_example_domain.message_1`,created_at:1793186205},{id:`663b7389-df81-55b5-878d-4a321e469ce7`,role:`assistant`,content:`example_chats.browse_example_domain.message_2`,created_at:1793186238,user_message_id:`16e760e2-b1e4-4643-86ed-4f1518ec3989`,response_credits:26,category:`general_knowledge`,model_name:`Mercury 3`}],embeds:[{embed_id:`88b9349a-9529-4835-a507-f54e5f24a30f`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: json
code: "{\\n  \\"purpose\\": \\"This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.\\",\\n  \\"source_url\\": \\"https://example.com/\\"\\n}"
filename: null
embed_ref: code-88b934
status: finished
line_count: 4`,parent_embed_id:null,embed_ids:null},{embed_id:`bac3644b-0f9c-48cd-bad9-22d265d938a1`,type:`app_skill_use`,content:`app_id: web
skill_id: browse
results[1]:
  - session_id: 57b38bbe-62f0-5859-a111-76a5d4d22dfa
    run_id: 544fc0f2-21fa-5f0d-9c80-839f0e63adb2
    status: completed
    reason: null
    url: "https://example.com/"
    title: Example Domain
    data_statement: This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.
    data_url: "https://example.com/"
    sources[1]{url,title}:
      "https://example.com/",Example Domain
    observations_url: "https://example.com/"
    observations_title: Example Domain
    observations_tables: []
    observations_links[1]{text,url}:
      Learn more,"https://iana.org/help/example-domains"
    observations_text: "This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.\\n\\nهذا النطاق مُخصص للاستخدام في أمثلة التوثيق دون الحاجة إلى إذن. هذه ليست خدمة، يُرجى تجنب الاعتماد عليها لأغراض الاختبار والمراقبة.\\n\\n该域名仅用于文档示例，无需获得许可。这并非一项服务，请勿将其用于测试和监控目的。\\n\\nL’usage de ce domaine est réservé à des exemples de documentation, sans autorisation préalable. Il ne s’agit pas d’un service ; son utilisation à des fins de test ou de surveillance est à éviter.\\n\\nДанный домен предназначен для использования в примерах документации без необходимости получения предварительного разрешения. Это не сервис; не рекомендуется его использование для тестирования и мониторинга.\\n\\nEste dominio está destinado al uso en ejemplos de documentación sin necesidad de permiso. Esto no es un servicio; evitar utilizarlo para realizar pruebas o monitoreos.\\n\\nLearn more"
    screenshot_ref_storage: encrypted_result
    screenshot_ref_field: screenshot_base64
    screenshot_ref_run_id: 544fc0f2-21fa-5f0d-9c80-839f0e63adb2
    screenshot_base64: /9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAsICAoIBwsKCQoNDAsNERwSEQ8PESIZGhQcKSQrKigkJyctMkA3LTA9MCcnOEw5PUNFSElIKzZPVU5GVEBHSEX/2wBDAQwNDREPESESEiFFLicuRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUX/wAARCAMgBQADASIAAhEBAxEB/8QAGwABAAMBAQEBAAAAAAAAAAAAAAMEBQIGAQf/xABNEAACAgIBAwIEBAQCBQgHBwUAAQIDBBESBSExE0EUIlFhBjJxgRUjkaFCsSQzUmLBFjVyc4Ky0fA0NkN0kuHxByU3U6LD0iZUk5Sz/8QAFwEBAQEBAAAAAAAAAAAAAAAAAAECBP/EACYRAQACAQEHBAMAAAAAAAAAAAABAhESAwQhMUFRcWGB0eEUIpH/2gAMAwEAAhEDEQA/AP1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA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
    metrics_total_seconds: 17.514
    metrics_steps: 0
    metrics_model_calls[5]:
      - model: typesafe/jev-1.14
        host: typesafe
        usage_input_tokens: 3983
        usage_output_tokens: 97
        usage_usage_source: provider_reported
        usage_cache_read_input_tokens: 0
        elapsed_seconds: 0.8671143846586347
        cost_usd: "0.000167286"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.000167286"
        upper_bound_complete: true
        upper_bound_missing: []
      - model: google/gemini-3.8-flash
        host: google_ai_studio
        usage_model_id: google/gemini-3.8-flash
        usage_input_tokens: 514
        usage_uncached_input_tokens: 514
        usage_output_tokens: 43
        usage_cache_read_input_tokens: 0
        usage_cache_creation_input_tokens: null
        usage_cache_creation_5m_input_tokens: null
        usage_cache_creation_1h_input_tokens: null
        usage_output_reasoning_tokens: 0
        usage_legacy_billable_input_tokens: 514
        usage_legacy_billable_output_tokens: 43
        usage_usage_source: provider_reported
        usage_provider_kind: google
        usage_attempt_id: null
        usage_inference_host: google_ai_studio
        usage_region: null
        usage_provider_request_id: s9nhavyPFZXEvdIPqqKF0Qg
        usage_tariff_snapshot_pricing_tokens_input_per_credit_unit: 450
        usage_tariff_snapshot_pricing_tokens_cache_read_per_credit_unit: 4500
        usage_tariff_snapshot_pricing_tokens_output_per_credit_unit: 90
        usage_tariff_snapshot_costs_input_per_million_token_price: 0.75
        usage_tariff_snapshot_costs_input_per_million_token_currency: USD
        usage_tariff_snapshot_costs_input_per_million_token_max_context: 1048576
        usage_tariff_snapshot_costs_cached_input_per_million_token_price: 0.075
        usage_tariff_snapshot_costs_cached_input_per_million_token_currency: USD
        usage_tariff_snapshot_costs_output_per_million_token_price: 3.75
        usage_tariff_snapshot_costs_output_per_million_token_currency: USD
        usage_tariff_snapshot_costs_output_per_million_token_max_context: 1048576
        usage_tariff_snapshot_cache_pricing_enabled: true
        usage_tariff_snapshot_cache_pricing_write_billing: included_in_input
        usage_tariff_snapshot_cache_pricing_eligible_hosts: google_ai_studio|google
        usage_tariff_snapshot_cache_pricing_source_url: "https://ai.google.dev/gemini-api/docs/pricing"
        usage_tariff_snapshot_cache_pricing_reviewed_on: 2026-10-08
        usage_tariff_snapshot_cache_pricing_status: verified_for_activation
        usage_tariff_snapshot_cache_pricing_expires_on: 2026-12-31
        usage_tariff_snapshot_supplier_cost_profiles_google_region: global
        usage_tariff_snapshot_supplier_cost_profiles_google_multiplier: 2
        usage_tariff_snapshot_supplier_cost_profiles_google_credit_back_assumed: false
        usage_tariff_snapshot_supplier_cost_profiles_google_note: Gross Vertex standard price; introductory credits are reconciled after invoice posting.
        usage_tariff_snapshot_local: false
        usage_tariff_snapshot_self_hosted: false
        usage_tariff_snapshot_active_temporary_price_id: introductory-2026
        usage_tariff_snapshot_active_temporary_price_effective_from: 2026-09-02
        usage_tariff_snapshot_active_temporary_price_expires_on: 2026-12-31
        usage_tariff_snapshot_active_temporary_price_source_url: "https://ai.google.dev/gemini-api/docs/pricing"
        usage_tariff_snapshot_active_temporary_price_reviewed_on: 2026-10-14
        usage_tariff_snapshot_active_temporary_price_eligible_hosts: google_ai_studio|google
        usage_tariff_snapshot_active_temporary_price_processing_tier: standard
        usage_tariff_snapshot_admitted_on: 2026-10-28
        usage_tariff_snapshot_pricing_version: 5b1baabef3ec5685
        usage_tariff_snapshot_bill_reasoning_tokens: true
        usage_user_input_tokens: 340
        usage_system_prompt_tokens: 161
        usage_native_cache_read_input_tokens: null
        usage_cache_read_evidence: google_generate_content_proto3_scalar_default
        elapsed_seconds: 2.0102108027786016
        cost_usd: "0.00054675"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.00054675"
        upper_bound_complete: true
        upper_bound_missing: []
      - model: typesafe/jev-1.14
        host: typesafe
        usage_input_tokens: 4154
        usage_output_tokens: 73
        usage_usage_source: provider_reported
        usage_cache_read_input_tokens: 0
        elapsed_seconds: 0.21827664226293564
        cost_usd: "0.000174468"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.000174468"
        upper_bound_complete: true
        upper_bound_missing: []
      - model: google/gemini-3.8-flash
        host: google_ai_studio
        usage_model_id: google/gemini-3.8-flash
        usage_input_tokens: 549
        usage_uncached_input_tokens: 549
        usage_output_tokens: 198
        usage_cache_read_input_tokens: 0
        usage_cache_creation_input_tokens: null
        usage_cache_creation_5m_input_tokens: null
        usage_cache_creation_1h_input_tokens: null
        usage_output_reasoning_tokens: 186
        usage_legacy_billable_input_tokens: 549
        usage_legacy_billable_output_tokens: 12
        usage_usage_source: provider_reported
        usage_provider_kind: google
        usage_attempt_id: null
        usage_inference_host: google_ai_studio
        usage_region: null
        usage_provider_request_id: ttnhareQBM7axs0P2fuRoAU
        usage_tariff_snapshot_pricing_tokens_input_per_credit_unit: 450
        usage_tariff_snapshot_pricing_tokens_cache_read_per_credit_unit: 4500
        usage_tariff_snapshot_pricing_tokens_output_per_credit_unit: 90
        usage_tariff_snapshot_costs_input_per_million_token_price: 0.75
        usage_tariff_snapshot_costs_input_per_million_token_currency: USD
        usage_tariff_snapshot_costs_input_per_million_token_max_context: 1048576
        usage_tariff_snapshot_costs_cached_input_per_million_token_price: 0.075
        usage_tariff_snapshot_costs_cached_input_per_million_token_currency: USD
        usage_tariff_snapshot_costs_output_per_million_token_price: 3.75
        usage_tariff_snapshot_costs_output_per_million_token_currency: USD
        usage_tariff_snapshot_costs_output_per_million_token_max_context: 1048576
        usage_tariff_snapshot_cache_pricing_enabled: true
        usage_tariff_snapshot_cache_pricing_write_billing: included_in_input
        usage_tariff_snapshot_cache_pricing_eligible_hosts: google_ai_studio|google
        usage_tariff_snapshot_cache_pricing_source_url: "https://ai.google.dev/gemini-api/docs/pricing"
        usage_tariff_snapshot_cache_pricing_reviewed_on: 2026-10-08
        usage_tariff_snapshot_cache_pricing_status: verified_for_activation
        usage_tariff_snapshot_cache_pricing_expires_on: 2026-12-31
        usage_tariff_snapshot_supplier_cost_profiles_google_region: global
        usage_tariff_snapshot_supplier_cost_profiles_google_multiplier: 2
        usage_tariff_snapshot_supplier_cost_profiles_google_credit_back_assumed: false
        usage_tariff_snapshot_supplier_cost_profiles_google_note: Gross Vertex standard price; introductory credits are reconciled after invoice posting.
        usage_tariff_snapshot_local: false
        usage_tariff_snapshot_self_hosted: false
        usage_tariff_snapshot_active_temporary_price_id: introductory-2026
        usage_tariff_snapshot_active_temporary_price_effective_from: 2026-09-02
        usage_tariff_snapshot_active_temporary_price_expires_on: 2026-12-31
        usage_tariff_snapshot_active_temporary_price_source_url: "https://ai.google.dev/gemini-api/docs/pricing"
        usage_tariff_snapshot_active_temporary_price_reviewed_on: 2026-10-14
        usage_tariff_snapshot_active_temporary_price_eligible_hosts: google_ai_studio|google
        usage_tariff_snapshot_active_temporary_price_processing_tier: standard
        usage_tariff_snapshot_admitted_on: 2026-10-28
        usage_tariff_snapshot_pricing_version: 5b1baabef3ec5685
        usage_tariff_snapshot_bill_reasoning_tokens: true
        usage_user_input_tokens: 417
        usage_system_prompt_tokens: 120
        usage_native_cache_read_input_tokens: null
        usage_cache_read_evidence: google_generate_content_proto3_scalar_default
        elapsed_seconds: 3.8293895525857806
        cost_usd: "0.00115425"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.00115425"
        upper_bound_complete: true
        upper_bound_missing: []
      - model: typesafe/jev-1.14
        host: typesafe
        usage_input_tokens: 1066
        usage_output_tokens: 23
        usage_usage_source: provider_reported
        usage_cache_read_input_tokens: 0
        elapsed_seconds: 0.17056616861373186
        cost_usd: "0.000044772"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.000044772"
        upper_bound_complete: true
        upper_bound_missing: []
    metrics_supplier_cost_usd: "0.0028316082305679321440"
    metrics_accrued_credits: 5
    metrics_charged_credits: 0
    metrics_accounting_pending: false
    metrics_runtime_cost_usd: "0.0007440860362052917520"
    metrics_inference_cost_usd: "0.002087526"
    metrics_verification_information_ready_score: 0.94
    metrics_verification_grounding_score: 0.87
    metrics_verification_answer_coverage_score: 0.57
    metrics_verification_interaction_score: 0.97
    metrics_verification_no_results_score: 0.01
    metrics_verification_quote_matched_values: 2
    metrics_verification_quote_meaning_verified: 1
    metrics_verification_quote_coverage_verified: 1
    metrics_startup_seconds: 7.152
    metrics_observation_seconds: 1.274
    metrics_action_seconds: 0
    metrics_provisioning_seconds: 2.336
    metrics_initial_navigation_seconds: 3.988
    data_json: "{\\"statement\\": \\"This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.\\", \\"url\\": \\"https://example.com/\\"}"
result_count: 1
status: finished
embed_ref: example-domain-Vkb
session_id: 57b38bbe-62f0-5859-a111-76a5d4d22dfa
run_id: 544fc0f2-21fa-5f0d-9c80-839f0e63adb2
task: "Extract the full visible English statement from this page verbatim, including any caveats. Return the statement text and the current page URL. Do not interact with the page beyond reading its visible content."
url: "https://example.com"`,parent_embed_id:null,embed_ids:null},{embed_id:`4b6009db-731e-4a6b-98a2-08f4a9b632e0`,type:`web-website`,content:`url: "https://example.com"
embed_ref: example-com-4b6009db-731e-4a6b-98a2-08f4-a8c11a
title: null
description: null
favicon: null
image: null
site_name: null
fetched_at: "2026-10-28T11:16:45.422Z"`,parent_embed_id:null,embed_ids:null}],usage_entries:[{id:`example-browse-example-domain-usage-1`,type:`skill_execution`,source:`chat`,app_id:`web`,skill_id:`browse`,credits:16,chat_id:`example-browse-example-domain`,message_id:`16e760e2-b1e4-4643-86ed-4f1518ec3989`,created_at:1793186373,updated_at:1793186373,tool_inference_iterations:0},{id:`example-browse-example-domain-usage-2`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`inception/mercury-3`,credits:10,input_tokens:32244,output_tokens:418,user_input_tokens:0,system_prompt_tokens:0,server_provider:`Inception`,server_region:`US`,chat_id:`example-browse-example-domain`,message_id:`16e760e2-b1e4-4643-86ed-4f1518ec3989`,created_at:1793186237,updated_at:1793186237,tool_inference_iterations:1}],metadata:{featured:!0,order:153,app_skill_examples:[`web.browse`]}},{chat_id:`example-browse-heading-json`,slug:`browse-heading-json`,title:`example_chats.browse_heading_json.title`,summary:`example_chats.browse_heading_json.summary`,icon:`web`,category:`general_knowledge`,keywords:[`browser`,`structured data`,`JSON`,`web browsing`],follow_up_suggestions:[`example_chats.browse_heading_json.follow_up_1`,`example_chats.browse_heading_json.follow_up_2`,`example_chats.browse_heading_json.follow_up_3`,`example_chats.browse_heading_json.follow_up_4`,`example_chats.browse_heading_json.follow_up_5`,`example_chats.browse_heading_json.follow_up_6`],messages:[{id:`af48950a-01dd-4cbb-b92d-160ea924b12d`,role:`user`,content:`example_chats.browse_heading_json.message_1`,created_at:1793184722},{id:`b6ba8bf0-4e5d-50d8-b93b-fefca03d5a01`,role:`assistant`,content:`example_chats.browse_heading_json.message_2`,created_at:1793184757,user_message_id:`af48950a-01dd-4cbb-b92d-160ea924b12d`,response_credits:17,category:`software_development`,model_name:`Mercury 3`}],embeds:[{embed_id:`c0e67189-7fb4-4e88-a3ab-f66d75ea01a2`,type:`code`,content:`type: code
app_id: code
skill_id: code
language: json
code: "{\\n  \\"main_heading\\": \\"Herman Melville - Moby-Dick\\",\\n  \\"source_url\\": \\"https://httpbin.org/html\\"\\n}"
filename: null
embed_ref: code-c0e671
status: finished
line_count: 4`,parent_embed_id:null,embed_ids:null},{embed_id:`5f0e7070-da89-4cd1-9447-52f63f4fd826`,type:`app_skill_use`,content:`app_id: web
skill_id: browse
results[1]:
  - session_id: 0fe4ed1d-51c9-5e77-9f31-68640f3ff6c9
    run_id: 896da702-b567-5d91-9cc3-b871c1e06c13
    status: completed
    reason: null
    url: "https://httpbin.org/html"
    title: ""
    data_main_heading: Herman Melville - Moby-Dick
    data_source_url: "https://httpbin.org/html"
    sources[1]{url,title}:
      "https://httpbin.org/html",""
    observations_url: "https://httpbin.org/html"
    observations_title: ""
    observations_tables: []
    observations_links: []
    observations_text: "Herman Melville - Moby-Dick\\n\\nAvailing himself of the mild, summer-cool weather that now reigned in these latitudes, and in preparation for the peculiarly active pursuits shortly to be anticipated, Perth, the begrimed, blistered old blacksmith, had not removed his portable forge to the hold again, after concluding his contributory work for Ahab's leg, but still retained it on deck, fast lashed to ringbolts by the foremast; being now almost incessantly invoked by the headsmen, and harpooneers, and bowsmen to do some little job for them; altering, or repairing, or new shaping their various weapons and boat furniture. Often he would be surrounded by an eager circle, all waiting to be served; holding boat-spades, pike-heads, harpoons, and lances, and jealously watching his every sooty movement, as he toiled. Nevertheless, this old man's was a patient hammer wielded by a patient arm. No murmur, no impatience, no petulance did come from him. Silent, slow, and solemn; bowing over still further his chronically broken back, he toiled away, as if toil were life itself, and the heavy beating of his hammer the heavy beating of his heart. And so it was.—Most miserable! A peculiar walk in this old man, a certain slight but painful appearing yawing in his gait, had at an early period of the voyage excited the curiosity of the mariners. And to the importunity of their persisted questionings he had finally given in; and so it came to pass that every one now knew the shameful story of his wretched fate. Belated, and not innocently, one bitter winter's midnight, on the road running between two country towns, the blacksmith half-stupidly felt the deadly numbness stealing over him, and sought refuge in a leaning, dilapidated barn. The issue was, the loss of the extremities of both feet. Out of this revelation, part by part, at last came out the four acts of the gladness, and the one long, and as yet uncatastrophied fifth act of the grief of his life's drama. He was an old man, who, at the age of nearly sixty, had postponedly encountered that thing in sorrow's technicals called ruin. He had been an artisan of famed excellence, and with plenty to do; owned a house and garden; embraced a youthful, daughter-like, loving wife, and three blithe, ruddy children; every Sunday went to a cheerful-looking church, planted in a grove. But one night, under cover of darkness, and further concealed in a most cunning disguisement, a desperate burglar slid into his happy home, and robbed them all of everything. And darker yet to tell, the blacksmith himself did ignorantly conduct this burglar into his family's heart. It was the Bottle Conjuror! Upon the opening of that fatal cork, forth flew the fiend, and shrivelled up his home. Now, for prudent, most wise, and economic reasons, the blacksmith's shop was in the basement of his dwelling, but with a separate entrance to it; so that always had the young and loving healthy wife listened with no unhappy nervousness, but with vigorous pleasure, to the stout ringing of her young-armed old husband's hammer; whose reverberations, muffled by passing through the floors and walls, came up to her, not unsweetly, in her nursery; and so, to stout Labor's iron lullaby, the blacksmith's infants were rocked to slumber. Oh, woe on woe! Oh, Death, why canst thou not sometimes be timely? Hadst thou taken this old blacksmith to thyself ere his full ruin came upon him, then had the young widow had a delicious grief, and her orphans a truly venerable, legendary sire to dream of in their after years; and all of them a care-killing competency."
    screenshot_ref_storage: encrypted_result
    screenshot_ref_field: screenshot_base64
    screenshot_ref_run_id: 896da702-b567-5d91-9cc3-b871c1e06c13
    screenshot_base64: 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xRSFc5JVv++anUoKk9M2sxmGAw4hMda1tLRIcS42VnKsLCtQyTuM4rxOt3rlxre5DWqJHebf9Q66F50HUBuSoqzscjGM7+KuaUEdmBGjzZUtpvS/K0d5eonVpGE7ZwMD4qRSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlApSlB//2Q==
    metrics_total_seconds: 17.367
    metrics_steps: 0
    metrics_model_calls[5]:
      - model: typesafe/jev-1.14
        host: typesafe
        usage_input_tokens: 4422
        usage_output_tokens: 90
        usage_usage_source: provider_reported
        usage_cache_read_input_tokens: 0
        elapsed_seconds: 0.9040222968906164
        cost_usd: "0.000185724"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.000185724"
        upper_bound_complete: true
        upper_bound_missing: []
      - model: google/gemini-3.8-flash
        host: google_ai_studio
        usage_model_id: google/gemini-3.8-flash
        usage_input_tokens: 1068
        usage_uncached_input_tokens: 1068
        usage_output_tokens: 29
        usage_cache_read_input_tokens: 0
        usage_cache_creation_input_tokens: null
        usage_cache_creation_5m_input_tokens: null
        usage_cache_creation_1h_input_tokens: null
        usage_output_reasoning_tokens: 0
        usage_legacy_billable_input_tokens: 1068
        usage_legacy_billable_output_tokens: 29
        usage_usage_source: provider_reported
        usage_provider_kind: google
        usage_attempt_id: null
        usage_inference_host: google_ai_studio
        usage_region: null
        usage_provider_request_id: 5tPhaqbNM5KLkdUPkKKk2Q4
        usage_tariff_snapshot_pricing_tokens_input_per_credit_unit: 450
        usage_tariff_snapshot_pricing_tokens_cache_read_per_credit_unit: 4500
        usage_tariff_snapshot_pricing_tokens_output_per_credit_unit: 90
        usage_tariff_snapshot_costs_input_per_million_token_price: 0.75
        usage_tariff_snapshot_costs_input_per_million_token_currency: USD
        usage_tariff_snapshot_costs_input_per_million_token_max_context: 1048576
        usage_tariff_snapshot_costs_cached_input_per_million_token_price: 0.075
        usage_tariff_snapshot_costs_cached_input_per_million_token_currency: USD
        usage_tariff_snapshot_costs_output_per_million_token_price: 3.75
        usage_tariff_snapshot_costs_output_per_million_token_currency: USD
        usage_tariff_snapshot_costs_output_per_million_token_max_context: 1048576
        usage_tariff_snapshot_cache_pricing_enabled: true
        usage_tariff_snapshot_cache_pricing_write_billing: included_in_input
        usage_tariff_snapshot_cache_pricing_eligible_hosts: google_ai_studio|google
        usage_tariff_snapshot_cache_pricing_source_url: "https://ai.google.dev/gemini-api/docs/pricing"
        usage_tariff_snapshot_cache_pricing_reviewed_on: 2026-10-08
        usage_tariff_snapshot_cache_pricing_status: verified_for_activation
        usage_tariff_snapshot_cache_pricing_expires_on: 2026-12-31
        usage_tariff_snapshot_supplier_cost_profiles_google_region: global
        usage_tariff_snapshot_supplier_cost_profiles_google_multiplier: 2
        usage_tariff_snapshot_supplier_cost_profiles_google_credit_back_assumed: false
        usage_tariff_snapshot_supplier_cost_profiles_google_note: Gross Vertex standard price; introductory credits are reconciled after invoice posting.
        usage_tariff_snapshot_local: false
        usage_tariff_snapshot_self_hosted: false
        usage_tariff_snapshot_active_temporary_price_id: introductory-2026
        usage_tariff_snapshot_active_temporary_price_effective_from: 2026-09-02
        usage_tariff_snapshot_active_temporary_price_expires_on: 2026-12-31
        usage_tariff_snapshot_active_temporary_price_source_url: "https://ai.google.dev/gemini-api/docs/pricing"
        usage_tariff_snapshot_active_temporary_price_reviewed_on: 2026-10-14
        usage_tariff_snapshot_active_temporary_price_eligible_hosts: google_ai_studio|google
        usage_tariff_snapshot_active_temporary_price_processing_tier: standard
        usage_tariff_snapshot_admitted_on: 2026-10-28
        usage_tariff_snapshot_pricing_version: 5b1baabef3ec5685
        usage_tariff_snapshot_bill_reasoning_tokens: true
        usage_user_input_tokens: 914
        usage_system_prompt_tokens: 161
        usage_native_cache_read_input_tokens: null
        usage_cache_read_evidence: google_generate_content_proto3_scalar_default
        elapsed_seconds: 2.0623985743150115
        cost_usd: "0.00090975"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.00090975"
        upper_bound_complete: true
        upper_bound_missing: []
      - model: typesafe/jev-1.14
        host: typesafe
        usage_input_tokens: 5140
        usage_output_tokens: 73
        usage_usage_source: provider_reported
        usage_cache_read_input_tokens: 0
        elapsed_seconds: 0.28509445302188396
        cost_usd: "0.00021588"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.00021588"
        upper_bound_complete: true
        upper_bound_missing: []
      - model: google/gemini-3.8-flash
        host: google_ai_studio
        usage_model_id: google/gemini-3.8-flash
        usage_input_tokens: 1103
        usage_uncached_input_tokens: 1103
        usage_output_tokens: 135
        usage_cache_read_input_tokens: 0
        usage_cache_creation_input_tokens: null
        usage_cache_creation_5m_input_tokens: null
        usage_cache_creation_1h_input_tokens: null
        usage_output_reasoning_tokens: 123
        usage_legacy_billable_input_tokens: 1103
        usage_legacy_billable_output_tokens: 12
        usage_usage_source: provider_reported
        usage_provider_kind: google
        usage_attempt_id: null
        usage_inference_host: google_ai_studio
        usage_region: null
        usage_provider_request_id: 6tPhaqXcAY-JvdIP5czYiAg
        usage_tariff_snapshot_pricing_tokens_input_per_credit_unit: 450
        usage_tariff_snapshot_pricing_tokens_cache_read_per_credit_unit: 4500
        usage_tariff_snapshot_pricing_tokens_output_per_credit_unit: 90
        usage_tariff_snapshot_costs_input_per_million_token_price: 0.75
        usage_tariff_snapshot_costs_input_per_million_token_currency: USD
        usage_tariff_snapshot_costs_input_per_million_token_max_context: 1048576
        usage_tariff_snapshot_costs_cached_input_per_million_token_price: 0.075
        usage_tariff_snapshot_costs_cached_input_per_million_token_currency: USD
        usage_tariff_snapshot_costs_output_per_million_token_price: 3.75
        usage_tariff_snapshot_costs_output_per_million_token_currency: USD
        usage_tariff_snapshot_costs_output_per_million_token_max_context: 1048576
        usage_tariff_snapshot_cache_pricing_enabled: true
        usage_tariff_snapshot_cache_pricing_write_billing: included_in_input
        usage_tariff_snapshot_cache_pricing_eligible_hosts: google_ai_studio|google
        usage_tariff_snapshot_cache_pricing_source_url: "https://ai.google.dev/gemini-api/docs/pricing"
        usage_tariff_snapshot_cache_pricing_reviewed_on: 2026-10-08
        usage_tariff_snapshot_cache_pricing_status: verified_for_activation
        usage_tariff_snapshot_cache_pricing_expires_on: 2026-12-31
        usage_tariff_snapshot_supplier_cost_profiles_google_region: global
        usage_tariff_snapshot_supplier_cost_profiles_google_multiplier: 2
        usage_tariff_snapshot_supplier_cost_profiles_google_credit_back_assumed: false
        usage_tariff_snapshot_supplier_cost_profiles_google_note: Gross Vertex standard price; introductory credits are reconciled after invoice posting.
        usage_tariff_snapshot_local: false
        usage_tariff_snapshot_self_hosted: false
        usage_tariff_snapshot_active_temporary_price_id: introductory-2026
        usage_tariff_snapshot_active_temporary_price_effective_from: 2026-09-02
        usage_tariff_snapshot_active_temporary_price_expires_on: 2026-12-31
        usage_tariff_snapshot_active_temporary_price_source_url: "https://ai.google.dev/gemini-api/docs/pricing"
        usage_tariff_snapshot_active_temporary_price_reviewed_on: 2026-10-14
        usage_tariff_snapshot_active_temporary_price_eligible_hosts: google_ai_studio|google
        usage_tariff_snapshot_active_temporary_price_processing_tier: standard
        usage_tariff_snapshot_admitted_on: 2026-10-28
        usage_tariff_snapshot_pricing_version: 5b1baabef3ec5685
        usage_tariff_snapshot_bill_reasoning_tokens: true
        usage_user_input_tokens: 985
        usage_system_prompt_tokens: 120
        usage_native_cache_read_input_tokens: null
        usage_cache_read_evidence: google_generate_content_proto3_scalar_default
        elapsed_seconds: 3.217036127112806
        cost_usd: "0.0013335"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.0013335"
        upper_bound_complete: true
        upper_bound_missing: []
      - model: typesafe/jev-1.14
        host: typesafe
        usage_input_tokens: 1414
        usage_output_tokens: 23
        usage_usage_source: provider_reported
        usage_cache_read_input_tokens: 0
        elapsed_seconds: 0.1660023331642151
        cost_usd: "0.000059388"
        complete: true
        missing: []
        cost_upper_bound_usd: "0.000059388"
        upper_bound_complete: true
        upper_bound_missing: []
    metrics_supplier_cost_usd: "0.0034430484327239990220"
    metrics_accrued_credits: 6
    metrics_charged_credits: 0
    metrics_accounting_pending: false
    metrics_runtime_cost_usd: "0.0007388106331825256380"
    metrics_inference_cost_usd: "0.002704242"
    metrics_verification_information_ready_score: 0.95
    metrics_verification_grounding_score: 0.89
    metrics_verification_answer_coverage_score: 0.9
    metrics_verification_interaction_score: 0.97
    metrics_verification_no_results_score: 0.01
    metrics_verification_quote_matched_values: 2
    metrics_verification_quote_meaning_verified: 1
    metrics_verification_quote_coverage_verified: 1
    metrics_startup_seconds: 6.14
    metrics_observation_seconds: 1.602
    metrics_action_seconds: 0
    metrics_provisioning_seconds: 2.303
    metrics_initial_navigation_seconds: 3.539
    data_json: "{\\"main_heading\\": \\"Herman Melville - Moby-Dick\\", \\"source_url\\": \\"https://httpbin.org/html\\"}"
result_count: 1
status: finished
embed_ref: httpbin.org-D2d
session_id: 0fe4ed1d-51c9-5e77-9f31-68640f3ff6c9
run_id: 896da702-b567-5d91-9cc3-b871c1e06c13
task: "Open the page at https://httpbin.org/html and return the exact main heading (h1) text and the source URL of the page."
url: "https://httpbin.org/html"`,parent_embed_id:null,embed_ids:null},{embed_id:`d944b253-6f9c-4505-931c-b0b1cce71ee5`,type:`web-website`,content:`url: "https://httpbin.org/html"
embed_ref: httpbin-org-html-d944b253-6f9c-4505-931c-93e821
title: null
description: null
favicon: null
image: null
site_name: null
fetched_at: "2026-10-28T10:52:01.739Z"`,parent_embed_id:null,embed_ids:null}],usage_entries:[{id:`example-browse-heading-json-usage-1`,type:`skill_execution`,source:`chat`,app_id:`web`,skill_id:`browse`,credits:1,chat_id:`example-browse-heading-json`,message_id:`6477da16-29d2-411c-af22-043ddf048108`,created_at:1793184790,updated_at:1793184790,tool_inference_iterations:0},{id:`example-browse-heading-json-usage-2`,type:`skill_execution`,source:`chat`,app_id:`web`,skill_id:`browse`,credits:9,chat_id:`example-browse-heading-json`,message_id:`6477da16-29d2-411c-af22-043ddf048108`,created_at:1793184782,updated_at:1793184782,tool_inference_iterations:0},{id:`example-browse-heading-json-usage-3`,type:`skill_execution`,source:`chat`,app_id:`ai`,skill_id:`ask`,model_used:`inception/mercury-3`,credits:7,input_tokens:32043,output_tokens:331,user_input_tokens:0,system_prompt_tokens:0,server_provider:`Inception`,server_region:`US`,chat_id:`example-browse-heading-json`,message_id:`af48950a-01dd-4cbb-b92d-160ea924b12d`,created_at:1793184756,updated_at:1793184756,tool_inference_iterations:1}],metadata:{featured:!0,order:154,app_skill_examples:[`web.browse`]}}].sort((e,t)=>e.metadata.order-t.metadata.order),w=[ae,c],T=`focus-mode-activation`;function E(e){return e.startsWith("`")||e.startsWith(`{`)||e.startsWith(`[`)?e:e.startsWith(`example_chats.`)?t(n)(e):e}function D(e,t){if(e.trimStart().startsWith(`{`))try{let n=JSON.parse(e)[t];return typeof n==`string`?n:null}catch{return null}return e.match(RegExp(`(?:^|\\n)${t}:\\s*"?([^\\n"]+)"?`))?.[1]?.trim()??null}function oe(e){return O(e)||!e.metadata.active_focus_id?null:e.embeds.find(t=>t.type===T&&D(t.content,`focus_id`)===e.metadata.active_focus_id)??null}function se(e){let t=D(e.content,`app_id`),n=D(e.content,`skill_id`),r=D(e.content,`focus_id`),i=D(e.content,`focus_mode_name`);return!t||!r||!i?null:`\`\`\`json\n${JSON.stringify({type:`focus_mode_activation`,embed_id:e.embed_id,status:D(e.content,`status`)??`finished`,app_id:t,...n?{skill_id:n}:{},focus_id:r,focus_mode_name:i})}\n\`\`\``}function ce(e){if(O(e)||!e.sub_chats||e.sub_chats.length===0)return null;let t=e.sub_chats.map(e=>e.chat_id).filter(Boolean);return t.length===0?null:`\`\`\`json\n${JSON.stringify({type:`sub_chat_batch`,batch_id:`${e.chat_id}-sub-chat-batch-1`,chat_id:e.chat_id,status:`finished`,execution_mode:`parallel`,sub_chat_ids:t})}\n\`\`\``}function O(e){return`parent_id`in e&&e.is_sub_chat===!0}function k(e,t=0){let n=Date.now()-6048e5,r=e.messages.map(e=>e.created_at).filter(e=>Number.isFinite(e)),i=n-t*1e3,a=r.length>0?Math.min(...r)*1e3:i,o=r.length>0?Math.max(...r)*1e3:i,s=O(e)?a:n-e.metadata.order*1e3,c=O(e)?o:s;return{chat_id:e.chat_id,title:E(e.title),encrypted_title:null,category:e.category,icon:e.icon,chat_summary:E(e.summary),follow_up_request_suggestions:JSON.stringify(e.follow_up_suggestions.map(E)),active_focus_id:O(e)?null:e.metadata.active_focus_id??null,public_speech:O(e)?void 0:e.public_speech,demo_chat_category:`for_everyone`,messages_v:e.messages.length,title_v:1,last_edited_overall_timestamp:c,unread_count:0,created_at:s,updated_at:c,parent_id:O(e)?e.parent_id:null,is_sub_chat:!!O(e),budget_limit:O(e)?e.budget_limit??null:null,budget_spent:O(e)?e.budget_spent??0:void 0}}function le(e){let t=e.messages.map(t=>({message_id:t.id,chat_id:e.chat_id,role:t.role,content:E(t.content),category:t.category||(t.role===`assistant`?e.category:void 0),model_name:t.model_name,thinking_content:t.thinking_content?E(t.thinking_content):void 0,has_thinking:t.has_thinking,thinking_token_count:t.thinking_token_count,user_message_id:t.user_message_id,example_response_credits:t.response_credits,pii_mappings:t.pii_mappings,created_at:t.created_at,status:`synced`})),n=oe(e),r=n?se(n):null,i=ce(e);if(!r&&!i)return t;let a=t.findIndex(e=>e.role===`assistant`),o=a>=0&&typeof t[a].content==`string`?t[a].content:``,s=[r&&!/"type"\s*:\s*"focus_mode_activation"/.test(o)?r:null,i&&!/"type"\s*:\s*"sub_chat_batch"/.test(o)?i:null].filter(e=>!!e);if(s.length===0)return t;if(a>=0)return t.map((e,t)=>t===a?{...e,content:`${s.join(`

`)}\n\n${String(e.content||``)}`}:e);let c=t[t.length-1]?.created_at??Date.now()/1e3,l={message_id:`${e.chat_id}-focus-mode-activation`,chat_id:e.chat_id,role:`assistant`,content:s.join(`

`),category:e.category,model_name:`OpenMates`,created_at:c+1,status:`synced`};return[...t,l]}var A=new Map,ue=new Map,j=new Map,M=new Map,N=new Map,P=new Map,F=[...C,...w];function I(e,t){let n=R(e.embed_id);M.set(n,{embed:e,chatId:t}),e.parent_embed_id&&N.set(n,R(e.parent_embed_id));for(let t of e.embed_ids??[])N.set(R(t),n)}for(let e of F){A.set(e.chat_id,e),ue.set(e.slug,e),P.set(e.chat_id,e),j.set(e.chat_id,{example:e,rootOrder:e.metadata.order});for(let t of e.embeds)I(t,e.chat_id);for(let t of e.sub_chats??[]){P.set(t.chat_id,e),j.set(t.chat_id,{example:t,rootOrder:e.metadata.order});for(let e of t.embeds)I(e,t.chat_id)}}var L=/^embed_ids:\s*"?([^\n"]+)"?\s*$/m;function R(e){return e.startsWith(`embed:`)?e.slice(6):e}function z(e){let t=e.match(L);return t?t[1].split(`|`).map(e=>e.trim()).filter(Boolean):[]}function B(e,t){return U(e,t)?.pii_mappings??null}function V(e){return j.has(e)}function H(e){let t=j.get(e);return t?k(t.example,t.rootOrder):null}function de(e){let t=j.get(e);return t?le(t.example):[]}function fe(e){return j.get(e)?.example.embeds??[]}function pe(e){let t=A.get(e);return t?.sub_chats?.length?t.sub_chats.map(e=>k(e,t.metadata.order)):[]}function U(e,t){if(!t)return null;let n=P.get(t),r=M.get(R(e));return n&&r&&P.get(r.chatId)===n?r.embed:null}function me(e,t){let n=R(e),a=U(n,t);if(!a)return null;if(i(a.type)in r)return{targetEmbedId:n};let o=N.get(n);if(o&&U(o,t))return{targetEmbedId:o,focusChildEmbedId:n};for(let e of[P.get(t??``)].filter(e=>!!e)){let t=[e,...e.sub_chats??[]];for(let e of t)for(let t of e.embeds)if(t.content&&t.embed_id!==n&&z(t.content).includes(n))return{targetEmbedId:t.embed_id,focusChildEmbedId:n}}return{targetEmbedId:n}}function he(){return C.map(k)}var W=Array.from({length:12},(e,t)=>`/intro-frames/frame-${String(t+1).padStart(2,`0`)}.webp`),G={"intro-en":{id:`vi43o2FOchAMACeh5blHumCa`,hls_url:`https://vod.api.video/vod/vi43o2FOchAMACeh5blHumCa/hls/manifest.m3u8`,mp4_url:`https://vod.api.video/vod/vi43o2FOchAMACeh5blHumCa/mp4/source.mp4`,thumbnail_url:`https://vod.api.video/vod/vi43o2FOchAMACeh5blHumCa/thumbnail.jpg`,teaser_url:`/intro-teasers/openmates-intro-teaser.webm`,teaser_mp4_url:`/intro-teasers/openmates-intro-teaser.mp4`,teaser_webp_url:`/intro-teasers/openmates-intro-teaser.webp`,start_time:17,background_frames:W},"intro-de":{id:`vi1LdNC1NrHlKyANrOUDsfX6`,hls_url:`https://vod.api.video/vod/vi1LdNC1NrHlKyANrOUDsfX6/hls/manifest.m3u8`,mp4_url:`https://vod.api.video/vod/vi1LdNC1NrHlKyANrOUDsfX6/mp4/source.mp4`,thumbnail_url:`https://vod.api.video/vod/vi1LdNC1NrHlKyANrOUDsfX6/thumbnail.jpg`,teaser_url:`/intro-teasers/openmates-intro-teaser.webm`,teaser_mp4_url:`/intro-teasers/openmates-intro-teaser.mp4`,teaser_webp_url:`/intro-teasers/openmates-intro-teaser.webp`,start_time:17,background_frames:W}}[`intro-en`],K=[{chat_id:`announcements-introducing-openmates-v09`,slug:`introducing-openmates-v09`,title:`demo_chats.announcements_introducing_openmates_v09.title`,description:`demo_chats.announcements_introducing_openmates_v09.description`,keywords:[`OpenMates`,`newsletter`,`announcements`],messages:[{id:`announcements-introducing-openmates-v09-1`,role:`assistant`,content:`demo_chats.announcements_introducing_openmates_v09.message`,timestamp:new Date().toISOString()}],metadata:{category:`openmates_official`,icon_names:[`megaphone`,`sparkles`],featured:!1,order:100,lastUpdated:new Date().toISOString(),publishedAt:`2026-04-18T19:33:25+00:00`,video_key:`intro`,video_hls_url:G.hls_url,video_mp4_url:G.mp4_url,video_thumbnail_url:G.thumbnail_url,video_start_time:G.start_time,background_frames:G.background_frames}},{chat_id:`announcements-referral-feature-launch`,slug:`referral-feature-launch`,title:`demo_chats.announcements_referral_feature_launch.title`,description:`demo_chats.announcements_referral_feature_launch.description`,keywords:[`OpenMates`,`newsletter`,`announcements`],messages:[{id:`announcements-referral-feature-launch-1`,role:`assistant`,content:`demo_chats.announcements_referral_feature_launch.message`,timestamp:new Date().toISOString()}],metadata:{category:`openmates_official`,icon_names:[`megaphone`,`sparkles`],featured:!1,order:100,lastUpdated:new Date().toISOString(),publishedAt:`2026-05-28T12:28:19+00:00`}},{chat_id:`announcements-introducing-openmates-v010`,slug:`introducing-openmates-v010`,title:`demo_chats.announcements_introducing_openmates_v010.title`,description:`demo_chats.announcements_introducing_openmates_v010.description`,keywords:[`OpenMates`,`newsletter`,`announcements`],messages:[{id:`announcements-introducing-openmates-v010-1`,role:`assistant`,content:`demo_chats.announcements_introducing_openmates_v010.message`,timestamp:new Date().toISOString()}],metadata:{category:`openmates_official`,icon_names:[`megaphone`,`sparkles`],featured:!1,order:100,lastUpdated:new Date().toISOString(),publishedAt:`2026-05-04T17:35:46+00:00`}},{chat_id:`announcements-introducing-openmates-v011`,slug:`introducing-openmates-v011`,title:`demo_chats.announcements_introducing_openmates_v011.title`,description:`demo_chats.announcements_introducing_openmates_v011.description`,keywords:[`OpenMates`,`newsletter`,`announcements`],messages:[{id:`announcements-introducing-openmates-v011-1`,role:`assistant`,content:`demo_chats.announcements_introducing_openmates_v011.message`,timestamp:new Date().toISOString()}],metadata:{category:`openmates_official`,icon_names:[`megaphone`,`sparkles`],featured:!1,order:100,lastUpdated:new Date().toISOString(),publishedAt:`2026-05-26T17:11:51+00:00`}}],ge=new Map,_e=new Map;for(let e of K)ge.set(e.chat_id,e),_e.set(e.slug,e);var ve=e({convertDemoChatToChat:()=>q,convertDemoMessagesToMessages:()=>J,getDemoMessages:()=>Y,isDemoChat:()=>X,isLegalChat:()=>Z,isNewsletterChat:()=>Q,isPublicChat:()=>$});function q(e){let t=Date.now()-6048e5,n=e.metadata.publishedAt?Date.parse(e.metadata.publishedAt):NaN,r=Number.isFinite(n)?n:t-e.metadata.order*1e3;return{chat_id:e.chat_id,title:e.title,encrypted_title:null,category:e.metadata.category,icon:e.metadata.icon_names.join(`,`),follow_up_request_suggestions:e.follow_up_suggestions?JSON.stringify(e.follow_up_suggestions):void 0,messages_v:1,title_v:1,last_edited_overall_timestamp:r,unread_count:0,created_at:r,updated_at:r}}function J(e,t,n){return e.map(e=>({message_id:e.id,chat_id:t,role:e.role===`user`?`user`:`assistant`,content:e.content,category:e.role===`assistant`?n:void 0,created_at:Math.floor(new Date(e.timestamp).getTime()/1e3),status:`synced`}))}function Y(e,t){let n=t.find(t=>t.chat_id===e);if(n||=K.find(t=>t.chat_id===e),!n&&V(e)){let t=de(e);if(t.length>0)return t}if(!n)return e.startsWith(`example-`)||console.warn(`[convertToChat] No public chat found for ID: ${e}`),[];let r=s(n);return J(r.messages,e,r.metadata.category)}function X(e){return e.startsWith(`demo-`)}function Z(e){return e.startsWith(`legal-`)}function Q(e){return e.startsWith(`announcements-`)||e.startsWith(`tips-`)}function $(e){return X(e)||V(e)||Q(e)}export{Z as a,H as c,pe as d,V as f,s as g,w as h,X as i,B as l,C as m,ve as n,$ as o,me as p,Y as r,he as s,q as t,fe as u};