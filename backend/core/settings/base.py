from __future__ import annotations

import os
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlparse

from corsheaders.defaults import default_headers

BASE_DIR = Path(__file__).resolve().parent.parent.parent
LOCAL_DEV_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"]
LOCAL_DEV_SECRET_KEY = "local-development-only-secret-key"
MIN_DJANGO_SECRET_KEY_LENGTH = 50
MIN_JWT_SIGNING_KEY_LENGTH = 32
DISALLOWED_SECRET_VALUES = {
    "change-me",
    "change-this-local-key",
    "ci-only-deploy-validation-secret-key",
    "local-development-only-secret-key",
    "unsafe-dev-key",
    "your-real-secret-key",
}


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "t", "yes", "y", "on"}


def _parse_list(value: str | None, default: list[str]) -> list[str]:
    if not value:
        return default
    return [item.strip() for item in value.split(",") if item.strip()]


def _parse_choice(value: str | None, default: str, allowed: set[str], name: str) -> str:
    candidate = (value or default).strip()
    if candidate not in allowed:
        raise RuntimeError(f"{name} must be one of: {', '.join(sorted(allowed))}.")
    return candidate


def _parse_int(
    value: str | None,
    default: int,
    *,
    minimum: int | None = None,
    name: str,
) -> int:
    candidate = default if value is None else value
    try:
        parsed = int(str(candidate).strip())
    except (TypeError, ValueError):
        raise RuntimeError(f"{name} must be an integer.")

    if minimum is not None and parsed < minimum:
        raise RuntimeError(f"{name} must be at least {minimum}.")

    return parsed


def _load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw or raw.startswith("#") or "=" not in raw:
            continue
        key, value = raw.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


def _get_environment_name() -> str:
    return (os.getenv("DJANGO_ENV") or os.getenv("ENVIRONMENT") or "development").strip().lower()


def _is_local_dev_mode() -> bool:
    return _get_environment_name() in {"dev", "development", "local"}


def _validate_origin(origin: str, setting_name: str) -> str:
    parsed = urlparse(origin)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise RuntimeError(
            f"{setting_name} entries must be full origins with http/https scheme: {origin}"
        )
    if parsed.path not in {"", "/"}:
        raise RuntimeError(
            f"{setting_name} entries must not include a path component: {origin}"
        )
    return f"{parsed.scheme}://{parsed.netloc}"


def _parse_origin_list(value: str | None, default: list[str], setting_name: str) -> list[str]:
    items = _parse_list(value, default)
    return [_validate_origin(item, setting_name) for item in items]


def _parse_allowed_hosts(value: str | None, default: list[str]) -> list[str]:
    hosts = _parse_list(value, default)
    normalized: list[str] = []
    for host in hosts:
        if "://" in host or "/" in host:
            raise RuntimeError(
                f"DJANGO_ALLOWED_HOSTS entries must be bare hosts, not URLs: {host}"
            )
        if ":" in host and host != "[::1]":
            raise RuntimeError(
                f"DJANGO_ALLOWED_HOSTS entries must not include ports: {host}"
            )
        if host == "*" and not _is_local_dev_mode():
            raise RuntimeError("Wildcard DJANGO_ALLOWED_HOSTS is not allowed outside local development.")
        normalized.append(host)
    return normalized


def _validate_secret_value(secret: str, *, name: str, minimum_length: int) -> str:
    normalized = secret.strip()
    lowered = normalized.lower()

    if not normalized:
        raise RuntimeError(f"{name} must not be blank.")
    if len(normalized) < minimum_length:
        raise RuntimeError(
            f"{name} must be at least {minimum_length} characters long."
        )
    if len(set(normalized)) < 5:
        raise RuntimeError(
            f"{name} must contain at least 5 unique characters."
        )
    if lowered.startswith("django-insecure-"):
        raise RuntimeError(
            f"{name} must not use a Django auto-generated fallback value."
        )
    if lowered in DISALLOWED_SECRET_VALUES:
        raise RuntimeError(
            f"{name} must not use a development/test placeholder value."
        )

    return normalized


def _get_secret_key() -> str:
    secret = os.getenv("DJANGO_SECRET_KEY")
    if secret:
        if not _is_local_dev_mode():
            return _validate_secret_value(
                secret,
                name="DJANGO_SECRET_KEY",
                minimum_length=MIN_DJANGO_SECRET_KEY_LENGTH,
            )
        return secret.strip()

    if _is_local_dev_mode():
        return LOCAL_DEV_SECRET_KEY

    raise RuntimeError(
        "DJANGO_SECRET_KEY environment variable is required outside local development."
    )


def _get_jwt_signing_key(secret_key: str) -> str:
    jwt_signing_key = os.getenv("JWT_SIGNING_KEY")
    if jwt_signing_key:
        if not _is_local_dev_mode():
            return _validate_secret_value(
                jwt_signing_key,
                name="JWT_SIGNING_KEY",
                minimum_length=MIN_JWT_SIGNING_KEY_LENGTH,
            )
        return jwt_signing_key.strip()

    if not _is_local_dev_mode():
        _validate_secret_value(
            secret_key,
            name="DJANGO_SECRET_KEY",
            minimum_length=MIN_DJANGO_SECRET_KEY_LENGTH,
        )

    return secret_key


