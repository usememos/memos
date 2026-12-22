package frontend

import (
	"context"
	"embed"
	"encoding/xml"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strings"

	"github.com/pkg/errors"

	"github.com/usememos/memos/internal/httphandler"
	"github.com/usememos/memos/internal/profile"
	"github.com/usememos/memos/store"
)

//go:embed dist/*
var embeddedFiles embed.FS

const (
	frontendHTMLCacheControl        = "no-cache, no-store, must-revalidate"
	frontendStaticAssetCacheControl = "public, max-age=3600"
	frontendHashedAssetCacheControl = "public, max-age=2592000, immutable"
	// The service worker script decides which version of the app a browser runs. A stale
	// copy would hold a browser on an old version after an upgrade, so it is always
	// revalidated.
	frontendServiceWorkerCacheControl = "no-cache"
	frontendServiceWorkerPath         = "/sw.js"
	// The web app manifest names an installed app and its icons. A browser reads it again
	// to notice a change, so it is always revalidated too.
	frontendManifestCacheControl = "no-cache"
	frontendManifestPath         = "/site.webmanifest"
	// Go has no type for the .webmanifest extension and would guess text/plain.
	frontendManifestContentType = "application/manifest+json"
)

type FrontendService struct {
	Profile *profile.Profile
	Store   *store.Store
}

func NewFrontendService(profile *profile.Profile, store *store.Store) *FrontendService {
	return &FrontendService{
		Profile: profile,
		Store:   store,
	}
}

func (s *FrontendService) Serve(_ context.Context, mux *http.ServeMux, fallback http.Handler) {
	mux.Handle("/robots.txt", httphandler.GET(httphandler.Func(s.getRobotsTXT), nil))
	mux.Handle("/sitemap.xml", httphandler.GET(httphandler.Func(s.getSitemapXML), nil))
	mux.Handle("/", s.Handler(fallback))
}

// Handler serves static files and SPA routes, passing API namespaces to fallback.
func (*FrontendService) Handler(fallback http.Handler) http.Handler {
	frontendFS := getFileSystem("dist")
	return httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
		requestPath := r.URL.Path
		if shouldSkipFrontendStatic(requestPath) {
			fallback.ServeHTTP(w, r)
			return nil
		}
		filename := strings.TrimPrefix(path.Clean("/"+requestPath), "/")
		if filename == "" {
			filename = "index.html"
		}
		info, err := fs.Stat(frontendFS, filename)
		if err == nil && info.IsDir() {
			filename = path.Join(filename, "index.html")
			_, err = fs.Stat(frontendFS, filename)
		}
		if err != nil {
			if !shouldServeFrontendHTML(r) {
				setFrontendNotFoundCacheHeaders(w)
				return &httphandler.Error{Code: http.StatusNotFound, Message: http.StatusText(http.StatusNotFound)}
			}
			filename = "index.html"
		}
		if filename == "index.html" {
			setFrontendHTMLCacheHeaders(w)
		} else {
			setFrontendAssetCacheHeaders(w, requestPath)
		}
		// ServeContent avoids FileServer's /index.html and directory redirects.
		file, err := frontendFS.Open(filename)
		if err != nil {
			return err
		}
		defer file.Close()
		info, err = file.Stat()
		if err != nil {
			return err
		}
		content, ok := file.(io.ReadSeeker)
		if !ok {
			return errors.New("frontend file does not support seeking")
		}
		if contentType := frontendContentType(filename); contentType != "" {
			w.Header().Set("Content-Type", contentType)
		}
		http.ServeContent(w, r, info.Name(), info.ModTime(), content)
		return nil
	})
}

func shouldSkipFrontendStatic(requestPath string) bool {
	if requestPath == "/robots.txt" || requestPath == "/sitemap.xml" {
		return true
	}
	return hasPathPrefix(requestPath, "/api") ||
		hasPathPrefix(requestPath, "/file") ||
		// RFC 8615 reserves this namespace for protocol metadata. The SPA
		// fallback already refuses it (see shouldServeFrontendHTML), but the
		// 404 that results would otherwise inherit the static asset cache
		// policy and be stored by clients and CDNs for an hour.
		hasPathPrefix(requestPath, "/.well-known") ||
		requestPath == "/memos.api" ||
		strings.HasPrefix(requestPath, "/memos.api.")
}

// SetCacheHeaders applies the frontend cache policy before route dispatch.
// Dynamic namespaces and discovery routes manage their own cache headers.
func SetCacheHeaders(w http.ResponseWriter, r *http.Request) {
	if !shouldSkipFrontendStatic(r.URL.Path) {
		setFrontendCacheHeaders(w, r)
	}
}

func setFrontendCacheHeaders(w http.ResponseWriter, r *http.Request) {
	if shouldServeFrontendHTML(r) {
		setFrontendHTMLCacheHeaders(w)
		return
	}
	setFrontendAssetCacheHeaders(w, r.URL.Path)
}

func setFrontendHTMLCacheHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", frontendHTMLCacheControl)
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")
}

func setFrontendAssetCacheHeaders(w http.ResponseWriter, requestPath string) {
	w.Header().Del("Pragma")
	w.Header().Del("Expires")
	cacheControl := frontendStaticAssetCacheControl
	if strings.HasPrefix(requestPath, "/assets/") {
		cacheControl = frontendHashedAssetCacheControl
	}
	if requestPath == frontendServiceWorkerPath {
		cacheControl = frontendServiceWorkerCacheControl
	}
	if requestPath == frontendManifestPath {
		cacheControl = frontendManifestCacheControl
	}
	w.Header().Set("Cache-Control", cacheControl)
}

