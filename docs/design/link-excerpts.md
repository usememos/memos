# Optional link excerpts

Status: Proposed

A memo owner can request an editable description when a standalone link has a title and no description.
Memos keeps native descriptions. The owner reviews the suggestion and can copy it. Closing the dialog discards
the draft. The action never rewrites a memo or adds third-party text to the shared link metadata cache.

## Enable on a self-hosted instance

1. Inject `MEMOS_CONTEXT_API_KEY` through the server's secret manager. Keep it out of the browser and repository.
2. Set `MEMOS_CONTEXT_PUBLIC_URLS` to one reviewed, exact, public HTTPS URL per line. For example,
   `https://info.cern.ch/hypertext/WWW/History.html`. Include a slash after the hostname. The list accepts
   simple ASCII paths on DNS names. Wildcards, explicit ports, user information, query strings, fragments,
   encoded paths and IP literals are excluded. Never approve a signed URL, bearer path, redirector or private page.
3. Restart Memos. Leave either setting empty to disable the feature. Demo instances ignore these settings.
4. With link previews enabled, open your own saved memo containing an approved URL on its own line. If its card
   has only a title, choose **Description · Context.dev**, check the destination and confirm the possible charge.

## Data flow and limits

The web client sends an authenticated eligibility probe to the local `POST /api/link-excerpt` action for eligible
cards. This checks the instance configuration, memo ownership, read access and link presence locally.
The confirmed request repeats these checks and checks the native preview before any provider call.
Memos sends only the approved page URL and a Markdown format request to
[Context.dev Scrape](https://docs.context.dev/scrape/overview), authenticated with the instance key.
The provider may charge for a request even if you cancel after submission or the resulting text is unusable.
Consider its retention policy before enabling the feature.

Each server process allows five confirmed attempts per user and thirty total per hour, in addition to the normal
metadata limits. These counters reset at restart. Set a provider budget for multi-replica deployments.
The client rejects API redirects and caps each provider operation at 20 seconds and 1 MiB. The final URL
must match the approved URL. A provider may still follow redirects at the target website.
Only a simple 40–300 character text paragraph after a Markdown heading qualifies. No automatic retries occur.
