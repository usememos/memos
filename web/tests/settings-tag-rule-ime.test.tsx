import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import TagsSection from "@/components/Settings/TagsSection";

vi.mock("@/connect", () => ({ userServiceClient: { getUserStats: async () => ({ tagCounts: {} }) } }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));
// One object for every call: TagsSection syncs its rows again whenever `tags` is a new object.
const settings = { tags: {} };
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ currentUser: { name: "users/test" }, userTagsSetting: settings }),
}));

it("adds a tag rule on Enter, but not on the Enter that commits an IME composition", () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TagsSection />
    </QueryClientProvider>,
  );

  const input = screen.getByLabelText("setting.tags.label");
  fireEvent.change(input, { target: { value: "회의" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
  // Adding the rule clears the field, so a kept value means nothing was added.
  expect(input).toHaveValue("회의");

  fireEvent.keyDown(input, { key: "Enter" });
  expect(input).toHaveValue("");
});
