package webhook

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"
)

func resetPrivateDestinationPolicy(t *testing.T) {
	t.Helper()
	previousAllowPrivateIPs := AllowPrivateIPs
	AllowPrivateIPs = false
	require.NoError(t, ConfigurePrivateDestinationAllowlist(nil))
	t.Cleanup(func() {
		AllowPrivateIPs = previousAllowPrivateIPs
		require.NoError(t, ConfigurePrivateDestinationAllowlist(nil))
	})
}

func TestConfigurePrivateDestinationAllowlist(t *testing.T) {
	t.Run("exact hostname is normalized", func(t *testing.T) {
		resetPrivateDestinationPolicy(t)
		require.NoError(t, ConfigurePrivateDestinationAllowlist([]string{" LOCALHOST. "}))
		require.NoError(t, ValidateURL("http://localhost:8080/hook"))
	})

	t.Run("exact IP is allowed", func(t *testing.T) {
		resetPrivateDestinationPolicy(t)
		require.NoError(t, ConfigurePrivateDestinationAllowlist([]string{"127.0.0.42"}))
		require.NoError(t, ValidateURL("http://127.0.0.42/hook"))
		require.Error(t, ValidateURL("http://127.0.0.43/hook"))
	})

	t.Run("CGNAT requires an explicit allowlist entry", func(t *testing.T) {
		resetPrivateDestinationPolicy(t)
		require.Error(t, ValidateURL("http://100.100.100.200/hook"))
		require.NoError(t, ConfigurePrivateDestinationAllowlist([]string{"100.100.100.200"}))
		require.NoError(t, ValidateURL("http://100.100.100.200/hook"))
		require.Error(t, ValidateURL("http://100.100.100.201/hook"))
	})

	t.Run("CIDR is normalized and allowed", func(t *testing.T) {
		resetPrivateDestinationPolicy(t)
		require.NoError(t, ConfigurePrivateDestinationAllowlist([]string{"127.0.0.99/24"}))
		require.NoError(t, ValidateURL("http://127.0.0.42/hook"))
		require.Error(t, ValidateURL("http://127.0.1.42/hook"))
	})

	t.Run("invalid entry leaves prior policy intact", func(t *testing.T) {
		resetPrivateDestinationPolicy(t)
		require.NoError(t, ConfigurePrivateDestinationAllowlist([]string{"localhost"}))

		invalidEntries := []string{
			"",
			"http://localhost",
			"localhost:8080",
			"*.example.com",
			"bad_name",
			"127.0.0.1/999",
			"-invalid.example",
		}
		for _, entry := range invalidEntries {
			require.Error(t, ConfigurePrivateDestinationAllowlist([]string{entry}), entry)
			require.NoError(t, ValidateURL("http://localhost/hook"), "failed configuration must not replace the active policy")
		}
	})

	t.Run("nonmatching private target remains blocked", func(t *testing.T) {
		resetPrivateDestinationPolicy(t)
		require.NoError(t, ConfigurePrivateDestinationAllowlist([]string{"10.0.0.0/8", "hooks.internal"}))
		require.Error(t, ValidateURL("http://127.0.0.1/hook"))
	})

	t.Run("public target remains allowed", func(t *testing.T) {
		resetPrivateDestinationPolicy(t)
		require.False(t, isBlockedDestination("dns.google", net.ParseIP("8.8.8.8")))
	})
}

func TestPrivateDestinationPolicyConcurrentAccess(t *testing.T) {
	resetPrivateDestinationPolicy(t)

	privateIP := net.ParseIP("127.0.0.1")
	var waitGroup sync.WaitGroup
	for range 8 {
		waitGroup.Go(func() {
			for range 100 {
				_ = isPrivateDestinationAllowed("localhost", privateIP)
			}
		})
		waitGroup.Go(func() {
			for range 100 {
				if err := ConfigurePrivateDestinationAllowlist([]string{"localhost", "127.0.0.0/8"}); err != nil {
					t.Errorf("ConfigurePrivateDestinationAllowlist() error = %v", err)
				}
			}
		})
	}
	waitGroup.Wait()
}

func TestAllowPrivateIPsCompatibility(t *testing.T) {
	resetPrivateDestinationPolicy(t)
	AllowPrivateIPs = true
	require.NoError(t, ValidateURL("http://127.0.0.1/hook"))
}

