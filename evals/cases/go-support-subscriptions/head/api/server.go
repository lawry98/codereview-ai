package api

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
)

var ErrNotFound = errors.New("not found")

type User struct {
	ID   string
	Role string
}

type Subscription struct {
	CustomerID string `json:"customer_id"`
	Plan       string `json:"plan"`
	Status     string `json:"status"`
}

// Sessions resolves bearer tokens. It returns ErrNotFound for unknown or expired tokens.
type Sessions interface {
	UserForToken(ctx context.Context, token string) (User, error)
}

// Subscriptions returns ErrNotFound for customers without a subscription.
type Subscriptions interface {
	Get(ctx context.Context, customerID string) (Subscription, error)
	Cancel(ctx context.Context, customerID string) (Subscription, error)
}

type Server struct {
	sessions Sessions
	subs     Subscriptions
	logger   *log.Logger
}

func NewServer(sessions Sessions, subs Subscriptions, logger *log.Logger) *Server {
	return &Server{sessions: sessions, subs: subs, logger: logger}
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /subscription", s.authenticate(http.HandlerFunc(s.handleGetOwnSubscription)))
	mux.Handle("POST /subscription/cancel", s.authenticate(http.HandlerFunc(s.handleCancelOwnSubscription)))
	mux.Handle("GET /support/customers/{customerID}/subscription", s.supportOnly(s.handleSupportGetSubscription))
	mux.Handle("POST /support/customers/{customerID}/subscription/cancel", s.supportOnly(s.handleSupportCancelSubscription))
	return mux
}

type userKey struct{}

func (s *Server) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || token == "" {
			s.writeError(w, http.StatusUnauthorized, "sign in required")
			return
		}
		user, err := s.sessions.UserForToken(r.Context(), token)
		if errors.Is(err, ErrNotFound) {
			s.writeError(w, http.StatusUnauthorized, "session expired")
			return
		}
		if err != nil {
			s.logger.Printf("resolve session: %v", err)
			s.writeError(w, http.StatusInternalServerError, "internal error")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey{}, user)))
	})
}

// currentUser returns the signed-in user, or the zero User outside authenticate.
func currentUser(r *http.Request) User {
	user, _ := r.Context().Value(userKey{}).(User)
	return user
}

func (s *Server) handleGetOwnSubscription(w http.ResponseWriter, r *http.Request) {
	sub, err := s.subs.Get(r.Context(), currentUser(r).ID)
	s.writeSubscription(w, sub, err)
}

func (s *Server) handleCancelOwnSubscription(w http.ResponseWriter, r *http.Request) {
	sub, err := s.subs.Cancel(r.Context(), currentUser(r).ID)
	s.writeSubscription(w, sub, err)
}

func (s *Server) writeSubscription(w http.ResponseWriter, sub Subscription, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		s.writeError(w, http.StatusNotFound, "no subscription")
	case err != nil:
		s.logger.Printf("subscription: %v", err)
		s.writeError(w, http.StatusInternalServerError, "internal error")
	default:
		s.writeJSON(w, http.StatusOK, sub)
	}
}

func (s *Server) writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		s.logger.Printf("write response: %v", err)
	}
}

func (s *Server) writeError(w http.ResponseWriter, status int, message string) {
	s.writeJSON(w, status, map[string]string{"error": message})
}
