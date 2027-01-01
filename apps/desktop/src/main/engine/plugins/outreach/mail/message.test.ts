import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildMessage, checkEmail, extractMessageIds, htmlToText, parseEmail, stripQuoted } from "./message";
import { outgoing, OWNER } from "./testing/fixtures";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "growmos-mail-"));
  await writeFile(join(folder, "a.txt"), "hello attachment");
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const build = async (email = outgoing()) => buildMessage(await checkEmail(email, 1000), OWNER);
const mime = (headers: string, body: string) => Buffer.from(`From: Lead <a@x.test>\r\n${headers}\r\n\r\n${body}`);
const head = (raw: Buffer) => raw.toString().split("\r\n\r\n")[0]!;

describe("building an email", () => {
  it("keeps Bangla names, subject and body, the given Message-ID and the thread", async () => {
    const raw = await build(
      outgoing({ replyTo: { threadKey: null, messageId: "<b@x.test>", references: ["<a@x.test>", "junk", "<b@x.test>"] } }),
    );
    expect(head(raw)).toContain("Message-ID: <abc-123@growmos.example.test>");
    expect(head(raw)).toContain("In-Reply-To: <b@x.test>");
    expect(head(raw)).toContain("References: <a@x.test> <b@x.test>");
    expect(raw.toString()).not.toMatch(/(?<!\r)\n/);
    const parsed = await parseEmail(raw);
    expect(parsed.subject).toBe(outgoing().subject);
    expect(parsed.fromName).toBe(outgoing().fromName);
    expect(parsed.body).toContain("কেমন আছেন?\n.\nধন্যবাদ");
  });

  it("carries attachments", async () => {
    const raw = await build(outgoing({ attachments: [{ filename: "দাম.txt", path: join(folder, "a.txt") }] }));
    expect(raw.toString()).toContain(Buffer.from("hello attachment").toString("base64"));
    expect(raw.toString()).toContain("attachment");
  });

  it("cannot be given extra headers through name, subject or address", async () => {
    const raw = await build(
      outgoing({ subject: "Hi\r\nBcc: evil@x.test", toName: "A\nBcc: evil@x.test", fromName: "B\r\n\r\nbody" }),
    );
    expect(head(raw)).not.toMatch(/^Bcc:/im);
    for (const to of ["a@x.test\r\nBcc: e@x.test", "a@x.test, e@x.test", "Name <a@x.test>", "nobody"]) {
      await expect(checkEmail(outgoing({ to }), 1000)).rejects.toMatchObject({ outcome: "not_sent" });
    }
    await expect(checkEmail(outgoing({ messageId: "<a@b>\r\nBcc: e@x.test" }), 1000)).rejects.toMatchObject({
      outcome: "not_sent",
    });
  });

  it("refuses missing or oversized files before anything is sent", async () => {
    const missing = outgoing({ attachments: [{ filename: "x.pdf", path: join(folder, "no.pdf") }] });
    await expect(checkEmail(missing, 1000)).rejects.toMatchObject({ outcome: "not_sent", message: /x\.pdf/ });
    const big = outgoing({ attachments: [{ filename: "a.txt", path: join(folder, "a.txt") }] });
    await expect(checkEmail(big, 3)).rejects.toMatchObject({ outcome: "not_sent", message: /too large/ });
  });
});

