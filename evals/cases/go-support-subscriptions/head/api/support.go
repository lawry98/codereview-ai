package api

import "net/http"

func (s *Server) supportOnly(h http.HandlerFunc) http.Handler {
	return s.authenticate(s.requireRole("support", h))
}

func (s *Server) requireRole(role string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if currentUser(r).Role != role {
			s.writeError(w, http.StatusForbidden, "not allowed")
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) handleSupportGetSubscription(w http.ResponseWriter, r *http.Request) {
	sub, err := s.subs.Get(r.Context(), r.PathValue("customerID"))
	s.writeSubscription(w, sub, err)
}

func (s *Server) handleSupportCancelSubscription(w http.ResponseWriter, r *http.Request) {
	customerID := r.PathValue("customerID")
	sub, err := s.subs.Cancel(r.Context(), customerID)
	if err == nil {
		s.logger.Printf("support agent %q cancelled the subscription of customer %q", currentUser(r).ID, customerID)
	}
	s.writeSubscription(w, sub, err)
}
