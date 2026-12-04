"""
Authentication Router

Provides endpoints for:
- Initial setup (create first admin user)
- Login (authenticate and get JWT token)
- Status check (check if setup is needed)
"""

from asyncio import Lock
from datetime import datetime, timedelta, timezone
from secrets import token_urlsafe

from starlette.concurrency import run_in_threadpool

from fastapi import APIRouter, HTTPException, Depends, Request
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, Field, field_validator
import bcrypt
import jwt

from app.config import settings
from app.storage.memory import get_storage
from app.middleware.security import check_login_rate_limit
from app.middleware.auth import get_current_user
from app.kong.client import get_kong_client
from app.system.router import allowed_admin_url


router = APIRouter()
setup_lock = Lock()
password_lock = Lock()
dummy_password_hash = bcrypt.hashpw(token_urlsafe(24).encode(), bcrypt.gensalt()).decode()

# ==================== Helper Functions ====================

def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify password against hash using bcrypt."""
    try:
        return bcrypt.checkpw(
            plain_password.encode('utf-8'), 
            hashed_password.encode('utf-8')
        )
    except Exception:
        return False

def get_password_hash(password: str) -> str:
    """Hash password using bcrypt."""
    return bcrypt.hashpw(
        password.encode('utf-8'), 
        bcrypt.gensalt()
    ).decode('utf-8')


# ==================== Request/Response Models ====================

from typing import Optional

class SetupRequest(BaseModel):
    """Request model for initial setup."""
    username: str = Field(..., min_length=3, max_length=50, description="Admin username")
    password: str = Field(..., min_length=8, max_length=72, description="Admin password (min 8 chars, max 72)")
    kong_admin_url: Optional[str] = Field(None, description="Kong Admin API URL")

    @field_validator('kong_admin_url')
    def validate_url(cls, v):
        return allowed_admin_url(v) if v else None

    @field_validator('password')
    def validate_password_bytes(cls, value):
        if len(value.encode()) > 72:
            raise ValueError('Password must be at most 72 UTF-8 bytes')
        return value


class SetupResponse(BaseModel):
    """Response model for setup."""
    message: str
    username: str


class TokenResponse(BaseModel):
    """Response model for login."""
    access_token: str
    token_type: str = "bearer"
    expires_in: int


class StatusResponse(BaseModel):
    """Response model for status check."""
    needs_setup: bool
    app_name: str
    version: str
    kong_admin_url: Optional[str] = None


class UserResponse(BaseModel):
    """Response model for current user."""
    username: str
    role: str


# ==================== Endpoints ====================

@router.get("/status", response_model=StatusResponse)
async def auth_status():
    """
    Check if the system needs initial setup.
    
    Returns:
        - needs_setup: True if no users exist yet
        - app_name: Application name
        - version: Application version
    """
    storage = get_storage()
    user_count = await storage.count_users()
    
    # Get Kong Admin URL
    kong_client = get_kong_client()
    current_url = kong_client.base_url

    return StatusResponse(
        needs_setup=user_count == 0,
        app_name=settings.APP_NAME,
        version=settings.APP_VERSION,
        kong_admin_url=current_url if user_count == 0 else None
    )


@router.post("/setup", response_model=SetupResponse)
async def initial_setup(request: SetupRequest):
    """
    Initial setup - create the first admin user.
    
    This endpoint only works if no users exist yet.
    After the first user is created, this endpoint returns an error.
    
    Args:
        request: Username and password for the admin user
        
    Returns:
        Success message and username
        
    Raises:
        HTTPException 400 if setup was already completed
    """
    storage = get_storage()
    
    async with setup_lock:
        if await storage.count_users():
            raise HTTPException(400, "Setup already completed. Please login.")
        password_hash = await run_in_threadpool(get_password_hash, request.password)
        user = await storage.create_user(request.username, password_hash, role="admin")
        await storage.update_user(user["username"], {"session_version": token_urlsafe(24)})
        if request.kong_admin_url:
            await storage.save_kong_connection(user["username"], {"admin_url": request.kong_admin_url})
            get_kong_client().configure(request.kong_admin_url)

    return SetupResponse(
        message="Admin user created successfully. Please login.",
        username=user["username"]
    )


@router.post("/login", response_model=TokenResponse)
async def login(request: Request, form_data: OAuth2PasswordRequestForm = Depends()):
    """
    Authenticate user and return JWT token.
    
    Uses OAuth2 password flow (form data with username and password).
    Rate limited to prevent brute force attacks.
    
    Args:
        form_data: OAuth2 form with username and password
        
    Returns:
        JWT access token
        
    Raises:
        HTTPException 401 if credentials are invalid
        HTTPException 429 if too many login attempts
    """
    # Check rate limit
    await check_login_rate_limit(request)
    
    storage = get_storage()
    
    # Get user
    user = await storage.get_user(form_data.username)
    session_version = user.get("session_version") if user else None
    password_hash = user["password_hash"] if user else dummy_password_hash
    verified = await run_in_threadpool(verify_password, form_data.password, password_hash)
    if not user or not verified:
        raise HTTPException(401, "Invalid username or password")

    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.JWT_EXPIRE_MINUTES)
    token_data = {
        "sub": user["username"],
        "role": user.get("role", "user"),
        "session_version": session_version,
        "exp": expire
    }

    access_token = jwt.encode(
        token_data,
        settings.SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM
    )
    
    return TokenResponse(
        access_token=access_token,
        token_type="bearer",
        expires_in=settings.JWT_EXPIRE_MINUTES * 60
    )


@router.get("/me", response_model=UserResponse)
async def get_me(current_user: dict = Depends(get_current_user)):
    """
    Get current authenticated user information.
    
    Requires valid JWT token in Authorization header.
    
    Returns:
        Current user's username and role
    """
    return UserResponse(
        username=current_user["username"],
        role=current_user["role"]
    )


class PasswordChange(BaseModel):
    old_password: str = Field(min_length=1, max_length=72)
    new_password: str = Field(min_length=8, max_length=72)

    @field_validator('new_password')
    def validate_password_bytes(cls, value):
        if len(value.encode()) > 72:
            raise ValueError('Password must be at most 72 UTF-8 bytes')
        return value


@router.post("/change-password")
async def change_password(data: PasswordChange, current_user: dict = Depends(get_current_user)):
    storage = get_storage()
    username = current_user["username"]
    async with password_lock:
        user = await storage.get_user(username)
        if not user:
            raise HTTPException(404, "User not found")
        if not await run_in_threadpool(verify_password, data.old_password, user["password_hash"]):
            raise HTTPException(400, "Incorrect old password")
        new_hash = await run_in_threadpool(get_password_hash, data.new_password)
        await storage.update_user(username, {"password_hash": new_hash, "session_version": token_urlsafe(24)})

    return {"message": "Password updated successfully"}


@router.post("/logout")
async def logout(current_user: dict = Depends(get_current_user)):
    """
    Logout current user.
    
    Returns:
        Success message
    """
    return {"message": "Logged out successfully"}