describe("reading an email", () => {
  it("drops quoted earlier messages", () => {
    expect(stripQuoted("Yes\n> old\nOn Mon, 1 Dec 2026 at 10:00, A Person <a@x.test>\nwrote:\nold")).toBe("Yes");
    expect(stripQuoted("Ok\n-----Original Message-----\nold")).toBe("Ok");
    expect(stripQuoted("Ok\nFrom: A <a@x.test>\nSent: Monday\nold")).toBe("Ok");
    expect(stripQuoted("From: Monday I am free\nOn Friday too")).toBe("From: Monday I am free\nOn Friday too");
  });

  it("keeps answers written between quotes", async () => {
    const answers = async (html: string) => (await parseEmail(mime("Content-Type: text/html", html))).body.replace(/\n+/g, "|");
    await expect(
      answers("<blockquote>Q1?</blockquote><p>Answer one</p><blockquote>Q2?</blockquote><p>Answer two</p>"),
    ).resolves.toBe("Answer one|Answer two");
    await expect(
      answers("<div>Top</div><BLOCKQUOTE>a<blockquote>b</blockquote>c</blockquote><p>After</p>"),
    ).resolves.toBe("Top|After");
    await expect(
      answers("<div>On Mon, 1 Dec 2026, A wrote:<br></div><blockquote>Q?</blockquote><div>Inline</div>"),
    ).resolves.toBe("Inline");
    await expect(answers("<p>Hi</p><blockquote><p>never closed")).resolves.toBe("Hi|never closed");
    expect(stripQuoted("On Mon, 1 Dec 2026, A wrote:\n> Q1\nOne\n> Q2\nTwo")).toBe("One\nTwo");
    expect(stripQuoted("Yes\n\nOn Mon, 1 Dec 2026, A wrote:\nold text without marks")).toBe("Yes");
  });

  it("turns HTML into text", async () => {
    expect(htmlToText("<style>p{}</style><p>হ্যাঁ &amp; না</p><div>&#2453;<br>end</div>")).toBe("হ্যাঁ & না\nক\nend");
    expect(htmlToText('<head><title>t</title></head><!-- c --><body><a href="x">2 < 3</a><script>x<y</script> ok')).toBe(
      "2 < 3 ok",
    );
    const raw = Buffer.from("From: a@x.test\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hi</p><blockquote>old</blockquote>");
    expect((await parseEmail(raw)).body).toBe("Hi");
  });
});

/** Quadratic code takes minutes on these sizes, linear code well under a second: the limit is generous. */
describe("hostile input", () => {
  const big = (unit: string) => unit.repeat(Math.ceil(1_500_000 / unit.length));
  const quickly = async (work: () => unknown) => {
    const start = performance.now();
    await work();
    expect(performance.now() - start).toBeLessThan(5000);
  };

  it.each(["<!--", "<a ", "<a b='", "<blockquote>", "</blockquote>", "<style>", "<script>", "</script ", "<br ", "<", "&", "&#", ">"])(
    "reads repeated %j",
    (unit) => quickly(() => htmlToText(big(unit))),
  );

  it.each(["-", "On 1 ", "On 1\n", "> a\n", "\n", "From: a\n", " \t", "_"])("strips repeated %j", (unit) =>
    quickly(() => stripQuoted(big(unit))),
  );

  it("finds message ids", () => quickly(() => extractMessageIds(big("<a"))));

  const nested = Array.from({ length: 40_000 }, (_, i) => `--b${i}\r\nContent-Type: multipart/mixed; boundary=b${i + 1}\r\n\r\n`);
  it.each<[string, Buffer]>([
    ["deep nesting", mime("Content-Type: multipart/mixed; boundary=b0", nested.join(""))],
    ["too many parts", mime("Content-Type: multipart/mixed; boundary=b", big("--b\r\n\r\nx\r\n"))],
    ["a very long line", mime("Content-Type: text/plain", big("a"))],
    ["hostile HTML", mime("Content-Type: text/html", big("<a "))],
    ["huge References", mime(`References: ${big("<a@b> ")}`, "x")],
    ["a huge Subject", mime(`Subject: ${big("=?utf-8?q?a?= ")}`, "x")],
    ["very many headers", mime(`${big("X-A: b\r\n")}X: y`, "x")],
  ])("parses %s and still knows the sender", (_, raw) =>
    quickly(async () => expect((await parseEmail(raw)).fromEmail).toBe("a@x.test")),
  );
});

it("reads a very long quote that is never closed", () => {
  // Hundreds of thousands of pieces of text: they must not become function arguments.
  expect(htmlToText("<blockquote>" + "<p>a".repeat(300_000))).toMatch(/^a+$/);
});
