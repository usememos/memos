package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/pkg/errors"
	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/linkmeta"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
)

const excerptPage = "https://info.cern.ch/hypertext/WWW/History.html"

type fakeExcerpts struct {
	calls int
	fail  bool
}

func (*fakeExcerpts) Allows(page string) bool { return page == excerptPage }
func (e *fakeExcerpts) Suggest(_ context.Context, page string) (string, error) {
	e.calls++
	if e.fail || page != excerptPage {
		return "", errors.New("private failure")
	}
	return "A few steps to date in the WWW project history are as follows:", nil
}

func TestLinkExcerptGateway(t *testing.T) {
	ctx := t.Context()
	s := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, s, "excerpt-owner", store.RoleUser)
	other := createSpaceTestUser(ctx, t, s, "excerpt-other", store.RoleUser)
	memo, err := s.CreateMemo(userCtx(ctx, owner.ID), &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "private note\n\n" + excerptPage, Visibility: apipb.Visibility_PUBLIC}})
	require.NoError(t, err)
	h, err := s.NewHandler(ctx)
	require.NoError(t, err)
	call := func(user *store.User, confirmed bool, page string, code int) string {
		t.Helper()
		b, err := json.Marshal(map[string]any{"memo": memo.Name, "url": page, "confirmed": confirmed})
		require.NoError(t, err)
		r := httptest.NewRequest(http.MethodPost, "/api/link-excerpt", strings.NewReader(string(b)))
		r.Header.Set("Content-Type", "application/json")
		if user != nil {
			token, _, err := auth.GenerateAccessTokenV2(user.ID, user.Username, string(user.Role), string(user.RowStatus), user.PasswordHash, []byte(s.Secret))
			require.NoError(t, err)
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		require.Equal(t, code, w.Code, w.Body.String())
		require.Contains(t, w.Header().Get("Cache-Control"), "no-store")
		require.NotContains(t, w.Body.String(), "private")
		return w.Body.String()
	}
	const off = `{"available":false}`
	call(nil, true, excerptPage, 401)
	require.JSONEq(t, off, call(owner, true, excerptPage, 200))
	provider := &fakeExcerpts{}
	s.excerpts = provider
	native := &linkmeta.HTMLMeta{Title: "History", Description: "keep paragraph"}
	nativeCalls := 0
	s.linkMetadataFetcher = fakeLinkMetadataFetcher(func(_ context.Context, page string) (*linkmeta.HTMLMeta, error) {
		nativeCalls++
		require.Equal(t, excerptPage, page)
		return native, nil
	})
	require.JSONEq(t, off, call(other, true, excerptPage, 200))
	require.JSONEq(t, off, call(owner, true, excerptPage+"?sig=x", 200))
	require.JSONEq(t, `{"available":true}`, call(owner, false, excerptPage, 200))
	require.Zero(t, nativeCalls)
	require.JSONEq(t, off, call(owner, true, excerptPage, 200))
	require.Zero(t, provider.calls)
	native.Description = ""
	provider.fail = true
	call(owner, true, excerptPage, 422)
	provider.fail = false
	for range 4 {
		require.JSONEq(t, `{"excerpt":"A few steps to date in the WWW project history are as follows:"}`, call(owner, true, excerptPage, 200))
	}
	call(owner, true, excerptPage, 429)
	require.Equal(t, 5, provider.calls)
}
