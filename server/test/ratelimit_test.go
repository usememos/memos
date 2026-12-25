package test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/stretchr/testify/require"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/protobuf/proto"

	"github.com/usememos/memos/internal/clientip"
	"github.com/usememos/memos/internal/profile"
	"github.com/usememos/memos/internal/ratelimit"
	"github.com/usememos/memos/internal/version"
	"github.com/usememos/memos/server/api"
	"github.com/usememos/memos/store"
	"github.com/usememos/memos/store/db"
)

// TestStartupRateLimitOnBothTransports proves the refusal contract on the
// wire, which only a booted server can: HTTP 429, Retry-After and the IETF
// RateLimit fields, and an ErrorInfo detail with reason RATE_LIMITED, from
// both the gRPC gateway and the Connect handler. The sign-in address budget
// counts failures for an unknown user, so no password hashing is involved.
func TestStartupRateLimitOnBothTransports(t *testing.T) {
	ctx := context.Background()
	inst := bootInstance(ctx, t, instanceOptions{instanceURL: "http://127.0.0.1", rateLimit: true})
	inst.createAdmin(t)

	post := func(path string, body map[string]any, headers map[string]string) *http.Response {
		t.Helper()
		encoded, err := json.Marshal(body)
		require.NoError(t, err)
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, inst.baseURL+path, bytes.NewReader(encoded))
		require.NoError(t, err)
		req.Header.Set("Content-Type", "application/json")
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		resp, err := inst.client.Do(req)
		require.NoError(t, err)
		return resp
	}
	// Each attempt names a different account so the per-account limit never
	// trips and the refusal under test is the per-address one.
	attempt := 0
	nextBody := func() map[string]any {
		attempt++
		return map[string]any{"passwordCredentials": map[string]any{"username": "nobody-" + strconv.Itoa(attempt), "password": "wrong"}}
	}

	// Exhaust the address budget over the gateway. The default is 30 failures
	// per 15 minutes, so the refusal arrives well within the loop bound.
	var refused *http.Response
	for range 40 {
		resp := post("/api/auth/signin", nextBody(), nil)
		if resp.StatusCode == http.StatusTooManyRequests {
			refused = resp
			break
		}
		require.Equal(t, http.StatusBadRequest, resp.StatusCode, "a wrong credential is a plain failure until the budget is spent")
		resp.Body.Close()
	}
	require.NotNil(t, refused, "the gateway never refused")
	defer refused.Body.Close()

	require.NotEmpty(t, refused.Header.Get("Retry-After"))
	require.Contains(t, refused.Header.Get("RateLimit"), `"signin_ip";r=0;t=`)
	require.Contains(t, refused.Header.Get("RateLimit-Policy"), `"signin_ip";q=30;w=900`)
	var gatewayError struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Details []struct {
			Type   string `json:"@type"`
			Reason string `json:"reason"`
			Domain string `json:"domain"`
		} `json:"details"`
	}
	require.NoError(t, json.NewDecoder(refused.Body).Decode(&gatewayError))
	require.Equal(t, 8, gatewayError.Code, "RESOURCE_EXHAUSTED")
	types := map[string]string{}
	for _, detail := range gatewayError.Details {
		types[detail.Type] = detail.Reason
	}
	require.Equal(t, "RATE_LIMITED", types["type.googleapis.com/google.rpc.ErrorInfo"])
	require.Contains(t, types, "type.googleapis.com/google.rpc.RetryInfo")

	// The Connect transport shares the same budget and speaks the same contract.
	connectResp := post("/memos.api.AuthService/SignIn", nextBody(), map[string]string{"Connect-Protocol-Version": "1"})
	defer connectResp.Body.Close()
	require.Equal(t, http.StatusTooManyRequests, connectResp.StatusCode)
	require.NotEmpty(t, connectResp.Header.Get("Retry-After"))
	require.Contains(t, connectResp.Header.Get("RateLimit"), `"signin_ip";r=0;t=`)
	var connectError struct {
		Code    string `json:"code"`
		Details []struct {
			Type string `json:"type"`
		} `json:"details"`
	}
	require.NoError(t, json.NewDecoder(connectResp.Body).Decode(&connectError))
	require.Equal(t, "resource_exhausted", connectError.Code)
	connectTypes := []string{}
	for _, detail := range connectError.Details {
		connectTypes = append(connectTypes, detail.Type)
	}
	require.ElementsMatch(t, []string{"google.rpc.ErrorInfo", "google.rpc.RetryInfo"}, connectTypes)

	// A forged forwarding header from an untrusted peer does not open a fresh
	// budget. The test client connects from loopback, which the default
	// trusted-proxy set includes, so the forged header must name a trusted
	// address to be walked past and still land on the peer.
	forged := post("/api/auth/signin", nextBody(), map[string]string{"X-Forwarded-For": "10.0.0.9"})
	defer forged.Body.Close()
	require.Equal(t, http.StatusTooManyRequests, forged.StatusCode)
}