func TestPostChecksRedirectDestinationAtDialTime(t *testing.T) {
	resetPrivateDestinationPolicy(t)
	require.NoError(t, ConfigurePrivateDestinationAllowlist([]string{"localhost"}))

	var redirectedRequestReceived atomic.Bool
	redirectTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirectedRequestReceived.Store(true)
		_, _ = w.Write([]byte(`{"code":0}`))
	}))
	defer redirectTarget.Close()

	redirectSource := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Location", redirectTarget.URL)
		w.WriteHeader(http.StatusTemporaryRedirect)
	}))
	defer redirectSource.Close()

	sourceURL := strings.Replace(redirectSource.URL, "127.0.0.1", "localhost", 1)
	err := Post(&Request{URL: sourceURL})
	require.ErrorContains(t, err, "connection to reserved/private IP address is not allowed")
	require.False(t, redirectedRequestReceived.Load())
}

func TestPostRedirectKeepsPayload(t *testing.T) {
	resetPrivateDestinationPolicy(t)
	AllowPrivateIPs = true

	tests := []struct {
		status    int
		delivered bool
	}{
		{status: http.StatusMovedPermanently},
		{status: http.StatusFound},
		{status: http.StatusSeeOther},
		{status: http.StatusTemporaryRedirect, delivered: true},
		{status: http.StatusPermanentRedirect, delivered: true},
	}
	for _, tt := range tests {
		t.Run(http.StatusText(tt.status), func(t *testing.T) {
			var received []string
			target := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				received = append(received, r.Method+" "+string(body))
			}))
			defer target.Close()
			source := httptest.NewServer(http.RedirectHandler(target.URL, tt.status))
			defer source.Close()

			err := Post(&Request{URL: source.URL, Payload: "memo"})
			if tt.delivered {
				require.NoError(t, err)
				require.Equal(t, []string{`POST "memo"`}, received)
				return
			}
			require.ErrorContains(t, err, strconv.Itoa(tt.status))
			require.Empty(t, received)
		})
	}
}

func TestPostAllowsExplicitPrivateIPPolicyAtDialTime(t *testing.T) {
	tests := []struct {
		name      string
		allowlist []string
	}{
		{name: "exact IP", allowlist: []string{"127.0.0.1"}},
		{name: "CIDR", allowlist: []string{"127.0.0.99/8"}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			resetPrivateDestinationPolicy(t)
			require.NoError(t, ConfigurePrivateDestinationAllowlist(tc.allowlist))

			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(`{"code":0}`))
			}))
			defer server.Close()

			require.NoError(t, Post(&Request{URL: server.URL}))
		})
	}
}

func TestPostAsyncNilPayloadDoesNotPanic(t *testing.T) {
	require.NotPanics(t, func() {
		PostAsync(nil)
	})
}

func TestResolveSigningKey(t *testing.T) {
	rawKey := []byte("0123456789abcdef")
	whsec := "whsec_" + base64.StdEncoding.EncodeToString(rawKey)

	t.Run("plain secret used as-is", func(t *testing.T) {
		key, err := resolveSigningKey("my-plain-secret")
		require.NoError(t, err)
		require.Equal(t, []byte("my-plain-secret"), key)
	})

	t.Run("whsec_ prefix is base64-decoded", func(t *testing.T) {
		key, err := resolveSigningKey(whsec)
		require.NoError(t, err)
		require.Equal(t, rawKey, key)
	})

	t.Run("whsec_ with invalid base64 fails loudly", func(t *testing.T) {
		_, err := resolveSigningKey("whsec_not!valid!base64!")
		require.Error(t, err)
	})
}

func TestGenerateSigningSecret(t *testing.T) {
	secret, err := GenerateSigningSecret()
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(secret, "whsec_"), "generated secret must use the whsec_ prefix")
	require.NoError(t, ValidateSigningSecret(secret), "generated secret must pass validation")

	key, err := resolveSigningKey(secret)
	require.NoError(t, err)
	require.Len(t, key, 32, "generated secret must decode to 32 raw bytes")

	other, err := GenerateSigningSecret()
	require.NoError(t, err)
	require.NotEqual(t, secret, other, "each generated secret must be unique")
}

func TestValidateSigningSecret(t *testing.T) {
	tests := []struct {
		name    string
		secret  string
		wantErr bool
	}{
		{name: "empty is allowed", secret: "", wantErr: false},
		{name: "printable ascii", secret: "abcDEF123!@#", wantErr: false},
		{name: "valid whsec_", secret: "whsec_" + base64.StdEncoding.EncodeToString([]byte("key")), wantErr: false},
		{name: "newline rejected", secret: "abc\ndef", wantErr: true},
		{name: "carriage return rejected", secret: "abc\rdef", wantErr: true},
		{name: "tab rejected", secret: "abc\tdef", wantErr: true},
		{name: "non-ascii rejected", secret: "abc€def", wantErr: true},
		{name: "whsec_ with invalid base64 rejected", secret: "whsec_not!base64", wantErr: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateSigningSecret(tc.secret)
			if tc.wantErr {
				require.Error(t, err)
			} else {
				require.NoError(t, err)
			}
		})
	}
}

