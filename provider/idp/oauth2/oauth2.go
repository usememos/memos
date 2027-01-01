// Package oauth2 implements the OAuth2 identity provider integration.
package oauth2

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/pkg/errors"
	"golang.org/x/oauth2"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/provider/idp"
)

// IdentityProvider represents an OAuth2 Identity Provider.
type IdentityProvider struct {
	config *storepb.OAuth2Config
}

const userInfoRequestTimeout = 10 * time.Second

// Some providers reject Go's default User-Agent on token and user info requests.
type userAgentTransport struct{}

func (userAgentTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	clone.Header.Set("User-Agent", "usememos/memos (+https://github.com/usememos/memos)")
	return http.DefaultTransport.RoundTrip(clone)
}

// NewIdentityProvider initializes a new OAuth2 Identity Provider with the given configuration.
func NewIdentityProvider(config *storepb.OAuth2Config) (*IdentityProvider, error) {
	if config == nil {
		return nil, errors.New("oauth2 config is required")
	}

	requiredFields := []struct {
		field string
		value string
	}{
		{"clientId", config.ClientId},
		{"tokenUrl", config.TokenUrl},
		{"userInfoUrl", config.UserInfoUrl},
		{"fieldMapping.identifier", config.GetFieldMapping().GetIdentifier()},
	}
	for _, item := range requiredFields {
		if item.value == "" {
			return nil, errors.Errorf(`the field "%s" is empty but required`, item.field)
		}
	}

	return &IdentityProvider{
		config: config,
	}, nil
}

// ExchangeToken returns the exchanged OAuth2 token using the given authorization code.
// If codeVerifier is provided, it will be used for PKCE (Proof Key for Code Exchange) validation.
func (p *IdentityProvider) ExchangeToken(ctx context.Context, redirectURL, code, codeVerifier string) (string, error) {
	authStyle := oauth2.AuthStyleAutoDetect
	if p.config.ClientSecret == "" {
		// A public client authenticates with client_id in the token form and sends no empty secret.
		authStyle = oauth2.AuthStyleInParams
	}
	conf := &oauth2.Config{
		ClientID:     p.config.ClientId,
		ClientSecret: p.config.ClientSecret,
		RedirectURL:  redirectURL,
		Scopes:       p.config.Scopes,
		Endpoint: oauth2.Endpoint{
			AuthURL:   p.config.AuthUrl,
			TokenURL:  p.config.TokenUrl,
			AuthStyle: authStyle,
		},
	}

	// Prepare token exchange options
	opts := []oauth2.AuthCodeOption{}

	// Add PKCE code_verifier if provided
	if codeVerifier != "" {
		opts = append(opts, oauth2.SetAuthURLParam("code_verifier", codeVerifier))
	}

	ctx = context.WithValue(ctx, oauth2.HTTPClient, &http.Client{Transport: userAgentTransport{}})
	token, err := conf.Exchange(ctx, code, opts...)
	if err != nil {
		return "", errors.Wrap(err, "failed to exchange access token")
	}

	// Use the standard AccessToken field instead of Extra()
	// This is more reliable across different OAuth providers
	if token.AccessToken == "" {
		return "", errors.New("missing access token from authorization response")
	}

	return token.AccessToken, nil
}

// UserInfo returns the parsed user information using the given OAuth2 token.
func (p *IdentityProvider) UserInfo(ctx context.Context, token string) (*idp.IdentityProviderUserInfo, error) {
	client := &http.Client{Timeout: userInfoRequestTimeout, Transport: userAgentTransport{}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.config.UserInfoUrl, nil)
	if err != nil {
		return nil, errors.Wrap(err, "failed to create http request")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", fmt.Sprintf("Bearer %s", token))
	resp, err := client.Do(req)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get user information")
	}
	defer resp.Body.Close()

	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, 4096))
		if readErr != nil {
			return nil, errors.Wrap(readErr, "failed to read error response body")
		}
		return nil, errors.Errorf("userinfo request failed with status %d: %s", resp.StatusCode, string(body))
	}

	var claims map[string]any
	decoder := json.NewDecoder(resp.Body)
	// A float64 cannot hold every numeric user ID exactly.
	decoder.UseNumber()
	if err := decoder.Decode(&claims); err != nil {
		return nil, errors.Wrap(err, "failed to unmarshal response body")
	}
	// Decode stops after the first value, so make sure the response ends there.
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		if err == nil {
			err = errors.New("unexpected data after the claims")
		}
		return nil, errors.Wrap(err, "failed to unmarshal response body")
	}
	userInfo := &idp.IdentityProviderUserInfo{
		Identifier: claimIdentifier(claims, p.config.FieldMapping.Identifier),
	}
	if userInfo.Identifier == "" {
		return nil, errors.Errorf("the field %q is not found in claims or has empty value", p.config.FieldMapping.Identifier)
	}

	// Best effort to map optional fields.
	if p.config.FieldMapping.DisplayName != "" {
		userInfo.DisplayName = claimString(claims, p.config.FieldMapping.DisplayName)
	}
	if userInfo.DisplayName == "" {
		userInfo.DisplayName = userInfo.Identifier
	}
	if p.config.FieldMapping.Email != "" {
		userInfo.Email = claimString(claims, p.config.FieldMapping.Email)
	}
	if p.config.FieldMapping.AvatarUrl != "" {
		userInfo.AvatarURL = claimString(claims, p.config.FieldMapping.AvatarUrl)
	}
	return userInfo, nil
}

// numericIdentifierPattern matches a positive integer as written in JSON. Zero
// is left out because it usually stands for an unset ID.
var numericIdentifierPattern = regexp.MustCompile(`^[1-9][0-9]*$`)

// claimIdentifier resolves the claim that identifies the user. Some providers,
// such as GitHub and GitLab, send the user ID as a JSON number.
func claimIdentifier(claims map[string]any, path string) string {
	if number, ok := claimValue(claims, path).(json.Number); ok {
		if numericIdentifierPattern.MatchString(number.String()) {
			return number.String()
		}
		return ""
	}
	return claimString(claims, path)
}

// claimString resolves a claim path to a string, or "" for any other value.
func claimString(claims map[string]any, path string) string {
	if value, ok := claimValue(claims, path).(string); ok {
		return value
	}
	return ""
}

// claimValue resolves a claim path, or returns nil when there is no such claim.
// Exact keys win so claim names containing dots keep working; otherwise
// dot-separated segments descend into nested objects.
func claimValue(claims map[string]any, path string) any {
	value, ok := claims[path]
	if !ok {
		value = any(claims)
		for segment := range strings.SplitSeq(path, ".") {
			object, ok := value.(map[string]any)
			if !ok {
				return nil
			}
			value, ok = object[segment]
			if !ok {
				return nil
			}
		}
	}
	return value
}
