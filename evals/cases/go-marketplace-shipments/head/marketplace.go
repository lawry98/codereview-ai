package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

type marketplaceClient struct {
	baseURL string
	token   string
}

func shipmentEvent(status string) (string, bool) {
	switch status {
	case "handed_to_carrier":
		return "SHIPPED", true
	case "delivered":
	case "delivered_to_pickup_point":
		return "DELIVERED", true
	}
	return "", false
}

// pushShipments sends one event per shipment and stops at the first failure.
func (c *marketplaceClient) pushShipments(ctx context.Context, shipments []Shipment) (int, error) {
	pushed := 0
	for _, s := range shipments {
		event, ok := shipmentEvent(s.Status)
		if !ok {
			continue
		}
		if err := c.sendEvent(ctx, s, event); err != nil {
			return pushed, fmt.Errorf("order %s: %w", s.OrderID, err)
		}
		pushed++
	}
	return pushed, nil
}

func (c *marketplaceClient) sendEvent(ctx context.Context, s Shipment, event string) error {
	body, err := json.Marshal(map[string]string{
		"event":           event,
		"carrier":         s.Carrier,
		"tracking_number": s.TrackingNumber,
		"occurred_at":     s.UpdatedAt.UTC().Format(time.RFC3339),
	})
	if err != nil {
		return err
	}
	endpoint := c.baseURL + "/v2/orders/" + url.PathEscape(s.OrderID) + "/shipment-events"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{
		Timeout: 15 * time.Second,
		Transport: &http.Transport{
			Proxy:               http.ProxyFromEnvironment,
			TLSHandshakeTimeout: 5 * time.Second,
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		return fmt.Errorf("marketplace answered %s", resp.Status)
	}
	return nil
}
