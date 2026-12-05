"""The error type shared by the HTTP views and the WebSocket commands."""

from __future__ import annotations

from typing import Any


class VaultError(Exception):
    """An API error with a stable code and HTTP status."""

    def __init__(self, code: str, status: int, **extra: Any) -> None:
        """Create the error; ``extra`` is added to the JSON body."""
        super().__init__(code)
        self.code = code
        self.status = status
        self.extra = extra
