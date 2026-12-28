package frontend

import (
	"bytes"
	"context"
	"html"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/pkg/errors"

	"github.com/usememos/memos/core/access"
	"github.com/usememos/memos/store"
)

// Link previews: chat apps and social networks read Open Graph and Twitter Card
// tags from the HTML they are served and run no scripts, so the tags for a memo
// page have to be written into index.html on the server.

const (
	previewDescriptionLength = 160
	defaultSiteName          = "Memos"
)

// previewImageTypes are the image types that link preview crawlers can display.
var previewImageTypes = []string{"image/jpeg", "image/png", "image/gif", "image/webp"}

// memoPage identifies the memo a SPA route shows: "/memos/{uid}" or
// "/memos/shares/{token}".
type memoPage struct {
	uid        string
	shareToken string
}

func parseMemoPagePath(requestPath string) (memoPage, bool) {
	rest, ok := strings.CutPrefix(strings.TrimSuffix(requestPath, "/"), "/memos/")
	if !ok || rest == "" {
		return memoPage{}, false
	}
	if token, ok := strings.CutPrefix(rest, "shares/"); ok {
		if token == "" || strings.Contains(token, "/") {
			return memoPage{}, false
		}
		return memoPage{shareToken: token}, true
	}
	if strings.Contains(rest, "/") {
		return memoPage{}, false
	}
	return memoPage{uid: rest}, true
}

// serveMemoPage serves index.html with the preview tags of the requested memo.
// A memo that an anonymous visitor cannot read leaves the page as it is, so the
// response does not tell it apart from a memo that does not exist.
func (s *FrontendService) serveMemoPage(w http.ResponseWriter, r *http.Request, index []byte, page memoPage) {
	var tags strings.Builder
	if page.shareToken != "" {
		// A share link is meant for the people it was sent to, not for search engines.
		writeMetaTag(&tags, "name", "robots", "noindex")
	}

	preview, err := s.getMemoPreview(r.Context(), page)
	if err != nil {
		// The app still works without a preview.
		slog.Warn("failed to build memo link preview", slog.String("error", err.Error()))
	}
	if preview != nil {
		index = replaceTitle(index, preview.title)
		preview.writeTags(&tags)
	}

	index = bytes.Replace(index, []byte("</head>"), []byte(tags.String()+"</head>"), 1)
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(index))
}

type memoPreview struct {
	siteName    string
	title       string
	description string
	// url and imageURL are empty unless the instance URL is configured:
	// crawlers need absolute addresses.
	url      string
	imageURL string
}

// getMemoPreview returns nil when there is nothing an anonymous visitor may see.
func (s *FrontendService) getMemoPreview(ctx context.Context, page memoPage) (*memoPreview, error) {
	memo, err := s.getAnonymousMemo(ctx, page)
	if err != nil || memo == nil {
		return nil, err
	}

	general, err := s.Store.GetInstanceGeneralSetting(ctx)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get instance general setting")
	}
	preview := &memoPreview{siteName: general.GetCustomProfile().GetTitle()}
	if preview.siteName == "" {
		preview.siteName = defaultSiteName
	}

	snippet, err := s.markdownService.GenerateSnippet([]byte(memo.Content), previewDescriptionLength)
	if err != nil {
		return nil, errors.Wrap(err, "failed to generate memo snippet")
	}
	preview.title = memo.Payload.GetProperty().GetTitle()
	if preview.title == "" {
		preview.title = preview.siteName
		preview.description = snippet
	} else {
		// The snippet starts with the heading that already is the title.
		preview.description = strings.TrimSpace(strings.TrimPrefix(snippet, preview.title))
	}

	instanceURL := strings.TrimRight(s.Profile.InstanceURL, "/")
	if instanceURL == "" {
		return preview, nil
	}
	shareQuery := ""
	if page.shareToken != "" {
		preview.url = instanceURL + "/memos/shares/" + page.shareToken
		shareQuery = "&share_token=" + page.shareToken
	} else {
		preview.url = instanceURL + "/memos/" + memo.UID
	}

	attachments, err := s.Store.ListAttachments(ctx, &store.FindAttachment{MemoID: &memo.ID})
	if err != nil {
		return nil, errors.Wrap(err, "failed to list memo attachments")
	}
	for _, attachment := range attachments {
		if slices.Contains(previewImageTypes, attachment.Type) {
			preview.imageURL = instanceURL + "/file/attachments/" + attachment.UID + "?thumbnail=true" + shareQuery
			break
		}
	}
	return preview, nil
}

// getAnonymousMemo returns the memo of the page if a visitor without
// credentials may read it, and nil otherwise.
func (s *FrontendService) getAnonymousMemo(ctx context.Context, page memoPage) (*store.Memo, error) {
	find := &store.FindMemo{UID: &page.uid}
	var sharedMemoID *int32
	if page.shareToken != "" {
		share, err := s.Store.GetMemoShare(ctx, &store.FindMemoShare{UID: &page.shareToken})
		if err != nil {
			return nil, errors.Wrap(err, "failed to get memo share")
		}
		if share == nil || (share.ExpiresTs != nil && time.Now().Unix() > *share.ExpiresTs) {
			return nil, nil
		}
		find = &store.FindMemo{ID: &share.MemoID}
		sharedMemoID = &share.MemoID
	}

	memo, err := s.Store.GetMemo(ctx, find)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get memo")
	}
	if memo == nil || memo.RowStatus != store.Normal {
		return nil, nil
	}

	allowAnonymous, err := s.Store.AllowsAnonymousAccess(ctx)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get instance access policy")
	}
	readContext, err := access.ResolveMemoReadContext(ctx, s.Store, memo, nil, allowAnonymous, sharedMemoID)
	if err != nil {
		return nil, errors.Wrap(err, "failed to resolve memo access")
	}
	if !access.CheckMemoReadContext(readContext).Allowed() {
		return nil, nil
	}
	return memo, nil
}

func (p *memoPreview) writeTags(b *strings.Builder) {
	card := "summary"
	if p.imageURL != "" {
		card = "summary_large_image"
	}
	writeMetaTag(b, "name", "description", p.description)
	writeMetaTag(b, "property", "og:type", "article")
	writeMetaTag(b, "property", "og:site_name", p.siteName)
	writeMetaTag(b, "property", "og:title", p.title)
	writeMetaTag(b, "property", "og:description", p.description)
	writeMetaTag(b, "property", "og:url", p.url)
	writeMetaTag(b, "property", "og:image", p.imageURL)
	writeMetaTag(b, "name", "twitter:card", card)
	writeMetaTag(b, "name", "twitter:title", p.title)
	writeMetaTag(b, "name", "twitter:description", p.description)
	writeMetaTag(b, "name", "twitter:image", p.imageURL)
}

// writeMetaTag writes one escaped meta element, or nothing for an empty value.
func writeMetaTag(b *strings.Builder, attribute, key, content string) {
	if content == "" {
		return
	}
	b.WriteString(`<meta ` + attribute + `="` + key + `" content="` + html.EscapeString(content) + `" />` + "\n")
}

// replaceTitle swaps the text of the document's title element.
func replaceTitle(index []byte, title string) []byte {
	before, rest, found := bytes.Cut(index, []byte("<title>"))
	if !found {
		return index
	}
	_, after, found := bytes.Cut(rest, []byte("</title>"))
	if !found {
		return index
	}
	return slices.Concat(before, []byte("<title>"+html.EscapeString(title)+"</title>"), after)
}
