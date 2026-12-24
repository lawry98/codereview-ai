package main

import (
	"log"
	"net/http"
	"os"
)

func main() {
	releases, err := loadReleases(os.Getenv("RELEASES_FILE"))
	if err != nil {
		log.Fatal(err)
	}
	log.Print("listening on :8080")
	log.Fatal(http.ListenAndServe(":8080", (&server{releases: releases}).routes()))
}
