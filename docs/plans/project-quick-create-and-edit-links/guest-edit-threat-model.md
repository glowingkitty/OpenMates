# Guest edit-link threat model

This is a proposal for the guest-edit phase of TASK-2885. The existing authenticated live relay checks Personal ownership or active Team membership. The public view-only route decrypts the shared item in the browser using fragment key material. A guest edit grant needs its own file-scoped authority.

| Boundary | Required control |
| --- | --- |
| Share authority | The server checks that the signed-in caller can manage sharing for this exact file on create, expiry changes and revoke. A guest edit grant authorizes only the selected file. Team ownership and Project membership rules still apply. |
| Link disclosure | Generate a high-entropy grant credential independently of the content key. Keep the content key in the URL fragment and pass it directly to the client core. Exclude fragment contents and grant credentials from analytics, logs, error reports, referrers and persistent browser state. |
| Guest transport | Keep guest messages on a dedicated collaboration socket. Check the browser origin, verify the grant before sending any ciphertext, and check its version and expiry again on every edit and subscription. Guests can submit edits and ephemeral presence. They cannot call account, AI, Project, billing, share-management or history-restore operations. |
| Editing abuse | Bound connections, edit rates, presence rates, message size and persistent growth per link and file. Apply admission limits per source as well. Limit guest display names and render them as text. Use isolated live state for each item and key epoch. |
| Revocation | Invalidate credentials and fan out disconnects across workers. Reject grant updates from stale connections and offline queues. Make the owner client generate a new file key, re-encrypt the authoritative head, and write the new wrappers for members that keep access. Fence writes during the transition so the old key cannot encrypt later revisions. A server-side transaction must coordinate grant invalidation and the epoch change. |
| Expiry | Check expiry on admission and while the connection stays open, including idle guests. Existing grants are permanent by default. A future link must use the current key epoch after revocation. |
| Recovery | Preserve an encrypted version before guest edits and record subsequent versions using the existing history. Restrict restore to authenticated owners with file write authority. A restore creates a new revision in the current epoch and syncs to connected editors. |
| Previously decrypted data | A link holder can retain content they already received or forward an active link. Revocation controls future access. The server still sees routing metadata, timing and ciphertext sizes. |

Personal live items currently use the initial embed key. Team live items can derive a packet key from the current Team key and the item ID. The guest path needs an item-level key epoch and only file-scoped key material. Team key rotation and file-grant revocation must still reject stale writes without distributing the Team key to a link holder.

Guest edits must survive when the owner is offline. The design review must cover durable ciphertext writes and retention when the guest is the only connected editor. Any guest checkpoint authorization must be limited to the grant's item and epoch and must preserve a recoverable pre-share revision. The history restore control stays owner-only.

Review the proposed guest socket, grant transitions, rotate-and-rewrap transaction, historical key access and failure recovery before implementing the protocol. Before dev deployment, review the threat model against the code, then verify expiry on an open connection, revocation during a concurrent edit, reconnection with an old link, encrypted history restore, and rejection of guest AI requests on the real stack.
