package main

import (
	"net/http"
	"os"
	"sort"
	"time"
)

type exportFile struct {
	Name       string    `json:"name"`
	Size       int64     `json:"size"`
	ModifiedAt time.Time `json:"modified_at"`
}

func (s *server) handleListExports(w http.ResponseWriter, r *http.Request) {
	entries, err := os.ReadDir(s.exportDir)
	if err != nil {
		s.logger.Printf("list exports: %v", err)
		s.writeError(w, http.StatusInternalServerError, "could not list exports")
		return
	}

	files := make([]exportFile, 0, len(entries))
	for _, entry := range entries {
		if !entry.Type().IsRegular() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		files = append(files, exportFile{
			Name:       entry.Name(),
			Size:       info.Size(),
			ModifiedAt: info.ModTime().UTC(),
		})
	}
	sort.Slice(files, func(i, j int) bool {
		return files[i].ModifiedAt.After(files[j].ModifiedAt)
	})

	s.writeJSON(w, http.StatusOK, map[string]any{"exports": files})
}
