SET LOCAL search_path TO pg_catalog;

-- Billing reservation reconciliation, one reservation per transaction.
-- 0069's openmates_sco_reconcile_billing_reservations ran the whole batch (up to
-- 50 candidates) in one transaction, holding every personal owner's
-- storage-billing advisory lock until the end, and one failing candidate rolled
-- back the others. The extension (reconcileBillingReservations) reads the
-- candidates first and commits each one on its own, all at one request time.
-- The data layer now does the same: it calls openmates_sco_reconcile_candidates
-- once and openmates_sco_reconcile_reservation per id, each as its own statement
-- (so its own transaction), with the same `at`. The batch function stays for
-- rollback only; the endpoint no longer calls it.

-- The candidate query of reconcileBillingReservations, without locks.
CREATE FUNCTION public.openmates_sco_reconcile_candidates(input jsonb, at timestamptz) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    PERFORM public.openmates_sco_body(input, ARRAY['protocol_version']);
    RETURN coalesce(ARRAY(
        SELECT entry.id FROM public.billing_reservations AS entry
         WHERE entry.state = 'reserved' AND entry.review_requested_at IS NULL
           AND entry.review_after_at <= at
         ORDER BY entry.review_after_at ASC LIMIT 50), ARRAY[]::uuid[]);
END;
$f$;

-- One candidate: NULL when it no longer qualifies, {"state":"settled"} when its
-- charge exists, otherwise the review record the extension returns.
CREATE FUNCTION public.openmates_sco_reconcile_reservation(candidate uuid, at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    subject record;
    rsv public.billing_reservations%ROWTYPE;
    actual integer; found_charge boolean; outbox_state text;
BEGIN
    SELECT entry.subject_kind, entry.subject_hash INTO subject
      FROM public.billing_reservations AS entry WHERE entry.id = candidate;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    -- Same lock order as personal charges: the owner's billing lock, then the row.
    IF subject.subject_kind = 'personal' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('storage-billing:' || subject.subject_hash, 0));
    END IF;
    SELECT * INTO rsv FROM public.billing_reservations AS entry WHERE entry.id = candidate FOR UPDATE;
    IF NOT FOUND OR rsv.state <> 'reserved' OR rsv.review_requested_at IS NOT NULL
       OR rsv.review_after_at > at THEN
        RETURN NULL;
    END IF;
    IF rsv.subject_kind = 'personal' THEN
        SELECT identity.charged_credits, true INTO actual, found_charge
          FROM public.billing_charge_identities AS identity
         WHERE identity.charge_id = rsv.charge_id AND identity.hashed_user_id = rsv.subject_hash LIMIT 1;
    ELSE
        SELECT -event.amount, true INTO actual, found_charge
          FROM public.team_credit_events AS event
         WHERE event.event_id = rsv.charge_id AND event.hashed_team_id = rsv.subject_hash
           AND event.event_type = 'deduction' LIMIT 1;
    END IF;
    IF coalesce(found_charge, false) THEN
        UPDATE public.billing_reservations AS entry
           SET state = 'settled', actual_credits = actual, updated_at = at, settled_at = at
         WHERE entry.id = rsv.id;
        RETURN jsonb_build_object('state', 'settled');
    END IF;
    IF rsv.subject_kind = 'personal' THEN
        SELECT pending.state INTO outbox_state FROM public.billing_settlement_outbox AS pending
         WHERE pending.charge_id = rsv.charge_id AND pending.hashed_user_id = rsv.subject_hash LIMIT 1;
    END IF;
    UPDATE public.billing_reservations AS entry
       SET review_requested_at = at, updated_at = at WHERE entry.id = rsv.id;
    RETURN jsonb_build_object('state', 'review',
        'subject_kind', rsv.subject_kind, 'subject_hash', rsv.subject_hash, 'charge_id', rsv.charge_id,
        'reason', CASE WHEN outbox_state IN ('pending', 'retry_scheduled', 'manual_review') THEN 'pending_settlement'
                       WHEN coalesce(rsv.encrypted_intent, '') <> '' THEN 'response_recorded'
                       ELSE 'unresolved_dispatch' END);
END;
$f$;

REVOKE ALL ON FUNCTION public.openmates_sco_reconcile_candidates(jsonb, timestamptz),
    public.openmates_sco_reconcile_reservation(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_sco_reconcile_candidates(jsonb, timestamptz),
    public.openmates_sco_reconcile_reservation(uuid, timestamptz) TO om_data_sub_chat_orchestration;
