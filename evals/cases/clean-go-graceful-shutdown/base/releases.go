package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"slices"
	"time"
)

type Release struct {
	Version     string    `json:"version"`
	PublishedAt time.Time `json:"published_at"`
	Notes       string    `json:"notes"`
}

// loadReleases reads the release list from a JSON file and sorts it newest first.
func loadReleases(path string) ([]Release, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read releases: %w", err)
	}
	releases := []Release{}
	if err := json.Unmarshal(data, &releases); err != nil {
		return nil, fmt.Errorf("parse releases: %w", err)
	}
	slices.SortFunc(releases, func(a, b Release) int { return b.PublishedAt.Compare(a.PublishedAt) })
	return releases, nil
}

type server struct {
	releases []Release
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /releases", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, s.releases)
	})
	mux.HandleFunc("GET /releases/latest", func(w http.ResponseWriter, r *http.Request) {
		if len(s.releases) == 0 {
			http.NotFound(w, r)
			return
		}
		writeJSON(w, s.releases[0])
	})
	return mux
}

func writeJSON(w http.ResponseWriter, body any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(body); err != nil {
		log.Printf("write response: %v", err)
	}
}