def _get_allowed_hosts() -> list[str]:
    raw_hosts = os.getenv("DJANGO_ALLOWED_HOSTS")
    if raw_hosts:
        hosts = _parse_allowed_hosts(raw_hosts, [])
        if hosts:
            return hosts

    if _is_local_dev_mode():
        return ["localhost", "127.0.0.1", "[::1]"]

    raise RuntimeError(
        "DJANGO_ALLOWED_HOSTS must be set outside local development."
    )


def _get_cors_allowed_origins() -> list[str]:
    raw_origins = os.getenv("CORS_ALLOWED_ORIGINS")
    if raw_origins is not None:
        return _parse_origin_list(raw_origins, [], "CORS_ALLOWED_ORIGINS")

    if _is_local_dev_mode():
        return LOCAL_DEV_ORIGINS

    return []


def _get_csrf_trusted_origins(cors_allowed_origins: list[str]) -> list[str]:
    raw_origins = os.getenv("CSRF_TRUSTED_ORIGINS")
    if raw_origins is not None:
        return _parse_origin_list(raw_origins, [], "CSRF_TRUSTED_ORIGINS")

    if _is_local_dev_mode():
        return LOCAL_DEV_ORIGINS

    if cors_allowed_origins:
        raise RuntimeError(
            "CSRF_TRUSTED_ORIGINS must be set outside local development when CORS_ALLOWED_ORIGINS is configured."
        )

    return []


def _database_from_url(database_url: str) -> dict[str, str | int]:
    parsed = urlparse(database_url)
    engine_map = {
        "postgres": "django.db.backends.postgresql",
        "postgresql": "django.db.backends.postgresql",
    }

    if parsed.scheme not in engine_map:
        raise RuntimeError("DATABASE_URL must use postgres/postgresql scheme.")

    db_name = parsed.path.lstrip("/")
    db_user = parsed.username
    db_password = parsed.password
    db_host = parsed.hostname
    db_port = parsed.port or 5432

    if not db_name:
        raise RuntimeError("DATABASE_URL must include a database name.")
    if not db_host:
        raise RuntimeError("DATABASE_URL must include a database host.")
    if not db_user:
        raise RuntimeError("DATABASE_URL must include a database username.")
    if db_password is None:
        raise RuntimeError("DATABASE_URL must include a database password.")

    return {
        "ENGINE": engine_map[parsed.scheme],
        "NAME": db_name,
        "USER": db_user,
        "PASSWORD": db_password,
        "HOST": db_host,
        "PORT": db_port,
    }


def _database_from_env_fields() -> dict[str, str | int] | None:
    db_name = os.getenv("DB_NAME") or os.getenv("POSTGRES_DB")
    db_user = os.getenv("DB_USER") or os.getenv("POSTGRES_USER")
    db_password = os.getenv("DB_PASSWORD") or os.getenv("POSTGRES_PASSWORD")
    db_host = os.getenv("DB_HOST") or os.getenv("POSTGRES_HOST")
    db_port_raw = os.getenv("DB_PORT") or os.getenv("POSTGRES_PORT")
    db_port = db_port_raw or "5432"
    db_engine_raw = os.getenv("DB_ENGINE")
    db_engine = db_engine_raw or "django.db.backends.postgresql"

    any_field_present = any(
        value is not None and str(value).strip() != ""
        for value in [db_name, db_user, db_password, db_host, db_port_raw, db_engine_raw]
    )
    if not any_field_present:
        return None

    if db_engine != "django.db.backends.postgresql":
        raise RuntimeError("Only PostgreSQL is supported for DB_ENGINE.")

    missing = []
    if not db_name:
        missing.append("DB_NAME/POSTGRES_DB")
    if not db_user:
        missing.append("DB_USER/POSTGRES_USER")
    if not db_host:
        missing.append("DB_HOST/POSTGRES_HOST")
    if not db_password and not _is_local_dev_mode():
        missing.append("DB_PASSWORD/POSTGRES_PASSWORD")

    if missing:
        raise RuntimeError(
            "Database environment configuration is incomplete. Missing: " + ", ".join(missing)
        )

    try:
        parsed_port = int(str(db_port).strip())
    except (TypeError, ValueError):
        raise RuntimeError("DB_PORT/POSTGRES_PORT must be an integer.")

    return {
        "ENGINE": db_engine,
        "NAME": db_name,
        "USER": db_user,
        "PASSWORD": db_password or "",
        "HOST": db_host,
        "PORT": parsed_port,
    }


def _local_dev_sqlite_database() -> dict[str, str]:
    return {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": str(BASE_DIR / "db.sqlite3"),
    }


def _get_database_config() -> dict[str, str | int]:
    database_url = os.getenv("DATABASE_URL")
    if database_url:
        return _database_from_url(database_url)

    field_config = _database_from_env_fields()
    if field_config:
        return field_config

    if _is_local_dev_mode():
        return _local_dev_sqlite_database()

    raise RuntimeError(
        "Database configuration is required outside local development. Set DATABASE_URL or DB_NAME/DB_USER/DB_PASSWORD/DB_HOST/DB_PORT."
    )


