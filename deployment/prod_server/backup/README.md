# Nightly production backup

First line of defence for the production core server (TASK-5693, owner decision
of 15 Nov 2026). A copy at a different provider is out of scope for now
(review planned for 15 Dec 2026).

## What is backed up

One encrypted file per night, `openmates-prod-<UTC timestamp>.tar.age` (legacy copies: `.tar.gpg`), holding:

| Part | Content |
|---|---|
| `core.tar.gz` | `openmates server backup`: full Postgres dump (`pg_dump --clean`), runtime `.env`, runtime `config/` |
| `vault.tar.gz` | Vault file storage (`openmates-vault-data`) and vault-setup data (`openmates-vault-setup-data`: `unseal.key`, `api.token`) |
| `manifest.json`, `checksums.sha256` | Creation time, image tag, sizes, SHA-256 of both parts |

Vault is paused (`docker pause`) only while its volume is copied, so the
snapshot is consistent. `after-run` unpauses it on every exit path.

User uploads already live in object storage and are not part of this backup.

## Encryption and keys

The backup is encrypted on prod **before** upload. Prod holds only a public
recipient, so the nightly job cannot read older backups.

### Post-quantum hybrid (age, target format)

- `age` >= 1.3 with an ML-KEM-768 + X25519 hybrid key (`age-keygen -pq`;
  recipient `age1pq1...`, identity `AGE-SECRET-KEY-PQ-1...`). Files are named
  `openmates-prod-<stamp>.tar.age`; `manifest.json` carries
  `"encryption": "age-mlkem768x25519"`.
- Used whenever `~/.config/openmates-backup/recipient.age` exists. The file must
  hold exactly one non-comment line starting with `age1pq1`; anything else
  (a classical `age1...` recipient, several recipients) is refused, so a backup is
  never encrypted to a classical or mixed recipient. After encrypting, the job
  checks with `age-inspect` that the file has only the `mlkem768x25519` stanza.
- age is installed with `openmates-prod-backup-install-age.sh`: official
  FiloSottile/age release (v1.3.2), SHA-256 pinned in the script, installs
  `age`, `age-keygen`, `age-inspect` into `~/openmates-backup/bin` (mode 755).
- Identity (private) locations: prod Vault `kv/providers/prod_backup`, field
  `age_pq_identity_b64` (base64 of the identity file), and the off-prod recovery
  copy on the dev server in `/home/superdev/.config/openmates-prod-backup-recovery/`
  (mode 700). Prod itself gets only `recipient.age`. Keep a copy in the owner's
  password manager. Anyone with the identity and the object storage keys can read
  every backup.

### GnuPG Curve25519 (legacy until the switch)

Without `recipient.age` the job still encrypts with GnuPG to
`~/.config/openmates-backup/recipient.asc` (`.tar.gpg`, manifest
`"encryption": "gpg-cv25519"`). Its private key is in prod Vault
(`kv/providers/prod_backup`, field `gpg_private_key_b64`, imported through
`SECRET__PROD_BACKUP__GPG_PRIVATE_KEY_B64`) and in the same recovery directory.

### Switch from GnuPG to age

1. On the dev host, in the recovery directory: `age-keygen -pq -o age-identity.txt`
   (mode 600), `age-keygen -y age-identity.txt > recipient.age`.
2. Store the identity in prod Vault field `age_pq_identity_b64`.
3. On prod: run `openmates-prod-backup-install-age.sh`, then copy only
   `recipient.age` to `~/.config/openmates-backup/recipient.age`.
4. Run one backup (`sudo systemctl start openmates-prod-backup.service`); the log
   says `encryption format: age-mlkem768x25519`.
5. Run the restore drill (below) with the identity on stdin; it must pass.
6. Keep the GnuPG private key until the last `.tar.gpg` copy has aged out (7
   copies, so 7 days after the first `.tar.age`), then retire it. Pruning handles
   both suffixes, ordered by timestamp.

An isolated check of the whole chain (throwaway Vault, snapshot, age encrypt,
decrypt, second Vault unsealed with the restored key, transit decrypt) is
`tests/pq_backup_roundtrip.sh` (needs docker and age; with
`OPENMATES_REQUIRE_PQ_BACKUP_ROUNDTRIP=1` missing tools fail instead of skipping).

## Storage, retention, size

- Hetzner Object Storage, dedicated bucket (name and location in
  `~/.config/openmates-backup/backup.env` on prod), prefix `prod/nightly/`.
  `prod/state/latest.json` names the newest verified copy.
- The job keeps the newest 7 copies and deletes older ones, but only after a
  new copy was uploaded and its size verified. A stalled job therefore never
  ages out the last good backups. Incomplete multipart uploads expire after
  one day (bucket lifecycle rule).

## Schedule and alerts

| Unit | When | Alert |
|---|---|---|
| `openmates-prod-backup.timer` | 02:30 UTC daily (+ up to 10 min) | Discord on any failed, killed or timed-out run (`ExecStopPost`) |
| `openmates-prod-backup-watchdog.timer` | hourly | Discord when the last verified upload is older than 26 h; repeats every 24 h |

Both use the production runtime-health Discord webhook from the runtime `.env`
(`OPENMATES_RUNTIME_HEALTH_DISCORD_WEBHOOK_URL_PRODUCTION`).

## Install or update on prod

```bash
mkdir -p ~/openmates-backup ~/.config/openmates-backup
cp deployment/prod_server/backup/*.sh ~/openmates-backup/   # from a checkout or via scp
cp backup.env.example ~/.config/openmates-backup/backup.env  # fill bucket/region, chmod 600
cp <age pq recipient> ~/.config/openmates-backup/recipient.age   # or the legacy recipient.asc
~/openmates-backup/openmates-prod-backup-install-age.sh
sudo cp deployment/prod_server/backup/systemd/* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now openmates-prod-backup.timer openmates-prod-backup-watchdog.timer
```

Run one backup now: `sudo systemctl start openmates-prod-backup.service`, then
`journalctl -u openmates-prod-backup.service -n 50`.

## Restore

The restore drill is the restore procedure, minus the switch-over:

```bash
./scripts/prod-ssh.sh "~/openmates-backup/openmates-prod-backup-restore-drill.sh --key-stdin" \
  < /home/superdev/.config/openmates-prod-backup-recovery/age-identity.txt   # legacy .tar.gpg copies: prod-backup-private-key.asc
```

It downloads the newest copy, picks age or GnuPG by its suffix, decrypts it, checks all checksums, restores
Postgres and Vault into throwaway containers without network, unseals that
Vault with the restored unseal key, and decrypts one server-encrypted username
from the restored database with the restored Vault (prints only its length).
Everything it creates is removed at the end.

For a real recovery, decrypt the same way, then on the target server:
`openmates server restore --file core.tar.gz` (database, `.env`, config), and
replace the contents of the `openmates-vault-data` and
`openmates-vault-setup-data` volumes with `vault.tar.gz` before starting Vault.
