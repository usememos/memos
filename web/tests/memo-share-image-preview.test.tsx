import { create } from "@bufbuild/protobuf";
import { render, screen } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import MemoShareImagePreview from "@/components/MemoActionMenu/MemoShareImagePreview";
import { MemoViewContext, type MemoViewContextValue } from "@/components/MemoView/MemoViewContext";
import deTranslation from "@/locales/de.json";
import enTranslation from "@/locales/en.json";
import ruTranslation from "@/locales/ru.json";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { MemoSchema } from "@/types/proto/api/memo_service_pb";

vi.mock("@/components/MemoEditor/view/MemoContentView", () => ({ MemoContentView: () => null }));

const renderPreview = async (lng: string, translation: Record<string, unknown>, attachmentCount: number) => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng, fallbackLng: false, resources: { [lng]: { translation } }, interpolation: { escapeValue: false } });
  const attachments = Array.from({ length: attachmentCount }, (_, index) =>
    create(AttachmentSchema, { name: `attachments/${index}`, filename: `${index}.pdf`, type: "application/pdf" }),
  );
  const context = { memo: create(MemoSchema, { name: "memos/test", attachments }), blur: { hidden: false } } as MemoViewContextValue;
  render(
    <I18nextProvider i18n={i18n}>
      <MemoViewContext.Provider value={context}>
        <MemoShareImagePreview width={400} />
      </MemoViewContext.Provider>
    </I18nextProvider>,
  );
};

describe("memo share image", () => {
  it.each([
    ["en", enTranslation, 1, "1 attachment"],
    ["en", enTranslation, 2, "2 attachments"],
    ["de", deTranslation, 2, "2 Anhänge"],
    ["ru", ruTranslation, 1, "1 вложение"],
    ["ru", ruTranslation, 3, "3 вложения"],
    ["ru", ruTranslation, 5, "5 вложений"],
  ])("shows the attachment count in the plural form of %s", async (lng, translation, count, expected) => {
    await renderPreview(lng, translation, count);
    expect(screen.getByText(expected)).toBeInTheDocument();
  });
});
