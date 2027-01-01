package linkmeta

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/net/html"
)

func TestExtractDocumentMetadataSkipsTemplateMetadata(t *testing.T) {
	document, err := html.Parse(strings.NewReader(`<head>
		<template>
			<meta property="og:title" content="Placeholder">
			<base href="/placeholder/">
			<link rel="alternate" type="application/json+oembed" href="/placeholder">
			<script type="application/ld+json">{"@type":"Article","headline":"Placeholder"}</script>
		</template>
		<meta property="og:title" content="Page title">
		<script type="application/ld+json">{"@type":"Article","headline":"Article title"}</script>
	</head>`))
	require.NoError(t, err)

	sources, endpoint := extractDocumentMetadata(document)
	assert.Equal(t, "Page title", sources.openGraph.title)
	assert.Equal(t, "Article title", sources.jsonLD.title)
	assert.Empty(t, sources.baseHref)
	assert.Empty(t, endpoint)
}

func TestExtractDocumentMetadataSkipsTemplateContent(t *testing.T) {
	meta := extractTestMetadata(t, `<body>
		<template><main><h1>Placeholder</h1><img src="/placeholder.jpg"></main></template>
		<article>
			<h1>Article<template><span>draft</span></template> title</h1>
			<template shadowrootmode="invalid"><img src="/draft.jpg"></template>
			<img src="/cover.jpg">
		</article>
	</body>`)
	assert.Equal(t, "Article title", meta.Title)
	assert.Equal(t, "https://example.com/cover.jpg", meta.Image)
}

func TestExtractDocumentMetadataKeepsShadowRoots(t *testing.T) {
	for _, mode := range []string{"open", "CLOSED"} {
		meta := extractTestMetadata(t, `<div><template shadowrootmode="`+mode+`"><h1>Article</h1></template></div>`)
		assert.Equal(t, "Article", meta.Title, mode)
	}
}

func TestExtractDocumentMetadataKeepsSVGTemplateText(t *testing.T) {
	meta := extractTestMetadata(t, `<h1><svg><template><text>Article</text></template></svg></h1>`)
	assert.Equal(t, "Article", meta.Title)
}
