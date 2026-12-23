package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
)

var errNotFound = errors.New("not found")

type server struct {
	pricingURL   string
	inventoryURL string
	client       *http.Client
	logger       *log.Logger
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		s.writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /status", s.handleStatus)
	mux.HandleFunc("GET /products/{sku}/offer", s.handleOffer)
	return mux
}

func (s *server) handleOffer(w http.ResponseWriter, r *http.Request) {
	sku := url.PathEscape(r.PathValue("sku"))
	var price struct {
		AmountCents int64 `json:"amount_cents"`
	}
	var stock struct {
		Available int `json:"available"`
	}
	err := s.getJSON(r.Context(), s.pricingURL+"/prices/"+sku, &price)
	if err == nil {
		err = s.getJSON(r.Context(), s.inventoryURL+"/stock/"+sku, &stock)
	}
	switch {
	case errors.Is(err, errNotFound):
		s.writeJSON(w, http.StatusNotFound, map[string]string{"error": "unknown product"})
	case err != nil:
		s.logger.Printf("offer %s: %v", sku, err)
		s.writeJSON(w, http.StatusBadGateway, map[string]string{"error": "upstream unavailable"})
	default:
		s.writeJSON(w, http.StatusOK, map[string]any{"amount_cents": price.AmountCents, "in_stock": stock.Available > 0})
	}
}

func (s *server) getJSON(ctx context.Context, endpoint string, v any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
		return json.NewDecoder(resp.Body).Decode(v)
	case http.StatusNotFound:
		return errNotFound
	default:
		return fmt.Errorf("GET %s: %s", endpoint, resp.Status)
	}
}

func (s *server) writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		s.logger.Printf("write response: %v", err)
	}
}
