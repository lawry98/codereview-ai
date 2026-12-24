package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	logger := log.New(os.Stdout, "exportsvc ", log.LstdFlags|log.Lmsgprefix)

	exportDir := getenv("EXPORT_DIR", "/var/lib/exportsvc/exports")
	addr := getenv("ADDR", ":8080")

	info, err := os.Stat(exportDir)
	if err != nil {
		logger.Fatalf("export directory: %v", err)
	}
	if !info.IsDir() {
		logger.Fatalf("export directory %q is not a directory", exportDir)
	}

	srv := &http.Server{
		Addr:              addr,
		Handler:           newServer(exportDir, logger).routes(),
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      5 * time.Minute,
		IdleTimeout:       60 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		logger.Printf("listening on %s, serving exports from %s", addr, exportDir)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Fatalf("listen: %v", err)
		}
	}()

	<-ctx.Done()
	logger.Print("shutting down")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Printf("shutdown: %v", err)
	}
}

func getenv(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
