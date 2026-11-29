-- ============================================================================
-- APON BAZAR — Stage 2B Server-Side Auth Sessions & Security State Migration
-- Target: Supabase PostgreSQL (PREPARED ONLY — DO NOT AUTO-EXECUTE IN STAGE 2B)
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.user_security_state (
  user_id TEXT PRIMARY KEY,
  token_version INTEGER NOT NULL DEFAULT 1 CHECK (token_version >= 1),
  last_session_revoked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  primary_role TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 1,
  csrf_token_hash TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT,
  user_agent TEXT,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id
  ON public.auth_sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires_at
  ON public.auth_sessions (expires_at);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_active
  ON public.auth_sessions (user_id, revoked_at, expires_at);

ALTER TABLE public.user_security_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own auth sessions" ON public.auth_sessions;
CREATE POLICY "Users can view own auth sessions"
  ON public.auth_sessions
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid()::text);

DROP POLICY IF EXISTS "Service role manages auth sessions" ON public.auth_sessions;
CREATE POLICY "Service role manages auth sessions"
  ON public.auth_sessions
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Service role manages user security state" ON public.user_security_state;
CREATE POLICY "Service role manages user security state"
  ON public.user_security_state
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Execute only when reverting Stage 2B session schema)
-- ============================================================================
-- BEGIN;
-- DROP POLICY IF EXISTS "Service role manages user security state" ON public.user_security_state;
-- DROP POLICY IF EXISTS "Service role manages auth sessions" ON public.auth_sessions;
-- DROP POLICY IF EXISTS "Users can view own auth sessions" ON public.auth_sessions;
-- DROP TABLE IF EXISTS public.auth_sessions;
-- DROP TABLE IF EXISTS public.user_security_state;
-- COMMIT;
