-- Removes the draft functions. The table and any saved drafts are kept; the site then simply stops saving and restoring.
drop function if exists public.ux_draft_touch(uuid, uuid, text[]);
drop function if exists public.ux_draft_save(uuid, uuid, jsonb, text[], bigint);
drop function if exists public.ux_draft_discard(uuid, uuid);
drop function if exists public.ux_draft_claim_expired(int);
