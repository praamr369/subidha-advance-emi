"""Shared online/digital payment UTR / reference validation helpers."""

from __future__ import annotations

import re

ONLINE_PAYMENT_METHODS: frozenset[str] = frozenset(
    {
        "UPI",
        "TRANSFER",
        "BANK_TRANSFER",
        "BANK",
        "DEPOSIT",
        "ONLINE",
        "CARD",
        "NETBANKING",
        "IMPS",
        "NEFT",
        "RTGS",
        "RAZORPAY",
        "WALLET",
        "UPI_REFUND",
        "BANK_REFUND",
    }
)

CASH_OR_MANUAL_METHODS: frozenset[str] = frozenset(
    {
        "CASH",
        "CASH_REFUND",
        "ADJUSTMENT",
        "WAIVER",
        "INTERNAL",
    }
)

ONLINE_FINANCE_ACCOUNT_KINDS: frozenset[str] = frozenset(
    {
        "UPI",
        "BANK",
        "PAYMENT_GATEWAY",
    }
)

_COLLECTION_REF_RE = re.compile(r"\[collection-ref:([^\]]+)\]", re.IGNORECASE)
_COLLECTION_METHOD_RE = re.compile(r"\[collection-method:([^\]]+)\]", re.IGNORECASE)


def normalize_payment_method(method: str | None) -> str:
    return (method or "").strip().upper()


def is_online_payment_channel(*, method: str | None = None, finance_account=None) -> bool:
    """Return True when the payment/collection uses an online/digital rail.

    - Explicit online methods (`UPI`, `TRANSFER`, `BANK`, `DEPOSIT`, `ONLINE`, `CARD`, etc.) -> True.
    - Online `FinanceAccount` kinds (`UPI`, `PAYMENT_GATEWAY`) -> ALWAYS True (prevents
      selecting a UPI book while sending Cash method to bypass UTR).
    - `BANK` `FinanceAccount` -> True unless the explicit method is `CHEQUE` or an
      internal non-cash adjustment (`ADJUSTMENT`, `WAIVER`, `INTERNAL`).
    - Explicit `CASH` or `CHEQUE` on a `CASH` / `OTHER` / unspecified book -> False.
    """
    normalized_method = normalize_payment_method(method)
    if normalized_method in ONLINE_PAYMENT_METHODS:
        return True

    account_kind = (getattr(finance_account, "kind", "") or "").strip().upper()
    if account_kind in {"UPI", "PAYMENT_GATEWAY"}:
        return True
    if account_kind == "BANK":
        return normalized_method not in {"CHEQUE", "ADJUSTMENT", "WAIVER", "INTERNAL"}

    if normalized_method in CASH_OR_MANUAL_METHODS or normalized_method == "CHEQUE":
        return False
    return account_kind in ONLINE_FINANCE_ACCOUNT_KINDS


def require_online_utr_reference(
    *,
    method: str | None = None,
    finance_account=None,
    reference_no: str | None = None,
    label: str = "UTR / Transaction Reference No.",
) -> str:
    """Validate and return normalized reference_no; raise ValueError if online and empty."""
    cleaned = (reference_no or "").strip()
    if is_online_payment_channel(method=method, finance_account=finance_account) and not cleaned:
        raise ValueError(
            f"{label} is required for online / UPI / bank payments and collections."
        )
    return cleaned


def build_reference_note_markers(
    *,
    notes: str = "",
    payment_method: str | None = None,
    reference_no: str | None = None,
) -> str:
    """Attach canonical `[collection-method:...]` and `[collection-ref:...]` markers to notes."""
    parts: list[str] = []
    norm_method = normalize_payment_method(payment_method)
    norm_ref = (reference_no or "").strip().upper()
    if norm_method:
        parts.append(f"[collection-method:{norm_method}]")
    if norm_ref:
        parts.append(f"[collection-ref:{norm_ref}]")
    cleaned_notes = (notes or "").strip()
    if cleaned_notes:
        # Avoid duplicating markers on retries/updates
        cleaned_notes = _COLLECTION_METHOD_RE.sub("", cleaned_notes)
        cleaned_notes = _COLLECTION_REF_RE.sub("", cleaned_notes).strip()
        if cleaned_notes:
            parts.append(cleaned_notes)
    return "\n".join(parts).strip()


def extract_collection_reference_from_notes(notes: str | None) -> str:
    if not notes:
        return ""
    match = _COLLECTION_REF_RE.search(notes)
    return match.group(1).strip() if match else ""


def extract_collection_method_from_notes(notes: str | None) -> str:
    if not notes:
        return ""
    match = _COLLECTION_METHOD_RE.search(notes)
    return match.group(1).strip().upper() if match else ""