def _get_replica_database_config() -> dict[str, str | int] | None:
    """Read-only replica for reporting queries, or None when not provisioned.

    Configured with DB_REPLICA_HOST / DB_REPLICA_PORT (name, user and password
    default to the primary's, since streaming replication serves the same
    database with the same roles). Absent host and port means no replica, and
    the "replica" alias is simply not defined — nothing in the codebase then
    pretends one exists.
    """
    replica_host = (os.getenv("DB_REPLICA_HOST") or "").strip()
    replica_port = (os.getenv("DB_REPLICA_PORT") or "").strip()
    if not replica_host and not replica_port:
        return None

    primary = _get_database_config()
    if primary.get("ENGINE") != "django.db.backends.postgresql":
        raise RuntimeError("DB_REPLICA_* is only supported on PostgreSQL.")

    config = dict(primary)
    config["HOST"] = replica_host or primary["HOST"]
    if replica_port:
        try:
            config["PORT"] = int(replica_port)
        except (TypeError, ValueError):
            raise RuntimeError("DB_REPLICA_PORT must be an integer.")
    # A replica must never be wrapped in a write transaction.
    config["ATOMIC_REQUESTS"] = False
    return config


def _get_conn_max_age() -> int:
    """Seconds to keep a database connection open between requests.

    This, plus CONN_HEALTH_CHECKS, is the whole connection-reuse story here —
    there is deliberately no external pooler.

    Measured on production 2026-09-04: 12 connections against max_connections
    100 (6 idle, 1 active), with 3 gunicorn workers. PgBouncer was evaluated
    and rejected at this size: it would put a new daemon in the path of every
    query on a live double-entry system, and take the whole site down if it
    died, to relieve pressure that does not exist.

    Revisit when any of these becomes true:
      * gunicorn workers (or Celery concurrency) above ~12,
      * sustained pg_stat_activity count above ~50,
      * a second application host sharing this database.

    If it is ever added, it must run in SESSION pooling mode. Transaction mode
    breaks server-side cursors, and 41 call sites use QuerySet.iterator();
    Django requires DISABLE_SERVER_SIDE_CURSORS=True under transaction pooling,
    which would buffer whole result sets in memory on the ledger exports.
    """
    raw_value = os.getenv("DB_CONN_MAX_AGE")
    if raw_value is None:
        return 60 if not _is_local_dev_mode() else 0
    try:
        return max(int(raw_value), 0)
    except (TypeError, ValueError):
        raise RuntimeError("DB_CONN_MAX_AGE must be an integer.")


def _get_log_level() -> str:
    return _parse_choice(
        os.getenv("DJANGO_LOG_LEVEL"),
        "DEBUG" if _is_local_dev_mode() else "INFO",
        {"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG"},
        "DJANGO_LOG_LEVEL",
    )


def _get_url_setting(name: str, default: str) -> str:
    value = (os.getenv(name) or default).strip()
    if "://" in value:
        if not value.endswith("/"):
            raise RuntimeError(f"{name} must end with a trailing slash.")
        return value
    if not value.startswith("/") or not value.endswith("/"):
        raise RuntimeError(f"{name} must start and end with '/'.")
    return value


_load_dotenv(BASE_DIR / ".env")

