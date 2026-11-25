import { describe, expect, it } from "vitest";
import { parseVideoInput } from "../shared/youtube";

const ID = "dQw4w9WgXcQ";

describe("parseVideoInput", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`],
    [`https://youtube.com/watch?v=${ID}&list=PL123&index=4`],
    [`https://www.youtube.com/watch?feature=share&v=${ID}&t=42s`],
    [`http://m.youtube.com/watch?v=${ID}`],
    [`https://music.youtube.com/watch?v=${ID}&si=abc`],
    [`https://youtu.be/${ID}`],
    [`https://youtu.be/${ID}?si=xyz&t=10`],
    [`https://www.youtube.com/shorts/${ID}`],
    [`https://www.youtube.com/embed/${ID}?start=5`],
    [`https://www.youtube-nocookie.com/embed/${ID}`],
    [`https://www.youtube.com/live/${ID}`],
    [`youtube.com/watch?v=${ID}`],
    [`youtu.be/${ID}`],
    [`  https://youtu.be/${ID}  `],
    [ID],
  ])("accepts %s", (input) => {
    expect(parseVideoInput(input)).toBe(ID);
  });

  it.each([
    [""],
    ["eye of the tiger"],
    ["https://example.com/watch?v=" + ID],
    ["https://youtube.com.evil.com/watch?v=" + ID],
    ["https://www.youtube.com/watch?v=short"],
    ["https://www.youtube.com/playlist?list=PL123"],
    ["https://www.youtube.com/@SomeChannel"],
    ["javascript:alert(1)"],
    [`ftp://youtube.com/watch?v=${ID}`],
    ["dQw4w9WgXc"], // 10 chars
  ])("rejects %j", (input) => {
    expect(parseVideoInput(input)).toBeNull();
  });
});
