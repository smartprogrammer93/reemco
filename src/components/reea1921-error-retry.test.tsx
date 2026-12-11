// @vitest-environment jsdom
/**
 * The global error boundary can be showing a page whose RSC payload ended early
 * (React error #412, "Connection closed"). `reset()` re-renders from that same
 * payload, so Retry must reload the document at the same URL instead.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import GlobalRouteError from "@/app/error";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("global route error Retry", () => {
  it("reloads the document instead of resetting the truncated payload", () => {
    const reload = vi.fn();
    // jsdom's location.reload is a non-configurable own property, so shadow the
    // whole window for this render. The stub inherits everything else from the
    // real window, which React DOM keeps using through document.defaultView.
    const realWindow = window;
    vi.stubGlobal("window", Object.create(realWindow, { location: { value: { reload }, configurable: true } }));
    const reset = vi.fn();

    render(<GlobalRouteError error={new Error("Connection closed.")} reset={reset} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(reload).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();
  });
});
