package main

import (
	"context"
	"fmt"
	"net/http"
	"time"
)

// handleStatus reports, for the status page, whether each upstream passes its health check.
func (s *server) handleStatus(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()

	type result struct {
		name string
		err  error
	}
	upstreams := map[string]string{"pricing": s.pricingURL, "inventory": s.inventoryURL}
	results := make(chan result, len(upstreams))
	for name, baseURL := range upstreams {
		go func() {
			var health struct {
				Status string `json:"status"`
			}
			err := s.getJSON(ctx, baseURL+"/healthz", &health)
			if err == nil && health.Status != "ok" {
				err = fmt.Errorf("health status %q", health.Status)
			}
			results <- result{name: name, err: err}
		}()
	}

	report := make(map[string]string, len(upstreams))
	for range upstreams {
		res := <-results
		report[res.name] = "ok"
		if res.err != nil {
			s.logger.Printf("status of %s: %v", res.name, res.err)
			report[res.name] = "unavailable"
		}
	}
	s.writeJSON(w, http.StatusOK, report)
}
