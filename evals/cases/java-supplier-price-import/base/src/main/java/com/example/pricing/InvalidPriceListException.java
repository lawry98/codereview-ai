package com.example.pricing;

/** A price list that cannot be read. The message is shown to the supplier who uploaded it. */
public class InvalidPriceListException extends RuntimeException {

    public InvalidPriceListException(String message) {
        super(message);
    }

    public InvalidPriceListException(String message, Throwable cause) {
        super(message, cause);
    }
}