ENVIRONMENT_NAME = _get_environment_name()
DEBUG = _parse_bool(os.getenv("DJANGO_DEBUG"), default=_is_local_dev_mode())
SECRET_KEY = _get_secret_key()
JWT_SIGNING_KEY = _get_jwt_signing_key(SECRET_KEY)
# At-rest secret encryption keys (Fernet, urlsafe-base64, newest first),
# independent of SECRET_KEY so it can be rotated without breaking stored secrets.
# When empty, subscriptions.services.secret_crypto falls back to the legacy
# SECRET_KEY-derived key (unchanged behaviour). See DATA_ENCRYPTION_AND_HARDENING.
FIELD_ENCRYPTION_KEYS = [
    k.strip() for k in (os.getenv("FIELD_ENCRYPTION_KEYS") or "").split(",") if k.strip()
]
GOOGLE_CLIENT_ID = (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
# Optional official Google Places API (New) key for importing business listings
# into Partner Outreach Leads (never scrapes Google Maps).
GOOGLE_PLACES_API_KEY = (os.getenv("GOOGLE_PLACES_API_KEY") or "").strip()
ALLOWED_HOSTS = _get_allowed_hosts()
CORS_ALLOWED_ORIGINS = _get_cors_allowed_origins()
CSRF_TRUSTED_ORIGINS = _get_csrf_trusted_origins(CORS_ALLOWED_ORIGINS)
HEALTHCHECK_DB_ALIAS = os.getenv("HEALTHCHECK_DB_ALIAS", "default")
HEALTHCHECK_CHECK_MIGRATIONS = _parse_bool(
    os.getenv("HEALTHCHECK_CHECK_MIGRATIONS"),
    default=not _is_local_dev_mode(),
)
HEALTHCHECK_INCLUDE_DETAILS = _parse_bool(
    os.getenv("HEALTHCHECK_INCLUDE_DETAILS"),
    default=_is_local_dev_mode(),
)
HEALTHCHECK_WORKER_HEARTBEAT_SECONDS = _parse_int(
    os.getenv("HEALTHCHECK_WORKER_HEARTBEAT_SECONDS"),
    900,
    minimum=30,
    name="HEALTHCHECK_WORKER_HEARTBEAT_SECONDS",
)
AI_ASSISTANT_ENABLED = _parse_bool(
    os.getenv("AI_ASSISTANT_ENABLED"),
    default=False,
)
AI_EMBEDDINGS_ENABLED = _parse_bool(
    os.getenv("AI_EMBEDDINGS_ENABLED"),
    default=False,
)
AI_EMBEDDING_PROVIDER = (os.getenv("AI_EMBEDDING_PROVIDER") or "").strip()
AI_EMBEDDING_MODEL = (os.getenv("AI_EMBEDDING_MODEL") or "").strip()
AI_EMBEDDING_DIMENSIONS = int(os.getenv("AI_EMBEDDING_DIMENSIONS") or "1536")
AI_VECTOR_SEARCH_ENABLED = _parse_bool(
    os.getenv("AI_VECTOR_SEARCH_ENABLED"),
    default=False,
)
# Zero-paid-API multilingual product search (EN/HI/BN + Hinglish/Banglish + local ONNX vectors).
# Gracefully falls back to multilingual alias + phonetic + fuzzy search if fastembed is absent.
PRODUCT_VECTOR_SEARCH_ENABLED = _parse_bool(
    os.getenv("PRODUCT_VECTOR_SEARCH_ENABLED"),
    default=True,
)
PRODUCT_EMBEDDING_MODEL = (
    os.getenv("PRODUCT_EMBEDDING_MODEL") or "intfloat/multilingual-e5-small"
).strip()
PRODUCT_EMBEDDING_CACHE_DIR = (os.getenv("PRODUCT_EMBEDDING_CACHE_DIR") or "").strip()
N8N_AI_WEBHOOK_URL = (os.getenv("N8N_AI_WEBHOOK_URL") or "http://127.0.0.1:5678/webhook/subidha-ai-query").strip()
N8N_AI_AUTH_TOKEN = (os.getenv("N8N_AI_AUTH_TOKEN") or "").strip()
N8N_AI_TIMEOUT_SECONDS = int(os.getenv("N8N_AI_TIMEOUT_SECONDS") or "15")

INSTALLED_APPS = [
    "unfold",
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "drf_spectacular",
    "django_filters",
    "rest_framework_simplejwt.token_blacklist",
    "accounts",
    "api",
    "ai_assistant",
    "branch_control",
    "crm",
    "service_desk",
    "accounting",
    "inventory",
    "manufacturing",
    "billing",
    "catalog",
    "brochures",
    "reminders",
    "system_jobs",
    "customers",
    "contracts",
    "payments",
    "lucky_plan",
    "deliveries",
    "commissions",
    "growth",
    "business_setup",
    "finance_control",
    "audit",
    "products_core",
    "subscriptions",
    "reconciliation",
    "settlements",
    "smart_fields",
    "migration_center",
    "privacy",
    "documents",
    "reviews",
    "django_extensions",
    "products_pim",
    "product_reviews",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "core.urls"
WSGI_APPLICATION = "core.wsgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

DATABASES = {"default": _get_database_config()}
DATABASES["default"]["ATOMIC_REQUESTS"] = True
DATABASES["default"]["CONN_MAX_AGE"] = _get_conn_max_age()
DATABASES["default"]["CONN_HEALTH_CHECKS"] = True

# Optional read-only replica for reporting. The alias exists only when
# DB_REPLICA_HOST/PORT are set, so dev, CI and any unprovisioned environment
# behave exactly as before.
_REPLICA_CONFIG = _get_replica_database_config()
REPLICA_DATABASE_ALIAS = "replica" if _REPLICA_CONFIG else "default"
if _REPLICA_CONFIG:
    DATABASES["replica"] = _REPLICA_CONFIG
    DATABASES["replica"]["CONN_MAX_AGE"] = _get_conn_max_age()
    DATABASES["replica"]["CONN_HEALTH_CHECKS"] = True

# The router does not silently redirect reads. Routing every read to a replica
# would let a lagging standby answer a trial balance or a ledger export with
# figures that never existed together, and ATOMIC_REQUESTS means a request can
# read its own uncommitted writes — which a replica cannot see at all.
# Reporting call sites opt in explicitly with .using(REPLICA_DATABASE_ALIAS);
# the router's job is to stop writes and migrations reaching the standby.
DATABASE_ROUTERS = ["core.db_routers.ReplicaRouter"]

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "Asia/Kolkata"
USE_I18N = True
USE_TZ = True

STATIC_URL = _get_url_setting("STATIC_URL", "/static/")
STATIC_ROOT = Path(os.getenv("STATIC_ROOT") or (BASE_DIR / "staticfiles"))
MEDIA_URL = _get_url_setting("MEDIA_URL", "/media/")
MEDIA_ROOT = Path(os.getenv("MEDIA_ROOT") or (BASE_DIR / "media"))
BACKUP_ROOT = (os.getenv("BACKUP_ROOT") or (str(BASE_DIR / "backups") if _is_local_dev_mode() else "")).strip()
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

STORAGES = {
    "default": {
        "BACKEND": "django.core.files.storage.FileSystemStorage",
    },
    "staticfiles": {
        "BACKEND": (
            "django.contrib.staticfiles.storage.StaticFilesStorage"
            if _is_local_dev_mode()
            else "django.contrib.staticfiles.storage.ManifestStaticFilesStorage"
        ),
    },
}

AUTH_USER_MODEL = "accounts.User"

REST_FRAMEWORK = {
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 20,
    # Throttle identity trusts exactly ONE proxy hop (nginx). Without this DRF
    # joins the whole X-Forwarded-For header, so a client-supplied XFF gives a
    # fresh anon-throttle bucket per request and defeats the login / OTP / lead
    # rate limits. With NUM_PROXIES=1 DRF takes the address nginx appended (the
    # real remote peer); the nginx /api/ block also overwrites X-Forwarded-For
    # with $remote_addr as defence in depth. Tune if a second proxy is added.
    "NUM_PROXIES": 1,
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_FILTER_BACKENDS": [
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ],
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "rest_framework_simplejwt.authentication.JWTAuthentication",
        "api.v1.internal_authentication.QueryParamJWTAuthentication",
        "api.v1.internal_authentication.InternalServiceAuthentication",
    ),
    # Versioning. Reads the version from the /api/<version>/ prefix that is
    # already in every URL — see api.v1.versioning for why the stock
    # URLPathVersioning is not used (it would empty the DefaultRouter api-root
    # listings). Adding a v2 means mounting it and appending to ALLOWED_VERSIONS;
    # deprecating a v1 endpoint means api.v1.deprecation.deprecate_endpoint.
    "DEFAULT_VERSIONING_CLASS": "api.v1.versioning.PathPrefixVersioning",
    "DEFAULT_VERSION": "v1",
    "ALLOWED_VERSIONS": ["v1"],
    # Global baseline throttling. Endpoint-specific scoped throttles (login,
    # payment_mutation, …) still apply on top of these.
    "DEFAULT_THROTTLE_CLASSES": [
        "api.v1.throttles.role_aware.RoleAwareUserRateThrottle",
        "rest_framework.throttling.AnonRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        "auth_login": os.getenv("DJANGO_THROTTLE_AUTH_LOGIN", "10/minute"),
        "auth_registration": os.getenv("DJANGO_THROTTLE_AUTH_REGISTRATION", "10/hour"),
        "forgot_password": os.getenv("DJANGO_THROTTLE_FORGOT_PASSWORD", "10/hour"),
        "resend_password_reset_otp": os.getenv("DJANGO_THROTTLE_RESEND_OTP", "10/hour"),
        "reset_password": os.getenv("DJANGO_THROTTLE_RESET_PASSWORD", "20/hour"),
        "payment_mutation": os.getenv("DJANGO_THROTTLE_PAYMENT_MUTATION", "60/minute"),
        "username_change_self": os.getenv("DJANGO_THROTTLE_USERNAME_CHANGE", "5/hour"),
        # Unauthenticated lead submission. The global anon rate would allow
        # 7,200/hour per IP, which is no limit at all for an endpoint that
        # writes a row and lands it in a human worklist. Generous for a real
        # person filling in the form more than once; useless for flooding.
        "public_lead": os.getenv("DJANGO_THROTTLE_PUBLIC_LEAD", "20/hour"),
        "public_analytics": os.getenv("DJANGO_THROTTLE_PUBLIC_ANALYTICS", "120/minute"),
        "public_reaction": os.getenv("DJANGO_THROTTLE_PUBLIC_REACTION", "60/minute"),
        # Anonymous baseline.
        "anon": os.getenv("DJANGO_THROTTLE_ANON", "120/minute"),
        # Role-aware per-user baselines (generous — a cap on abuse, not normal
        # use). Admin/staff run bulk dashboards and hit many endpoints, so they
        # get much higher ceilings than partner/customer portals. Tune per env.
        "role_admin": os.getenv("DJANGO_THROTTLE_ROLE_ADMIN", "6000/minute"),
        "role_staff": os.getenv("DJANGO_THROTTLE_ROLE_STAFF", "3000/minute"),
        "role_cashier": os.getenv("DJANGO_THROTTLE_ROLE_CASHIER", "3000/minute"),
        "role_partner": os.getenv("DJANGO_THROTTLE_ROLE_PARTNER", "600/minute"),
        "role_vendor": os.getenv("DJANGO_THROTTLE_ROLE_VENDOR", "600/minute"),
        "role_customer": os.getenv("DJANGO_THROTTLE_ROLE_CUSTOMER", "300/minute"),
        "role_default": os.getenv("DJANGO_THROTTLE_ROLE_DEFAULT", "300/minute"),
    },
}

