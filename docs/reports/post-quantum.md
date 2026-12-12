# Post-quantum review of OpenMates cryptography

Date: 2026-12-05 · Task: TASK-8441 · Status: P0 and P1 approved by the owner
on 6 Dec 2026 and in implementation; see section 8 for what shipped. Plan:
`docs/plans/post-quantum-hybrid/plan.yml`; contract:
`teams.direct-chat.post-quantum-envelopes` in the Teams Specification.

## 0. Summary

- **Nobody has broken any encryption OpenMates uses.** There is no quantum
  computer that can attack RSA or elliptic curves (ECC). The largest public
  factoring record is still a classical one (RSA-896, Sept 2026). The
  Anthropic lattice papers of 30 Nov 2026 describe a quantum attack on
  structured lattices, but by the authors' own account it is far too
  expensive to matter at ML-KEM or ML-DSA parameters. ML-KEM-768 is still the
  right choice.
- **The threat that already counts is "harvest now, decrypt later"
  (HNDL).** An attacker records traffic or ciphertext today and decrypts it
  once a quantum computer exists. Estimates of the qubits needed keep
  falling: under 500k physical qubits for ECC-256 (Google, Mar 2026), with
  far smaller claims for other hardware architectures. NIST IR 8547 (final,
  27 Oct 2026) deprecates RSA, ECDH and EdDSA after 2030 and disallows them
  after 2035. BSI TR-02102-1 (2026-01) wants hybrid ML-KEM key agreement,
  for sensitive uses by the end of 2030.
- **Most of OpenMates is already quantum-safe.** Everything is built on
  AES-256-GCM, HKDF and HMAC-SHA-256, and Argon2id or PBKDF2. The passkey
  key comes from PRF, which is HMAC-based and therefore safe. Chats,
  memories, files, master keys and share links only need upgrades where
  noted below.
- **The exposure sits in a small number of places that use X25519 or
  OPAQUE key agreement:**
  1. **TLS of the Rust client core:** the CLI, the TUI and the Apple app
     (rustls with the `ring` backend, so classical X25519 only). Plaintext
     of AI turns and device-pairing transcripts travel inside it. Browsers
     and the server's own outgoing connections already negotiate hybrid
     X25519MLKEM768.
  2. **Team key rotation (`OMTK1`) and Direct chats (`OMDM1`):** these seal
     keys to long-lived account X25519 keys, and the envelopes are stored on
     the server. Breaking the newest Team envelope also exposes all earlier
     Team keys, which are chained under the current one.
  3. **Device pairing:** OPAQUE (ristretto255) protected by a 6-character
     PIN, and the payload is the master key.
  4. **Nightly production backups:** encrypted with GnuPG Curve25519. Each
     backup contains the Vault data and its unseal key.
  5. **Smaller items:** chat-recovery envelopes, Project remote-access and
     sandbox handshakes, push-notification previews (APNs X25519, Web Push
     P-256).
- **Recommendation, in order:**
  - P0: switch the Rust core TLS to `aws-lc-rs` so it negotiates
    X25519MLKEM768. This is a small change with the largest effect.
  - P0: move backups to a post-quantum hybrid recipient.
  - P1: add a hybrid X25519 + ML-KEM-768 ("X-Wing style") version of the
    Team, Direct-chat and pairing envelopes, in the Rust core. Use
    `libcrux-ml-kem` there, Apple CryptoKit, and pyca/cryptography on the
    server.
  - Later: remote access, recovery envelopes and push.
  - Signatures (passkeys, policy signing, C2PA) and AES-128 do not need work
    now.

## 1. News and guidance: real versus hype (as of 5 Dec 2026)

### Real

