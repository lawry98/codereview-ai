import logging
import os
import re
from typing import Annotated

import requests
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from .auth import current_customer

logger = logging.getLogger(__name__)
router = APIRouter()
CustomerId = Annotated[int, Depends(current_customer)]

TAX_ID_SERVICE_URL = os.environ.get("TAX_ID_SERVICE_URL", "https://tax-ids.internal")
TAX_ID_FORMAT = re.compile(r"[A-Z]{2}[0-9A-Z]{2,13}")


class Account(BaseModel):
    id: int
    name: str
    country: str
    tax_id: str | None


class TaxIdUpdate(BaseModel):
    tax_id: str


@router.get("/account")
async def get_account(request: Request, customer_id: CustomerId) -> Account:
    row = await request.app.state.pool.fetchrow(
        "SELECT id, name, country, tax_id FROM customers WHERE id = $1", customer_id
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Account not found")
    return Account(**dict(row))


@router.put("/account/tax-id")
async def set_tax_id(update: TaxIdUpdate, request: Request, customer_id: CustomerId) -> Account:
    tax_id = re.sub(r"[\s.-]", "", update.tax_id).upper()
    if not TAX_ID_FORMAT.fullmatch(tax_id):
        raise HTTPException(status_code=422, detail="Enter the tax ID with its two-letter country prefix")
    try:
        response = requests.get(f"{TAX_ID_SERVICE_URL}/v1/tax-ids/{tax_id}", timeout=5)
        response.raise_for_status()
        registered = response.json()["valid"] is True
    except (requests.RequestException, KeyError, TypeError):
        logger.exception("Tax ID check failed for customer %s", customer_id)
        raise HTTPException(status_code=503, detail="Tax ID check unavailable, try again shortly") from None
    if not registered:
        raise HTTPException(status_code=422, detail="This tax ID is not registered")
    row = await request.app.state.pool.fetchrow(
        "UPDATE customers SET tax_id = $1 WHERE id = $2 RETURNING id, name, country, tax_id",
        tax_id,
        customer_id,
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Account not found")
    return Account(**dict(row))
