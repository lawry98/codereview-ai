from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from .auth import current_customer

router = APIRouter()
CustomerId = Annotated[int, Depends(current_customer)]


class Account(BaseModel):
    id: int
    name: str
    country: str
    tax_id: str | None


@router.get("/account")
async def get_account(request: Request, customer_id: CustomerId) -> Account:
    row = await request.app.state.pool.fetchrow(
        "SELECT id, name, country, tax_id FROM customers WHERE id = $1", customer_id
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Account not found")
    return Account(**dict(row))
