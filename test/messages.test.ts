import { describe, expect, it } from "vitest";
import { parseClientMessage } from "../worker/messages";

describe("parseClientMessage", () => {
  it("parses add and remove", () => {
    expect(parseClientMessage('{"type":"add","requestId":"r1","videoId":"dQw4w9WgXcQ"}')).toEqual({
      type: "add",
      requestId: "r1",
      videoId: "dQw4w9WgXcQ",
    });
    expect(parseClientMessage('{"type":"remove","requestId":"r2","itemId":"x"}')).toEqual({
      type: "remove",
      requestId: "r2",
      itemId: "x",
    });
  });

  it("drops extra fields", () => {
    expect(parseClientMessage('{"type":"add","requestId":"r","videoId":"v","title":"fake"}')).toEqual({
      type: "add",
      requestId: "r",
      videoId: "v",
    });
  });

  it.each([
    ["not json", "{nope"],
    ["null", "null"],
    ["array", "[]"],
    ["missing requestId", '{"type":"add","videoId":"v"}'],
    ["empty requestId", '{"type":"add","requestId":"","videoId":"v"}'],
    ["unknown type", '{"type":"explode","requestId":"r"}'],
    ["wrong field type", '{"type":"add","requestId":"r","videoId":5}'],
    ["too long", JSON.stringify({ type: "add", requestId: "r", videoId: "x".repeat(3000) })],
  ])("rejects %s", (_label, text) => {
    expect(parseClientMessage(text)).toBeNull();
  });
});
