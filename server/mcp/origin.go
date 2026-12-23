package mcp

import (
	"net/url"
	"strings"

	"github.com/usememos/memos/internal/profile"
)

func isAllowedMCPOrigin(host string, origin string, profile *profile.Profile) bool {
	if origin == "" {
		return true
	}
	if strings.ContainsAny(origin, "?#") {
		return false
	}

	originURL, err := url.Parse(origin)
	if err != nil || originURL.Host == "" || originURL.Opaque != "" || originURL.User != nil ||
		originURL.Path != "" || originURL.RawQuery != "" || originURL.Fragment != "" {
		return false
	}
	if !strings.EqualFold(originURL.Scheme, "http") && !strings.EqualFold(originURL.Scheme, "https") {
		return false
	}

	if profile != nil && profile.InstanceURL != "" {
		instanceURL, err := url.Parse(profile.InstanceURL)
		if err == nil && instanceURL.Scheme != "" && instanceURL.Host != "" &&
			strings.EqualFold(originURL.Host, instanceURL.Host) {
			return strings.EqualFold(originURL.Scheme, instanceURL.Scheme)
		}
	}

	return host != "" && strings.EqualFold(originURL.Host, host)
}