SPECTACULAR_SETTINGS = {
    "TITLE": "Subidha Advance EMI API",
    "DESCRIPTION": (
        "Internal API for the Subidha ERP (subscriptions/EMI, rent/lease, "
        "payments, accounting, CRM, lucky plan, and admin operations). "
        "All endpoints are served under /api/v1/."
    ),
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,  # don't expose the raw schema on the Swagger view
    "SCHEMA_PATH_PREFIX": r"/api/v1",
    "COMPONENT_SPLIT_REQUEST": True,
    "SORT_OPERATIONS": True,
    # Large surface (~1,300 endpoints) — keep schema generation resilient so one
    # bad view doesn't abort the whole document.
    "DISABLE_ERRORS_AND_WARNINGS": True,
    "SWAGGER_UI_SETTINGS": {
        "deepLinking": True,
        "persistAuthorization": True,
        "displayOperationId": False,
    },
}

SILENCED_SYSTEM_CHECKS = ["drf_spectacular.W001", "drf_spectacular.W002", "security.W019"]

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=15),
    "REFRESH_TOKEN_LIFETIME": timedelta(hours=12),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "AUTH_HEADER_TYPES": ("Bearer",),
    "ALGORITHM": "HS256",
    "SIGNING_KEY": JWT_SIGNING_KEY,
    "UPDATE_LAST_LOGIN": True,
}

