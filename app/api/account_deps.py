"""Cross-cutting behaviour of ``/v1/auth`` and ``/v1/me``: CSRF header, session cookie
lookup and ``Cache-Control: no-store``.
"""

from __future__ import annotations

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.orm import Session
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.db.session import get_session
from app.models import User
from app.services import account_consts as consts
from app.services.accounts import user_for_token


def require_client_header(request: Request) -> None:
    """
    Refuse state-changing requests without the first-party client header.

    A cross-origin page cannot send a custom header without a CORS preflight, which
    this app never grants.

    Parameters:
        request (Request): The incoming request.

    Return:
        None
    """
    if request.method not in consts.SAFE_METHODS and not request.headers.get(consts.CSRF_HEADER):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail=consts.ERROR_CSRF_HEADER_MISSING)


def get_current_user(request: Request, session: Session = Depends(get_session)) -> User:
    """
    Resolve the session cookie to an active account, or 401.

    Parameters:
        request (Request): The incoming request.
        session (Session): Database session.

    Return:
        User: The signed-in account.
    """
    token = request.cookies.get(consts.SESSION_COOKIE_NAME)
    user = user_for_token(session, token) if token else None
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail=consts.ERROR_NOT_AUTHENTICATED)

    return user


class NoStoreMiddleware:
    """Marks every account response, errors included, as not cacheable."""

    def __init__(self, app: ASGIApp) -> None:
        """
        Wrap the application.

        Parameters:
            app (ASGIApp): The next ASGI application.

        Return:
            None
        """
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """
        Add the header to responses on the private paths.

        Parameters:
            scope (Scope): ASGI scope.
            receive (Receive): ASGI receive channel.
            send (Send): ASGI send channel.

        Return:
            None
        """
        path = scope.get("path", "")
        private = scope["type"] == "http" and any(
            path == prefix or path.startswith(f"{prefix}/") for prefix in consts.PRIVATE_PATHS
        )
        if not private:
            await self._app(scope, receive, send)

            return

        async def _send(message: Message) -> None:
            """
            Stamp the response start message.

            Parameters:
                message (Message): Outgoing ASGI message.

            Return:
                None
            """
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers[consts.CACHE_CONTROL_HEADER] = consts.CACHE_CONTROL_NO_STORE
            await send(message)

        await self._app(scope, receive, _send)
