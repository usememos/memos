import { create } from "@bufbuild/protobuf";
import { render, screen } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import JoinedSpacesList from "@/components/Settings/JoinedSpacesList";
import plTranslation from "@/locales/pl.json";
import ruTranslation from "@/locales/ru.json";
import { SpaceMember_Role, SpaceSchema } from "@/types/proto/api/space_service_pb";

vi.mock("@/hooks/useSpaceQueries", () => ({
  useReorderSpaces: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

const renderSpace = async (lng: string, translation: Record<string, unknown>, memberCount: number) => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng, fallbackLng: false, resources: { [lng]: { translation } }, interpolation: { escapeValue: false } });
  const space = create(SpaceSchema, { name: "spaces/product", title: "Product", currentUserRole: SpaceMember_Role.USER, memberCount });
  render(
    <I18nextProvider i18n={i18n}>
      <JoinedSpacesList viewerName="users/alice" spaces={[space]} invitations={[]} onOpen={vi.fn()}>
        {null}
      </JoinedSpacesList>
    </I18nextProvider>,
  );
};

describe("joined Spaces", () => {
  it.each([
    ["ru", ruTranslation, 1, "1 участник"],
    ["ru", ruTranslation, 2, "2 участника"],
    ["ru", ruTranslation, 5, "5 участников"],
    ["ru", ruTranslation, 21, "21 участник"],
    ["pl", plTranslation, 1, "1 członek"],
    ["pl", plTranslation, 5, "5 członków"],
  ])("shows the member count in the plural form of %s", async (lng, translation, count, expected) => {
    await renderSpace(lng, translation, count);
    expect(screen.getByText(`· ${expected}`)).toBeInTheDocument();
  });
});
