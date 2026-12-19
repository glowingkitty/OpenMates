-- File-processing area (TASK-5733): the items gateway writer may also write the
-- upload records (upload_files: encrypted file index, storage keys, scan state)
-- and image enhancement jobs. File bytes live in object storage, never here.
-- Reads come from 0008's table loop; 0011's loop lets triggers read other tables.
SET LOCAL search_path TO pg_catalog;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.upload_files,
    public.image_enhance_jobs
TO om_data_items_write;
