"""Optional alerts: one JSON POST to ALERT_WEBHOOK_URL. Off by default; a failed alert is logged and never blocks work."""

from __future__ import annotations

import json
import logging
import threading
import urllib.request
from typing import Any, Dict

from backend.app.core.config import settings

log = logging.getLogger("uvicorn.error")
TIMEOUT_SECONDS = 5


def _post(url: str, body: bytes) -> None:
    try:
        req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS):  # noqa: S310 (scheme checked in send_alert)
            pass
    except Exception as exc:
        log.warning("alert not delivered: %s: %s", type(exc).__name__, exc)


def send_alert(event: str, text: str, **facts: Any) -> bool:
    """`text` is the message most chat webhooks display. Returns False if no webhook is configured."""
    url = settings.ALERT_WEBHOOK_URL
    if not url:
        return False
    if not url.startswith(("http://", "https://")):
        log.warning("alert not sent: ALERT_WEBHOOK_URL must start with http:// or https://")
        return False
    message: Dict[str, Any] = {"event": event, "text": text, **facts}
    threading.Thread(target=_post, args=(url, json.dumps(message, default=str).encode("utf-8")), daemon=True).start()
    return True


def lot_screened(lot_number: str, lot_id: Any, verdicts: Dict[str, int]) -> None:
    if verdicts.get("REJECT"):
        send_alert("LOT_SCREENED", f"PARIKSHAK: lot {lot_number}: {verdicts['REJECT']} part(s) to reject and "
                                   f"{verdicts.get('REVIEW', 0)} to check after 24 hours of burn-in.",
                   lot_number=lot_number, lot_id=str(lot_id), verdicts=verdicts)


def final_check_failed(lot_number: str, lot_id: Any, failed: int) -> None:
    if failed:
        send_alert("FINAL_CHECK_FAILED", f"PARIKSHAK: lot {lot_number}: {failed} part(s) failed the 168-hour check "
                                         "and need a decision.", lot_number=lot_number, lot_id=str(lot_id), failed=failed)
