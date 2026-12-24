package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"time"
)

type Shipment struct {
	OrderID        string    `json:"order_id"`
	Status         string    `json:"status"`
	Carrier        string    `json:"carrier"`
	TrackingNumber string    `json:"tracking_number"`
	UpdatedAt      time.Time `json:"updated_at"`
}

func readExport(r io.Reader) ([]Shipment, error) {
	var shipments []Shipment
	if err := json.NewDecoder(r).Decode(&shipments); err != nil {
		return nil, fmt.Errorf("decode export: %w", err)
	}
	for i, s := range shipments {
		if s.OrderID == "" || s.Status == "" || s.UpdatedAt.IsZero() {
			return nil, fmt.Errorf("shipment %d: order_id, status and updated_at are required", i+1)
		}
	}
	return shipments, nil
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	exportPath := flag.String("export", "", "path to the warehouse shipment export (JSON)")
	push := flag.Bool("push", false, "send shipment events to the marketplace (reads MARKETPLACE_URL and MARKETPLACE_TOKEN)")
	flag.Parse()
	if *exportPath == "" {
		return errors.New("-export is required")
	}
	f, err := os.Open(*exportPath)
	if err != nil {
		return err
	}
	defer f.Close()
	shipments, err := readExport(f)
	if err != nil {
		return err
	}
	fmt.Printf("%d shipments in %s\n", len(shipments), *exportPath)
	if !*push {
		return nil
	}
	client := &marketplaceClient{baseURL: os.Getenv("MARKETPLACE_URL"), token: os.Getenv("MARKETPLACE_TOKEN")}
	if client.baseURL == "" || client.token == "" {
		return errors.New("MARKETPLACE_URL and MARKETPLACE_TOKEN must be set")
	}
	pushed, err := client.pushShipments(context.Background(), shipments)
	fmt.Printf("pushed %d shipment events\n", pushed)
	return err
}
