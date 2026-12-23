package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
)

// flagSet holds the feature flags checkout reads on every request.
type flagSet struct {
	enabled map[string]bool
}

func (f *flagSet) Enabled(name string) bool {
	return f.enabled[name]
}

type flagSnapshot struct {
	Flags map[string]bool `json:"flags"`
}

type flagClient struct {
	baseURL string
	http    *http.Client
}

func (c *flagClient) fetch(ctx context.Context) (flagSnapshot, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/v1/flags?service=checkout", nil)
	if err != nil {
		return flagSnapshot{}, fmt.Errorf("fetch flags: %w", err)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return flagSnapshot{}, fmt.Errorf("fetch flags: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return flagSnapshot{}, fmt.Errorf("fetch flags: unexpected status %s", resp.Status)
	}
	var snap flagSnapshot
	if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil {
		return flagSnapshot{}, fmt.Errorf("decode flags: %w", err)
	}
	return snap, nil
}

func loadFlags(ctx context.Context, c *flagClient) (*flagSet, error) {
	snap, err := c.fetch(ctx)
	if err != nil {
		return nil, err
	}
	f := &flagSet{enabled: make(map[string]bool, len(snap.Flags))}
	for name, on := range snap.Flags {
		f.enabled[name] = on
	}
	return f, nil
}