OTP_DELIVERY_BACKEND = _parse_choice(
    os.getenv("OTP_DELIVERY_BACKEND"),
    "console" if _is_local_dev_mode() else "auto",
    {"auto", "sms", "email", "sms_email", "console"},
    "OTP_DELIVERY_BACKEND",
)
OTP_ALLOW_EMAIL_FALLBACK = _parse_bool(
    os.getenv("OTP_ALLOW_EMAIL_FALLBACK"),
    default=True,
)
PASSWORD_RESET_OTP_EXPIRY_MINUTES = _parse_int(
    os.getenv("PASSWORD_RESET_OTP_EXPIRY_MINUTES"),
    10,
    minimum=1,
    name="PASSWORD_RESET_OTP_EXPIRY_MINUTES",
)
PASSWORD_RESET_OTP_MAX_ATTEMPTS = _parse_int(
    os.getenv("PASSWORD_RESET_OTP_MAX_ATTEMPTS"),
    5,
    minimum=1,
    name="PASSWORD_RESET_OTP_MAX_ATTEMPTS",
)
PASSWORD_RESET_RESEND_COOLDOWN_SECONDS = _parse_int(
    os.getenv("PASSWORD_RESET_RESEND_COOLDOWN_SECONDS"),
    60,
    minimum=0,
    name="PASSWORD_RESET_RESEND_COOLDOWN_SECONDS",
)
PASSWORD_RESET_MAX_RESENDS = _parse_int(
    os.getenv("PASSWORD_RESET_MAX_RESENDS"),
    3,
    minimum=0,
    name="PASSWORD_RESET_MAX_RESENDS",
)

# --- KYC / document readiness gating ---------------------------------------
# Additive, non-breaking enforcement switch for the Rent / Lease / EMI
# subscription contract KYC gate. When False (default) the readiness service
# still computes and exposes can_activate / can_deliver / missing_documents so
# the UI can show the checklist, but backend activation / delivery is NOT hard
# blocked — this preserves existing daily-shop flows and existing tests.
# When True, EMI / Rent / Lease activation and delivery/handover are blocked
# with a controlled HTTP 400 (code "KYC_REQUIRED") until the gate passes.
# Direct sale is never gated by this switch.
KYC_CONTRACT_GATING_ENABLED = _parse_bool(
    os.getenv("KYC_CONTRACT_GATING_ENABLED"),
    default=False,
)

# EMAIL_BACKEND_FALLBACK is the env/static backend used when no admin-configured,
# enabled EmailSMTPSettings row exists in the database. EMAIL_BACKEND itself always
# points at the dynamic wrapper so an admin can turn on real SMTP (e.g. Gmail) from
# the settings UI without a process restart, with zero behavior change until they do.
EMAIL_BACKEND_FALLBACK = (
    os.getenv("EMAIL_BACKEND")
    or (
        "django.core.mail.backends.console.EmailBackend"
        if _is_local_dev_mode()
        else "django.core.mail.backends.smtp.EmailBackend"
    )
).strip()
EMAIL_BACKEND = "subscriptions.services.dynamic_smtp_email_backend.DynamicSMTPEmailBackend"
EMAIL_HOST = (os.getenv("EMAIL_HOST") or "localhost").strip()
EMAIL_PORT = _parse_int(
    os.getenv("EMAIL_PORT"),
    25,
    minimum=1,
    name="EMAIL_PORT",
)
EMAIL_HOST_USER = (os.getenv("EMAIL_HOST_USER") or "").strip()
EMAIL_HOST_PASSWORD = (os.getenv("EMAIL_HOST_PASSWORD") or "").strip()
EMAIL_USE_TLS = _parse_bool(
    os.getenv("EMAIL_USE_TLS"),
    default=False,
)
EMAIL_USE_SSL = _parse_bool(
    os.getenv("EMAIL_USE_SSL"),
    default=False,
)
EMAIL_TIMEOUT = _parse_int(
    os.getenv("EMAIL_TIMEOUT"),
    25,
    minimum=1,
    name="EMAIL_TIMEOUT",
)
HYBRID_EMAIL_WEBHOOK_URL = (os.getenv("HYBRID_EMAIL_WEBHOOK_URL") or "").strip()
if EMAIL_USE_TLS and EMAIL_USE_SSL:
    raise RuntimeError("EMAIL_USE_TLS and EMAIL_USE_SSL cannot both be enabled.")

