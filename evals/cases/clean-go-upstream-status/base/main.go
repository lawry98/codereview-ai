package main

import (
	"log"
	"net/http"
	"os"
	"time"
)

func main() {
	s := &server{
		pricingURL:   os.Getenv("PRICING_URL"),
		inventoryURL: os.Getenv("INVENTORY_URL"),
		client:       &http.Client{Timeout: 3 * time.Second},
		logger:       log.Default(),
	}
	srv := &http.Server{Addr: ":8080", Handler: s.routes(), ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(srv.ListenAndServe())
}