// TestBatchRateLimitOnBothTransports proves a batch whose item cost exceeds
// the catch-all budget is refused on the wire, from both the gateway and
// Connect, with the standard rate-limit error and headers.
func TestBatchRateLimitOnBothTransports(t *testing.T) {
	ctx := context.Background()
	instanceProfile := &profile.Profile{
		Addr:        "127.0.0.1",
		Port:        unusedPort(t),
		Data:        t.TempDir(),
		Driver:      "sqlite",
		InstanceURL: "http://127.0.0.1",
		Version:     version.GetCurrentVersion(),
		Commit:      version.Commit,
	}
	require.NoError(t, instanceProfile.Validate())
	dbDriver, err := db.NewDBDriver(instanceProfile)
	require.NoError(t, err)
	st := store.New(dbDriver, instanceProfile)
	require.NoError(t, st.Migrate(ctx))
	t.Cleanup(func() { require.NoError(t, st.Close()) })
	service := api.NewAPIService("test-secret", instanceProfile, st)
	now := time.Unix(1_700_000_040, 0).UTC()
	service.RateLimiter = ratelimit.NewMemoryLimiter(ratelimit.DefaultPolicy(), ratelimit.WithClock(func() time.Time { return now }))
	handler, err := service.NewHandler(ctx)
	require.NoError(t, err)
	resolver, err := clientip.ParseTrustedProxies(instanceProfile.TrustedProxies)
	require.NoError(t, err)
	srv := httptest.NewServer(clientip.Middleware(resolver)(handler))
	t.Cleanup(func() {
		srv.Close()
		service.CloseUploads()
	})
	post := func(path string, names []string, headers map[string]string) (*http.Response, []byte) {
		t.Helper()
		encoded, err := json.Marshal(map[string]any{"names": names})
		require.NoError(t, err)
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+path, bytes.NewReader(encoded))
		require.NoError(t, err)
		req.Header.Set("Content-Type", "application/json")
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		resp, err := srv.Client().Do(req)
		require.NoError(t, err)
		body, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		require.NoError(t, resp.Body.Close())
		return resp, body
	}
	names := func(count int) []string {
		result := make([]string, count)
		for i := range result {
			result[i] = "instance/settings/BASIC"
		}
		return result
	}
	batch := names(100)

	// 100 + 100 + 4 consume 204 of the 300 anonymous units. The next 100-item
	// batch spends its base unit in the authorizer, bringing usage to 205, and
	// then needs 99 more catch-all units; only 95 remain, so the handler refuses
	// before doing work. At 205 used, the wait for the full 100-item cost (62s)
	// differs from the wait for only the extra 99 units (61s), so the delay
	// assertions below distinguish the two costs.
	for range 2 {
		resp, body := post("/api/instance/settings:batchGet", batch, nil)
		require.Equal(t, http.StatusOK, resp.StatusCode, "%s", body)
	}
	for range 4 {
		resp, body := post("/api/instance/settings:batchGet", names(1), nil)
		require.Equal(t, http.StatusOK, resp.StatusCode, "%s", body)
	}

	requireAdvertisedRetryAfter := func(t *testing.T, header, metadataSeconds string, retryDelay, want time.Duration) {
		t.Helper()
		wantDelay := max(want, time.Second)
		wantSeconds := int(math.Ceil(wantDelay.Seconds()))
		headerSeconds, err := strconv.Atoi(header)
		require.NoError(t, err, "Retry-After header")
		metadataValue, err := strconv.Atoi(metadataSeconds)
		require.NoError(t, err, "ErrorInfo retry_after_seconds")
		require.Equal(t, wantSeconds, headerSeconds)
		require.Equal(t, wantSeconds, metadataValue)
		require.Equal(t, wantDelay, retryDelay)
	}

	refused, body := post("/api/instance/settings:batchGet", batch, nil)
	require.Equal(t, http.StatusTooManyRequests, refused.StatusCode, "%s", body)
	require.NotEmpty(t, refused.Header.Get("Retry-After"))
	require.Contains(t, refused.Header.Get("RateLimit"), `"anonymous";`)
	require.Equal(t, `"anonymous";q=300;w=60`, refused.Header.Get("RateLimit-Policy"))
	var gatewayError struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Details []struct {
			Type       string            `json:"@type"`
			Reason     string            `json:"reason"`
			Domain     string            `json:"domain"`
			Metadata   map[string]string `json:"metadata"`
			RetryDelay string            `json:"retryDelay"`
		} `json:"details"`
	}
	require.NoError(t, json.Unmarshal(body, &gatewayError))
	require.Equal(t, 8, gatewayError.Code, "RESOURCE_EXHAUSTED")
	types := map[string]string{}
	var gatewayRetryAfter string
	var gatewayRetryDelay time.Duration
	for _, detail := range gatewayError.Details {
		types[detail.Type] = detail.Reason
		switch detail.Type {
		case "type.googleapis.com/google.rpc.ErrorInfo":
			gatewayRetryAfter = detail.Metadata["retry_after_seconds"]
		case "type.googleapis.com/google.rpc.RetryInfo":
			parsed, err := time.ParseDuration(detail.RetryDelay)
			require.NoError(t, err)
			gatewayRetryDelay = parsed
		}
	}
	require.Equal(t, "RATE_LIMITED", types["type.googleapis.com/google.rpc.ErrorInfo"])
	require.Contains(t, types, "type.googleapis.com/google.rpc.RetryInfo")
	requireAdvertisedRetryAfter(
		t,
		refused.Header.Get("Retry-After"),
		gatewayRetryAfter,
		gatewayRetryDelay,
		service.RateLimiter.Allowed(ratelimit.ScopeAnonymous, "127.0.0.1", len(batch)).RetryAfter,
	)

	connectResp, connectBody := post("/memos.api.InstanceService/BatchGetInstanceSettings", batch, map[string]string{"Connect-Protocol-Version": "1"})
	require.Equal(t, http.StatusTooManyRequests, connectResp.StatusCode, "%s", connectBody)
	require.NotEmpty(t, connectResp.Header.Get("Retry-After"))
	require.Contains(t, connectResp.Header.Get("RateLimit"), `"anonymous";`)
	var connectError struct {
		Code    string `json:"code"`
		Message string `json:"message"`
		Details []struct {
			Type  string `json:"type"`
			Value string `json:"value"`
		} `json:"details"`
	}
	require.NoError(t, json.Unmarshal(connectBody, &connectError))
	require.Equal(t, "resource_exhausted", connectError.Code)
	connectTypes := []string{}
	var connectRetryAfter string
	var connectRetryDelay time.Duration
	for _, detail := range connectError.Details {
		connectTypes = append(connectTypes, detail.Type)
		raw, err := connect.DecodeBinaryHeader(detail.Value)
		require.NoError(t, err)
		switch detail.Type {
		case "google.rpc.ErrorInfo":
			info := &errdetails.ErrorInfo{}
			require.NoError(t, proto.Unmarshal(raw, info))
			require.Equal(t, "RATE_LIMITED", info.GetReason())
			connectRetryAfter = info.GetMetadata()["retry_after_seconds"]
		case "google.rpc.RetryInfo":
			retry := &errdetails.RetryInfo{}
			require.NoError(t, proto.Unmarshal(raw, retry))
			connectRetryDelay = retry.GetRetryDelay().AsDuration()
		}
	}
	require.ElementsMatch(t, []string{"google.rpc.ErrorInfo", "google.rpc.RetryInfo"}, connectTypes)
	requireAdvertisedRetryAfter(
		t,
		connectResp.Header.Get("Retry-After"),
		connectRetryAfter,
		connectRetryDelay,
		service.RateLimiter.Allowed(ratelimit.ScopeAnonymous, "127.0.0.1", len(batch)).RetryAfter,
	)
}
