import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ResourceStatsSection from "@/components/Settings/ResourceStatsSection";
import i18n from "@/i18n";
import { InstanceStatsSchema } from "@/types/proto/api/instance_service_pb";

const clients = vi.hoisted(() => ({
  getInstanceStats: vi.fn(),
}));

vi.mock("@/connect", () => ({ instanceServiceClient: clients }));

const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);

const statsGeneratedSecondsAgo = (seconds: number) =>
  create(InstanceStatsSchema, { generatedTime: timestampFromDate(new Date(Date.now() - seconds * 1000)) });

// The last-updated line interpolates a relative time into a translated
// sentence, so the relative time must be formatted in the app locale
// (i18n.language) — German must read "Letzte Aktualisierung vor 5 Sekunden",
// not "Letzte Aktualisierung 5s ago".
describe("ResourceStatsSection last-updated line", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("renders the relative time in the app locale", async () => {
    await i18n.changeLanguage("de");
    clients.getInstanceStats.mockResolvedValue(statsGeneratedSecondsAgo(5));

    render(<ResourceStatsSection />, { wrapper });

    const line = await screen.findByText(/Letzte Aktualisierung/);
    expect(line.textContent).toContain("vor ");
    expect(line.textContent).not.toContain("ago");
  });

  it("renders the English relative time in the English locale", async () => {
    await i18n.changeLanguage("en");
    clients.getInstanceStats.mockResolvedValue(statsGeneratedSecondsAgo(5));

    render(<ResourceStatsSection />, { wrapper });

    const line = await screen.findByText(/Last updated/);
    expect(line.textContent).toContain("seconds ago");
  });

  // Intl.RelativeTimeFormat already puts the relative-time marker into the
  // phrase for zh-Hans ("5秒钟前"), so the template must not append a second
  // one — that would render "5秒钟前 前更新".
  it("does not duplicate the relative-time marker in the zh-Hans template", async () => {
    await i18n.changeLanguage("zh-Hans");
    clients.getInstanceStats.mockResolvedValue(statsGeneratedSecondsAgo(5));

    render(<ResourceStatsSection />, { wrapper });

    const line = await screen.findByText(/更新/);
    expect(line.textContent).toContain("秒钟前");
    expect(line.textContent).not.toMatch(/前\s*前/);
  });
});