| Date | Fact | Source |
|---|---|---|
| 30 Nov 2026 | Anthropic published four papers on a quantum algorithm for structured lattices, with a Lean formalisation. The authors call it impractical at ML-KEM and ML-DSA parameters, and a review group of 21 cryptographers calls the cost "galactic". No classical attack improved. Trail of Bits: no action needed for ML-KEM, ML-DSA or FN-DSA. | [Trail of Bits](https://blog.trailofbits.com/2026/12/01/answering-your-questions-about-anthropics-lattice-cryptography-results/), [Smithsonian](https://www.smithsonianmag.com/smart-news/anthropic-says-its-ai-found-a-theoretical-way-to-crack-certain-advanced-encryption-systems-heres-what-to-know-180989971/) |
| 19 Sep 2026 | RSA-896 factored classically: the existing number field sieve algorithm (CADO-NFS) ported to GPUs with Claude, on about 2,048 GPUs for about 10 days. The algorithm itself did not improve. RSA-1024 is now a budget question; one estimate is about $30M. OpenMates uses no RSA for data protection. | [Wikipedia records](https://en.wikipedia.org/wiki/Integer_factorization_records), [officechai](https://officechai.com/ai/claude-helped-factor-rsa-896-a-270-digit-encryption-challenge-says-anthropic-engineer/) |
| Mar to Jul 2026 | Estimates for breaking ECC-256 keep falling. Google (Babbush et al.): under 500k physical qubits, which is about 1,200 to 1,450 logical qubits. IonQ: about 19k physical qubits with qLDPC error-correcting codes. Oratomic (neutral atoms): 10k to 26k physical qubits, but slow (days to years per key). | [Quantum Timeline](https://quantumtimeline.org/milestones/2026-google-ecc-256-resource-estimate/), [IonQ](https://www.ionq.com/blog/the-first-full-stack-blueprint-for-breaking-256-bit-elliptic-curve-signatures), [QuTech](https://qutech.nl/2026/04/09/expert-commentary-what-do-new-quantum-resource-estimates-mean-for-encryption/) |
| 2026 | Hardware: IBM ran 70 logical qubits (Jul). Quantinuum Helios has 48 logical qubits. QuEra reported 96 logical qubits (not verified against the paper). That is still roughly 20× short of the logical qubits ECC-256 needs, and much further short in error rate and runtime. | [IBM](https://newsroom.ibm.com/2026-07-30-ibm-and-the-university-of-chicago-demonstrate-quantum-advantage,-establishing-trusted-quantum-computation-on-logical-circuits), [Interesting Engineering](https://interestingengineering.com/ai-robotics/7-quantum-computing-breakthroughs-that-made-headlines-in-2026) |
| 27 Oct 2026 | NIST IR 8547 final: RSA, ECDH, ECDSA and EdDSA deprecated after 2030 and disallowed after 2035. ML-KEM-768 is the default parameter set. HQC was selected as a backup key-encapsulation mechanism (KEM); its standard is in progress. | [CSA note](https://labs.cloudsecurityalliance.org/research/csa-research-note-nist-ir8547-pqc-transition-20261030-csa-st/), [postquantum.com](https://postquantum.com/security-pqc/nist-ir-8547-final/) |
| Standing | FIPS 203 (ML-KEM), 204 (ML-DSA) and 205 (SLH-DSA) are final since Aug 2024. FIPS 206 (FN-DSA) is still pending. | NIST |
| Standing | NSA CNSA 2.0 (for US national security systems only): ML-KEM-1024, ML-DSA-87, AES-256 and SHA-384. PQ preferred for new acquisitions from 2027, exclusive use by 2033 to 2035. The exact milestones differ between secondary sources; I did not check them against the NSA document. | [Encryption Consulting](https://www.encryptionconsulting.com/education-center/what-is-cnsa-2-0/) |
| 2026-01 | BSI TR-02102-1: hybrid key agreement with ML-KEM-768 or ML-KEM-1024 (FrodoKEM also allowed). End of 2030 for the most sensitive uses, end of 2031 for key agreement generally. BSI now advises against Classic McEliece for new designs after 2026 cryptanalysis. AES-256 is preferred for long-term protection. | [postquantum.com](https://postquantum.com/security-pqc/bsi-tr-02102-cryptographic-guideline-update/), [it-daily](https://www.it-daily.net/shortnews/bsi-classic-mceliece) |
| Deployed | Hybrid TLS (X25519MLKEM768) is standard. More than two thirds of human-initiated TLS traffic to Cloudflare uses it (Apr 2026). It is on by default in OpenSSL 3.5, Go 1.24+ (so in Caddy), Chrome, Firefox, and Safari / URLSession on iOS and macOS 26. | [Cloudflare Radar](https://radar.cloudflare.com/post-quantum), [Apple](https://support.apple.com/en-ca/guide/security/quantum-secure-cryptography-apple-devices-secc7c82e533/web) |
| Passkeys | ML-DSA encoding for COSE was standardised (RFC 9964, May 2026). 1Password supports ML-DSA passkeys. iOS and macOS platform passkeys do not yet. The FIDO registry has no ML-DSA entry yet. | [1Password](https://1password.com/blog/post-quantum-passkeys), [Corbado](https://www.corbado.com/blog/are-passkeys-quantum-safe) |

### Hype or unverified

- "A frontier AI lab broke RSA-2048" (late Nov 2026, social media): **false**.
  There is no paper, no factored number and no lab statement. It conflated
  RSA-896 with the lattice papers.
  ([sandbanksdigital](https://sandbanksdigital.com/guides/rsa-2048-broken-claims))
- "AI breaks ML-KEM" headlines about the Anthropic papers: **wrong**. The
  attack is quantum, its cost is astronomical at real parameters, and it is
  not a classical break.
- Annealer and "Chinese D-Wave breaks RSA" style claims: these use toy key
  sizes. Ignore them.
- A secp256k1 circuit with 835 logical qubits (Jul 2026): only a secondary
  source; not verified.

**Reading:** no machine able to break RSA or ECC exists. Credible estimates
put one late this decade or in the 2030s, and the margin keeps shrinking.
For data that must stay secret for 10 years or more, hybrid key exchange is
already the expected standard (NIST, BSI, Apple, Signal, Cloudflare).
Signatures can wait, because they can only be forged once such a machine
exists.

## 2. How a quantum computer affects each kind of primitive

| Primitive | Quantum effect | What it means for OpenMates |
|---|---|---|
| AES-256-GCM | Grover's algorithm halves the security to about 128 bits, and it cannot be parallelised well. | Safe. |
| AES-128 | About 64-bit "Grover security" in theory, but impractical in reality. NIST still allows AES-128; CNSA and BSI prefer 256 for the long term. | Only in two places, both acceptable (section 3.G). |
| SHA-256, HMAC, HKDF, PBKDF2, Argon2id | Essentially unaffected. | Safe. |
| X25519 / ECDH P-256 / ristretto255 / OPAQUE | Shor's algorithm breaks them completely. Recorded traffic and stored ciphertexts can be decrypted later (HNDL). | **Needs migration.** |
| Ed25519 / ECDSA / RSA signatures | Shor's algorithm makes forgery possible, but only once the machine exists. Past signatures expose no data. | Migrate later, following the ecosystem. |

## 3. Inventory (from the code, 5 Dec 2026, `dev` at 9c2cd68dfd)

Risk key:
- **HNDL-high:** quantum-breakable key agreement protecting long-lived
  secrets that an attacker can record or that sit stored on the server.
- **HNDL-med:** the same, but short-lived or with a narrow audience.
- **Sig:** a signature or authentication only; matters once a quantum
  computer exists.
- **Safe:** symmetric only.

### A. Client-side content encryption: chats, memories, files, embeds (Safe)

| What | Algorithm | Where |
|---|---|---|
| Master key (one per account, created at signup) | AES-256-GCM key, a non-extractable CryptoKey in IndexedDB | `frontend/packages/ui/src/services/cryptoService.ts:128,141` |
| Chat keys (one per chat), wrapped under the master key | AES-256-GCM, 12-byte IV, "Format C" | `encryption/MetadataEncryptor.ts:135-156`, Rust `crypto/master.rs` |
| Messages | AES-256-GCM, Format A `OM` magic + fingerprint + IV + ciphertext (the fingerprint is non-cryptographic) | `encryption/MessageEncryptor.ts`, Rust `crypto/aead.rs` |
| Titles, drafts, memories, app settings | AES-256-GCM ("Format D") under the chat key or master key | `MetadataEncryptor.ts` |
| Embed keys | HKDF-SHA256(chat key, "openmates-embed-key-v1", embed_id) | Rust `crypto.rs:229` |
| Media and files | AES-256-GCM, nonce-prefixed v1 | `encryption/mediaEncryption.ts:11-15`, Rust `crypto/media.rs`, `backend/upload/services/file_encryption.py` |
| Search and index tokens | HMAC-SHA256 keyed from the chat key or master key | `sendersChatMessages.ts:282,498`, `userTaskService.ts:507` |
| Team key, and Team key wrappers under the master key | AES-256-GCM | `docs/architecture/teams.md` |
| Anonymous (logged-out) chats | Per-tab AES-256 key, re-wrapped under the master key at signup | `anonymousChatKeyWrapping.ts` |

### B. Login, key derivation and wrapping (Safe; one classical note)

| What | Algorithm | Where |
|---|---|---|
| Password v2 | Argon2id (64 MiB, t=3, p=1), then HKDF into auth and wrap subkeys; login proves the password with HMAC over a nonce | `passwordV2Core.ts:27-59`, Rust `crypto.rs:78-100`, server `auth_login.py` |
| Password v1 (legacy) and recovery key | PBKDF2-SHA256, 100k iterations | `authKeyDerivation.ts:35-53,86` |
| Passkey to master key | WebAuthn **PRF** (CTAP `hmac-secret`, i.e. HMAC-SHA256 inside the authenticator), then HKDF(PRF output, email salt, "masterkey_wrapping") | `authKeyDerivation.ts:179-370`, `docs/architecture/core/passkeys.md` |
| Passkey login assertion | ES256 or EdDSA WebAuthn signature checked by `py_webauthn` | `auth_passkey.py` (**Sig**) |
| 2FA | TOTP (HMAC-SHA1). The secret is stored with NaCl secretbox (XSalsa20-Poly1305, 256-bit). | `auth_2fa_setup.py`, `utils/encryption.py` |
| Sessions, refresh tokens, WebSocket tokens | Random tokens (`secrets.token_*`), HMAC-SHA256 WebSocket tokens, AES-GCM refresh result | `utils/ws_token.py`, `utils/session_refresh.py` |
| API keys / project key | PBKDF2, then AES-GCM | `authKeyDerivation.ts:66-74`, Python SDK `sdk.py:1400` |

Note: the passkey docs call the PRF output a "signature". It is an HMAC, and
that is exactly why passkey-based master-key wrapping is quantum-safe. The
passkey **login** signature (ES256) is only Sig-class: forging it requires a
quantum computer at login time, and it would still not reveal the master key.

### C. Sharing (Safe)

| What | Algorithm |
|---|---|
| Chat share and embed share links | The key sits in the URL fragment and never reaches the server. Optional password via PBKDF2 100k, then AES-256-GCM (`shareEncryption.ts`, `embedShareEncryption.ts`, Rust `crypto/share.rs`). |
| Short URLs | 22-character base62 key (about 131 bits), PBKDF2 200k, AES-256-GCM (`shortUrlEncryption.ts`). |
| Team invitations | HKDF-SHA256 + AES-256-GCM with a 32-byte secret kept in the URL fragment (`docs/architecture/teams.md`). |

### D. Asymmetric key agreement: where quantum risk sits

| # | What | Algorithm | What it protects | Stored or recordable? | Risk |
|---|---|---|---|---|---|
| D1 | **TLS of the Rust client core** (CLI, TUI, Apple app, Python-free SDK paths) | rustls 0.23 + `ring` 0.17: **classical X25519 only**, no ML-KEM (`packages/openmates-rust/Cargo.toml:86-99`). `aws-lc-rs` is not in `Cargo.lock`. | All API and WebSocket traffic: the plaintext of AI turns (sent to the server for processing), tokens, metadata, pairing transcripts | Recordable by anyone on the network path | **HNDL-high** |
| D2 | **Direct chats (`OMDM1.`)** | NaCl box `x25519-xsalsa20poly1305`. Each member has a long-lived, immutable account X25519 identity key published by the server; ephemeral sender keys. | Per-chat keys of two-person Team chats | Envelopes and public keys are stored on the server indefinitely | **HNDL-high** |
| D3 | **Team key rotation (`OMTK1.`)** | Same box, sealed to each member's account X25519 key. Earlier Team keys are chained in `encrypted_previous_team_keys` under the new key (`client/direct_team_key.rs`). | The Team key, and through the chain **every earlier Team key**, so all Team content and Project keys | Stored until the member claims it (whether the sealed copy is deleted after claim should be checked) | **HNDL-high** |
| D4 | **Device and session pairing v2** (CLI, web, Apple Watch) | OPAQUE (ristretto255 OPRF, TripleDH, SHA-512) with a 6-character PIN, Argon2id 8 MiB, then HKDF and AES-256-GCM (`frontend/packages/pairing-crypto/src/index.ts`, Rust `pairing.rs`, `opaque-ke =5.0.0-pre.0`) | **The exported master key** | The transcript is relayed through the server; recordable on the wire or by the relay | **HNDL-high**: a quantum attacker breaks the group operations and then brute-forces the about 30-bit PIN offline |
| D5 | Production backups | GnuPG, recipient key **Curve25519 (cv25519 ECDH)** (`deployment/prod_server/backup/README.md:24`, `openmates-prod-backup.sh:86`) | Database dump + **Vault data + `unseal.key` + API token**, so every server-side (Vault-hybrid) secret | Stored in Hetzner S3 (newest 7 copies); a copied file could be decrypted later | **HNDL-high** for server-managed data; data encrypted on the user's device stays protected by the master key |
| D6 | Chat completion / metadata recovery v2 | X25519 sealed box: the recipient key is derived from the chat key with HKDF; ephemeral sender; HKDF + AES-256-GCM (`backend/shared/python_utils/chat_completion_recovery.py:105-133`, TS `chatCompletionRecovery.ts`, Rust `crypto.rs:303-399`, Swift `ChatRecoveryV2Envelope.swift`) | AI responses and metadata waiting for a client | Stored server-side until delivered (`chat_recovery_outputs`). The server saw the plaintext when it created it. | **HNDL-med** |
| D7 | Project remote access and sandbox | Ephemeral X25519 handshake authenticated with HMAC keyed from the Project key, then HKDF and AES-256-GCM. The sandbox seals the Project key to a throwaway X25519 key. (`projectRemoteAccessCrypto.ts`, Rust `remote_access_crypto.rs`, `work/projects/sandbox_key.rs`, Swift `ProjectRemoteBridgeCrypto.swift`) | The remote file and command channel, and the Project key | Recordable through the relay | **HNDL-med** |
| D8 | APNs notification previews | Static device X25519 key in the Keychain; the server encrypts with an ephemeral X25519, then HKDF + AES-256-GCM (`push_notification_service.py:690-730`, `NotificationPreviewCrypto.swift`) | Opt-in message previews and reply routing | Relayed and possibly logged by Apple | **HNDL-med** (short texts) |
| D9 | Web Push | RFC 8291: ECDH **P-256** + **AES-128-GCM** (`aes128gcm`), VAPID ES256 (`pywebpush`) | Notification payloads | Relayed by FCM and Mozilla | **HNDL-med**; the protocol is fixed by the standard |

### E. Signatures (Sig: no action now)

| What | Algorithm | Where |
|---|---|---|
| Passkey assertions | ES256 / EdDSA | `auth_passkey.py` |
| Domain security policy | Ed25519 verify | `services/domain_security.py` |
| Images (provenance manifest) | ECDSA P-256 + SHA-256 | `utils/image_processing.py:64-167` |
| PII-policy license token | ECDSA P-256 verify (WebCrypto) | `webPIINetworkPolicy.ts:64,98` |
| Outgoing provider auth | RS256 JWT (Revolut), ES256 (APNs, VAPID) | provider-dictated |
| TLS server certificates | WebPKI (ECDSA/RSA) | Caddy / Let's Encrypt |

### F. Server-side encryption and transport (Safe or already hybrid)

| What | State |
|---|---|
| Vault Transit (per-user keys for server-managed data) | `aes256-gcm96` (`backend/core/api/app/utils/encryption.py`). Safe. |
| Server-processed files, invoices, emails, generated assets | AES-256-GCM with a per-object key, wrapped by Vault. Safe. |
| Incoming TLS (browsers) | Caddy v2.10.2 (Go ≥1.24) with no curve override, so **X25519MLKEM768 is on by default**. Hybrid already. |
| Outgoing TLS from the API (providers, webhooks) | Python 3.13 image, **OpenSSL 3.5.9**, pyca/cryptography 50.0.0. OpenSSL 3.5 offers X25519MLKEM768 by default, so connections are hybrid wherever the provider supports it. |
| Internal hops (Vault, Directus, Redis on the Docker network) | Not exposed; out of scope for HNDL. |
| Incoming payment webhooks | Provider HMAC signatures. Safe. |
| Outgoing webhooks | Not signed today (`docs/architecture/webhooks.md:226`, an open question). Not a quantum issue; if added, HMAC is quantum-safe. |

### G. AES-128 and other notes

- AES-128 appears only in Web Push (`aes128gcm`, fixed by RFC 8291) and in
  `Fernet` (AES-128-CBC + HMAC) for the domain-security config file. The
  Fernet key comes from constants in the codebase, so it is obfuscation, not
  secrecy; AES-256 would add nothing there. **AES-256 is already used
  everywhere else.** No AES-128 to AES-256 migration is needed.
- Classical (not quantum) findings, logged here and not proposed as part of
  this work:
  - PBKDF2 at 100k iterations remains for legacy passwords, recovery keys
    and share passwords.
  - Lookup hashes are fast SHA-256 over secrets.
- Documentation drift:
  - `docs/architecture/core/encryption-architecture.md` and
    `client-side-encryption.md` describe only AES, PBKDF2 and HKDF. They omit
    X25519, OPAQUE and ECDSA.
  - `passkeys.md` calls the PRF output a "signature".
  - The PBKDF2 parameters in the docs are out of date.
  - Fix these together with the first protocol change.

## 4. Proposal

### P0. Do now: small, high value

1. **Hybrid PQ TLS in the Rust core (D1).**
   - **Change:** switch rustls from `ring` to the `aws-lc-rs` crypto provider.
     rustls 0.23 then prefers X25519MLKEM768 by default. That means
     reqwest's `rustls-tls-*-no-provider` features plus
     `CryptoProvider::install_default(aws_lc_rs::default_provider())`, and
     the same provider for tokio-tungstenite and tokio-rustls.
   - **Platforms:** the web shell uses browser TLS, which is already hybrid.
     The arm64_32 Watch target has no TLS today, which is unchanged.
   - **Cost:** about 2 to 3 MB larger binaries; the handshake grows by about
     2.2 KB and under 1 ms. aws-lc-rs has FIPS 140-3 validated ML-KEM and is
     widely deployed.
   - **Build:** needs cmake and clang for iOS and macOS. The build Mac
     already has them; to be verified in CI.
   - **Proof:** a CLI and Apple handshake against `api.openmates.org`
     negotiates group 0x11EC. Add a CI check plus a monitor that fails if the
     server or client stops negotiating hybrid.
2. **Backups (D5).**
   - **Change:** re-key the backup recipient to a post-quantum hybrid. Use
     either `age` with a hybrid ML-KEM-768 + X25519 recipient, or GnuPG 2.5
     with an ML-KEM-768+X25519 composite key. Check the exact versions on
     prod before choosing. Keep the private key offline as today.
   - **Prerequisite:** old copies age out within 7 days.
   - **Cost:** negligible.

### P1. Next: application-layer hybrid KEM, one protocol version, in the Rust core

The design is the same for all three items: an **X-Wing-style combiner**.
The shared secret is HKDF-SHA256 over the ML-KEM-768 secret, the X25519
secret, both ciphertexts and both public keys. The result stays secure if
**either** algorithm holds, which is what BSI, Apple and Signal do. The AEAD
stays AES-256-GCM.

3. **Account identity v2 + `OMDM2` / `OMTK2` (D2, D3).**
   - **Enrolment:** every unlocked client enrols an ML-KEM-768 public key
     next to the immutable X25519 key. Identity record v2:
     `algorithm: "x25519-mlkem768-hybrid"`, public key about 1.2 KB. The
     private key is stored as a 64-byte seed, wrapped under the master key
     like today.
   - **Sealing:** new Direct-chat and Team-rotation envelopes use the hybrid
     KEM (about +1.1 KB per recipient).
   - **Migration:** when a Team has members still on v1, rotate when the last
     member has enrolled. Re-seal existing `OMTK1` wrappers on claim, and
     delete the sealed wrapper once claimed. Existing Direct chats get a
     fresh chat key sealed with v2 at the next message from an upgraded
     client.
   - **Compatibility:** v1 stays readable; new v1 writes are refused after a
     cut-over date.
4. **Pairing (D4).**
   - **Change:** inside the OPAQUE-authenticated session, the new device
     sends an ML-KEM-768 public key, bound into the key confirmation MAC. The
     approver encapsulates to it. The bundle key becomes
     `HKDF(opaque_export_key ‖ mlkem_ss)`.
   - **Effect:** a quantum attacker who recorded the transcript can no longer
     brute-force the PIN into the master key. This is a version bump
     (`openmates-pair-v3`); web, CLI, Apple and the Watch all go through the
     Rust core, and the TS pairing package must be retired or moved to wasm
     at the same time.

### P2. Later: lower exposure, same building block

5. **Recovery envelopes (D6):** derive an ML-KEM-768 key pair from the chat
   key with the FIPS 203 seed-based KeyGen, and use a hybrid seal
   (`chat-recovery v3`). Also confirm that delivered envelopes are deleted
   promptly.
6. **Remote access and sandbox (D7):** add an ML-KEM-768 encapsulation to the
   handshake (hybrid), keeping the HMAC authentication.
7. **APNs previews (D8):** add a hybrid device key on the Apple side
   (CryptoKit `MLKEM768`, available because the deployment target is
   iOS/macOS/watchOS 26.2) and use pyca/cryptography ML-KEM on the server
   (`x25519-mlkem768-aesgcm-v2`).
8. **Web Push (D9):** the protocol cannot change. Option: when previews are
   on, send only a content-free "new message" push and fetch the preview
   over (hybrid) TLS.

### Not worth doing yet

- **ML-DSA for passkeys:** no platform support on iOS or macOS, and no FIDO
  algorithm registry entry yet. Revisit when Apple and Google ship it. PRF
  already keeps the master key quantum-safe.
- **ML-DSA for the domain policy, C2PA and license token:** not exposed to
  HNDL. Add an ML-DSA-65 co-signature when the format is next touched, or
  when C2PA specifies one.
- **TLS certificates:** follow the CA/Browser Forum; nothing to do.
- **AES-128 to AES-256:** already done where it matters (section 3.G).
- **ML-KEM-1024 or CNSA 2.0 parameters:** CNSA covers US national security
  systems only. ML-KEM-768 is NIST's default and BSI-compliant in hybrid
  form.
- **Classic McEliece, FrodoKEM or HQC:** no need, and BSI now advises against
  McEliece for new designs.
- **Pure-PQ (non-hybrid):** keep X25519 inside the hybrid until at least the
  2030s.

## 5. Libraries and maturity

| Platform | Option | Maturity | Use for |
|---|---|---|---|
| Rust core (CLI, TUI, Apple via UniFFI, web via wasm) | `libcrux-ml-kem` (Cryspen) | Formally verified (hax/F*), pure Rust, builds for wasm, used in production by several projects | **App-layer KEM (P1/P2)**: one implementation for every shell, in line with the one-core rule |
| | RustCrypto `ml-kem` 0.3.x | Self-declared "never independently audited"; an advisory (RUSTSEC-2026-0161) exists, details not checked | Not first choice |
| | `aws-lc-rs` | FIPS 140-3 validated ML-KEM, C library, native targets only (no wasm) | **TLS (P0)** |
| Web (browser) | WebCrypto ML-KEM / ML-DSA | Chrome origin trial only; no Safari or Firefox | Not yet. Use the Rust core in wasm instead. |
| | `@noble/post-quantum` | Popular pure-JS implementation; no independent audit confirmed | Only if TS must do it before the wasm path exists |
| Python (server, SDK) | pyca/cryptography ≥48 | ML-KEM and ML-DSA in the standard wheels (OpenSSL 3.5); prod has 50.0.0. Trail of Bits implemented it. | Server side of D6 and D8; Python SDK for D2 and D3 (PyNaCl has no PQ) |
| Swift | CryptoKit `MLKEM768` / `MLDSA65` (iOS 26+) | Apple's own, hybrid-ready; the deployment target is 26.2, so it is available everywhere | APNs device key (D8); everything else goes through the Rust core |
| Backup tooling | age (hybrid PQ recipients) or GnuPG 2.5 (ML-KEM composite) | Both shipped; check versions on prod | D5 |

**Size and speed of ML-KEM-768:**

| Item | Size |
|---|---|
| Public key | 1,184 B |
| Ciphertext | 1,088 B |
| Private key | 2,400 B, or a 64-byte seed |
| Shared secret | 32 B |

All three operations (KeyGen, Encaps, Decaps) take tens of microseconds
natively and well under 1 ms in wasm. That is negligible next to Argon2id
(64 MiB) or a network round trip. For reference, ML-DSA-65 has a 1,952-byte
public key and a 3,309-byte signature.

## 6. Migration order and verification

1. **P0-1 (TLS):** one Rust change. Rust check, Apple CI build and CLI E2E
   in CI; then a handshake probe proves X25519MLKEM768 with the deployed
   build.
2. **P0-2 (backups):** new recipient key, one nightly run, then the restore
   drill (`openmates-prod-backup-restore-drill.sh`) with the new key.
3. **P1:**
   - One Plan + Specification update first, because it changes encryption,
     Teams and pairing.
   - Shared hybrid-KEM module in `packages/openmates-rust/src/crypto/` with
     test vectors across Rust, wasm, Swift and Python.
   - Then identity v2 → OMDM2/OMTK2 → pairing v3.
   - Each step is backwards-readable and has interoperability tests, like
     the existing `*_ts_vectors.json`.
4. **P2:** reuse the same module.
5. **Every 6 months:** review NIST (FIPS 206, HQC), BSI, WebCrypto support
   and the platform passkey status.

## 7. Decisions needed from the owner

- Approve P0 (Rust TLS on aws-lc-rs; backup recipient re-key).
- Approve P1 as a Plan and Specification (hybrid identity, Team and Direct
  envelopes, pairing v3).

## 8. Implementation status (updated 11 Dec 2026)

Done in the code (dev):

- **P0-1 TLS.** The Rust core (CLI, TUI, Apple through UniFFI) uses rustls on
  aws-lc-rs with `prefer-post-quantum`; X25519MLKEM768 is the first key share
  of every ClientHello (`packages/openmates-rust/src/tls.rs`, proven by
  `tls_tests.rs` on a real ClientHello). ring is gone from the lock file. Every
  reqwest client is built through `tls::client_builder()`. The Apple build
  with aws-lc-rs passes on iOS, macOS and watchOS.
- **Live hybrid handshake confirmed (11 Dec 2026).** A full handshake with the
  core's own TLS config agrees on X25519MLKEM768 over TLS 1.3 with
  api.openmates.org, app.openmates.org and api.dev.openmates.org
  (`tls_tests.rs::live_handshake_with_openmates_negotiates_the_hybrid_group`,
  ignored by default, run with `--ignored` in E2B). A separate client offering
  only X25519MLKEM768 also completed handshakes with those hosts plus
  openmates.org and app.dev.openmates.org, so the production Caddy offers the
  hybrid group (no curve override).
- **P0-2 backups (code ready, production switch waits for the owner's go).**
  age v1.3.2 with an `age1pq1` (mlkem768x25519) recipient, pinned and
  checksum-verified installer, a guard that refuses classical or mixed
  recipients, a check that every finished file is mlkem768x25519 only before
  upload, and a restore drill that reads both the new `.tar.age` and the old
  `.tar.gpg`. The full round trip (real Vault snapshot, encrypt, decrypt,
  unseal with the restored key, transit decrypt) passes in isolation
  (`deployment/prod_server/backup/tests/pq_backup_roundtrip.sh`, CI workflow
  `prod-backup-pq-roundtrip.yml`).
- **X-Wing.** draft-connolly-cfrg-xwing-kem-11 on libcrux-ml-kem 0.0.12 and
  x25519-dalek (`crypto/xwing.rs`). It matches the draft's vectors, which
  pyca/cryptography 50 also reproduces independently. The envelope layer
  `crypto/pq_seal.rs` is byte-identical to vectors generated in Python.
- **Identity v2, OMDM2, OMTK2.** These are add-only X-Wing keys whose seed is
  stored master-wrapped. Clients prefer v2 and never fall back silently once
  a v2 copy exists. They dual-write v1 until 2027-03-31. v1 is retired only
  after a constant-time confirmed v2 and no legacy reader for 30 days. On
  claim, every sealed Team-key copy is deleted, which fixes the chained-key
  exposure (D-4). A per-chat lock serializes envelope writes. The background
  upgrade runs in small bounded passes on each Team list and resumes from the
  server state. A failure leaves v1 untouched.

Measured cost (Rust core, E2B 8 vCPU, crypto crates optimized, 200 runs
each): sealing one OMDM2/OMTK2 envelope takes 0.52 ms, opening one 0.64 ms,
and creating an X-Wing identity 0.13 ms. An envelope is 2.5 KB; v1 is about
0.2 KB. Opening a Direct chat adds one open (under 1 ms). A Team rotation adds
one seal per enrolled member, so 50 members cost about 26 ms, off the UI
thread. Both are well under the 50 ms target. Whole-flow before/after numbers
on web, CLI and Apple are still open (below).

- **Pairing v3 (step 2).** The receiver (CLI, TUI, Apple through the core)
  offers an ephemeral X-Wing key at initiate. The relay validates it (1216
  bytes), shows it and its key ID only to the approver, and relays the
  approver's version choice. A v3 approver binds the key ID into the pairing
  context and both OPAQUE identities, sends the X-Wing ciphertext with the
  bundle, and the bundle key is HKDF(session_key || ss_xwing, salt =
  SHA-256(ctx3 || ct), "openmates-pair-v3/bundle"). A substituted key breaks
  the OPAQUE login; a v2 bundle, a forged version or a changed ciphertext
  under v3 fails closed; the seed is zeroized after use. Older approvers and
  servers still pair as v2 until 2027-03-31 (the receiver retries initiate
  without the offer when a server refuses it).
- **Approvers on v3 (step 3).** The web (wasm in the auth Worker) and
  Apple (UniFFI) approvers now run the whole approving side in the core
  (`ApproverSession`: PIN, OPAQUE server role, context, bundle sealing and
  the grant secret, which never reaches the page or Swift). They choose v3
  whenever the receiver offered a valid key and refuse a malformed one; the
  Swift bundle sealing is deleted. Proven end to end in isolated CI: the
  native Rust CLI pairs through the web approver with an X-Wing ciphertext
  on the authorize request; the npm CLI (v2 receiver) and the web receiver
  still pair. Residual risk until the 2027-03-31 cut-over: a malicious relay
  can strip the offered key so both sides pair as v2 (classical security,
  as before).
- **Python SDK (step 2).** Reads OMDM2 with the same preference rules as the
  core (v2 first; a failing v2 with the key present is an error), recovers the
  X-Wing identity from the account record, and sends `pq-envelopes-v2`.
  Requires `cryptography>=47` (first release with ML-KEM).

- **Receivers through the core (11 Dec 2026).** The web receiver (wasm in
  the auth Worker, `browser_pair_receiver.rs`) and the Apple receiver
  (UniFFI, `pair_receiver.rs`) now run the receiving side in the core and
  offer the X-Wing key, so every first-party receiver pairs as v3 against a
  v3 approver. The old TypeScript (`@repo/pairing-crypto`) and Swift receiver
  crypto is deleted.
- **Rotation with old and new clients (11 Dec 2026).** Isolated E2E
  (`teams-key-rotation-mixed-fleet.spec.ts` and
  `teams-key-rotation-old-client-first.spec.ts`, one rotation each): the
  owner's new CLI rotates after removing a member; one member runs the
  released alpha.2 CLI (v1 only) and the new CLI side by side. Whichever
  claims first (the new CLI through OMTK2, or the old one through OMTK1), each
  reads the other's writes, the owner's web app reads the old client's write
  and the removed member is denied every chat.
  This found two bugs, both fixed: the server refused the rotating owner's
  own master-wrapped copy when it had no OMTK2 copy, and the core opened
  Team chats only with the current Team key, so chats from before a rotation
  became unreadable (`client/team_key_chain.rs` now uses the previous-key
  chain by the wrapper's epoch). The released alpha.2 keeps that second bug,
  so it cannot open chats older than a rotation; an update fixes it.
- **Hardening from the review.** A rotation upload from a client that sends
  `pq-envelopes-v2` must carry an OMTK2 copy for every enrolled member other
  than the uploader, even before the cut-over, and the server refuses an
  OMTK2 copy whose outer key ID is not the member's registered key ID.

Whole-flow timings (11 Dec 2026, isolated CI):

| Flow | Before | After | Added |
|---|---|---|---|
| CLI cold read (12 pairs, alpha.2 vs new) | 724 ms | 681 ms | none measurable |
| CLI Team chat read | 1585 ms | 1578 ms | none measurable |
| CLI Team write and read back | 5054 ms | 4869 ms | none measurable |
| CLI Direct chat message | 8411 ms | 8376 ms | none measurable |
| Apple pairing, approver side (v2 vs v3) | 17.05 ms | 18.39 ms | 1.6 ms in total |
| Native Direct chat open/send (core bench) | | | 0.85 ms |
| Native Team rotation, 50 members | | | 15.5 ms |
| Native hybrid TLS handshake | | | 0.25 ms |
| Web (wasm), every PQ step | | | under 50 ms each |

The CLI medians swing by up to ±250 ms between CI runs, because of server
response times: both CLIs make the same requests, and per-request offsets
show the new CLI starting each one no later than alpha.2. No flow adds
measurable time.

Since 12 Dec 2026 the CLI timing check gates on CPU time, which server
response times do not affect: each flow must add under 50 ms of CLI CPU
time (user plus system, measured per command). Wall clock time is still
measured, and a flow fails if it is more than 100 ms and 25 % slower than
alpha.2. Run of 12 Dec (isolated CI, medians, before → after):

| Flow | Wall clock | CPU time | Added CPU |
|---|---|---|---|
| CLI cold read | 577 → 581 ms | 28 → 29 ms | 1 ms |
| CLI Team chat read | 1299 → 1221 ms | 31 → 30 ms | none |
| CLI Team write and read back | 3648 → 3566 ms | 68 → 66 ms | none |
| CLI Direct chat message | 6024 → 5948 ms | 45 → 47 ms | 2 ms |

**Independent security review (11 Dec 2026).** A reviewer that had not
seen the work read the changes. Verdict: pass with findings, none critical.
The X-Wing combiner, the envelope bindings, pairing v3, TLS, the watchOS
path and rotation authorization were confirmed. Two medium findings were
fixed (classical-only rotation copies from v2 clients, unchecked OMTK2 key
ID). Two medium findings are tracked: the web page still receives the
decrypted pairing bundle (existing architecture, TASK-4056), and a relay
can force pairing v2 until the 2027-03-31 cut-over (TASK-1551). The `ring`
crate is absent from every client build.

- **Project remote access and sandbox (D7, 12 Dec 2026).** In the core,
  a requester adds an X-Wing offer, authenticated with the Project key and
  bound to its X25519 handshake, inside the Project-key encrypted request, so
  the relay cannot read or strip it. A source that supports it encapsulates
  and returns an authenticated answer. The session key mixes the X25519 and
  X-Wing secrets. A forged offer or answer fails closed. Until 2027-03-31
  older requesters and sources keep the classical session. The hosted
  sandbox also advertises an X-Wing key, and the device then seals the
  Project key grant as an X-Wing envelope with the same binding. CLI and TUI
  requesters and the native source host are hybrid now; web and Apple still
  run their own handshake code and become hybrid when it moves into the core.

Still open (tracked in the Task): the production backup switch (ships with
the next dev to main release); the web app has no Team key rotation or claim
yet (only the native clients rotate); web and Apple remote access onto the
core; chat-recovery envelopes (D6) and push preview sealing (D8).
