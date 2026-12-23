package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"time"
)

func main() {
	logger := log.New(os.Stderr, "", log.LstdFlags)
	client := &flagClient{baseURL: os.Getenv("FLAGS_URL"), http: &http.Client{Timeout: 5 * time.Second}}

	ctx := context.Background()
	flags, err := loadFlags(ctx, client, 30*time.Second, logger)
	if err != nil {
		logger.Fatal(err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /checkout/config", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		err := json.NewEncoder(w).Encode(map[string]bool{
			"express_pay":    flags.Enabled("checkout-express-pay"),
			"address_lookup": flags.Enabled("checkout-address-lookup"),
			"gift_wrap":      flags.Enabled("checkout-gift-wrap"),
		})
		if err != nil {
			logger.Printf("write config: %v", err)
		}
	})

	srv := &http.Server{Addr: ":8080", Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	logger.Fatal(srv.ListenAndServe())
}
