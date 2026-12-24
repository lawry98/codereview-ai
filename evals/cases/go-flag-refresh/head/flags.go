package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"time"
)

// flagSet holds the feature flags checkout reads on every request.
type flagSet struct {
	enabled map[string]bool
	version int64
}

func (f *flagSet) Enabled(name string) bool {
	return f.enabled[name]
}

func (f *flagSet) apply(snap flagSnapshot) {
	for name, on := range snap.Flags {
		f.enabled[name] = on
	}
	for _, name := range snap.Removed {
		delete(f.enabled, name)
	}
	f.version = snap.Version
}

// keepUpdated polls for flag changes until ctx is done. After a failed poll it keeps the flags it has.
func (f *flagSet) keepUpdated(ctx context.Context, c *flagClient, every time.Duration, logger *log.Logger) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			snap, err := c.fetch(ctx, f.version)
			if err != nil {
				logger.Printf("refresh flags: %v", err)
				continue
			}
			f.apply(snap)
		}
	}
}

// flagSnapshot holds the flags changed or removed after the requested version (every flag for version 0).
type flagSnapshot struct {
	Version int64           `json:"version"`
	Flags   map[string]bool `json:"flags"`
	Removed []string        `json:"removed"`
}

type flagClient struct {
	baseURL string
	http    *http.Client
}

func (c *flagClient) fetch(ctx context.Context, since int64) (flagSnapshot, error) {
	endpoint := fmt.Sprintf("%s/v1/flags?service=checkout&since=%d", c.baseURL, since)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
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

// loadFlags fetches every flag, then polls for changes every interval until ctx is done.
func loadFlags(ctx context.Context, c *flagClient, every time.Duration, logger *log.Logger) (*flagSet, error) {
	snap, err := c.fetch(ctx, 0)
	if err != nil {
		return nil, err
	}
	f := &flagSet{enabled: make(map[string]bool, len(snap.Flags))}
	f.apply(snap)
	go f.keepUpdated(ctx, c, every, logger)
	return f, nil
}
