-- Synthetic ciphertext and an object reference for the isolated migration proof.
BEGIN;
INSERT INTO public.chats (id, hashed_user_id, encrypted_title, encrypted_chat_key, messages_v)
VALUES ('bbbbbbbb-6666-4000-8000-000000000001', repeat('a', 64), 'cipher:chat-title+/=', 'cipher:key==', 1);
INSERT INTO public.messages (id, chat_id, hashed_user_id, encrypted_content, role)
VALUES ('bbbbbbbb-6666-4000-8000-000000000002', 'bbbbbbbb-6666-4000-8000-000000000001',
        repeat('a', 64), 'cipher:message🔒+/=', 'user');
INSERT INTO public.embeds (
    id, embed_id, hashed_user_id, encrypted_content, file_path, s3_file_keys, encryption_mode
) VALUES (
    'bbbbbbbb-6666-4000-8000-000000000003', 'proof-embed', repeat('a', 64),
    'cipher:embed==', 'fixture/object', '["fixture/object"]', 'client'
);
INSERT INTO public.user_daily_inspirations (id, daily_inspiration_id, hashed_user_id, encrypted_phrase)
VALUES ('bbbbbbbb-6666-4000-8000-000000000004', 'proof-inspiration', repeat('a', 64), 'cipher:inspiration==');
INSERT INTO public.reminders (id, hashed_user_id, encrypted_user_id, encrypted_prompt, vault_key_id, status)
VALUES ('bbbbbbbb-6666-4000-8000-000000000005', repeat('a', 64),
        'vault:v1:fixture-owner==', 'vault:v1:fixture-prompt==', 'fixture-key', 'pending');
INSERT INTO public.user_chat_preferences (
    id, hashed_user_id, chat_id, encrypted_selected_ai_model, preference_v, updated_at
) VALUES (
    'bbbbbbbb-6666-4000-8000-000000000006', repeat('a', 64), 'bbbbbbbb-6666-4000-8000-000000000001',
    'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=', 3, 1767398400
);
COMMIT;
