package webhook

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"
	"uuid"

	"github.com/pkg/errors"
)

// maxRedirects is the net/http default, which a custom CheckRedirect replaces.
const maxRedirects = 10

var (
	// timeout is the timeout for webhook request. Default to 30 seconds.
	timeout = 30 * time.Second

	// safeClient is the shared HTTP client used for all webhook dispatches.
	// Its Transport guards against SSRF by blocking connections to reserved/private
	// IP addresses at dial time, which also defeats DNS rebinding attacks.
	safeClient = &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DialContext: safeDialContext,
		},
		CheckRedirect: checkRedirect,
	}

	asyncPostQueue = make(chan *Request, 128)
)

func init() {
	for range 4 {
		go func() {
			for request := range asyncPostQueue {
				if err := Post(request); err != nil {
					slog.Warn("Failed to dispatch webhook asynchronously",
						slog.String("url", request.URL),
						slog.String("label", request.Label),
						slog.Any("err", err))
				}
			}
		}()
	}
}

// checkRedirect stops at a redirect that net/http would follow with a GET, which
// it does for 301, 302 and 303. That request has no body, so the receiver gets no
// payload and its 2xx answer would pass for a delivery. Post then reports the
// redirect status instead. 307 and 308 repeat the POST and are followed.
func checkRedirect(req *http.Request, via []*http.Request) error {
	if req.Method != http.MethodPost {
		return http.ErrUseLastResponse
	}
	if len(via) >= maxRedirects {
		return errors.Errorf("stopped after %d redirects", maxRedirects)
	}
	return nil
}

// safeDialContext is a net.Dialer.DialContext replacement that resolves the target
// hostname, rejects disallowed reserved/private addresses, and dials an already
// checked IP address so DNS cannot be rebound between validation and connection.
func safeDialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, errors.Errorf("webhook: invalid address %q", addr)
	}

	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, errors.Wrapf(err, "webhook: failed to resolve host %q", host)
	}

	validIPs := make([]net.IPAddr, 0, len(ips))
	for _, ip := range ips {
		if parsed, ok := netip.AddrFromSlice(ip.IP); !ok || !parsed.IsValid() {
			continue
		}
		if isBlockedDestination(host, ip.IP) {
			return nil, errors.Errorf("webhook: connection to reserved/private IP address is not allowed")
		}
		validIPs = append(validIPs, ip)
	}

	var dialErr error
	dialer := &net.Dialer{}
	for _, ip := range validIPs {
		dialHost := ip.IP.String()
		if ip.Zone != "" {
			dialHost += "%" + ip.Zone
		}
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(dialHost, port))
		if err == nil {
			return conn, nil
		}
		dialErr = err
	}
	if dialErr != nil {
		return nil, errors.Wrapf(dialErr, "webhook: failed to connect to host %q", host)
	}
	return nil, errors.Errorf("webhook: host %q resolved to no IP addresses", host)
}

// Request is one webhook delivery: Payload is JSON-encoded and posted to URL,
// signed with SigningSecret when one is set.
type Request struct {
	// URL is the destination endpoint.
	URL string
	// Label identifies the delivery in logs, for example an activity type.
	Label string
	// SigningSecret enables Standard Webhooks HMAC-SHA256 signing when non-empty.
	SigningSecret string
	// Payload is the value encoded as the JSON request body.
	Payload any
}

// resolveSigningKey returns the raw HMAC key for a signing secret. Secrets using
// the Standard Webhooks "whsec_<base64>" serialization are base64-decoded to their
// raw bytes; any other secret is used as-is. It returns an error when a whsec_-prefixed
// secret is not valid base64, so callers fail loudly instead of silently signing with
// the wrong key (which would make every signature unverifiable by the receiver).
func resolveSigningKey(secret string) ([]byte, error) {
	if rest, ok := strings.CutPrefix(secret, "whsec_"); ok {
		decoded, err := base64.StdEncoding.DecodeString(rest)
		if err != nil {
			return nil, errors.Wrap(err, "signing secret has whsec_ prefix but is not valid base64")
		}
		return decoded, nil
	}
	return []byte(secret), nil
}

// GenerateSigningSecret returns a new Standard Webhooks signing secret in the
// "whsec_<base64>" form, backed by 32 cryptographically-random bytes — comfortably
// within the spec's 24–64 byte range.
func GenerateSigningSecret() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", errors.Wrap(err, "failed to read random bytes for signing secret")
	}
	return "whsec_" + base64.StdEncoding.EncodeToString(buf), nil
}

// Post delivers the request synchronously. It fails unless the receiver
// answers with a 2xx status; the response body is ignored.
func Post(requestPayload *Request) error {
	body, err := json.Marshal(requestPayload.Payload)
	if err != nil {
		return errors.Wrapf(err, "failed to marshal webhook request to %s", requestPayload.URL)
	}

	req, err := http.NewRequest("POST", requestPayload.URL, bytes.NewBuffer(body))
	if err != nil {
		return errors.Wrapf(err, "failed to construct webhook request to %s", requestPayload.URL)
	}

	req.Header.Set("Content-Type", "application/json")

	if requestPayload.SigningSecret != "" {
		key, err := resolveSigningKey(requestPayload.SigningSecret)
		if err != nil {
			return errors.Wrapf(err, "failed to derive signing key for webhook to %s", requestPayload.URL)
		}

		msgID := "msg_" + uuid.NewV4().String()
		timestamp := strconv.FormatInt(time.Now().Unix(), 10)

		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(msgID + "." + timestamp + "."))
		mac.Write(body)
		signature := base64.StdEncoding.EncodeToString(mac.Sum(nil))

		req.Header.Set("webhook-id", msgID)
		req.Header.Set("webhook-timestamp", timestamp)
		req.Header.Set("webhook-signature", "v1,"+signature)
	}

	resp, err := safeClient.Do(req)
	if err != nil {
		return errors.Wrapf(err, "failed to post webhook to %s", requestPayload.URL)
	}
	defer resp.Body.Close()

	// The status alone decides delivery: any 2xx counts, as in the Standard
	// Webhooks spec. The body is drained so the connection can be reused.
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return errors.Errorf("failed to post webhook %s, status code: %d", requestPayload.URL, resp.StatusCode)
	}

	return nil
}

// PostAsync enqueues the request for bounded asynchronous delivery and does
// not wait for the response.
func PostAsync(requestPayload *Request) {
	if requestPayload == nil {
		slog.Warn("Dropped webhook dispatch because request is nil")
		return
	}
	select {
	case asyncPostQueue <- requestPayload:
	default:
		slog.Warn("Dropped webhook dispatch because the async queue is full",
			slog.String("url", requestPayload.URL),
			slog.String("label", requestPayload.Label))
	}
}
