import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentSection } from "@/contexts/AppSidebarContext";
import Attachments from "@/pages/Attachments";
import { AttachmentSchema, ListAttachmentsResponseSchema } from "@/types/proto/api/attachment_service_pb";

const state = vi.hoisted(() => ({ listAttachments: vi.fn(), section: "documents" }));

vi.mock("@/connect", () => ({ attachmentServiceClient: { listAttachments: state.listAttachments } }));
vi.mock("@/contexts/AppSidebarContext", () => ({
  useAppSidebar: () => ({ attachmentSection: state.section, setAttachmentSection: vi.fn() }),
}));
vi.mock("@/contexts/SpaceContext", () => ({
  useSpaceContext: () => ({ memoFilter: undefined, selectedSpaceName: undefined, creatorUsername: undefined }),
}));
vi.mock("@/components/AttachmentLibrary/useLibraryBlur", () => ({
  useLibraryBlur: () => ({ ref: { current: null }, blur: { hidden: false } }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/alice", username: "alice" }) }));
vi.mock("@/hooks/useUserQueries", () => ({ useUsersByNames: () => ({ data: new Map() }), userKeys: { stats: () => ["users", "stats"] } }));
vi.mock("@/hooks/useMediaQuery", () => ({ default: () => true }));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));

const attachment = (name: string, type: string) =>
  create(AttachmentSchema, { name: `attachments/${name}`, filename: name, type, memo: "memos/one", creator: "users/alice" });

/** Serves the pages in order, as the server does: newest first, whatever their type. */
const servePages = (pages: ReturnType<typeof attachment>[][]) =>
  state.listAttachments.mockImplementation(async ({ pageToken }: { pageToken: string }) => {
    const index = pageToken ? Number(pageToken) : 0;
    return create(ListAttachmentsResponseSchema, {
      attachments: pages[index],
      nextPageToken: index + 1 < pages.length ? String(index + 1) : "",
    });
  });

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const renderPage = (section: AttachmentSection, client = newClient()) => {
  state.section = section;
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Attachments />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

const photos = (page: string) => Array.from({ length: 3 }, (_, index) => attachment(`${page}-${index}.png`, "image/png"));

describe("<Attachments> sections", () => {
  beforeEach(() => {
    state.listAttachments.mockReset();
  });

  it.each([
    ["documents", "report.pdf", "application/pdf"],
    ["audio", "memo.mp3", "audio/mpeg"],
  ] as const)("finds the %s that come after a page of photos", async (section, filename, type) => {
    servePages([photos("first"), photos("second"), [attachment(filename, type)]]);
    renderPage(section);

    expect(await screen.findByTitle(filename)).toBeInTheDocument();
    expect(screen.queryByText(`attachment-library.empty.${section}`)).not.toBeInTheDocument();
  });

  it("says a section is empty only once every page is loaded", async () => {
    servePages([photos("first"), photos("second")]);
    renderPage("documents");

    expect(await screen.findByText("attachment-library.empty.documents")).toBeInTheDocument();
    expect(state.listAttachments).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "memo.load-more" })).not.toBeInTheDocument();
  });

  it("lets a refresh finish before it looks further", async () => {
    const client = newClient();
    servePages([photos("first"), photos("second")]);
    const visit = renderPage("media", client);
    await screen.findByRole("button", { name: "memo.load-more" });
    visit.unmount();

    servePages([[attachment("report.pdf", "application/pdf"), ...photos("first")], photos("second")]);
    await client.invalidateQueries();
    renderPage("documents", client);

    expect(await screen.findByTitle("report.pdf")).toBeInTheDocument();
  });

  it("leaves later pages to Load more when the section already has something to show", async () => {
    servePages([[...photos("first"), attachment("report.pdf", "application/pdf")], photos("second")]);
    renderPage("documents");

    expect(await screen.findByTitle("report.pdf")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "memo.load-more" })).toBeInTheDocument();
    expect(state.listAttachments).toHaveBeenCalledOnce();
  });

  it("stops at a page that fails to load", async () => {
    state.listAttachments.mockImplementation(async ({ pageToken }: { pageToken: string }) => {
      if (pageToken) throw new Error("offline");
      return create(ListAttachmentsResponseSchema, { attachments: photos("first"), nextPageToken: "1" });
    });
    renderPage("documents");

    expect(await screen.findByRole("button", { name: "attachment-library.actions.retry" })).toBeInTheDocument();
    await waitFor(() => expect(state.listAttachments).toHaveBeenCalledTimes(2));
  });
});
