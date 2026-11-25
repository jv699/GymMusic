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

describe("parseClientMessage: host messages", () => {
  it("parses claimHost and the no-argument controls", () => {
    expect(parseClientMessage('{"type":"claimHost","requestId":"r","pin":"1234"}')).toEqual({
      type: "claimHost",
      requestId: "r",
      pin: "1234",
    });
    for (const type of ["releaseHost", "hostSkip", "hostPause", "hostResume"]) {
      expect(parseClientMessage(JSON.stringify({ type, requestId: "r", extra: 1 }))).toEqual({ type, requestId: "r" });
    }
  });

  it("parses resumeHost with and without player state", () => {
    expect(parseClientMessage('{"type":"resumeHost","requestId":"r","player":null}')).toEqual({
      type: "resumeHost",
      requestId: "r",
      player: null,
    });
    expect(parseClientMessage('{"type":"resumeHost","requestId":"r"}')).toEqual({
      type: "resumeHost",
      requestId: "r",
      player: null,
    });
    expect(
      parseClientMessage('{"type":"resumeHost","requestId":"r","player":{"itemId":"i","state":"playing","position":12.5}}'),
    ).toEqual({ type: "resumeHost", requestId: "r", player: { itemId: "i", state: "playing", position: 12.5 } });
  });

  it("parses playerEvent with optional fields", () => {
    expect(parseClientMessage('{"type":"playerEvent","requestId":"r","itemId":"i","event":"ended"}')).toEqual({
      type: "playerEvent",
      requestId: "r",
      itemId: "i",
      event: "ended",
    });
    expect(
      parseClientMessage('{"type":"playerEvent","requestId":"r","itemId":"i","event":"error","errorCode":150}'),
    ).toMatchObject({ event: "error", errorCode: 150 });
    expect(
      parseClientMessage('{"type":"playerEvent","requestId":"r","itemId":"i","event":"playing","position":3}'),
    ).toMatchObject({ event: "playing", position: 3 });
  });

  it.each([
    ["claimHost without pin", '{"type":"claimHost","requestId":"r"}'],
    ["claimHost with numeric pin", '{"type":"claimHost","requestId":"r","pin":1234}'],
    ["resumeHost with bad state", '{"type":"resumeHost","requestId":"r","player":{"itemId":"i","state":"dancing","position":1}}'],
    ["resumeHost with negative position", '{"type":"resumeHost","requestId":"r","player":{"itemId":"i","state":"paused","position":-1}}'],
    ["resumeHost with string player", '{"type":"resumeHost","requestId":"r","player":"x"}'],
    ["playerEvent unknown event", '{"type":"playerEvent","requestId":"r","itemId":"i","event":"exploded"}'],
    ["playerEvent without itemId", '{"type":"playerEvent","requestId":"r","event":"ended"}'],
    ["playerEvent NaN-ish position", '{"type":"playerEvent","requestId":"r","itemId":"i","event":"playing","position":"3"}'],
  ])("rejects %s", (_label, text) => {
    expect(parseClientMessage(text)).toBeNull();
  });
});

describe("parseClientMessage: skip votes", () => {
  it("parses voteSkip and unvoteSkip", () => {
    expect(parseClientMessage('{"type":"voteSkip","requestId":"r"}')).toEqual({ type: "voteSkip", requestId: "r" });
    expect(parseClientMessage('{"type":"unvoteSkip","requestId":"r"}')).toEqual({ type: "unvoteSkip", requestId: "r" });
  });
});

describe("parseClientMessage: kick and backgrounded", () => {
  it("parses kick", () => {
    expect(parseClientMessage('{"type":"kick","requestId":"r","sessionId":"abc"}')).toEqual({
      type: "kick",
      requestId: "r",
      sessionId: "abc",
    });
  });
  it("rejects kick without a session id", () => {
    expect(parseClientMessage('{"type":"kick","requestId":"r"}')).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: "kick", requestId: "r", sessionId: "x".repeat(65) }))).toBeNull();
  });
  it("accepts the backgrounded player event", () => {
    expect(
      parseClientMessage('{"type":"playerEvent","requestId":"r","itemId":"i","event":"backgrounded","position":42}'),
    ).toMatchObject({ event: "backgrounded", position: 42 });
  });
});
