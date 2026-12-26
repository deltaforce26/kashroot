"""Constants for Google sign-in, sessions and profile/list sync."""

from __future__ import annotations

import datetime as dt

GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = ("accounts.google.com", "https://accounts.google.com")
GOOGLE_TOKEN_ALGORITHMS = ["RS256"]
GOOGLE_REQUIRED_CLAIMS = ["aud", "exp", "iss", "sub"]
GOOGLE_JWKS_TIMEOUT_SECONDS = 5
GOOGLE_JWKS_CACHE_SECONDS = 3600
GOOGLE_CLOCK_LEEWAY_SECONDS = 30

SESSION_COOKIE_NAME = "kashroot_session"
SESSION_COOKIE_PATH = "/v1"
SESSION_COOKIE_SAMESITE = "lax"
SESSION_LIFETIME = dt.timedelta(days=90)
SESSION_TOKEN_BYTES = 32
LOCAL_ENV = "local"

CSRF_HEADER = "X-Kashroot-Client"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
PRIVATE_PATHS = ("/v1/auth", "/v1/me")
CACHE_CONTROL_HEADER = "Cache-Control"
CACHE_CONTROL_NO_STORE = "no-store"

ERROR_INVALID_CREDENTIAL = "invalid_credential"
ERROR_SIGN_IN_UNAVAILABLE = "sign_in_unavailable"
ERROR_NOT_AUTHENTICATED = "not_authenticated"
ERROR_CSRF_HEADER_MISSING = "client_header_required"
ERROR_SYNC_DISABLED = "sync_disabled"
ERROR_REVISION_CONFLICT = "revision_conflict"
ERROR_UNKNOWN_CERTIFIER = "unknown_certifier_id"
ERROR_DUPLICATE_CLIENT_ID = "duplicate list client_id"
ERROR_DUPLICATE_CERTIFIER = "duplicate whitelist certifier_id"

MAX_CREDENTIAL_LENGTH = 8192
MAX_GOOGLE_SUB_LENGTH = 255
MAX_EMAIL_LENGTH = 320
MAX_DISPLAY_NAME_LENGTH = 120
MAX_PICTURE_URL_LENGTH = 2048
PICTURE_URL_SCHEME = "https://"
MAX_LISTS = 100
MAX_PLACES_PER_LIST = 500
MAX_CLIENT_ID_LENGTH = 64
MAX_LIST_NAME_LENGTH = 200
MAX_CERTIFIER_LABEL_LENGTH = 300
MAX_WHITELIST_ENTRIES = 200
MAX_REQUIRED_ATTRIBUTES = 20
SIGN_IN_ATTEMPTS = 2
DEFAULT_VERDICT_AT_SAVE = "unknown"