DEFAULT_FROM_EMAIL = (
    os.getenv("DEFAULT_FROM_EMAIL")
    or (
        "SUBIDHA CORE Dev <no-reply@local.subidha>"
        if _is_local_dev_mode()
        else ""
    )
).strip()

REMINDER_GATEWAY_PROVIDER = _parse_choice(
    os.getenv("REMINDER_GATEWAY_PROVIDER"),
    "console" if _is_local_dev_mode() else "disabled",
    {"disabled", "console", "http_json"},
    "REMINDER_GATEWAY_PROVIDER",
)
REMINDER_SMS_GATEWAY_URL = (os.getenv("REMINDER_SMS_GATEWAY_URL") or "").strip()
REMINDER_SMS_GATEWAY_TOKEN = (os.getenv("REMINDER_SMS_GATEWAY_TOKEN") or "").strip()
REMINDER_WHATSAPP_GATEWAY_URL = (os.getenv("REMINDER_WHATSAPP_GATEWAY_URL") or "").strip()
REMINDER_WHATSAPP_GATEWAY_TOKEN = (os.getenv("REMINDER_WHATSAPP_GATEWAY_TOKEN") or "").strip()
REMINDER_GATEWAY_TIMEOUT_SECONDS = _parse_int(
    os.getenv("REMINDER_GATEWAY_TIMEOUT_SECONDS"),
    10,
    minimum=1,
    name="REMINDER_GATEWAY_TIMEOUT_SECONDS",
)

# Free Web Push (VAPID) notifications for PWA lock-screen alerts (zero paid API cost)
VAPID_PUBLIC_KEY = (os.getenv("VAPID_PUBLIC_KEY") or "").strip()
VAPID_PRIVATE_KEY = (os.getenv("VAPID_PRIVATE_KEY") or "").strip()
VAPID_CLAIMS_EMAIL = (
    os.getenv("VAPID_CLAIMS_EMAIL") or "mailto:subidhafurnitureofficial@gmail.com"
).strip()

CORS_ALLOW_CREDENTIALS = _parse_bool(
    os.getenv("CORS_ALLOW_CREDENTIALS"), default=bool(CORS_ALLOWED_ORIGINS)
)
CORS_ALLOW_HEADERS = list(default_headers) + [
    "idempotency-key",
    "x-idempotency-key",
]
if CORS_ALLOW_CREDENTIALS and not CORS_ALLOWED_ORIGINS and not _is_local_dev_mode():
    raise RuntimeError(
        "CORS_ALLOWED_ORIGINS must be configured outside local development when CORS_ALLOW_CREDENTIALS is enabled."
    )

TRUST_X_FORWARDED_PROTO = _parse_bool(
    os.getenv("TRUST_X_FORWARDED_PROTO"), default=False
)
if TRUST_X_FORWARDED_PROTO:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

USE_X_FORWARDED_HOST = _parse_bool(
    os.getenv("USE_X_FORWARDED_HOST"), default=TRUST_X_FORWARDED_PROTO
)

SECURE_SSL_REDIRECT = _parse_bool(os.getenv("SECURE_SSL_REDIRECT"), default=not _is_local_dev_mode())
SESSION_COOKIE_SECURE = _parse_bool(os.getenv("SESSION_COOKIE_SECURE"), default=not _is_local_dev_mode())
CSRF_COOKIE_SECURE = _parse_bool(os.getenv("CSRF_COOKIE_SECURE"), default=not _is_local_dev_mode())
SESSION_COOKIE_SAMESITE = _parse_choice(
    os.getenv("SESSION_COOKIE_SAMESITE"),
    "Lax",
    {"Lax", "Strict", "None"},
    "SESSION_COOKIE_SAMESITE",
)
CSRF_COOKIE_SAMESITE = _parse_choice(
    os.getenv("CSRF_COOKIE_SAMESITE"),
    "Lax",
    {"Lax", "Strict", "None"},
    "CSRF_COOKIE_SAMESITE",
)
if SESSION_COOKIE_SAMESITE == "None" and not SESSION_COOKIE_SECURE:
    raise RuntimeError("SESSION_COOKIE_SECURE must be enabled when SESSION_COOKIE_SAMESITE is 'None'.")
if CSRF_COOKIE_SAMESITE == "None" and not CSRF_COOKIE_SECURE:
    raise RuntimeError("CSRF_COOKIE_SECURE must be enabled when CSRF_COOKIE_SAMESITE is 'None'.")

SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = os.getenv("SECURE_REFERRER_POLICY", "strict-origin-when-cross-origin")
X_FRAME_OPTIONS = "SAMEORIGIN"
SESSION_COOKIE_HTTPONLY = True
CSRF_COOKIE_HTTPONLY = True
SECURE_CROSS_ORIGIN_OPENER_POLICY = "same-origin-allow-popups"

LOG_LEVEL = _get_log_level()
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "structured": {
            "format": "%(asctime)s %(levelname)s %(name)s %(message)s",
        }
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "structured",
        }
    },
    "root": {"handlers": ["console"], "level": LOG_LEVEL},
    "loggers": {
        "django.security": {
            "handlers": ["console"],
            "level": "WARNING",
            "propagate": False,
        },
        "django.request": {
            "handlers": ["console"],
            "level": "WARNING" if not _is_local_dev_mode() else "INFO",
            "propagate": False,
        },
        "api.health": {
            "handlers": ["console"],
            "level": "INFO",
            "propagate": False,
        },
        "security.events": {
            "handlers": ["console"],
            "level": "INFO",
            "propagate": False,
        },
        "finance.events": {
            "handlers": ["console"],
            "level": "INFO",
            "propagate": False,
        },
    },
}

# Prefer a shared Redis cache (survives restarts, shared across workers) when a
# URL is configured; fall back to in-process LocMemCache for local/test only.
_CACHE_REDIS_URL = (
    (os.getenv("CACHE_REDIS_URL") or "").strip()
    or (os.getenv("REDIS_URL") or "").strip()
)
if _CACHE_REDIS_URL:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": _CACHE_REDIS_URL,
            "KEY_PREFIX": "subidha",
        }
    }
else:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
            "LOCATION": "subidha-core-cache",
        }
    }

# ---------------------------------------------------------------------------
# Celery (additive background jobs). Core finance DB transactions must not
# depend on workers; tasks may notify, recompute summaries, or sync status.
# ---------------------------------------------------------------------------
CELERY_BROKER_URL = (os.getenv("CELERY_BROKER_URL") or "").strip() or (
    "redis://127.0.0.1:6379/0" if _is_local_dev_mode() else ""
)
CELERY_RESULT_BACKEND = (os.getenv("CELERY_RESULT_BACKEND") or "").strip() or CELERY_BROKER_URL
CELERY_ACCEPT_CONTENT = ["json"]
CELERY_TASK_SERIALIZER = "json"
CELERY_RESULT_SERIALIZER = "json"
CELERY_TIMEZONE = TIME_ZONE
CELERY_TASK_TRACK_STARTED = True
CELERY_TASK_TIME_LIMIT = int(os.getenv("CELERY_TASK_TIME_LIMIT") or "3600")

try:
    from celery.schedules import crontab
except Exception:  # pragma: no cover
    crontab = None  # type: ignore[misc, assignment]

if crontab is not None:
    CELERY_BEAT_SCHEDULE = {
        "daily-emi-due-reminders": {
            "task": "system_jobs.tasks.daily_emi_due_reminders",
            "schedule": crontab(hour=6, minute=5),
        },
        "daily-emi-overdue-reminders": {
            "task": "system_jobs.tasks.daily_emi_overdue_reminders",
            "schedule": crontab(hour=6, minute=20),
        },
        "daily-rent-due-reminders": {
            "task": "system_jobs.tasks.daily_rent_due_reminders",
            "schedule": crontab(hour=6, minute=35),
        },
        "daily-accounting-health-check": {
            "task": "system_jobs.tasks.daily_accounting_health_check",
            "schedule": crontab(hour=7, minute=0),
        },
        "daily-inventory-reorder-check": {
            "task": "system_jobs.tasks.daily_inventory_reorder_check",
            "schedule": crontab(hour=7, minute=30),
        },
        "daily-report-snapshot": {
            "task": "system_jobs.tasks.daily_report_snapshot",
            "schedule": crontab(hour=8, minute=0),
        },
        "nightly-failed-pdf-regeneration-scan": {
            "task": "system_jobs.tasks.nightly_failed_pdf_regeneration_scan",
            "schedule": crontab(hour=1, minute=15),
        },
    }
else:
    CELERY_BEAT_SCHEDULE = {}

UNFOLD = {
    "SITE_TITLE": "Subidha Core Admin",
    "SITE_HEADER": "Subidha Core",
    "SITE_URL": "/",
    # Colors that resemble Azure/Cloud
    "COLORS": {
        "primary": {
            "50": "239 246 255",
            "100": "219 234 254",
            "200": "191 219 254",
            "300": "147 197 253",
            "400": "96 165 250",
            "500": "59 130 246",
            "600": "37 99 235",
            "700": "29 78 216",
            "800": "30 64 175",
            "900": "30 58 138",
            "950": "23 37 84",
        },
    },
    "TABS": [
        {
            "models": [
                "accounts.user",
                "accounts.group",
            ],
            "items": [
                {
                    "title": "Users",
                    "link": "/admin/accounts/user/",
                },
                {
                    "title": "Groups",
                    "link": "/admin/auth/group/",
                },
            ],
        }
    ],
}