func setFrontendNotFoundCacheHeaders(w http.ResponseWriter) {
	w.Header().Del("Pragma")
	w.Header().Del("Expires")
	w.Header().Set("Cache-Control", "no-store")
}

// frontendContentType returns the media type of a built file whose extension the standard
// library does not know, or "" to leave the choice to http.ServeContent.
func frontendContentType(filename string) string {
	if "/"+filename == frontendManifestPath {
		return frontendManifestContentType
	}
	return ""
}

// shouldServeFrontendHTML reports whether a missing path is an SPA route that
// loads index.html. Paths with a file extension are assets, except a
// single-segment legacy profile route (/u/{username}), which is an app route
// for document navigations regardless of dots in the username. Explicit
// subresource requests under /u/ stay missing assets so stylesheets, scripts,
// and images keep their 404/no-store response. Requests without Fetch Metadata
// default to document navigations so legacy links keep working in older
// browsers and plain HTTP clients. Paths with a hidden segment are never app
// routes: no username, memo UID, or fixed route begins with a dot. This keeps
// the SPA out of "/.well-known/", which RFC 8615 reserves for registered
// metadata that clients probe and expect a 404 for when the server does not
// offer it, and out of probes like "/.git/".
func shouldServeFrontendHTML(r *http.Request) bool {
	requestPath := r.URL.Path
	if requestPath == "/" || requestPath == "/index.html" {
		return true
	}
	if strings.Contains(requestPath, "/.") {
		return false
	}
	if isLegacyProfilePath(requestPath) {
		return isFrontendDocumentRequest(r)
	}
	return path.Ext(requestPath) == ""
}

func isLegacyProfilePath(requestPath string) bool {
	username, ok := strings.CutPrefix(strings.TrimSuffix(requestPath, "/"), "/u/")
	return ok && username != "" && !strings.Contains(username, "/")
}

// isFrontendDocumentRequest reports whether the request asks for a document
// navigation rather than a subresource. Fetch Metadata identifies subresources
// explicitly; requests without it default to document navigations.
func isFrontendDocumentRequest(r *http.Request) bool {
	mode := r.Header.Get("Sec-Fetch-Mode")
	if mode == "navigate" {
		return true
	}
	switch r.Header.Get("Sec-Fetch-Dest") {
	case "document", "iframe", "frame":
		return true
	case "":
		return mode == ""
	default:
		return false
	}
}

func hasPathPrefix(requestPath, prefix string) bool {
	return requestPath == prefix || strings.HasPrefix(requestPath, prefix+"/")
}

func getFileSystem(path string) fs.FS {
	sub, err := fs.Sub(embeddedFiles, path)
	if err != nil {
		panic(err)
	}
	return sub
}

func (s *FrontendService) getRobotsTXT(w http.ResponseWriter, r *http.Request) error {
	if err := s.requirePublicAccess(r.Context()); err != nil {
		return err
	}
	instanceURL, err := normalizeInstanceURL(s.Profile.InstanceURL)
	if err != nil {
		return err
	}

	robotsTXT := strings.Join([]string{
		"User-agent: *",
		"Allow: /",
		"Host: " + instanceURL,
		"Sitemap: " + instanceURL + "/sitemap.xml",
	}, "\n")
	return httphandler.Text(w, http.StatusOK, robotsTXT)
}

func (s *FrontendService) getSitemapXML(w http.ResponseWriter, r *http.Request) error {
	if err := s.requirePublicAccess(r.Context()); err != nil {
		return err
	}
	instanceURL, err := normalizeInstanceURL(s.Profile.InstanceURL)
	if err != nil {
		return err
	}

	normal := store.Normal
	memos, err := s.Store.ListMemos(r.Context(), &store.FindMemo{
		RowStatus:       &normal,
		VisibilityList:  []store.Visibility{store.Public},
		Access:          &store.MemoAccessScope{AllowPublic: true},
		ExcludeComments: true,
	})
	if err != nil {
		return errors.Wrap(err, "failed to list public memos for sitemap")
	}
	// The set of public memo URLs changes with audience updates. Require
	// revalidation so a revoked URL is not retained by an intermediary cache.
	w.Header().Set("Cache-Control", "public, no-cache")

	urls := make([]sitemapURL, 0, len(memos))
	for _, memo := range memos {
		urls = append(urls, sitemapURL{
			Loc: instanceURL + "/memos/" + memo.UID,
		})
	}

	w.Header().Set("Content-Type", "application/xml; charset=UTF-8")
	w.WriteHeader(http.StatusOK)
	if _, err := io.WriteString(w, xml.Header); err != nil {
		return err
	}
	return xml.NewEncoder(w).Encode(sitemapURLSet{
		XMLNS: sitemapXMLNamespace,
		URLs:  urls,
	})
}

func (s *FrontendService) requirePublicAccess(ctx context.Context) error {
	allowsAnonymous, err := s.Store.AllowsAnonymousAccess(ctx)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get instance access policy", Cause: err}
	}
	if !allowsAnonymous {
		return &httphandler.Error{Code: http.StatusNotFound, Message: "public instance discovery is unavailable"}
	}
	return nil
}

func normalizeInstanceURL(instanceURL string) (string, error) {
	instanceURL = strings.TrimRight(instanceURL, "/")
	if instanceURL == "" {
		return "", &httphandler.Error{Code: http.StatusNotFound, Message: "instance URL is not configured"}
	}
	return instanceURL, nil
}

type sitemapURLSet struct {
	XMLName xml.Name     `xml:"urlset"`
	XMLNS   string       `xml:"xmlns,attr"`
	URLs    []sitemapURL `xml:"url"`
}

type sitemapURL struct {
	Loc string `xml:"loc"`
}

//nolint:revive
const sitemapXMLNamespace = "http://www.sitemaps.org/schemas/sitemap/0.9"
