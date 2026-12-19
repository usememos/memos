package server

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/usememos/memos/internal/httphandler"
	"github.com/usememos/memos/internal/profile"
)

func newCORSMiddleware(profile *profile.Profile, mux *http.ServeMux) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Add("Vary", "Origin")
			origin := r.Header.Get("Origin")
			preflight := r.Method == http.MethodOptions
			allowMethods := ""
			if preflight {
				handler, _ := mux.Handler(httphandler.RoutingRequest(r))
				if route, ok := handler.(interface{ AllowedMethods() string }); ok {
					allowMethods = route.AllowedMethods()
					if allowMethods != "" {
						h.Set("Allow", allowMethods)
					}
				}
			}
			if origin != "" && origin != "null" {
				h.Set("Access-Control-Allow-Origin", origin)
				// Cookie access remains restricted to trusted origins. Other origins
				// may use Authorization tokens, but must not read credentialed responses.
				if isAllowedCORSOrigin(profile, r.Host, origin) {
					h.Set("Access-Control-Allow-Credentials", "true")
				}
				if preflight {
					h.Add("Vary", "Access-Control-Request-Method")
					h.Add("Vary", "Access-Control-Request-Headers")
					if allowMethods == "" {
						allowMethods = "GET,HEAD,PUT,PATCH,POST,DELETE"
					}
					h.Set("Access-Control-Allow-Methods", allowMethods)
					if headers := r.Header.Get("Access-Control-Request-Headers"); headers != "" {
						h.Set("Access-Control-Allow-Headers", headers)
					}
				}
			}
			if preflight {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func isAllowedCORSOrigin(profile *profile.Profile, requestHost, origin string) bool {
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

	return requestHost != "" && strings.EqualFold(originURL.Host, requestHost)
}
