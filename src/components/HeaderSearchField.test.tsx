// @vitest-environment jsdom
/**
 * Header search suggestions (plan D3.3 item 5): the header field answers from
 * the same bilingual index as the hero, opens a listbox and keeps the rows as
 * locale-prefixed links.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import HeaderSearchField from "@/components/chrome/HeaderSearchField";

afterEach(cleanup);

function type(value: string) {
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value } });
  return input;
}

describe("HeaderSearchField", () => {
  it("opens a suggestion listbox for a brand in English", () => {
    render(
      <HeaderSearchField locale="en" id="header-q" placeholder="Search" ariaLabel="Search" />,
    );
    const input = type("sams");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("listbox")).toBeTruthy();
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(0);
    expect(options.some((option) => /Samsung/i.test(option.textContent ?? ""))).toBe(true);
    // Rows are real links to the results page.
    expect(options[0].getAttribute("href")).toMatch(/^\/results\?q=/);
  });

  it("answers Arabic input and keeps /ar on every suggestion", () => {
    render(
      <HeaderSearchField locale="ar" id="header-q" placeholder="ابحث" ariaLabel="ابحث" />,
    );
    type("سامسونج");
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option.getAttribute("href")?.startsWith("/ar/")).toBe(true);
    }
  });

  it("closes the list when the query is cleared", () => {
    render(
      <HeaderSearchField locale="en" id="header-q" placeholder="Search" ariaLabel="Search" />,
    );
    type("sams");
    expect(screen.getByRole("listbox")).toBeTruthy();
    type("");
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
