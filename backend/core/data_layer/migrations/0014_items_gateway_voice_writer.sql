-- Voice area (TASK-5733): the items gateway writer may also write the assistant
-- speech records voice calls and read-aloud use. They hold only metadata (ids,
-- status, versions, billing claims); audio and speakable text never live here.
-- Read access already comes from 0008's table loop, and 0011's loop lets any
-- trigger read the other application tables.
SET LOCAL search_path TO pg_catalog;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.assistant_speech_manifests,
    public.assistant_speech_segments
TO om_data_items_write;