// TestPostSignsRequest verifies the end-to-end Standard Webhooks signature so a
// receiver following the documented verification recipe will accept our requests.
func TestPostSignsRequest(t *testing.T) {
	// httptest listens on 127.0.0.1, which the SSRF guard blocks by default.
	prev := AllowPrivateIPs
	AllowPrivateIPs = true
	defer func() { AllowPrivateIPs = prev }()

	rawKey := []byte("0123456789abcdef0123456789abcdef")
	cases := []struct {
		name   string
		secret string
		key    []byte
	}{
		{name: "plain secret", secret: "plain-secret-value", key: []byte("plain-secret-value")},
		{name: "whsec_ secret", secret: "whsec_" + base64.StdEncoding.EncodeToString(rawKey), key: rawKey},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotID, gotTimestamp, gotSignature string
			var gotBody []byte
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotID = r.Header.Get("webhook-id")
				gotTimestamp = r.Header.Get("webhook-timestamp")
				gotSignature = r.Header.Get("webhook-signature")
				gotBody, _ = io.ReadAll(r.Body)
				_, _ = w.Write([]byte(`{"code":0}`))
			}))
			defer server.Close()

			err := Post(&Request{
				URL:           server.URL,
				Label:         "memos.memo.created",
				SigningSecret: tc.secret,
			})
			require.NoError(t, err)

			require.True(t, strings.HasPrefix(gotID, "msg_"), "webhook-id should be prefixed with msg_")
			require.NotEmpty(t, gotTimestamp)
			require.True(t, strings.HasPrefix(gotSignature, "v1,"), "signature should carry the v1 version tag")

			// Recompute the signature the way a receiver would and confirm it matches.
			mac := hmac.New(sha256.New, tc.key)
			mac.Write([]byte(gotID + "." + gotTimestamp + "."))
			mac.Write(gotBody)
			want := base64.StdEncoding.EncodeToString(mac.Sum(nil))
			require.Equal(t, "v1,"+want, gotSignature)
		})
	}
}

// TestPostWithoutSecretSetsNoSignatureHeaders ensures unsigned webhooks stay unsigned.
func TestPostWithoutSecretSetsNoSignatureHeaders(t *testing.T) {
	prev := AllowPrivateIPs
	AllowPrivateIPs = true
	defer func() { AllowPrivateIPs = prev }()

	var hasSignatureHeaders bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hasSignatureHeaders = r.Header.Get("webhook-id") != "" ||
			r.Header.Get("webhook-timestamp") != "" ||
			r.Header.Get("webhook-signature") != ""
		_, _ = w.Write([]byte(`{"code":0}`))
	}))
	defer server.Close()

	err := Post(&Request{
		URL:   server.URL,
		Label: "memos.memo.created",
	})
	require.NoError(t, err)
	require.False(t, hasSignatureHeaders, "no signature headers should be set when no secret is configured")
}

// TestPostDeliveryFollowsStatusCode checks that any 2xx counts as delivered
// whatever the body holds, and that other statuses fail.
func TestPostDeliveryFollowsStatusCode(t *testing.T) {
	prev := AllowPrivateIPs
	AllowPrivateIPs = true
	defer func() { AllowPrivateIPs = prev }()

	tests := []struct {
		name    string
		status  int
		body    string
		wantErr bool
	}{
		{name: "no content", status: http.StatusNoContent},
		{name: "empty body", status: http.StatusOK},
		{name: "plain text", status: http.StatusOK, body: "ok"},
		{name: "json body", status: http.StatusOK, body: `{"id":"abc"}`},
		{name: "json code field is ignored", status: http.StatusOK, body: `{"code":1,"message":{"detail":"bad"}}`},
		{name: "accepted", status: http.StatusAccepted},
		{name: "client error", status: http.StatusBadRequest, body: `{"code":0}`, wantErr: true},
		{name: "server error", status: http.StatusInternalServerError, body: "ok", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tt.status)
				_, _ = w.Write([]byte(tt.body))
			}))
			defer server.Close()

			err := Post(&Request{URL: server.URL, Label: "memos.memo.created"})
			if tt.wantErr {
				require.Error(t, err)
			} else {
				require.NoError(t, err)
			}
		})
	}
}

