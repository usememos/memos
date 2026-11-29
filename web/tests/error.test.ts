import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
// Loads the English messages, which the wording below is read from.
import "@/i18n";
import { getErrorMessage } from "@/lib/error";
import { TransportError } from "@/lib/offline/reachability";

describe("getErrorMessage", () => {
  it("returns a Connect error message without its status code", () => {
    const error = new ConnectError("invalid username", Code.InvalidArgument);

    expect(getErrorMessage(error)).toBe("invalid username");
  });

  it("uses the fallback for an empty Connect error message", () => {
    const error = new ConnectError("", Code.InvalidArgument);

    expect(getErrorMessage(error, "Request failed")).toBe("Request failed");
  });

  it("says the server could not be reached when a request got no answer", () => {
    // What Connect throws when fetch itself fails: the browser's words, wrapped.
    const error = new ConnectError(
      "Failed to fetch",
      Code.Unavailable,
      undefined,
      undefined,
      new TransportError(new TypeError("Failed to fetch")),
    );

    expect(getErrorMessage(error)).toBe("You may be offline, or your Memos server isn't answering.");
    expect(getErrorMessage(new TransportError(new TypeError("Load failed")))).toBe(
      "You may be offline, or your Memos server isn't answering.",
    );
  });

  it("keeps the server's own words when it answers that it is unavailable", () => {
    const error = new ConnectError("the provider reported a server error", Code.Unavailable);

    expect(getErrorMessage(error)).toBe("the provider reported a server error");
  });
});
