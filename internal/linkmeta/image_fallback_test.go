package linkmeta

import (
	"net/url"
	"strings"
	"testing"
)

func TestOversizedImageDoesNotHideFallback(t *testing.T) {
	base, err := url.Parse("https://example.com/article")
	if err != nil {
		t.Fatal(err)
	}
	meta := mergeMetadata(base,
		metadataSource{title: "Article", image: "https://example.com/" + strings.Repeat("x", maxImageURLBytes)},
		metadataSource{image: "/fallback.jpg"},
	)
	if meta.Image != "https://example.com/fallback.jpg" {
		t.Fatalf("image = %q, want fallback", meta.Image)
	}
}
