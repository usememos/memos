import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemoOutline from "@/components/MemoDetailSidebar/MemoOutline";
import { createMemoNavigationState, resolveMemoDetailOrigin } from "@/components/MemoView/navigation";

const ORIGIN = "/explore?filter=tagSearch%3Awork";

const MemoPage = () => {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output>{`${location.pathname} from ${resolveMemoDetailOrigin(location.state)}`}</output>
      <button type="button" onClick={() => navigate("/memos/other")}>
        Open another memo
      </button>
      <div data-memo-content data-memo-name="memos/detail">
        <h2 id="details">Details</h2>
      </div>
      <MemoOutline memoName="memos/detail" headings={[{ text: "Details", level: 2, slug: "details" }]} />
    </>
  );
};

const renderPage = () =>
  render(
    <BrowserRouter>
      <MemoPage />
    </BrowserRouter>,
  );

describe("memo outline navigation", () => {
  const scrollIntoView = Element.prototype.scrollIntoView;

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    // The history entry React Router writes for a memo opened from a list.
    window.history.pushState({ usr: createMemoNavigationState(ORIGIN), key: "detail", idx: 1 }, "", "/memos/detail");
  });

  afterEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
    window.history.replaceState(null, "", "/");
  });

  it("puts the heading in the address and scrolls to it", () => {
    renderPage();
    fireEvent.click(screen.getByRole("link", { name: "Details" }));

    expect(window.location.hash).toBe("#details");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("keeps the page the memo was opened from after a reload", () => {
    const { unmount } = renderPage();
    fireEvent.click(screen.getByRole("link", { name: "Details" }));

    // A reload builds the router again from the browser's current history entry.
    unmount();
    renderPage();
    expect(screen.getByRole("status")).toHaveTextContent(`/memos/detail from ${ORIGIN}`);
  });

  it("keeps the page the memo was opened from after leaving and going back", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("link", { name: "Details" }));
    fireEvent.click(screen.getByRole("button", { name: "Open another memo" }));
    expect(screen.getByRole("status")).toHaveTextContent("/memos/other from /");

    window.history.back();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(`/memos/detail from ${ORIGIN}`));
  });
});
