"""obs.temp_api_keys: short-lived API keys an admin makes in Admin › Site for the auto photometry API
(/api/v1/auto_phot, app/blueprints/web_api/auto_phot_v1.py), e.g. to hand to a script or an assistant for an hour.

Stored as sha256 like user keys; the key itself is shown once. ``rerun`` lets the key queue reruns too."""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from psycopg2 import extras

from . import get_db_connection

PREFIX = 'ktmp_'
_ensured = False


def _ensure(cur):
    global _ensured
    if _ensured:
        return
    cur.execute("""
        CREATE TABLE IF NOT EXISTS obs.temp_api_keys (
            id          BIGSERIAL PRIMARY KEY,
            key_hash    TEXT NOT NULL UNIQUE,
            hint        TEXT NOT NULL,
            label       TEXT NOT NULL DEFAULT '',
            rerun       BOOLEAN NOT NULL DEFAULT FALSE,
            created_by  TEXT NOT NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
            expires_at  TIMESTAMPTZ NOT NULL,
            revoked_at  TIMESTAMPTZ,
            last_used   TIMESTAMPTZ,
            uses        INTEGER NOT NULL DEFAULT 0
        )
    """)
    cur.connection.commit()
    _ensured = True


def _hash(key):
    return hashlib.sha256(key.encode('utf-8')).hexdigest()


def _row(r):
    d = dict(r)
    d.pop('key_hash', None)
    for k in ('created_at', 'expires_at', 'revoked_at', 'last_used'):
        if d.get(k) is not None:
            d[k] = d[k].isoformat(timespec='seconds')
    return d


def create(created_by, hours, label='', rerun=False):
    """(key, row): a new key valid for ``hours``."""
    key = PREFIX + secrets.token_urlsafe(24)
    exp = datetime.now(timezone.utc) + timedelta(hours=hours)
    with get_db_connection() as conn:
        cur = conn.cursor(cursor_factory=extras.RealDictCursor)
        _ensure(cur)
        cur.execute("INSERT INTO obs.temp_api_keys (key_hash, hint, label, rerun, created_by, expires_at) "
                    "VALUES (%s, %s, %s, %s, %s, %s) RETURNING *",
                    (_hash(key), key[-4:], (label or '')[:80], bool(rerun), created_by, exp))
        row = cur.fetchone()
        conn.commit()
    return key, _row(row)


def lookup(key):
    """The live row of a presented key (counted as a use), or None (unknown, expired or revoked)."""
    key = (key or '').strip()
    if not key.startswith(PREFIX) or len(key) > 128:
        return None
    with get_db_connection() as conn:
        cur = conn.cursor(cursor_factory=extras.RealDictCursor)
        _ensure(cur)
        cur.execute("UPDATE obs.temp_api_keys SET last_used = now(), uses = uses + 1 "
                    "WHERE key_hash = %s AND revoked_at IS NULL AND expires_at > now() RETURNING *", (_hash(key),))
        row = cur.fetchone()
        conn.commit()
    return _row(row) if row else None


def recent(limit=30):
    with get_db_connection() as conn:
        cur = conn.cursor(cursor_factory=extras.RealDictCursor)
        _ensure(cur)
        cur.execute("SELECT * FROM obs.temp_api_keys WHERE expires_at > now() - interval '7 days' "
                    "ORDER BY created_at DESC LIMIT %s", (limit,))
        return [_row(r) for r in cur.fetchall()]


def revoke(key_id):
    with get_db_connection() as conn:
        cur = conn.cursor()
        _ensure(cur)
        cur.execute("UPDATE obs.temp_api_keys SET revoked_at = now() WHERE id = %s AND revoked_at IS NULL", (key_id,))
        n = cur.rowcount
        conn.commit()
    return n > 0
