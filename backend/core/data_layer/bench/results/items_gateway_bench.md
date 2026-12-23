# Directus vs Rust items gateway (host e2b.local, 8 CPUs)

- containers: none (native processes)
- data_layer_binary_bytes: 13631016
- directus: 11.5.1
- directus_extensions: repository extensions loaded
- failed_migrations: none
- kernel: 6.1.190+
- node: v22.24.0
- postgres: 15.20 (Debian 15.20-0+deb12u1)
- postgres_settings: apt defaults
- rustc: rustc 1.98.1 (48a229cea 2026-09-01)
- seed: synthetic parity hot-path seed
- started_at: 2026-12-23T14:27:09Z

## Start time (process start to first healthy response)

| backend | runs (s) | mean (s) |
|---|---|---|
| directus | [3.101, 3.002, 3.129] | 3.077 |
| rust | [0.085, 0.085, 0.147] | 0.106 |

## Read latency, all hot cases pooled (ms)

| backend | n | p50 | p95 | p99 | mean |
|---|---|---|---|---|---|
| directus | 39600 | 19.14 | 30.127 | 35.071 | 20.592 |
| rust | 39600 | 1.098 | 1.781 | 3.628 | 1.166 |

## Read latency per case (ms)

| case | directus p50/p95/p99 | rust p50/p95/p99 | p50 | p95 | errors d/r |
|---|---|---|---|---|---|
| embed_by_id | 18.741/27.451/30.862 | 1.071/1.394/1.664 | 17.5x faster | 19.7x faster | 0/0 |
| embed_window_first | 19.062/27.018/31.439 | 1.169/1.504/1.724 | 16.3x faster | 18.0x faster | 0/0 |
| embed_by_hashed_chat_in | 19.047/26.545/31.304 | 1.179/1.523/1.769 | 16.2x faster | 17.4x faster | 0/0 |
| embed_by_hashed_embed_in | 18.783/27.029/32.722 | 1.155/1.581/1.838 | 16.3x faster | 17.1x faster | 0/0 |
| embed_keys_chat_scope | 18.382/26.136/29.887 | 0.992/1.31/1.529 | 18.5x faster | 20.0x faster | 0/0 |
| embed_keys_master_in | 18.286/25.14/29.136 | 0.999/1.327/1.541 | 18.3x faster | 18.9x faster | 0/0 |
| embed_keys_window_or_in | 19.117/27.099/31.654 | 1.093/1.447/1.726 | 17.5x faster | 18.7x faster | 0/0 |
| embed_keys_master_only | 17.995/25.613/30.792 | 1.003/1.322/1.526 | 17.9x faster | 19.4x faster | 0/0 |
| chat_metadata_fieldset_0 | 18.253/25.832/30.173 | 1.114/1.476/1.68 | 16.4x faster | 17.5x faster | 0/0 |
| chat_metadata_fieldset_1 | 18.178/25.477/29.569 | 1.11/1.423/1.749 | 16.4x faster | 17.9x faster | 0/0 |
| chat_metadata_fieldset_2 | 19.009/29.583/32.494 | 1.137/1.582/1.818 | 16.7x faster | 18.7x faster | 0/0 |
| chat_metadata_fieldset_3 | 19.311/29.501/35.384 | 1.145/1.575/1.968 | 16.9x faster | 18.7x faster | 0/0 |
| chat_metadata_fieldset_4 | 18.184/26.389/29.655 | 1.093/1.444/1.698 | 16.6x faster | 18.3x faster | 0/0 |
| chat_metadata_fieldset_5 | 19.137/28.371/34.515 | 1.097/1.414/1.705 | 17.4x faster | 20.1x faster | 0/0 |
| chats_metadata_batch_in | 19.504/31.146/37.108 | 1.336/1.918/2.368 | 14.6x faster | 16.2x faster | 0/0 |
| chat_access_fields | 19.194/30.336/35.783 | 1.018/1.406/1.921 | 18.9x faster | 21.6x faster | 0/0 |
| user_chats_metadata | 18.924/29.173/31.342 | 1.183/1.574/1.865 | 16.0x faster | 18.5x faster | 0/0 |
| user_chats_metadata_offset | 19.846/29.885/32.799 | 1.173/1.526/1.756 | 16.9x faster | 19.6x faster | 0/0 |
| team_chats_metadata | 19.966/31.176/35.4 | 1.207/1.754/2.077 | 16.5x faster | 17.8x faster | 0/0 |
| warming_chats_pinned_sort | 22.226/32.657/37.75 | 1.334/1.883/2.179 | 16.7x faster | 17.3x faster | 0/0 |
| warming_chats_pinned_sort_offset | 19.297/30.821/41.471 | 1.181/1.552/1.794 | 16.3x faster | 19.9x faster | 0/0 |
| warming_team_chats | 18.749/27.954/32.059 | 1.151/1.564/1.768 | 16.3x faster | 17.9x faster | 0/0 |
| user_chat_count_aggregate | 18.568/29.2/34.604 | 0.978/1.371/1.578 | 19.0x faster | 21.3x faster | 0/0 |
| team_chat_count_aggregate | 20.555/31.434/35.338 | 0.996/1.655/3.05 | 20.6x faster | 19.0x faster | 0/0 |
| chat_hierarchy_limit_minus_one | 23.99/34.305/42.375 | 1.234/2.289/5.113 | 19.4x faster | 15.0x faster | 0/0 |
| message_exists_by_client_id | 20.888/30.148/33.51 | 1.217/1.67/2.017 | 17.2x faster | 18.1x faster | 0/0 |
| message_exists_in_chat | 19.59/30.466/33.618 | 1.02/1.374/1.659 | 19.2x faster | 22.2x faster | 0/0 |
| message_count_aggregate | 19.687/29.505/32.961 | 1.064/1.446/1.84 | 18.5x faster | 20.4x faster | 0/0 |
| messages_default_limit_over_100 | 21.466/31.597/34.097 | 1.441/1.939/2.462 | 14.9x faster | 16.3x faster | 0/0 |
| messages_all_limit_minus_one | 24.361/36.907/42.499 | 3.348/4.696/7.462 | 7.3x faster | 7.9x faster | 0/0 |
| messages_cursor_before_ts | 20.655/32.389/35.295 | 1.658/2.37/4.029 | 12.5x faster | 13.7x faster | 0/0 |
| messages_cursor_or_ties | 18.298/27.897/30.391 | 0.55/0.73/0.966 | 33.3x faster | 38.2x faster | 900/900 |
| messages_sort_ties_page2 | 19.234/30.138/33.628 | 1.255/1.713/3.199 | 15.3x faster | 17.6x faster | 0/0 |
| drafts_for_user | 18.756/29.389/31.804 | 1.031/1.348/1.546 | 18.2x faster | 21.8x faster | 0/0 |
| draft_for_chat | 18.477/29.108/32.211 | 1.017/1.383/1.661 | 18.2x faster | 21.0x faster | 0/0 |
| new_chat_suggestions | 18.544/26.878/29.971 | 0.983/1.354/1.542 | 18.9x faster | 19.9x faster | 0/0 |
| usage_daily_chat_summaries | 18.301/28.857/31.557 | 1.007/1.4/1.593 | 18.2x faster | 20.6x faster | 0/0 |
| usage_entries_star | 18.58/29.234/31.924 | 1.009/1.365/1.611 | 18.4x faster | 21.4x faster | 0/0 |
| usage_entries_offset | 18.372/28.258/31.132 | 1.009/1.326/1.527 | 18.2x faster | 21.3x faster | 0/0 |
| billing_profile_directus_users | 18.253/26.445/31.01 | 0.937/1.242/1.443 | 19.5x faster | 21.3x faster | 0/0 |
| billing_profile_by_id | 18.127/26.166/29.413 | 0.9/1.182/1.388 | 20.1x faster | 22.1x faster | 0/0 |
| team_memberships_for_user | 19.09/28.927/31.384 | 0.999/1.317/1.539 | 19.1x faster | 22.0x faster | 0/0 |
| teams_by_hashed_in | 20.222/31.89/35.046 | 1.119/1.664/2.007 | 18.1x faster | 19.2x faster | 0/0 |
| team_wrappers | 21.107/34.078/38.948 | 1.1/1.685/3.041 | 19.2x faster | 20.2x faster | 0/0 |

