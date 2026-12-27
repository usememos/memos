package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/grpc-ecosystem/grpc-gateway/v2/runtime"

	"github.com/usememos/memos/internal/ratelimit"
	"github.com/usememos/memos/store"
)

type excerptProvider interface {
	Allows(string) bool
	Suggest(context.Context, string) (string, error)
}

// linkExcerptHandler is an authenticated, POST-only gateway action. A probe
// checks eligibility locally. Only a confirmed request can spend a credit.
func (s *APIService) linkExcerptHandler() runtime.HandlerFunc {
	budget := ratelimit.NewMemoryLimiter(ratelimit.Policy{
		"excerpt-user":     {Limit: 5, Window: time.Hour},
		"excerpt-instance": {Limit: 30, Window: time.Hour},
	})
	return func(w http.ResponseWriter, r *http.Request, _ map[string]string) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		ctx := r.Context()
		var input struct {
			Memo      string `json:"memo"`
			URL       string `json:"url"`
			Confirmed bool   `json:"confirmed"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		unavailable := func() { _ = json.NewEncoder(w).Encode(map[string]bool{"available": false}) }
		if s.excerpts == nil || !s.excerpts.Allows(input.URL) {
			unavailable()
			return
		}
		user, err := s.fetchCurrentUser(ctx)
		if err != nil || user == nil {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		uid, err := ExtractMemoUIDFromName(input.Memo)
		if err != nil {
			unavailable()
			return
		}
		normal := store.Normal
		memo, err := s.Store.GetMemo(ctx, &store.FindMemo{UID: &uid, CreatorID: &user.ID, RowStatus: &normal})
		if err != nil || memo == nil || s.checkMemoReadAccess(ctx, memo) != nil || !containsStandaloneLink(memo.Content, input.URL) {
			unavailable()
			return
		}
		if !input.Confirmed {
			_ = json.NewEncoder(w).Encode(map[string]bool{"available": true})
			return
		}
		if err := s.throttleLinkMetadata(ctx, 1); err != nil {
			writeGatewayStatusError(w, err)
			return
		}
		native, err := s.linkMetadataFetcher.Get(ctx, input.URL)
		if err != nil || native == nil || strings.TrimSpace(native.Title) == "" || strings.TrimSpace(native.Description) != "" {
			unavailable()
			return
		}
		if !budget.Consume("excerpt-user", userKey(user.ID), 1).Allowed || !budget.Consume("excerpt-instance", "all", 1).Allowed {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		text, err := s.excerpts.Suggest(ctx, input.URL)
		if err != nil {
			w.WriteHeader(http.StatusUnprocessableEntity)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"excerpt": text})
	}
}

func containsStandaloneLink(content, page string) bool {
	for line := range strings.Lines(content) {
		if strings.TrimSpace(line) == page {
			return true
		}
	}
	return false
}