func TestIsReservedIP(t *testing.T) {
	tests := []struct {
		name     string
		ip       string
		reserved bool
	}{
		{name: "loopback", ip: "127.0.0.1", reserved: true},
		{name: "private 10", ip: "10.0.0.1", reserved: true},
		{name: "private 172", ip: "172.16.0.1", reserved: true},
		{name: "private 192", ip: "192.168.1.1", reserved: true},
		{name: "link local imds", ip: "169.254.169.254", reserved: true},
		{name: "cgnat lower bound", ip: "100.64.0.1", reserved: true},
		{name: "cgnat alibaba metadata", ip: "100.100.100.200", reserved: true},
		{name: "cgnat upper bound", ip: "100.127.255.255", reserved: true},
		{name: "mapped ipv6 cgnat", ip: "::ffff:100.100.100.200", reserved: true},
		{name: "ipv6 loopback", ip: "::1", reserved: true},
		{name: "below cgnat", ip: "100.63.255.255", reserved: false},
		{name: "above cgnat", ip: "100.128.0.0", reserved: false},
		{name: "public dns", ip: "8.8.8.8", reserved: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			require.Equal(t, test.reserved, isReservedIP(net.ParseIP(test.ip)))
		})
	}
}

func TestValidateURLRejectsCGNAT(t *testing.T) {
	resetPrivateDestinationPolicy(t)
	require.Error(t, ValidateURL("http://100.100.100.200/hook"))
}

// TestPostRejectsUnspecifiedAddressDestination pins that a webhook URL pointing at the
// unspecified address is refused at dial time, bcs the kernel treats it as the local host.
func TestPostRejectsUnspecifiedAddressDestination(t *testing.T) {
	resetPrivateDestinationPolicy(t)

	var receivedRequest atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		receivedRequest.Store(true)
		_, _ = w.Write([]byte(`{"code":0}`))
	}))
	defer server.Close()

	_, port, err := net.SplitHostPort(strings.TrimPrefix(server.URL, "http://"))
	require.NoError(t, err)

	err = Post(&Request{
		URL:   "http://0.0.0.0:" + port,
		Label: "memos.memo.created",
	})
	require.Error(t, err)
	require.False(t, receivedRequest.Load(), "the webhook must not reach a local service through the unspecified address")
}

// TestValidateURLRejectsUnspecifiedAddress ensures webhook URL validation also refuses
// the unspecified address, so such URLs never even reach the dispatch path.
func TestValidateURLRejectsUnspecifiedAddress(t *testing.T) {
	resetPrivateDestinationPolicy(t)

	require.Error(t, ValidateURL("http://0.0.0.0:8080/hook"))
	require.Error(t, ValidateURL("http://[::]:8080/hook"))
}

func TestValidateURLCGNAT(t *testing.T) {
	resetPrivateDestinationPolicy(t)
	tests := []struct {
		ip      string
		blocked bool
	}{
		{"100.63.255.255", false},
		{"100.64.0.0", true},
		{"100.100.100.200", true},
		{"100.127.255.255", true},
		{"100.128.0.0", false},
		{"::ffff:100.64.0.0", true},
		{"::ffff:100.100.100.200", true},
		{"::ffff:100.127.255.255", true},
		{"::ffff:100.128.0.0", false},
	}
	for _, tc := range tests {
		t.Run(tc.ip, func(t *testing.T) {
			address := net.JoinHostPort(tc.ip, "80")
			err := ValidateURL("http://" + address + "/hook")
			if tc.blocked {
				require.ErrorContains(t, err, "must not resolve to a reserved or private IP address")
				// Cancellation prevents any network connection if the guard regresses.
				ctx, cancel := context.WithCancel(context.Background())
				cancel()
				_, err = safeDialContext(ctx, "tcp", address)
				require.ErrorContains(t, err, "connection to reserved/private IP address is not allowed")
			} else {
				require.NoError(t, err)
			}
		})
	}
}

func TestValidateURLZonedIPv6(t *testing.T) {
	resetPrivateDestinationPolicy(t)
	tests := []struct {
		name    string
		rawURL  string
		blocked bool
	}{
		{name: "link-local", rawURL: "http://[fe80::1%25eth0]/hook", blocked: true},
		{name: "loopback", rawURL: "http://[::1%25eth0]:8080/hook", blocked: true},
		{name: "unspecified", rawURL: "http://[::%25eth0]:8080/hook", blocked: true},
		{name: "mapped loopback", rawURL: "http://[::ffff:127.0.0.1%25eth0]/hook", blocked: true},
		{name: "mapped cgnat", rawURL: "http://[::ffff:100.100.100.200%25eth0]/hook", blocked: true},
		{name: "public", rawURL: "http://[2001:4860:4860::8888%25eth0]/hook", blocked: false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateURL(tc.rawURL)
			if tc.blocked {
				require.ErrorContains(t, err, "must not resolve to a reserved or private IP address")
			} else {
				require.NoError(t, err)
			}
		})
	}

	t.Run("allowlisted link-local", func(t *testing.T) {
		resetPrivateDestinationPolicy(t)
		require.NoError(t, ConfigurePrivateDestinationAllowlist([]string{"fe80::1"}))
		require.NoError(t, ValidateURL("http://[fe80::1%25eth0]/hook"))
	})
}