## Reads where Rust is slower than Directus on p50, p95 or p99

- none

## Write latency (ms)

| collection | op | directus p50/p95/p99 | rust p50/p95/p99 | p50 | errors d/r |
|---|---|---|---|---|---|
| chats | create | 28.448/37.974/43.498 | 2.951/4.396/8.342 | 9.6x faster | 0/0 |
| chats | delete | 25.0/34.213/41.75 | 2.017/3.302/5.695 | 12.4x faster | 0/0 |
| messages | create | 26.5/35.042/39.768 | 2.855/3.771/5.333 | 9.3x faster | 0/0 |
| messages | delete | 23.898/32.017/36.411 | 1.814/2.548/3.858 | 13.2x faster | 0/0 |
| drafts | create | 29.753/37.906/45.886 | 3.279/5.205/9.279 | 9.1x faster | 0/0 |
| drafts | delete | 26.909/35.681/40.914 | 2.161/3.443/6.346 | 12.5x faster | 0/0 |
| embeds | create | 26.577/35.098/40.744 | 2.698/4.11/6.542 | 9.9x faster | 0/0 |
| embeds | delete | 24.34/31.922/36.976 | 1.919/2.921/4.87 | 12.7x faster | 0/0 |

Writes where Rust is slower: none

## Load: mixed hot reads, backend alone, closed-loop worker processes

| workers | backend | req/s | p50 | p95 | p99 | errors | RSS peak MB | RSS avg MB | app CPU s/1000 req | postgres CPU s/1000 req |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | directus | 39.3 | 25.146 | 33.589 | 38.457 | 20 | 457.6 | 407.8 | 28.74 | 0.611 |
| 1 | rust | 1442.2 | 0.608 | 1.073 | 2.889 | 644 | 14.0 | 13.7 | 0.326 | 0.26 |
| 8 | directus | 43.7 | 175.088 | 280.445 | 325.707 | 20 | 475.3 | 452.7 | 27.117 | 0.606 |
| 8 | rust | 5809.6 | 1.198 | 2.693 | 4.338 | 2656 | 16.1 | 15.8 | 0.321 | 0.215 |
| 32 | directus | 40.1 | 763.243 | 1117.028 | 3525.759 | 16 | 508.9 | 484.8 | 29.302 | 0.524 |
| 32 | rust | 4926.9 | 6.28 | 9.711 | 12.197 | 2303 | 17.0 | 16.8 | 0.356 | 0.234 |

## Memory idle (after warm-up and a quiet period)

| backend | idle RSS MB | idle CPU % of a core | RSS after load MB |
|---|---|---|---|
| directus | 330.2 | 1.1 | 504.6 |
| rust | 13.0 | 0.0 | 17.0 |

Conditions: both services native in one sandbox against the same Postgres and seed; the load generator shares the CPUs with the service under test; synthetic seed data; Postgres version differs from production.
