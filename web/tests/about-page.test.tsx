import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import About from "@/pages/About";

const mockInstance = {
  profile: {
    version: "0.25.0",
    commit: "0123456789abcdef0123456789abcdef01234567",
    instanceUrl: "",
    demo: false,
    admin: undefined as { username: string; displayName: string } | undefined,
  },
  generalSetting: {} as { customProfile?: { title: string; description: string; logoUrl: string } },
};

vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => mockInstance,
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) =>
    (
      ({
        "common.version": "Version",
        "about.powered-by": "Powered by Memos",
        "about.sponsor": "Sponsor Memos",
      }) as Record<string, string>
    )[key] ?? key,
}));

const renderAbout = () => render(<About />);

describe("<About>", () => {
  beforeEach(() => {
    mockInstance.profile = {
      version: "0.25.0",
      commit: "0123456789abcdef0123456789abcdef01234567",
      instanceUrl: "https://notes.example.com",
      demo: false,
      admin: { username: "steven", displayName: "Steven" },
    };
    mockInstance.generalSetting = {};
  });

  afterEach(() => {
    document.documentElement.removeAttribute("data-theme");
  });

  it("shows the instance identity and links the version to its release", () => {
    renderAbout();

    expect(screen.getByRole("heading", { name: "Memos" })).toBeInTheDocument();
    expect(document.querySelector(".memos-mark")).toHaveAttribute("fill", "currentColor");
    expect(document.querySelector(".memos-mark")).toHaveAttribute("height", "48");
    expect(screen.getByText("Simple note-taking for your everyday thoughts.")).toBeInTheDocument();
    expect(screen.getByText("about.description")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Version\s*v0\.25\.0/ })).toHaveAttribute(
      "href",
      "https://github.com/usememos/memos/releases/tag/v0.25.0",
    );
    expect(screen.queryByRole("link", { name: "0123456" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "about.build" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "MIT" })).not.toBeInTheDocument();
  });

  it("links a development version to its commit instead of repeating it", () => {
    mockInstance.profile.version = "26.10.18-dev.0123456";

    renderAbout();

    expect(screen.getByRole("link", { name: /Version\s*26\.10\.18-dev\.0123456/ })).toHaveAttribute(
      "href",
      "https://github.com/usememos/memos/commit/0123456789abcdef0123456789abcdef01234567",
    );
    expect(screen.queryByRole("heading", { name: "about.build" })).not.toBeInTheDocument();
  });

  it("groups resources separately from project links", () => {
    renderAbout();

    const nav = within(screen.getByRole("navigation", { name: "about.project-links" }));
    const resources = within(nav.getByRole("heading", { name: "common.resources" }).closest("section")!);
    const project = within(nav.getByRole("heading", { name: "about.project" }).closest("section")!);
    expect(resources.getByRole("link", { name: "about.documents" })).toHaveAttribute("href", "https://usememos.com/docs");
    expect(resources.getByRole("link", { name: "about.api-docs" })).toHaveAttribute("href", "https://usememos.com/docs/api");
    expect(resources.getByRole("link", { name: "about.web-clipper" })).toHaveAttribute("href", "https://github.com/usememos/web-clipper");
    expect(project.getByRole("link", { name: "about.official-website" })).toHaveAttribute("href", "https://usememos.com/");
    expect(project.getByRole("link", { name: "about.github-repository" })).toHaveAttribute("href", "https://github.com/usememos/memos");
    expect(project.getByRole("link", { name: "Sponsor Memos" })).toBeInTheDocument();
  });

  it("opens the welcome guide directly from the introduction", async () => {
    renderAbout();

    const guide = screen.getByRole("button", { name: "welcome.reopen" });
    expect(screen.getByRole("navigation")).not.toContainElement(guide);
    fireEvent.click(guide);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("does not surface the instance URL, administrator, or birds", () => {
    renderAbout();

    expect(screen.queryByText("https://notes.example.com")).not.toBeInTheDocument();
    expect(screen.queryByText("Administrator")).not.toBeInTheDocument();
    expect(screen.queryByText("Steven")).not.toBeInTheDocument();
    expect(screen.queryByText("Birds")).not.toBeInTheDocument();
    expect(screen.queryByTestId("about-bird-sprite")).not.toBeInTheDocument();
  });

  it("offers a single sponsorship link to the Memos project, including on custom instances", () => {
    mockInstance.generalSetting = {
      customProfile: { title: "Team Notes", description: "Our shared scratchpad.", logoUrl: "/custom-logo.png" },
    };

    renderAbout();

    const links = screen.getAllByRole("link", { name: /Sponsor Memos/ });
    expect(links).toHaveLength(1);
    expect(within(screen.getByRole("navigation", { name: "about.project-links" })).getByRole("link", { name: /Sponsor Memos/ })).toBe(
      links[0],
    );
    expect(links[0]).toHaveAttribute("href", "https://github.com/sponsors/usememos");
    expect(links[0]).toHaveAttribute("target", "_blank");
    expect(links[0]).toHaveAttribute("rel", "noreferrer");
  });

  it("shows a plain version when the commit is unknown", () => {
    mockInstance.profile.version = "dev";
    mockInstance.profile.commit = "unknown";

    renderAbout();

    expect(screen.getByText("dev")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Version/ })).not.toBeInTheDocument();
    expect(screen.queryByText("vdev")).not.toBeInTheDocument();
    expect(screen.queryByText(/unknown/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "about.build" })).not.toBeInTheDocument();
  });

  it("shows the demo badge and omits the guide on demo instances", () => {
    mockInstance.profile.demo = true;

    renderAbout();

    expect(screen.getByText("about.demo")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "welcome.reopen" })).not.toBeInTheDocument();
  });

  it("uses custom branding for the identity hero and credits Memos", () => {
    mockInstance.generalSetting = {
      customProfile: { title: "Team Notes", description: "Our shared scratchpad.", logoUrl: "/custom-logo.png" },
    };

    renderAbout();

    expect(screen.getByRole("heading", { name: "Team Notes" })).toBeInTheDocument();
    expect(screen.getByText("Our shared scratchpad.")).toBeInTheDocument();
    expect(screen.queryByText("Simple note-taking for your everyday thoughts.")).not.toBeInTheDocument();
    expect(document.querySelector("img")).toHaveAttribute("src", "/custom-logo.png");
    expect(screen.getByText("Powered by Memos")).toBeInTheDocument();
  });

  it("renders as a page without nested mobile padding", () => {
    const { container } = renderAbout();

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const contentWrapper = container.querySelector("section > div");
    expect(contentWrapper).toHaveClass("w-full");
    expect(contentWrapper).not.toHaveClass("px-4");
  });
});
