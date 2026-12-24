from fastapi import HTTPException, Request


async def current_customer(request: Request) -> int:
    """Id of the customer signed in with the session cookie; 401 for anyone else."""
    session_id = request.cookies.get("session")
    if not session_id:
        raise HTTPException(status_code=401, detail="Sign in required")
    customer_id = await request.app.state.pool.fetchval(
        "SELECT customer_id FROM sessions WHERE id = $1 AND expires_at > now()", session_id
    )
    if customer_id is None:
        raise HTTPException(status_code=401, detail="Sign in required")
    return customer_id
