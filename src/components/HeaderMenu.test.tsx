// @vitest-environment jsdom
/**
 * REEA-1357 — the header menu must be a modal navigation dialog, not the
 * 220x200 popover the REEA-1343 sign-off rejected.
 *
 * These assertions cover what is provable without a browser: dialog semantics
 * (role/aria-modal), the complete destination list (nine links + language), the
 * trigger's aria-expanded/aria-controls pair, Escape closing, and focus
 * returning to the trigger. Tab trapping is browser-native for a modal
 * <dialog> and is measured on the served head by
 * on the served head.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import HeaderMenu from "@/components/HeaderMenu";
import { COMPARE_ENABLED } from "@/lib/features";

afterEach(cleanup);

describe("HeaderMenu (REEA-1357)", () => {
  it("opens a modal dialog listing the destinations and all seven departments", () => {
    render(<HeaderMenu locale="en" switchHref="/ar" />);
    const trigger = screen.getByRole("button", { name: "Menu" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-controls")).toBe("rc-menu-dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);

    const dialog = document.getElementById("rc-menu-dialog") as HTMLDialogElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.open || dialog.hasAttribute("open")).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    const hrefs = [...dialog.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/#departments"); // Categories
    expect(hrefs).toContain("/price-drops"); // Deals
    expect(hrefs).not.toContain("/deals"); // the retired duplicate address
    expect(hrefs.filter((h) => h === "/about")).toHaveLength(2); // How we compare + About
    expect(hrefs).toContain("/privacy");
    expect(hrefs).toContain("/contact");
    expect(hrefs).toContain("/wishlist"); // Wishlist
    // Compare is listed only while its build switch is on.
    expect(hrefs.includes("/compare")).toBe(COMPARE_ENABLED);
    expect(hrefs).toContain("/ar"); // language switch
    // The department entry (plan D3): all seven departments in the mobile menu.
    for (const slug of [
      "electronics",
      "home-furniture",
      "fashion",
      "beauty-care",
      "groceries",
      "pharmacy-health",
      "toys",
    ]) {
      expect(hrefs).toContain(`/d/${slug}`);
    }
    expect(hrefs).toHaveLength(COMPARE_ENABLED ? 16 : 15);
  });

  it("closes on Escape and restores focus to the trigger", () => {
    render(<HeaderMenu locale="en" switchHref="/ar" />);
    const trigger = screen.getByRole("button", { name: "Menu" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = document.getElementById("rc-menu-dialog") as HTMLDialogElement;
    fireEvent.keyDown(dialog, { key: "Escape" });

    expect(dialog.open).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("closes after a destination is chosen", () => {
    render(<HeaderMenu locale="en" switchHref="/ar" />);
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    const dialog = document.getElementById("rc-menu-dialog") as HTMLDialogElement;
    fireEvent.click([...dialog.querySelectorAll("a")].find((a) => a.textContent === "Privacy")!);
    expect(dialog.open).toBe(false);
  });
});
