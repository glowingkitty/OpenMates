SET LOCAL search_path TO pg_catalog;

-- Embed revision epoch check. 0067's port of requireRevisionCipherEpoch
-- (embed-version-transaction/src/operations.js) inverted the early return: the
-- extension accepts a revision as unframed when the current ciphertext and every
-- next ciphertext carry no OMRV1 epoch, but 0067 required "no unframed next
-- ciphertext" there, so every plain (personal or legacy) revision was refused
-- with team_key_epoch_conflict. Same signature; the refusals are unchanged: no
-- team, a current epoch above the team epoch, or any next ciphertext that is
-- unframed or framed with another epoch.
CREATE OR REPLACE FUNCTION public.openmates_embed_check_epoch(
    team_found boolean, team_epoch integer, current_cipher text, next_ciphers text[], affected boolean
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $check$
DECLARE
    current_epoch integer;
    next_text text;
    next_epoch integer;
    any_framed boolean := false;
    any_unframed boolean := false;
    any_mismatch boolean := false;
BEGIN
    current_epoch := public.openmates_embed_revision_epoch(current_cipher);
    FOREACH next_text IN ARRAY next_ciphers LOOP
        IF next_text IS NOT NULL THEN
            next_epoch := public.openmates_embed_revision_epoch(next_text);
            IF next_epoch IS NULL THEN
                any_unframed := true;
            ELSE
                any_framed := true;
                IF NOT team_found OR next_epoch IS DISTINCT FROM team_epoch THEN
                    any_mismatch := true;
                END IF;
            END IF;
        END IF;
    END LOOP;
    -- nextEpochs.every(epoch === null): no next ciphertext carries an epoch.
    IF NOT (affected AND team_found AND coalesce(team_epoch, 0) > 1)
       AND current_epoch IS NULL AND NOT any_framed THEN
        RETURN false;
    END IF;
    IF NOT team_found OR (current_epoch IS NOT NULL AND current_epoch > team_epoch)
       OR any_unframed OR any_mismatch THEN
        RAISE EXCEPTION 'team_key_epoch_conflict' USING ERRCODE = 'OM409';
    END IF;
    RETURN true;
END;
$check$;
