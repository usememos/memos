import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import LocalePicker, { LocalePickerButton } from "@/components/LocalePicker";
import i18n from "@/i18n";

describe("<LocalePicker>", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("uses the Turkish search phrase in the inline picker", async () => {
    await i18n.changeLanguage("tr");
    render(<LocalePicker value="tr" onChange={() => {}} />);

    expect(await screen.findByPlaceholderText("Dil ara")).toBeInTheDocument();
  });

  it("uses the German search phrase for the popover placeholder and accessible name", async () => {
    await i18n.changeLanguage("de");
    render(<LocalePickerButton value="de" onChange={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Sprache" }));
    const input = await screen.findByRole("combobox", { name: "Sprache suchen" });
    expect(input).toHaveAttribute("placeholder", "Sprache suchen");
  });

  it("links to GitHub feedback when no locale matches the search", async () => {
    render(<LocalePicker value="en" onChange={() => {}} />);

    const input = await screen.findByRole("combobox", { name: "Language" });
    fireEvent.click(screen.getByRole("button", { name: "Language" }));
    fireEvent.change(input, { target: { value: "klingon" } });

    const feedbackLink = await screen.findByRole("link", { name: "Language not found? Submit feedback" });
    expect(feedbackLink).toHaveAttribute("href", expect.stringContaining("https://github.com/usememos/memos/issues/new"));
  });

  it("finds a locale by name and picks it", async () => {
    const picked: string[] = [];
    render(<LocalePicker value="en" onChange={(locale) => picked.push(locale)} />);

    const input = await screen.findByRole("combobox", { name: "Language" });
    fireEvent.click(screen.getByRole("button", { name: "Language" }));
    fireEvent.change(input, { target: { value: "Deutsch" } });
    fireEvent.click(await screen.findByRole("option", { name: /Deutsch/ }));

    expect(picked).toEqual(["de"]);
  });
});
