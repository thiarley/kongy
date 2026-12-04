"""Per-client rate limits and response security headers."""

from collections import OrderedDict, deque
from math import ceil
from time import monotonic

from fastapi import HTTPException, Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse, Response


from app.config import settings


_request_counts: OrderedDict[str, deque[float]] = OrderedDict()
_login_attempts: OrderedDict[str, deque[float]] = OrderedDict()
MAX_RATE_LIMIT_CLIENTS = 10_000


def client_key(request: Request) -> str:
    # Uvicorn handles proxy headers only from configured, trusted peers.
    return request.client.host if request.client else "unknown"


def consume_limit(buckets: OrderedDict[str, deque[float]], key: str, limit: int, window: int) -> int:
    now = monotonic()
    cutoff = now - window
    while buckets:
        first_key = next(iter(buckets))
        if buckets[first_key][-1] > cutoff:
            break
        buckets.popitem(last=False)

    attempts = buckets.get(key)
    if attempts is None:
        if len(buckets) >= MAX_RATE_LIMIT_CLIENTS:
            return window
        attempts = buckets[key] = deque()

    while attempts and attempts[0] <= cutoff:
        attempts.popleft()
    if len(attempts) >= limit:
        return max(1, ceil(attempts[0] + window - now))
    attempts.append(now)
    buckets.move_to_end(key)
    return 0


class RateLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        retry = 0
        if request.url.path != "/api/health":
            retry = consume_limit(
                _request_counts, client_key(request), settings.RATE_LIMIT_REQUESTS, settings.RATE_LIMIT_WINDOW
            )
        if retry:
            response = JSONResponse(
                status_code=429,
                content={"detail": "Too many requests. Please slow down."},
                headers={"Retry-After": str(retry)},
            )
        else:
            response = await call_next(request)

        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["X-XSS-Protection"] = "1; mode=block"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        return response


async def check_login_rate_limit(request: Request) -> None:
    retry = consume_limit(_login_attempts, client_key(request), settings.LOGIN_RATE_LIMIT, settings.LOGIN_RATE_WINDOW)
    if retry:
        raise HTTPException(
            status_code=429,
            detail=f"Too many login attempts. Please try again in {retry} seconds.",
            headers={"Retry-After": str(retry)},
        )


def clear_rate_limits() -> None:
    _request_counts.clear()
    _login_attempts.clear()
