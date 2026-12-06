-- Replication monitoring (src/replication-check.ts, docs/operations.md
-- "Monitoring replication"): the state of this node's replication slots (the
-- changes it keeps for the other nodes) and subscriptions (the changes it
-- receives), read by the scheduled check job as the API role.
--
-- Only objects named mc_sub_% (scripts/replication-setup.sh) are reported.
-- Like the other ops functions, this is SECURITY DEFINER with a fixed
-- search_path, so the API role only needs EXECUTE (scripts/api-role-setup.sh).

CREATE OR REPLACE FUNCTION ops.replication_health()
RETURNS TABLE (
  kind text,
  name text,
  active boolean,
  wal_status text,
  retained_wal_bytes bigint,
  enabled boolean,
  worker_running boolean,
  last_msg_receipt_time timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  -- Publisher side: WAL kept for a subscriber on another node.
  SELECT 'slot'::text,
         s.slot_name::text,
         s.active,
         s.wal_status::text,
         pg_wal_lsn_diff(pg_current_wal_lsn(), s.restart_lsn)::bigint,
         NULL::boolean,
         NULL::boolean,
         NULL::timestamptz
    FROM pg_replication_slots s
   WHERE s.slot_name LIKE 'mc\_sub\_%'
  UNION ALL
  -- Subscriber side: the apply worker (relid IS NULL) of each subscription.
  SELECT 'subscription'::text,
         sub.subname::text,
         NULL::boolean,
         NULL::text,
         NULL::bigint,
         sub.subenabled,
         st.pid IS NOT NULL,
         st.last_msg_receipt_time
    FROM pg_subscription sub
    LEFT JOIN pg_stat_subscription st
           ON st.subid = sub.oid AND st.relid IS NULL
   WHERE sub.subname LIKE 'mc\_sub\_%'
     AND sub.subdbid = (SELECT oid FROM pg_database WHERE datname = current_database())
$$;

REVOKE ALL ON FUNCTION ops.replication_health() FROM PUBLIC;
